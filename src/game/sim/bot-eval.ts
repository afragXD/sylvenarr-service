import { getHeroTacticalProfile } from '../bot/hero-profiles';
import type { DamageSource } from '../combat/damageSources';
import { isArtificialClass, isUndeadClass } from '../combat/races';
import { ROW_BACK, ROW_FRONT } from '../combat/settings';
import type { BattleState, BattleUnit, EffectId } from '../combat/types';
import { economyOn, teamGold } from '../economy';
import { getItem } from '../items/catalog';

const WIN_SCORE = 100_000;
const BASE_ALIVE_HERO_VALUE = 250;
const BASE_ALIVE_SUMMON_VALUE = 60;
const BASE_ALIVE_PHANTOM_VALUE = 26;

function isPhantomUnit(unit: BattleUnit): boolean {
  return unit.id.startsWith('phantom-') || (unit.isSummon && unit.maxHp <= 15);
}

/**
 * Вес статусных эффектов на носителе (положительный — выгоден носителю).
 * Откалиброван относительно шкалы HP (~1.15–1.8 очка за 1 ед. урона), чтобы
 * бот не жертвовал летальным уроном ради временных баффов на полном ХП, но ценил
 * сильный контроль, спасительные щиты, отражение и DoT.
 */
const EFFECT_BASE_WEIGHTS: Readonly<Partial<Record<EffectId, number>>> = {
  // Жёсткий контроль
  STUNNED: -72,
  PETRIFIED: -74,
  POLYMORPH: -68,
  ENSLAVED: -112,
  // Ограничители
  SILENCE: -46,
  INTERDICT: -34,
  MAGIC_SHACKLES: -38,
  FEAR: -14,
  DEATHSENTENCE: -10,
  CHAINED: -10,
  SLOW: -16,
  WEAKNESS: -24,
  UNLUCKY: -14,
  INTERFERENCE: -18,
  FATMAN: -10,
  MARKED: -6,
  KILLMANA: -18,
  DRUNK: -8,
  // Периодический урон
  POISON: -28,
  BURNING: -30,
  BLEEDING: -24,
  ASHILLNESS: -34,
  INFECTED: -24,
  GALL: -28,
  // Защитные и боевые баффы
  SANCTUM: 48,
  DEATHWARD: 46,
  REFLECTION: 40,
  GUARDED: 24,
  ROW_FORTIFY: 14,
  FIRESHIELD: 24,
  AIRSHIELD: 20,
  PAIN_REFLECT: 24,
  CONTR: 18,
  BLESSED: 20,
  HASTE: 16,
  INVISIBLE: 34,
  REGENHP: 20,
  REGENMANA: 12,
  VAMPWEAPON: 18,
  FIREDWEAPON: 16,
  AIRWEAPON: 16,
  POISONEDWEAPON: 16,
  BREAKWEAPON: 16,
  MIND_WARD: 10,
  LOVE_SHACKLES: 16,
  LIFE_FETTERS: 14,
  LIFE_THREAD: 14,
  STONEFLESH: 18,
  CHAMELEON: 16,
  DEFEND: 4,
  LUCKY: 10,
  HAPPY: 8,
  BERSERK: 20,
  IMMOLATION: 14,
  ERUPTION: 14,
  STUN_IMMUNE: 4,
  IMAGINARY_HEALTH: 20,
  IMPISH: -58,
};

/**
 * Истинная команда юнита с учётом временного порабощения (ENSLAVED).
 */
export function effectiveUnitTeam(unit: BattleUnit): 0 | 1 {
  return unit.enslavedOriginTeam ?? unit.team;
}

/**
 * Возвращает базовые атаку/магию юнита за вычетом краткосрочных баффов/дебаффов,
 * чтобы временный `STRENGTH`/`ABSOLUTEPOWER` на 1 раунд не раздувал `BASE_ALIVE_HERO_VALUE * threat`.
 */
function intrinsicOffenseStat(unit: BattleUnit): number {
  let baseDamage = unit.damage;
  let basePower = unit.power;
  for (const eff of unit.effects) {
    const applied = typeof eff.applied === 'number' ? eff.applied : 0;
    if (eff.id === 'STRENGTH' || eff.id === 'WEAKNESS' || eff.id === 'BERSERK') {
      baseDamage -= applied;
    } else if (eff.id === 'ABSOLUTEPOWER' || eff.id === 'INTERFERENCE') {
      basePower -= applied;
    }
  }
  return Math.max(0, baseDamage, basePower);
}

