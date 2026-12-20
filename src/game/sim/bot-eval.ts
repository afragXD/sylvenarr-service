import { getHeroTacticalProfile } from '../bot/hero-profiles';
import { ROW_BACK, ROW_FRONT } from '../combat/settings';
import type { BattleState, BattleUnit, EffectId } from '../combat/types';
import { economyOn, teamGold } from '../economy';
import { getItem } from '../items/catalog';

const WIN_SCORE = 100_000;
const BASE_ALIVE_HERO_VALUE = 240;
const BASE_ALIVE_SUMMON_VALUE = 75;

/**
 * Вес статусных эффектов на носителе (положительный — выгоден носителю).
 * Откалиброван относительно шкалы HP (~1.2–1.8 очка за 1 ед. урона), чтобы
 * бот не жертвовал летальным уроном ради слабых временных баффов, но ценил
 * сильный контроль, щиты, отражение и DoT.
 */
const EFFECT_BASE_WEIGHTS: Readonly<Partial<Record<EffectId, number>>> = {
  // Жёсткий контроль
  STUNNED: -68,
  PETRIFIED: -72,
  FEAR: -58,
  POLYMORPH: -60,
  ENSLAVED: -85,
  // Ограничители
  SILENCE: -44,
  INTERDICT: -32,
  MAGIC_SHACKLES: -36,
  DEATHSENTENCE: -56,
  CHAINED: -10,
  SLOW: -16,
  WEAKNESS: -24,
  UNLUCKY: -14,
  INTERFERENCE: -16,
  FATMAN: -10,
  MARKED: -24,
  KILLMANA: -18,
  DRUNK: -8,
  // Периодический урон
  POISON: -26,
  BURNING: -28,
  BLEEDING: -22,
  ASHILLNESS: -32,
  INFECTED: -24,
  GALL: -22,
  // Защитные и боевые баффы
  SANCTUM: 54,
  DEATHWARD: 42,
  REFLECTION: 40,
  GUARDED: 26,
  ROW_FORTIFY: 18,
  FIRESHIELD: 24,
  AIRSHIELD: 22,
  PAIN_REFLECT: 24,
  CONTR: 16,
  BLESSED: 22,
  HASTE: 16,
  INVISIBLE: 34,
  REGENHP: 22,
  REGENMANA: 12,
  VAMPWEAPON: 18,
  FIREDWEAPON: 14,
  AIRWEAPON: 14,
  POISONEDWEAPON: 14,
  BREAKWEAPON: 16,
  MIND_WARD: 12,
  LOVE_SHACKLES: 16,
  LIFE_FETTERS: 14,
  LIFE_THREAD: 14,
  STONEFLESH: 24,
  CHAMELEON: 16,
  DEFEND: 4,
  LUCKY: 10,
  HAPPY: 8,
  BERSERK: 22,
  IMMOLATION: 14,
  ERUPTION: 16,
  STUN_IMMUNE: 6,
  IMAGINARY_HEALTH: 22,
  IMPISH: -36,
};

/**
 * Истинная команда юнита с учётом временного порабощения (ENSLAVED).
 */
export function effectiveUnitTeam(unit: BattleUnit): 0 | 1 {
  return unit.enslavedOriginTeam ?? unit.team;
}

/**
 * Стратегическая угроза юнита (выше у хилеров, саммонеров, керри с высоким уроном/магией/ультой).
 */
export function unitThreatMultiplier(unit: BattleUnit): number {
  if (unit.isSummon) {
    return 0.5;
  }
  const profile = getHeroTacticalProfile(unit.heroClassCode);
  let mult = 1.0;

  if (profile.roles.includes('healer')) {
    mult += 0.28;
  }
  if (profile.roles.includes('summoner')) {
    mult += 0.18;
  }
  if (
    profile.primaryRole === 'mage' ||
    profile.primaryRole === 'rangedDps' ||
    profile.primaryRole === 'assassin'
  ) {
    mult += 0.16;
  }
  if (profile.roles.includes('control')) {
    mult += 0.12;
  }

  const offenseStat = Math.max(unit.damage, unit.power);
  mult += Math.min(0.35, offenseStat / 140);
  mult += Math.min(0.25, (unit.lvl - 1) * 0.03);
  if ((unit.ultaCharges ?? 0) > 0) {
    mult += 0.08;
  }
  return mult;
}