/**
 * Возвращает временный сдвиг брони от краткосрочных эффектов (`STONEFLESH`, `PETRIFIED`, `ROW_FORTIFY`, `DEATHSENTENCE`),
 * чтобы не считать их одновременно в постоянной броне и в весе эффекта.
 */
function temporaryArmorDelta(unit: BattleUnit): number {
  let delta = 0;
  for (const eff of unit.effects) {
    if (eff.id === 'STONEFLESH' || eff.id === 'PETRIFIED' || eff.id === 'ROW_FORTIFY') {
      delta += typeof eff.applied === 'number' ? eff.applied : Math.max(0, eff.power);
    } else if (eff.id === 'DEATHSENTENCE') {
      delta += typeof eff.applied === 'number' ? eff.applied : -Math.max(0, eff.power);
    }
  }
  return delta;
}

/**
 * Временное мнимое здоровье (`IMAGINARY_HEALTH`), уже добавленное в `unit.health`.
 * Вычитаем его при оценке базового ХП, чтобы не считать эффект дважды.
 */
function imaginaryHealthAmount(unit: BattleUnit): number {
  let total = 0;
  for (const eff of unit.effects) {
    if (eff.id === 'IMAGINARY_HEALTH') {
      total += typeof eff.applied === 'number' ? Math.max(0, eff.applied) : Math.max(0, eff.power);
    }
  }
  return total;
}

/**
 * Постоянная удача юнита за вычетом временных `LUCKY`/`UNLUCKY` (чтобы не дублировать их вес).
 */
function permanentLuck(unit: BattleUnit): number {
  let baseLuck = unit.luck;
  for (const eff of unit.effects) {
    if (eff.id === 'LUCKY' || eff.id === 'UNLUCKY') {
      const applied = typeof eff.applied === 'number' ? eff.applied : 0;
      baseLuck -= applied;
    }
  }
  return baseLuck;
}

/**
 * Оценивает защитные варды (`wardCharges`) на юните с учётом источников урона врага.
 */
function scoreUnitWards(
  unit: BattleUnit,
  enemyPhysRatio: number,
  enemyOffenseSources: ReadonlySet<DamageSource>
): number {
  let score = 0;
  for (const [src, entry] of Object.entries(unit.resists)) {
    const charges = Math.min(3, entry?.wardCharges ?? 0);
    if (charges <= 0) {
      continue;
    }
    const source = src as DamageSource;
    if (source === 'WEAPON') {
      score += charges * (12 + 16 * enemyPhysRatio);
    } else if (source === 'ARROWS') {
      score += charges * (enemyOffenseSources.has('ARROWS') ? 16 : 4);
    } else {
      score += charges * (enemyOffenseSources.has(source) ? 13 : 3);
    }
  }
  return score;
}

/**
 * Стратегическая угроза юнита (выше у хилеров, саммонеров, керри с высоким уроном/магией/ультой).
 * Не зависит от однораундовых баффов силы/мощи — исключает ложное завышение баффов.
 */
export function unitThreatMultiplier(unit: BattleUnit): number {
  if (unit.isSummon) {
    const offense = Math.max(unit.damage, unit.power);
    if (isPhantomUnit(unit)) {
      return 0.24 + Math.min(0.42, offense / 65);
    }
    return 0.38 + Math.min(0.28, offense / 80);
  }
  const profile = getHeroTacticalProfile(unit.heroClassCode);
  let mult = 1.0;

  if (profile.roles.includes('healer')) {
    mult += 0.3;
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

  const offenseStat = intrinsicOffenseStat(unit);
  mult += Math.min(0.32, offenseStat / 145);
  mult += Math.min(0.24, (unit.lvl - 1) * 0.03);
  if ((unit.ultaCharges ?? 0) > 0) {
    mult += 0.06;
  }
  return mult;
}

function isHardControlled(unit: BattleUnit): boolean {
  return unit.effects.some(
    (e) => e.id === 'STUNNED' || e.id === 'PETRIFIED' || e.id === 'ENSLAVED'
  );
}

/**
 * Оценивает суммарную ценность статусных эффектов на юните с позиции его владельца.
 */
function scoreUnitEffects(input: {
  readonly unit: BattleUnit;
  readonly stage: number;
  readonly hpRatio: number;
  readonly threat: number;
  readonly teamHasHealer: boolean;
  readonly isCaster: boolean;
  readonly isHealer: boolean;
  readonly usesWeaponAttacks: boolean;
  readonly enemyPhysRatio: number;
}): number {
  const {
    unit,
    stage,
    hpRatio,
    threat,
    teamHasHealer,
    isCaster,
    isHealer,
    usesWeaponAttacks,
    enemyPhysRatio,
  } = input;
  let score = 0;

  for (const eff of unit.effects) {
    const durationFactor = Math.min(2.0, 0.65 + eff.rounds * 0.3);

    // Знакочувствительные эффекты (STRENGTH, ABSOLUTEPOWER, FOCUSED).
    if (eff.id === 'STRENGTH' || eff.id === 'ABSOLUTEPOWER' || eff.id === 'FOCUSED') {
      const sign = eff.power < 0 ? -1 : 1;
      // Бафф силы физическому керри / магии магу стоит дороже, чем впустую на 0-стат юните.
      const relevant =
        eff.id === 'STRENGTH'
          ? unit.damage >= 15
          : eff.id === 'ABSOLUTEPOWER'
            ? unit.power >= 15
            : true;
      const relevanceMult = relevant ? 1.0 : 0.25;
      const mag = Math.min(24, Math.max(6, Math.abs(eff.power) * 0.55));
      score += sign * mag * relevanceMult * durationFactor * (0.7 + threat * 0.3);
      continue;
    }

    if (eff.id === 'IMAGINARY_HEALTH') {
      // Мнимое ХП уже вычтено из realHealth — оцениваем один раз как временный буфер.
      const amount =
        typeof eff.applied === 'number' ? Math.max(0, eff.applied) : Math.max(0, eff.power);
      const urgency = hpRatio < 0.45 ? 0.85 : hpRatio < 0.75 ? 0.6 : 0.42;
      score += amount * urgency;
      continue;
    }

    // DEATHSENTENCE: оцениваем по фактической потере брони (0 по безбронной цели).
    if (eff.id === 'DEATHSENTENCE') {
      const armorLoss =
        typeof eff.applied === 'number' ? Math.max(0, -eff.applied) : Math.max(0, eff.power);
      if (armorLoss > 0) {
        const physMult = 0.35 + 0.9 * enemyPhysRatio;
        score -= Math.min(20, armorLoss * 1.15) * physMult * durationFactor;
      }
      continue;
    }

    // FEAR: лишь постепенный срез морали; на нежити и искусственных не работает.
    if (eff.id === 'FEAR') {
      if (
        unit.artificial === true ||
        isUndeadClass(unit.heroClassCode) ||
        isArtificialClass(unit.heroClassCode)
      ) {
        continue;
      }
      score += (EFFECT_BASE_WEIGHTS.FEAR ?? -14) * durationFactor * (0.65 + threat * 0.35);
      continue;
    }

    // STONEFLESH: учитываем ОДИН раз, масштабируя по доле физ-урона врага и переднему ряду.
    // На 100% ХП в 1-м раунде (например, Титан «Исцеляющая волна») ценность умеренная — не перебивает атаку!
    if (eff.id === 'STONEFLESH') {
      const armorGain = typeof eff.applied === 'number' ? eff.applied : Math.max(0, eff.power);
      const rowMult = unit.row === ROW_FRONT ? 1.0 : 0.45;
      const physMult = 0.25 + 0.95 * enemyPhysRatio;
      const earlyFullHpDiscount = stage === 1 && hpRatio > 0.9 ? 0.5 : 1.0;
      const armorVal = Math.min(24, armorGain * 0.65);
      score += armorVal * rowMult * physMult * earlyFullHpDiscount * durationFactor;
      continue;
    }

    // DEATHWARD бесполезен на полном ХП у жирного танка в 1-м раунде, но бесценен на пороге смерти!
    if (eff.id === 'DEATHWARD') {
      const dangerMult =
        hpRatio < 0.28 || unit.health <= 55
          ? 1.5
          : hpRatio < 0.5 || unit.health <= 100
            ? 1.05
            : hpRatio < 0.72
              ? 0.45
              : 0.14;
      score += (EFFECT_BASE_WEIGHTS.DEATHWARD ?? 46) * dangerMult * (0.65 + threat * 0.35);
      continue;
    }

    // REGENHP на полном ХП менее срочен (чтобы Паладин не прыгал в тыл на 100% ОЗ).
    if (eff.id === 'REGENHP') {
      const needMult = 0.3 + 0.7 * (1 - hpRatio);
      score += (EFFECT_BASE_WEIGHTS.REGENHP ?? 20) * needMult * durationFactor;
      continue;
    }

    // SANCTUM особенно ценен на хилере или раненой цели, а не на здоровом танке.
    if (eff.id === 'SANCTUM') {
      const urgencyMult =
        0.45 + 0.75 * (1 - hpRatio) + (isHealer ? 0.35 : 0) + (unit.row === ROW_BACK ? 0.15 : 0);
      score += (EFFECT_BASE_WEIGHTS.SANCTUM ?? 48) * urgencyMult * (0.65 + threat * 0.35);
      continue;
    }

    if (
      eff.id === 'FIREDWEAPON' ||
      eff.id === 'AIRWEAPON' ||
      eff.id === 'VAMPWEAPON' ||
      eff.id === 'POISONEDWEAPON' ||
      eff.id === 'BREAKWEAPON'
    ) {
      // Оружейные чары бесполезны на чистых магах/хилерах, которые не бьют оружием.
      if (!usesWeaponAttacks) {
        continue;
      }
      score += (EFFECT_BASE_WEIGHTS[eff.id] ?? 16) * durationFactor * (0.65 + threat * 0.35);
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
      eff.id === 'ASHILLNESS' ||
      eff.id === 'GALL'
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
  readonly enemyPhysRatio: number;
  readonly enemyOffenseSources: ReadonlySet<DamageSource>;
}): number {
  const {
    unit,
    state,
    isEnemyOfPerspective,
    teamHasHealer,
    teamHasFrontliner,
    enemyPhysRatio,
    enemyOffenseSources,
  } = input;
  const threat = unitThreatMultiplier(unit);
  const profile = getHeroTacticalProfile(unit.heroClassCode);
  const isCaster = unit.maxMana > 0 || profile.damageKind === 'magic';
  const isHealer = profile.roles.includes('healer');
  const usesWeaponAttacks =
    (profile.damageKind === 'physical' || profile.damageKind === 'hybrid') && unit.damage >= 14;

  const isPhantom = isPhantomUnit(unit);
  const baseAlive = isPhantom
    ? BASE_ALIVE_PHANTOM_VALUE
    : unit.isSummon
      ? BASE_ALIVE_SUMMON_VALUE
      : BASE_ALIVE_HERO_VALUE;
  const dodgeMult = 1 + Math.max(0, Math.min(45, unit.dodge)) / 180;
  const realHealth = Math.max(0, unit.health - imaginaryHealthAmount(unit));
  const hpRatio = Math.max(0, Math.min(1, realHealth / Math.max(1, unit.maxHp)));

  // Постоянная броня (за вычетом временных баффов вроде STONEFLESH) в Sylvenarr работает как плоское вычитание,
  // а не процентное снижение — оцениваем её реалистично с учётом доли физ-урона врага.
  const permArmor = Math.max(-20, Math.min(45, unit.armor - temporaryArmorDelta(unit)));
  const permArmorValue = permArmor * (0.65 + 1.35 * enemyPhysRatio) * (0.4 + 0.6 * hpRatio);

  // Вогнутая шкала sqrt(hpRatio) + дополнительная срочность ниже 35% ХП:
  // поощряет жёсткий фокус-файр на добивание врагов И срочное спасение просевшего хилера/керри!
  // Для 1–10 ХП фантомов шкала сжата, чтобы Белый маг не спамил бесполезных клонов вместо урона.
  const hpCurveWeight = isPhantom ? 18 : unit.isSummon ? 58 : 155;
  const criticalDanger = !unit.isSummon && hpRatio < 0.35 ? (1 - hpRatio / 0.35) * 44 * threat : 0;
  let score =
    baseAlive * threat +
    realHealth * 1.15 * dodgeMult +
    (isPhantom ? 0 : permArmorValue) +
    Math.sqrt(hpRatio) * hpCurveWeight * threat -
    criticalDanger;

  // Удача: отрицательная удача грозит крит-провалом с самоуроном (OrcKing S4 и т.п.).
  if (!unit.isSummon) {
    const permLuck = permanentLuck(unit);
    if (permLuck < 0) {
      score += Math.max(-45, permLuck * 0.85);
    } else if (permLuck > 0) {
      score += Math.min(60, permLuck) * 0.35;
    }
  }

  // Боевой дух (мораль): нежить и Золотой голем невосприимчивы; для живых отрицательная мораль
  // усиливает урон Инкуба и грозит провалами/паникой, высокая мораль разгоняет Пиромана и криты.
  if (!unit.isSummon && !isUndeadClass(unit.heroClassCode) && unit.heroClassCode !== 'GoldGolem') {
    if (unit.morale < 0) {
      score += Math.max(-42, unit.morale * 0.45);
    } else if (unit.morale > 0) {
      score += Math.min(28, unit.morale * (unit.heroClassCode === 'Pyro' ? 0.45 : 0.22));
    }
  }

  // Темп: учитываем ТОЛЬКО неходивших врагов, чтобы не стимулировать собственный `wait`.
  if (isEnemyOfPerspective && !state.doneIds.includes(unit.id) && !isHardControlled(unit)) {
    score += 20 * threat;
  }

  // Эффекты и защитные варды.
  score += scoreUnitEffects({
    unit,
    stage: state.stage,
    hpRatio,
    threat,
    teamHasHealer,
    isCaster,
    isHealer,
    usesWeaponAttacks,
    enemyPhysRatio,
  });
  score += scoreUnitWards(unit, enemyPhysRatio, enemyOffenseSources);

  // Ресурсы (мана и заряды): вогнутая шкала для кастеров/хилеров, чтобы бот ценил
  // восстановление маны на низком пуле (Oracle S4 и т.п.) и не стоял впустую в защите.
  if (unit.maxMana > 0) {
    const manaRatio = Math.max(0, Math.min(1, unit.mana / unit.maxMana));
    const cappedMana = Math.max(0, Math.min(unit.mana, unit.maxMana));
    if (isCaster || isHealer) {
      score += Math.sqrt(manaRatio) * 24 + cappedMana * 1.2;
    } else {
      score += Math.sqrt(manaRatio) * 12 + cappedMana * 0.6;
    }
  }
  if ((unit.critBank ?? 0) > 0) {
    score += Math.min(3, unit.critBank) * 8;
  }
  if ((unit.dodgeBank ?? 0) > 0) {
    score += Math.min(3, unit.dodgeBank) * 7;
  }
  if ((unit.ultaCharges ?? 0) > 0) {
    score += Math.min(2, unit.ultaCharges) * 8;
  }
  if ((unit.cumRage ?? 0) > 0) {
    score += Math.min(50, unit.cumRage ?? 0) * 0.45;
  }

  // Позиционирование: умеренный вес, чтобы Телекинез не вытеснял реальный урон,
  // а ближние фронтовики (например, Паладин) не оставались в заднем ряду на высоком ХП.
  if (!unit.isSummon && profile.preferredRow === ROW_BACK && teamHasFrontliner) {
    score += unit.row === ROW_BACK ? 6 : -6;
  }
  if (!unit.isSummon && profile.preferredRow === ROW_FRONT) {
    if (unit.row === ROW_FRONT) {
      score += 6;
    } else if (hpRatio > 0.45 && profile.damageKind !== 'magic') {
      score -= 12;
    }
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
  let ownAliveTotal = 0;
  let enemyAliveTotal = 0;
  let ownPhysCount = 0;
  let enemyPhysCount = 0;
  const ownOffenseSources = new Set<DamageSource>();
  const enemyOffenseSources = new Set<DamageSource>();

  for (const unit of state.units) {
    if (!unit.alive) {
      continue;
    }
    const team = effectiveUnitTeam(unit);
    const profile = getHeroTacticalProfile(unit.heroClassCode);
    const isPhys = profile.damageKind === 'physical' || profile.damageKind === 'hybrid';
    if (team === perspectiveTeam) {
      ownAliveTotal += 1;
      for (const src of profile.offenseSources) {
        ownOffenseSources.add(src);
      }
      if (isPhys) {
        ownPhysCount += 1;
      }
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
      enemyAliveTotal += 1;
      for (const src of profile.offenseSources) {
        enemyOffenseSources.add(src);
      }
      if (isPhys) {
        enemyPhysCount += 1;
      }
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

  const enemyPhysRatioForOwn = enemyAliveTotal > 0 ? enemyPhysCount / enemyAliveTotal : 0.5;
  const ownPhysRatioForEnemy = ownAliveTotal > 0 ? ownPhysCount / ownAliveTotal : 0.5;

  let total = (ownAliveHeroes - enemyAliveHeroes) * 80;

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
      enemyPhysRatio: isEnemy ? ownPhysRatioForEnemy : enemyPhysRatioForOwn,
      enemyOffenseSources: isEnemy ? ownOffenseSources : enemyOffenseSources,
    });
    total += isEnemy ? -unitScore : unitScore;
  }

  total += scoreTeamEconomy(state, perspectiveTeam) - scoreTeamEconomy(state, enemyTeam);

  return total;
}