function isHardControlled(unit: BattleUnit): boolean {
  return unit.effects.some(
    (e) => e.id === 'STUNNED' || e.id === 'PETRIFIED' || e.id === 'FEAR' || e.id === 'ENSLAVED'
  );
}

/**
 * Оценивает суммарную ценность статусных эффектов на юните с позиции его владельца.
 */
function scoreUnitEffects(
  unit: BattleUnit,
  threat: number,
  teamHasHealer: boolean,
  isCaster: boolean
): number {
  let score = 0;
  for (const eff of unit.effects) {
    const durationFactor = Math.min(2.0, 0.65 + eff.rounds * 0.3);

    // Знакочувствительные эффекты (STRENGTH, ABSOLUTEPOWER, FOCUSED).
    if (eff.id === 'STRENGTH' || eff.id === 'ABSOLUTEPOWER' || eff.id === 'FOCUSED') {
      const sign = eff.power < 0 ? -1 : 1;
      const mag = Math.min(26, Math.max(8, Math.abs(eff.power) * 0.6));
      score += sign * mag * durationFactor * (0.7 + threat * 0.3);
      continue;
    }

    if (eff.id === 'IMAGINARY_HEALTH') {
      score += Math.max(12, eff.power * 1.15);
      continue;
    }

    let base = EFFECT_BASE_WEIGHTS[eff.id] ?? 0;
    if (eff.id === 'SILENCE' && !isCaster) {
      base *= 0.2;
    }
    if (eff.id === 'INTERDICT' && !teamHasHealer) {
      base *= 0.25;
    }
    if (
      eff.id === 'POISON' ||
      eff.id === 'BURNING' ||
      eff.id === 'BLEEDING' ||
      eff.id === 'ASHILLNESS'
    ) {
      const dotMag = eff.power > 0 ? Math.min(2.2, 0.75 + eff.power / 22) : 1;
      score += base * dotMag * durationFactor;
      continue;
    }

    score += base * durationFactor * (0.65 + threat * 0.35);
  }
  return score;
}

/**
 * Оценивает вклад одного живого юнита в пользу своей команды.
 */
function scoreLivingUnit(input: {
  readonly unit: BattleUnit;
  readonly state: BattleState;
  readonly isEnemyOfPerspective: boolean;
  readonly teamHasHealer: boolean;
  readonly teamHasFrontliner: boolean;
}): number {
  const { unit, state, isEnemyOfPerspective, teamHasHealer, teamHasFrontliner } = input;
  const threat = unitThreatMultiplier(unit);
  const profile = getHeroTacticalProfile(unit.heroClassCode);
  const isCaster = unit.maxMana > 0 || profile.damageKind === 'magic';

  const baseAlive = unit.isSummon ? BASE_ALIVE_SUMMON_VALUE : BASE_ALIVE_HERO_VALUE;
  const clampedArmor = Math.max(-40, Math.min(70, unit.armor));
  const armorMitigation = 1 - clampedArmor / 100;
  const dodgeMult = 1 + Math.max(0, Math.min(55, unit.dodge)) / 160;
  const effectiveHp = (Math.max(0, unit.health) / Math.max(0.3, armorMitigation)) * dodgeMult;
  const hpRatio = Math.max(0, Math.min(1, unit.health / Math.max(1, unit.maxHp)));

  // Вогнутая шкала sqrt(hpRatio): круче возле 0 → поощряет жёсткий фокус-файр и срочный хил!
  let score = baseAlive * threat + effectiveHp * 0.95 + Math.sqrt(hpRatio) * 145 * threat;

  // Темп: учитываем ТОЛЬКО неходивших врагов, чтобы не стимулировать собственный `wait`.
  if (isEnemyOfPerspective && !state.doneIds.includes(unit.id) && !isHardControlled(unit)) {
    score += 18 * threat;
  }

  // Эффекты.
  score += scoreUnitEffects(unit, threat, teamHasHealer, isCaster);

  // Ресурсы (мана и заряды): небольшой вес для экономии при равенстве ходов.
  if (unit.maxMana > 0) {
    score += (unit.mana / unit.maxMana) * 10;
  }
  if ((unit.critBank ?? 0) > 0) {
    score += Math.min(3, unit.critBank) * 8;
  }
  if ((unit.dodgeBank ?? 0) > 0) {
    score += Math.min(3, unit.dodgeBank) * 7;
  }
  if ((unit.ultaCharges ?? 0) > 0) {
    score += Math.min(2, unit.ultaCharges) * 9;
  }
  if ((unit.cumRage ?? 0) > 0) {
    score += Math.min(50, unit.cumRage ?? 0) * 0.45;
  }

  // Позиционирование.
  if (!unit.isSummon && profile.preferredRow === ROW_BACK) {
    if (unit.row === ROW_BACK && teamHasFrontliner) {
      score += 12;
    } else if (unit.row === ROW_FRONT && teamHasFrontliner) {
      score -= 16;
    }
  }
  if (!unit.isSummon && profile.preferredRow === ROW_FRONT && unit.row === ROW_FRONT) {
    score += 6;
  }

  if (unit.illnessKind) {
    score -= 22;
  }

  return score;
}

/**
 * Оценивает экономический запас команды (золото + предметы в инвентаре).
 */
function scoreTeamEconomy(state: BattleState, team: 0 | 1): number {
  if (!economyOn(state)) {
    return 0;
  }
  const gold = teamGold(state, team);
  const inv = state.teams?.[team]?.inventory ?? [];
  let itemVal = 0;
  for (const code of inv) {
    const item = getItem(code);
    if (item) {
      itemVal += item.sellOnly ? item.cost * 0.08 : 14 + item.tier * 9;
    }
  }
  return gold * 0.06 + itemVal;
}

/**
 * Комплексная оценка состояния поля боя с позиции команды `perspectiveTeam` (0 = host, 1 = guest).
 */
export function evaluateBattleState(state: BattleState, perspectiveTeam: 0 | 1): number {
  if (state.outcome !== 'ongoing') {
    if (state.outcome === 'draw') {
      return 0;
    }
    const won =
      (perspectiveTeam === 0 && state.outcome === 'host_win') ||
      (perspectiveTeam === 1 && state.outcome === 'guest_win');
    return won ? WIN_SCORE - state.stage * 20 : -WIN_SCORE + state.stage * 20;
  }

  const enemyTeam: 0 | 1 = perspectiveTeam === 0 ? 1 : 0;

  let ownAliveHeroes = 0;
  let enemyAliveHeroes = 0;
  let ownHasHealer = false;
  let enemyHasHealer = false;
  let ownHasFront = false;
  let enemyHasFront = false;

  for (const unit of state.units) {
    if (!unit.alive) {
      continue;
    }
    const team = effectiveUnitTeam(unit);
    const profile = getHeroTacticalProfile(unit.heroClassCode);
    if (team === perspectiveTeam) {
      if (!unit.isSummon) {
        ownAliveHeroes += 1;
      }
      if (profile.roles.includes('healer')) {
        ownHasHealer = true;
      }
      if (unit.row === ROW_FRONT) {
        ownHasFront = true;
      }
    } else {
      if (!unit.isSummon) {
        enemyAliveHeroes += 1;
      }
      if (profile.roles.includes('healer')) {
        enemyHasHealer = true;
      }
      if (unit.row === ROW_FRONT) {
        enemyHasFront = true;
      }
    }
  }

  let total = (ownAliveHeroes - enemyAliveHeroes) * 75;

  for (const unit of state.units) {
    if (!unit.alive) {
      continue;
    }
    const team = effectiveUnitTeam(unit);
    const isEnemy = team !== perspectiveTeam;
    const unitScore = scoreLivingUnit({
      unit,
      state,
      isEnemyOfPerspective: isEnemy,
      teamHasHealer: isEnemy ? enemyHasHealer : ownHasHealer,
      teamHasFrontliner: isEnemy ? enemyHasFront : ownHasFront,
    });
    total += isEnemy ? -unitScore : unitScore;
  }

  total += scoreTeamEconomy(state, perspectiveTeam) - scoreTeamEconomy(state, enemyTeam);

  return total;
}
