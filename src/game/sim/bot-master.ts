import { getHeroTacticalProfile } from '../bot/hero-profiles';
import { attackTargets, isPilotClass, listPilotAbilities } from '../combat/abilities';
import { basicAttackKind } from '../combat/attack-style';
import { estimateDamageRange } from '../combat/damage';
import type { DamageSource } from '../combat/damageSources';
import { hasEffect } from '../combat/effects';
import { applyAction } from '../combat/engine';
import { isUndeadClass, isUnholyClass, isUnhumanClass, resistsEnslave } from '../combat/races';
import { ROW_FRONT } from '../combat/settings';
import { classSkill, listSkillTargets } from '../combat/skills';
import { withSeed } from '../combat/test/seededRandom';
import type { AbilityInfo, BattleState, BattleUnit } from '../combat/types';
import { buyPrice, economyOn, teamGold } from '../economy';
import { getItem, type ItemCatalogEntry } from '../items/catalog';
import { ITEM_PERK_BY_CATEGORY } from '../perks/catalog';
import { effectiveUnitTeam, evaluateBattleState, unitThreatMultiplier } from './bot-eval';
import type { BotChooseOptions, SimActionInput } from './types';

type CandidateAction = {
  readonly input: SimActionInput;
  readonly preScore: number;
  readonly groupKey: string;
};

const DEFAULT_MAX_THINK_MS = 140;
const MAX_SIM_CANDIDATES = 14;
const TOP_FOR_ROLLOUT = 5;
const ONE_PLY_SEEDS = 3;
const ROLLOUT_PLIES = 4;
const WAIT_STALL_PENALTY = 18;
const DEFEND_PASSIVE_PENALTY = 9;
const MOVE_PASSIVE_PENALTY = 14;

function hashStateSeed(state: BattleState, salt: number): number {
  let h = (state.stage * 2654435761) ^ (state.log.length * 1597334677) ^ (salt * 2246822519);
  for (const u of state.units) {
    h = Math.imul(h ^ (u.health | 0) ^ ((u.mana | 0) << 11), 16777619);
  }
  return h >>> 0;
}

function teamOfPlayer(state: BattleState, playerId: string): 0 | 1 {
  return playerId === state.hostPlayerId ? 0 : 1;
}

/**
 * Распознаёт лечебные слоты, у которых мета не задаёт `previewHealMax` (например, Angel слот 1).
 */
function estimateHealAmount(actor: BattleUnit, ability: AbilityInfo): number | null {
  if ((ability.previewHealMax ?? 0) > 0) {
    return ((ability.previewHealMin ?? 0) + (ability.previewHealMax ?? 0)) / 2;
  }
  if (actor.heroClassCode === 'Angel' && ability.slot === 1) {
    return Math.max(10, Math.floor(actor.power * 0.5) * 1.6);
  }
  if (actor.heroClassCode === 'Patriarch' && ability.slot === 2) {
    return Math.max(15, actor.power * 1.3);
  }
  if (actor.heroClassCode === 'Oracle' && ability.slot === 1) {
    return Math.max(12, actor.power * 0.9);
  }
  if (actor.heroClassCode === 'Mermaid' && ability.slot === 1) {
    return Math.max(12, actor.power * 0.85);
  }
  return null;
}

/**
 * Быстрая доменная пре-оценка способности на базе точной формулы `estimateDamageRange`
 * (учитывает плоскую броню, пробитие, резисты, варды, INTERDICT, REFLECTION, фокус-файр).
 */
function fastScoreAbility(
  actor: BattleUnit,
  ability: AbilityInfo,
  target: BattleUnit | null,
  state: BattleState
): number {
  const estHeal = estimateHealAmount(actor, ability);
  if (estHeal !== null && target && target.team === actor.team) {
    if (hasEffect(target, 'INTERDICT')) {
      return -40;
    }
    const isRowHeal = actor.heroClassCode === 'Abbess' && ability.slot === 2;
    const healTargets = isRowHeal
      ? state.units.filter(
          (u) =>
            u.alive && u.team === actor.team && u.row === target.row && !hasEffect(u, 'INTERDICT')
        )
      : [target];

    let totalHealScore = 0;
    for (const ally of healTargets) {
      const missingHp = Math.max(0, ally.maxHp - ally.health);
      if (missingHp === 0) {
        continue;
      }
      const effectiveHeal = Math.min(missingHp, estHeal);
      const hpRatio = ally.health / Math.max(1, ally.maxHp);
      const urgency = hpRatio < 0.35 ? 3.2 : hpRatio < 0.65 ? 2.0 : 1.1;
      totalHealScore += effectiveHeal * urgency * unitThreatMultiplier(ally);
    }
    return totalHealScore > 0 ? totalHealScore : -8;
  }

  const source = ability.previewSource as DamageSource | undefined;

  const scoreHit = (enemy: BattleUnit, hitCount = 1): number => {
    if (hasEffect(enemy, 'SANCTUM')) {
      return -30;
    }
    const est = estimateDamageRange(
      actor,
      enemy,
      {
        kind: ability.attackKind ?? 'melee',
        damageMult: ability.previewDamageMult ?? 1,
        armorIgnore: ability.previewArmorIgnore ?? 0,
        source,
        accuracyPenalty: ability.previewAccuracyPenalty ?? 0,
      },
      state
    );
    if (est.blocked) {
      return est.blockReason === 'иммунитет' ? -25 : -8;
    }
    const avgRaw = ((est.minDamage + est.maxDamage) / 2) * hitCount;
    const critFactor = 1 + (est.critChance / 100) * 0.75 - (est.critFailChance / 100) * 0.5;
    let expected = avgRaw * (est.hitChance / 100) * Math.max(0.25, critFactor);

    if (ability.attackKind === 'magic' && hasEffect(enemy, 'REFLECTION')) {
      expected *= -0.4;
    }

    const threat = unitThreatMultiplier(enemy);
    const notActedBonus = !state.doneIds.includes(enemy.id) ? 22 : 0;
    const killBonus =
      expected > 0 && enemy.health <= expected * 1.15 ? (115 + notActedBonus) * threat : 0;
    const hpRatio = enemy.health / Math.max(1, enemy.maxHp);
    const focusBonus = (1 - hpRatio) * 34 * threat + (hpRatio < 0.4 ? 22 * threat : 0);
    return expected * 1.15 * threat + killBonus + focusBonus;
  };

  if (ability.attackKind && !ability.needsTarget) {
    const enemies = state.units.filter(
      (u) => u.alive && u.team !== actor.team && !hasEffect(u, 'INVISIBLE')
    );
    return enemies.reduce((sum, enemy) => sum + scoreHit(enemy), 0) + 12;
  }

  if (ability.attackKind && target && target.team !== actor.team) {
    // Мульти-удар / AoE-способности с выбором якорной цели.
    if (actor.heroClassCode === 'Paladin' && ability.slot === 1) {
      return scoreHit(target, 2);
    }
    if (actor.heroClassCode === 'DemonLord' && ability.slot === 1) {
      const rowEnemies = state.units.filter(
        (u) =>
          u.alive && u.team !== actor.team && !hasEffect(u, 'INVISIBLE') && u.row === target.row
      );
      return rowEnemies.reduce((sum, enemy) => sum + scoreHit(enemy), 0) + 12;
    }
    if (actor.heroClassCode === 'DemonLord' && ability.slot === 2) {
      const colBehind = state.units.find(
        (u) =>
          u.alive &&
          u.team !== actor.team &&
          u.id !== target.id &&
          !hasEffect(u, 'INVISIBLE') &&
          u.column === target.column
      );
      return scoreHit(target, 2) + (colBehind ? scoreHit(colBehind, 1) : 0) + 22;
    }
    if (actor.heroClassCode === 'Patriarch' && ability.slot === 1) {
      const colEnemies = state.units.filter(
        (u) =>
          u.alive &&
          u.team !== actor.team &&
          !hasEffect(u, 'INVISIBLE') &&
          u.column === target.column
      );
      return colEnemies.reduce((sum, enemy) => sum + scoreHit(enemy), 0) + 6;
    }
    if (actor.heroClassCode === 'Marauder' && ability.slot === 2) {
      const rowEnemies = state.units.filter(
        (u) =>
          u.alive &&
          u.team !== actor.team &&
          !hasEffect(u, 'INVISIBLE') &&
          !hasEffect(u, 'SANCTUM') &&
          u.row === target.row
      );
      return rowEnemies.reduce((sum, enemy) => sum + scoreHit(enemy), 0) + 10;
    }
    if (actor.heroClassCode === 'Demiurge' && ability.slot === 1) {
      const others = state.units.filter(
        (u) => u.alive && u.team !== actor.team && u.id !== target.id && !hasEffect(u, 'INVISIBLE')
      );
      const bounceBonus =
        others.length > 0
          ? (others.reduce((sum, e) => sum + scoreHit(e, 0.38), 0) / others.length) *
            Math.min(2, others.length)
          : 0;
      return scoreHit(target) + bounceBonus + 6;
    }
    if (actor.heroClassCode === 'Titan' && ability.slot === 2) {
      const square = state.units.filter(
        (u) =>
          u.alive &&
          u.team !== actor.team &&
          !hasEffect(u, 'INVISIBLE') &&
          !hasEffect(u, 'SANCTUM') &&
          (u.column === target.column || u.column === target.column + 1)
      );
      return square.reduce((sum, enemy) => sum + scoreHit(enemy), 0) + 10;
    }
    return scoreHit(target) + (ability.slot > 1 ? 6 : 0);
  }

  // Классово-специфичные утилиты, контроль и баффы без `attackKind`.
  if (actor.heroClassCode === 'Pyro' && ability.slot === 5) {
    // Самосожжение — только если 1-ply/роллаут реально докажет победу, в быстром роллауте избегаем.
    return -200;
  }
  if (actor.heroClassCode === 'Paladin' && ability.slot === 5) {
    // Не отступать в тыл на высоком ХП, когда стоим во фронте.
    const hpRatio = actor.health / Math.max(1, actor.maxHp);
    if (actor.row === ROW_FRONT && hpRatio > 0.65) {
      return -20;
    }
  }
  if (
    target &&
    target.team === actor.team &&
    actor.heroClassCode === 'Oracle' &&
    ability.slot === 3
  ) {
    const tProfile = getHeroTacticalProfile(target.heroClassCode);
    const usesWeapon =
      (tProfile.damageKind === 'physical' || tProfile.damageKind === 'hybrid') &&
      target.damage >= 14;
    if (!usesWeapon) {
      return -35;
    }
  }
  if (
    actor.heroClassCode === 'Incub' &&
    ability.slot === 1 &&
    target &&
    target.team !== actor.team
  ) {
    const rowEnemies = state.units.filter(
      (u) => u.alive && u.team !== actor.team && !hasEffect(u, 'INVISIBLE') && u.row === target.row
    );
    const share = actor.power / Math.max(1, rowEnemies.length);
    let total = 0;
    for (const enemy of rowEnemies) {
      const mFactor =
        isUndeadClass(enemy.heroClassCode) || enemy.heroClassCode === 'GoldGolem'
          ? 1
          : Math.max(0.1, 1 - enemy.morale / 100);
      total += share * mFactor * 1.2 * unitThreatMultiplier(enemy);
    }
    return total + 14;
  }
  if (
    actor.heroClassCode === 'Mermaid' &&
    ability.slot === 3 &&
    target &&
    target.team !== actor.team
  ) {
    const targetSize = state.catalog[target.heroClassCode]?.size ?? 1;
    if (resistsEnslave(target.heroClassCode) || (targetSize >= 2 && actor.lvl < 10)) {
      return -60;
    }
    return 95 * unitThreatMultiplier(target);
  }
  if (
    actor.heroClassCode === 'Witch' &&
    ability.slot === 5 &&
    target &&
    target.team !== actor.team
  ) {
    const polyResist = target.resists.POLYMORPH;
    if (polyResist?.immune || (polyResist?.wardCharges ?? 0) > 0) {
      return -40;
    }
    const targetSize = state.catalog[target.heroClassCode]?.size ?? 1;
    return 82 * unitThreatMultiplier(target) + (targetSize >= 2 ? 32 : 0);
  }
  if (actor.heroClassCode === 'Demiurge' && ability.slot === 2 && target) {
    const imResist = target.resists.IMITATION;
    if (imResist?.immune || (imResist?.wardCharges ?? 0) > 0) {
      return -40;
    }
    const offense = target.damage * 1.2 + target.power * 1.1;
    if (offense < 18 || target.isSummon) {
      return -15;
    }
    return Math.min(90, offense * 1.15);
  }
  if (
    actor.heroClassCode === 'Oracle' &&
    ability.slot === 2 &&
    target &&
    target.team === actor.team
  ) {
    const offense = Math.max(target.damage, target.power);
    return (45 + offense * 1.15) * unitThreatMultiplier(target);
  }

  // Утилитарные способности (бафф, контроль, призыв, диспел) — умеренный пре-скор,
  // чтобы они гарантированно попадали в 1-ply симуляцию (1 слот на группу), но не вытесняли
  // реальные добивания в быстром роллауте.
  if (!ability.needsTarget) {
    return state.stage <= 2 ? 48 : 40;
  }
  if (target && target.team !== actor.team) {
    const threat = unitThreatMultiplier(target);
    const notActed = !state.doneIds.includes(target.id) ? 14 : 0;
    return 44 * threat + notActed;
  }
  if (target && target.team === actor.team) {
    const threat = unitThreatMultiplier(target);
    const hpRatio = target.health / Math.max(1, target.maxHp);
    return (hpRatio < 0.5 ? 52 : hpRatio < 0.75 ? 42 : 30) * threat;
  }
  return 28;
}

/**
 * Собирает все легальные боевые кандидаты для активного юнита.
 */
function collectCombatCandidates(
  state: BattleState,
  actor: BattleUnit
): {
  readonly candidates: CandidateAction[];
  readonly hasProactiveAction: boolean;
} {
  const candidates: CandidateAction[] = [];
  const pilot = isPilotClass(actor.heroClassCode);
  const abilities = pilot ? listPilotAbilities(state, actor) : [];

  // 1. Способности пилота.
  for (const ability of abilities) {
    if (ability.disabledReason !== null) {
      continue;
    }
    const groupKey = `ability:${ability.slot}`;
    if (!ability.needsTarget) {
      candidates.push({
        input: {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'ability',
          slot: ability.slot,
        },
        preScore: fastScoreAbility(actor, ability, null, state),
        groupKey,
      });
      continue;
    }
    for (const targetId of ability.legalTargetIds) {
      const target = state.units.find((u) => u.id === targetId) ?? null;
      candidates.push({
        input: {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'ability',
          slot: ability.slot,
          targetId,
        },
        preScore: fastScoreAbility(actor, ability, target, state),
        groupKey,
      });
    }
  }

  // 2. Базовая атака / скилл (для саммонов и не-пилотных классов).
  if (!pilot) {
    const basicTargets = attackTargets(state, actor, basicAttackKind(actor.heroClassCode));
    for (const target of basicTargets) {
      const threat = unitThreatMultiplier(target);
      const est = estimateDamageRange(actor, target, { kind: 'melee' }, state);
      const raw = ((est.minDamage + est.maxDamage) / 2) * (est.hitChance / 100);
      const kill = raw > 0 && target.health <= raw * 1.15 ? 95 * threat : 0;
      candidates.push({
        input: {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'attack',
          targetId: target.id,
        },
        preScore: raw * threat + kill,
        groupKey: 'attack',
      });
    }
    const skill = classSkill(actor.heroClassCode);
    if (skill.kind !== 'none') {
      for (const target of listSkillTargets(state, actor)) {
        candidates.push({
          input: {
            playerId: actor.playerId,
            unitId: actor.id,
            action: 'skill',
            targetId: target.id,
          },
          preScore: 45 * unitThreatMultiplier(target),
          groupKey: 'skill',
        });
      }
    }
  }

  // 3. Предметы (при включённой экономике).
  if (economyOn(state)) {
    const inv = state.teams?.[actor.team]?.inventory ?? [];
    const perks = new Set(actor.perks ?? []);
    const seen = new Set<number>();
    for (const code of inv) {
      if (seen.has(code)) {
        continue;
      }
      seen.add(code);
      const item = getItem(code);
      if (!item || item.sellOnly || item.target === 'sellOnly') {
        continue;
      }
      const reqPerk = ITEM_PERK_BY_CATEGORY.get(item.category)?.id;
      if (reqPerk && !perks.has(reqPerk)) {
        continue;
      }
      const groupKey = `item:${code}`;
      if (item.target === 'self') {
        candidates.push({
          input: { playerId: actor.playerId, unitId: actor.id, action: 'item', itemCode: code },
          preScore: 44 + item.tier * 8,
          groupKey,
        });
        continue;
      }
      const targets = state.units.filter((u) => {
        if (!u.alive || (u.id !== actor.id && hasEffect(u, 'INVISIBLE'))) {
          return false;
        }
        if (item.target === 'ally') {
          return u.team === actor.team;
        }
        if (item.target === 'allySummon') {
          return u.team === actor.team && u.isSummon;
        }
        if (item.target === 'enemy') {
          return u.team !== actor.team;
        }
        if (item.target === 'enemySummon') {
          return u.team !== actor.team && u.isSummon;
        }
        return false;
      });
      for (const target of targets) {
        const threat = unitThreatMultiplier(target);
        const lowHp = 1 - target.health / Math.max(1, target.maxHp);
        candidates.push({
          input: {
            playerId: actor.playerId,
            unitId: actor.id,
            action: 'item',
            itemCode: code,
            targetId: target.id,
          },
          preScore: (42 + item.tier * 9) * threat + lowHp * 20,
          groupKey,
        });
      }
    }
  }

  const hasProactiveAction = candidates.length > 0;

  // 4. Смена ряда.
  if (!hasEffect(actor, 'CHAINED')) {
    const targetRow = actor.row === ROW_FRONT ? 1 : 0;
    const rowCount = state.units.filter(
      (u) => u.alive && u.team === actor.team && u.row === targetRow
    ).length;
    if (rowCount < state.rules.maxRowSize) {
      const profile = getHeroTacticalProfile(actor.heroClassCode);
      const movingToPreferred = targetRow === profile.preferredRow;
      candidates.push({
        input: { playerId: actor.playerId, unitId: actor.id, action: 'move' },
        preScore: !hasProactiveAction && movingToPreferred ? 26 : 8,
        groupKey: 'move',
      });
    }
  }

  // 5. Защита и ожидание.
  candidates.push({
    input: { playerId: actor.playerId, unitId: actor.id, action: 'defend' },
    preScore: hasProactiveAction ? 14 : 24,
    groupKey: 'defend',
  });
  if (!state.delayedPhase && !state.delayedIds.includes(actor.id)) {
    candidates.push({
      input: { playerId: actor.playerId, unitId: actor.id, action: 'wait' },
      preScore: 10,
      groupKey: 'wait',
    });
  }

  return { candidates, hasProactiveAction };
}

/**
 * Вычисляет штраф за пассивное действие (`wait` / `defend` / `move`) с учётом контекста юнита.
 * Если у юнита нет доступных способностей (например, Аббатиса без маны), `defend` (+50% резистов)
 * не штрафуется, а бессмысленное метание `move` штрафуется — бот встаёт в защиту, а не бегает туда-сюда.
 */
function passiveActionPenalty(
  actor: BattleUnit,
  action: SimActionInput['action'],
  hasProactiveAction: boolean
): number {
  if (action === 'wait') {
    return WAIT_STALL_PENALTY;
  }
  if (action === 'defend') {
    return hasProactiveAction ? DEFEND_PASSIVE_PENALTY : 0;
  }
  if (action === 'move') {
    const profile = getHeroTacticalProfile(actor.heroClassCode);
    const targetRow = actor.row === ROW_FRONT ? 1 : 0;
    const strandedFrontliner =
      !hasProactiveAction && profile.preferredRow === ROW_FRONT && targetRow === ROW_FRONT;
    if (strandedFrontliner) {
      return 0;
    }
    return hasProactiveAction ? MOVE_PASSIVE_PENALTY : MOVE_PASSIVE_PENALTY + 6;
  }
  return 0;
}

/**
 * Отбирает до `MAX_SIM_CANDIDATES` разнообразных перспективных ходов (гарантирует
 * как минимум по 1 лучшему варианту на каждый слот способности + defend/wait).
 */
function pruneCandidates(candidates: ReadonlyArray<CandidateAction>): CandidateAction[] {
  if (candidates.length <= MAX_SIM_CANDIDATES) {
    return [...candidates];
  }
  const sorted = [...candidates].sort((a, b) => b.preScore - a.preScore);
  const picked: CandidateAction[] = [];
  const usedIndices = new Set<number>();
  const seenGroups = new Set<string>();

  // Сначала гарантируем лучший ход из каждой уникальной группы (слота способности / defend / wait).
  for (let i = 0; i < sorted.length && picked.length < MAX_SIM_CANDIDATES; i += 1) {
    const cand = sorted[i]!;
    if (!seenGroups.has(cand.groupKey)) {
      seenGroups.add(cand.groupKey);
      picked.push(cand);
      usedIndices.add(i);
    }
  }
  // Добиваем оставшиеся слоты лучшими по preScore.
  for (let i = 0; i < sorted.length && picked.length < MAX_SIM_CANDIDATES; i += 1) {
    if (!usedIndices.has(i)) {
      picked.push(sorted[i]!);
    }
  }
  return picked;
}

/**
 * Симулирует один ход (включая немедленное разрешение возникшего `pendingPrompt` бота)
 * на изолированном клоне `BattleState` с фиксированным сидом.
 */
function simulateActionWithSeed(
  state: BattleState,
  action: SimActionInput,
  perspectiveTeam: 0 | 1,
  seed: number
): { ok: true; nextState: BattleState; score: number } | { ok: false } {
  const cloned = structuredClone(state);
  const actorBefore = cloned.units.find((u) => u.id === action.unitId);
  const actorCodeBefore = actorBefore?.heroClassCode ?? '';
  return withSeed(seed, () => {
    const res = applyAction(cloned, action);
    if (!res.ok) {
      return { ok: false as const };
    }
    // Если действие открыло интерактивный промпт для этого же игрока — разворачиваем и берём лучший вариант!
    if (cloned.outcome === 'ongoing' && cloned.pendingPrompt) {
      const prompt = cloned.pendingPrompt;
      const promptActor = cloned.units.find((u) => u.id === prompt.unitId);
      if (promptActor && promptActor.playerId === action.playerId) {
        const nonCancel = prompt.options.filter((opt) => opt.id !== 'cancel');
        const options = nonCancel.length > 0 ? nonCancel : prompt.options;
        let bestSubState: BattleState | null = null;
        let bestSubScore = Number.NEGATIVE_INFINITY;
        for (let idx = 0; idx < options.length; idx += 1) {
          const opt = options[idx]!;
          const subClone = structuredClone(cloned);
          const subAction: SimActionInput =
            (prompt.source ?? 'ability') === 'item'
              ? {
                  playerId: promptActor.playerId,
                  unitId: promptActor.id,
                  action: 'item',
                  itemCode: prompt.itemCode ?? undefined,
                  choice: opt.id,
                }
              : {
                  playerId: promptActor.playerId,
                  unitId: promptActor.id,
                  action: 'ability',
                  slot: prompt.slot ?? undefined,
                  choice: opt.id,
                };
          const subRes = applyAction(subClone, subAction);
          if (!subRes.ok) {
            continue;
          }
          const subScore = evaluateBattleState(subClone, perspectiveTeam);
          if (subScore > bestSubScore) {
            bestSubScore = subScore;
            bestSubState = subClone;
          }
        }
        if (bestSubState) {
          return { ok: true as const, nextState: bestSubState, score: bestSubScore };
        }
        // Если ни одна не-cancel опция промпта не прошла валидацию — не открывать тупиковый промпт.
        return { ok: false as const };
      }
    }

    // Если способность дала немедленный доп. ход или сохранение хода (Миг могущества Оракула,
    // Зов лун Оборотня, добивание Антипаладина, Наставник Инкуба и т.п.) — делаем 1 жадный шаг
    // бонусного юнита прямо в 1-ply, чтобы доп. ход не проигрывал по eval1 из-за траты маны.
    const isBonusTurnTrigger =
      cloned.outcome === 'ongoing' &&
      (cloned.phase ?? 'combat') === 'combat' &&
      !cloned.pendingPrompt &&
      cloned.turnPlayerId === action.playerId &&
      cloned.activeUnitId !== null &&
      (cloned.activeUnitId === action.unitId ||
        (action.action === 'ability' &&
          ((actorCodeBefore === 'Oracle' && action.slot === 2) ||
            (actorCodeBefore === 'Incub' && action.slot === 4))));
    if (isBonusTurnTrigger) {
      const bonusActor = cloned.units.find((u) => u.id === cloned.activeUnitId);
      if (bonusActor?.alive) {
        const { candidates, hasProactiveAction } = collectCombatCandidates(cloned, bonusActor);
        const sorted = candidates
          .filter(
            (c) =>
              c.input.action !== 'wait' &&
              c.input.action !== 'move' &&
              !(hasProactiveAction && c.input.action === 'defend')
          )
          .sort((a, b) => b.preScore - a.preScore);
        for (let i = 0; i < Math.min(3, sorted.length); i += 1) {
          if (applyAction(cloned, sorted[i]!.input).ok) {
            if (cloned.pendingPrompt && cloned.pendingPrompt.options.length > 0) {
              const p = cloned.pendingPrompt;
              const opt = p.options.find((o) => o.id !== 'cancel') ?? p.options[0]!;
              applyAction(
                cloned,
                (p.source ?? 'ability') === 'item'
                  ? {
                      playerId: bonusActor.playerId,
                      unitId: bonusActor.id,
                      action: 'item',
                      itemCode: p.itemCode ?? undefined,
                      choice: opt.id,
                    }
                  : {
                      playerId: bonusActor.playerId,
                      unitId: bonusActor.id,
                      action: 'ability',
                      slot: p.slot ?? undefined,
                      choice: opt.id,
                    }
              );
            }
            break;
          }
        }
      }
    }

    return {
      ok: true as const,
      nextState: cloned,
      score: evaluateBattleState(cloned, perspectiveTeam),
    };
  });
}

/**
 * Симметричный роллаут (на `ROLLOUT_PLIES` полуходов для обеих сторон):
 * использует точную формулу `estimateDamageRange` + фокус-файр на слабых/хилеров,
 * чтобы Мастер заранее видел угрозу смерти своего хилера и ценил реальный эффект баффов/контроля.
 */
function simulateSymmetricRollout(
  stateAfterBot: BattleState,
  botTeam: 0 | 1,
  seed: number
): number {
  if (stateAfterBot.outcome !== 'ongoing') {
    return evaluateBattleState(stateAfterBot, botTeam);
  }
  const sim = structuredClone(stateAfterBot);
  return withSeed(seed, () => {
    for (let ply = 0; ply < ROLLOUT_PLIES; ply += 1) {
      if (sim.outcome !== 'ongoing' || (sim.phase ?? 'combat') !== 'combat') {
        break;
      }
      if (sim.pendingPrompt) {
        const prompt = sim.pendingPrompt;
        const pActor = sim.units.find((u) => u.id === prompt.unitId);
        if (!pActor) {
          break;
        }
        const nonCancel = prompt.options.filter((o) => o.id !== 'cancel');
        const cancelOpt = prompt.options.find((o) => o.id === 'cancel');
        let resolved = false;
        for (const opt of [...nonCancel, ...(cancelOpt ? [cancelOpt] : [])]) {
          const act: SimActionInput =
            (prompt.source ?? 'ability') === 'item'
              ? {
                  playerId: pActor.playerId,
                  unitId: pActor.id,
                  action: 'item',
                  itemCode: prompt.itemCode ?? undefined,
                  choice: opt.id,
                }
              : {
                  playerId: pActor.playerId,
                  unitId: pActor.id,
                  action: 'ability',
                  slot: prompt.slot ?? undefined,
                  choice: opt.id,
                };
          if (applyAction(sim, act).ok) {
            resolved = true;
            break;
          }
        }
        if (!resolved) {
          break;
        }
        continue;
      }
      const actor = sim.units.find((u) => u.id === sim.activeUnitId);
      if (!actor || !actor.alive) {
        break;
      }
      const { candidates, hasProactiveAction } = collectCombatCandidates(sim, actor);
      const filtered = candidates
        .filter((c) => {
          if (c.input.action === 'wait' || c.input.action === 'move') {
            return false;
          }
          if (hasProactiveAction && c.input.action === 'defend') {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.preScore - a.preScore);

      const pool =
        filtered.length > 0 ? filtered : candidates.sort((a, b) => b.preScore - a.preScore);
      let applied = false;
      for (let i = 0; i < Math.min(4, pool.length); i += 1) {
        if (applyAction(sim, pool[i]!.input).ok) {
          applied = true;
          break;
        }
      }
      if (!applied) {
        break;
      }
    }
    return evaluateBattleState(sim, botTeam);
  });
}

/**
 * Выбор ответа на активный `pendingPrompt` для `master` через реальную симуляцию вариантов.
 */
export function chooseMasterPromptAction(
  state: BattleState,
  botPlayerId?: string
): SimActionInput | null {
  const prompt = state.pendingPrompt;
  if (!prompt || prompt.options.length === 0) {
    return null;
  }
  const actor = state.units.find((u) => u.id === prompt.unitId);
  if (!actor) {
    return null;
  }
  if (botPlayerId && actor.playerId !== botPlayerId) {
    return null;
  }

  const perspectiveTeam = teamOfPlayer(state, actor.playerId);
  const nonCancel = prompt.options.filter((opt) => opt.id !== 'cancel');
  const pool = nonCancel.length > 0 ? nonCancel : prompt.options;

  let bestInput: SimActionInput | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  const baseSeed = hashStateSeed(state, 777);

  for (let i = 0; i < pool.length; i += 1) {
    const opt = pool[i]!;
    const input: SimActionInput =
      (prompt.source ?? 'ability') === 'item'
        ? {
            playerId: actor.playerId,
            unitId: actor.id,
            action: 'item',
            itemCode: prompt.itemCode ?? undefined,
            choice: opt.id,
          }
        : {
            playerId: actor.playerId,
            unitId: actor.id,
            action: 'ability',
            slot: prompt.slot ?? undefined,
            choice: opt.id,
          };

    let sum = 0;
    let valid = 0;
    for (let s = 0; s < 2; s += 1) {
      const sim = simulateActionWithSeed(state, input, perspectiveTeam, baseSeed + i * 31 + s * 17);
      if (sim.ok) {
        sum += sim.score;
        valid += 1;
      }
    }
    if (valid > 0) {
      const avg = sum / valid;
      if (avg > bestScore) {
        bestScore = avg;
        bestInput = input;
      }
    }
  }

  if (bestInput) {
    return bestInput;
  }

  // Если ни один рабочий вариант не прошёл applyAction (например, Детектив без зарядов яда) — берём cancel.
  const cancelOpt = prompt.options.find((opt) => opt.id === 'cancel');
  const fallback = cancelOpt ?? prompt.options[0]!;
  return (prompt.source ?? 'ability') === 'item'
    ? {
        playerId: actor.playerId,
        unitId: actor.id,
        action: 'item',
        itemCode: prompt.itemCode ?? undefined,
        choice: fallback.id,
      }
    : {
        playerId: actor.playerId,
        unitId: actor.id,
        action: 'ability',
        slot: prompt.slot ?? undefined,
        choice: fallback.id,
      };
}

/**
 * Умный выбор перка в фазе `perks` под конкретный класс юнита и состав врагов.
 */
export function chooseMasterPerkAction(
  state: BattleState,
  botPlayerId?: string
): SimActionInput | null {
  const offer = state.perkOffers?.find(
    (item) => !item.done && (!botPlayerId || item.playerId === botPlayerId)
  );
  if (!offer) {
    return null;
  }
  const available = offer.options.filter((opt) => !opt.learned);
  if (available.length === 0) {
    return {
      playerId: offer.playerId,
      unitId: offer.unitId,
      action: 'perk_skip',
    };
  }

  const unit = state.units.find((u) => u.id === offer.unitId);
  const botTeam = teamOfPlayer(state, offer.playerId);
  const profile = unit ? getHeroTacticalProfile(unit.heroClassCode) : null;
  const enemies = state.units.filter((u) => u.alive && effectiveUnitTeam(u) !== botTeam);
  const allies = state.units.filter((u) => u.alive && effectiveUnitTeam(u) === botTeam);
  const teamPerks = new Set(allies.flatMap((u) => u.perks ?? []));

  const enemiesHaveUnholy = enemies.some((u) => isUnholyClass(u.heroClassCode));
  const enemiesHaveUnhuman = enemies.some((u) => isUnhumanClass(u.heroClassCode));
  const enemiesHaveMages = enemies.some(
    (u) => getHeroTacticalProfile(u.heroClassCode).damageKind === 'magic'
  );
  const enemiesHaveArmor = enemies.some((u) => u.armor >= 20);
  const alliesHaveHealer = allies.some((u) =>
    getHeroTacticalProfile(u.heroClassCode).roles.includes('healer')
  );
  const isPhysical = profile?.damageKind === 'physical' || profile?.damageKind === 'hybrid';
  const isSummoner = profile?.roles.includes('summoner') ?? false;
  const isFront = profile?.traits.includes('frontliner') ?? false;

  const scorePerk = (perkId: string, kind: 'item' | 'other'): number => {
    if (kind === 'item') {
      const alreadyCovered = teamPerks.has(perkId);
      const priority: Record<string, number> = {
        MISC: 48,
        ARTIFACTS: 46,
        RELICS: 44,
        SCROLLS: 42,
        ORBS: 40,
        STAFFS: 40,
        MILITARY: 38,
        TECHNO: 36,
        TALISMANS: 34,
      };
      const base = priority[perkId] ?? 30;
      return alreadyCovered ? base - 22 : base;
    }

    switch (perkId) {
      case 'LOWHP_EXTRATURN':
        return 82;
      case 'LUCKYBASTARD':
        return 76;
      case 'MANDATEOFHEAVEN':
        return (isFront ? 72 : 54) + (alliesHaveHealer ? 14 : 0);
      case 'ARMORPENETRATOR':
        return isPhysical ? (enemiesHaveArmor ? 78 : 60) : 18;
      case 'SHINEOFTHISUNGLASSES':
        return enemiesHaveMages ? 76 : 42;
      case 'CORPSE_BONUS':
        return profile?.primaryRole === 'healer' ? 28 : 66;
      case 'SUMMON_LEVEL_UP':
        return isSummoner ? 80 : 10;
      case 'MORESUMMONS':
        return isSummoner ? 74 : 10;
      case 'LONGWEAPON':
        return isFront && isPhysical ? 68 : 16;
      case 'SIGMALIKE':
        return 56;
      case 'DARK_CREATURES_SLAYER':
        return isPhysical && enemiesHaveUnholy ? 68 : 12;
      case 'NONHUMAN_SLAYER':
        return isPhysical && enemiesHaveUnhuman ? 64 : 12;
      case 'DOUBLE_USING_INVENTORY':
        return 58;
      case 'GRAND_MERCHANT':
        return (unit?.merchant ?? 0) > 0 || allies.every((a) => (a.merchant ?? 0) === 0) ? 55 : 22;
      case 'BONUS_MOVEMENT':
        return 46;
      case 'LUDOMANIA':
        return 24;
      default:
        return 40;
    }
  };

  const sorted = [...available].sort((a, b) => scorePerk(b.id, b.kind) - scorePerk(a.id, a.kind));
  return {
    playerId: offer.playerId,
    unitId: offer.unitId,
    action: 'perk_pick',
    perkId: sorted[0]!.id,
  };
}

/**
 * Умное поведение на Ярмарке: сначала продаёт `sellOnly`-лут, затем покупает
 * наиболее эффективные предметы с учётом перков и потребностей команды.
 */
export function chooseMasterFairAction(
  state: BattleState,
  botPlayerId?: string
): SimActionInput | null {
  const fair = state.fair;
  if (!fair) {
    return null;
  }
  const team = fair.turnTeam;
  const playerId = team === 0 ? state.hostPlayerId : state.guestPlayerId;
  if (botPlayerId && playerId !== botPlayerId) {
    return null;
  }
  const traderId = fair.traderIds[team];
  const trader = state.units.find((u) => u.id === traderId);
  const merchant = trader?.merchant ?? 0;

  // 1. Сначала продаём весь `sellOnly` хлам за золото!
  const inv = state.teams?.[team]?.inventory ?? [];
  const sellOnlyCodes = inv.filter((code) => getItem(code)?.sellOnly);
  if (sellOnlyCodes.length > 0) {
    return {
      playerId,
      unitId: traderId,
      action: 'fair_sell_all',
    };
  }

  const gold = teamGold(state, team);
  const allies = state.units.filter((u) => u.alive && effectiveUnitTeam(u) === team);
  const teamPerks = new Set(allies.flatMap((u) => u.perks ?? []));
  const avgHpRatio =
    allies.reduce((sum, u) => sum + u.health / Math.max(1, u.maxHp), 0) /
    Math.max(1, allies.length);
  const ownedCounts = new Map<number, number>();
  for (const code of inv) {
    ownedCounts.set(code, (ownedCounts.get(code) ?? 0) + 1);
  }

  const affordable = fair.shop
    .map((code) => getItem(code))
    .filter((item): item is ItemCatalogEntry => {
      if (!item || item.sellOnly || item.target === 'sellOnly') {
        return false;
      }
      const price = buyPrice(item.cost, merchant);
      if (price > gold) {
        return false;
      }
      const requiredPerk = ITEM_PERK_BY_CATEGORY.get(item.category)?.id;
      return !requiredPerk || teamPerks.has(requiredPerk);
    });

  if (affordable.length === 0) {
    return { playerId, unitId: traderId, action: 'fair_stop' };
  }

  const scoreItem = (item: ItemCatalogEntry): number => {
    const price = Math.max(1, buyPrice(item.cost, merchant));
    const owned = ownedCounts.get(item.code) ?? 0;
    let score = item.tier * 28 + item.cost * 0.08;
    score -= owned * 24;
    if (avgHpRatio < 0.72 && (item.target === 'ally' || item.target === 'self')) {
      score += 22;
    }
    if (item.category === 8) {
      score += 26;
    }
    if (item.category === 5 || item.category === 6) {
      score += 14;
    }
    score += Math.min(18, (item.tier * 40) / price);
    return score;
  };

  affordable.sort((a, b) => scoreItem(b) - scoreItem(a));
  return {
    playerId,
    unitId: traderId,
    action: 'fair_buy',
    itemCode: affordable[0]!.code,
  };
}

/**
 * Основная точка входа боевого ИИ уровня `master`:
 * 1-ply мульти-сид симуляция + симметричный 5-ply роллаут на топ-кандидатах в бюджете времени.
 */
export function chooseMasterBotAction(
  state: BattleState,
  options?: BotChooseOptions
): SimActionInput | null {
  if (state.outcome !== 'ongoing') {
    return null;
  }
  const botPlayerId = options?.botPlayerId;
  const phase = state.phase ?? 'combat';

  if (phase === 'perks') {
    return chooseMasterPerkAction(state, botPlayerId);
  }
  if (phase === 'fair') {
    return chooseMasterFairAction(state, botPlayerId);
  }
  if (state.pendingPrompt) {
    return chooseMasterPromptAction(state, botPlayerId);
  }

  const actor = state.units.find((u) => u.id === state.activeUnitId);
  if (!actor || !actor.alive) {
    return null;
  }
  if (botPlayerId && actor.playerId !== botPlayerId) {
    return null;
  }

  const { candidates: allCandidates, hasProactiveAction } = collectCombatCandidates(state, actor);
  if (allCandidates.length === 0) {
    return null;
  }
  if (allCandidates.length === 1) {
    return allCandidates[0]!.input;
  }

  const botTeam = teamOfPlayer(state, actor.playerId);
  const pruned = pruneCandidates(allCandidates);
  const deadline = performance.now() + (options?.maxThinkMs ?? DEFAULT_MAX_THINK_MS);
  const baseSeed = hashStateSeed(state, 101);

  type SimResult = {
    readonly input: SimActionInput;
    readonly eval1: number;
    readonly sampleState: BattleState;
  };

  const results: SimResult[] = [];

  // Шаг 1: 1-ply мульти-сид симуляция для каждого отобранного кандидата.
  for (let i = 0; i < pruned.length; i += 1) {
    if (i >= 4 && performance.now() > deadline) {
      break;
    }
    const cand = pruned[i]!;
    let scoreSum = 0;
    let validRuns = 0;
    let representativeState: BattleState | null = null;

    for (let s = 0; s < ONE_PLY_SEEDS; s += 1) {
      const sim = simulateActionWithSeed(state, cand.input, botTeam, baseSeed + i * 53 + s * 19);
      if (!sim.ok) {
        continue;
      }
      scoreSum += sim.score;
      validRuns += 1;
      if (s === 0 || !representativeState) {
        representativeState = sim.nextState;
      }
      if (
        cand.input.action === 'wait' ||
        cand.input.action === 'defend' ||
        cand.input.action === 'move'
      ) {
        break;
      }
    }

    if (validRuns > 0 && representativeState) {
      const actionPenalty = passiveActionPenalty(actor, cand.input.action, hasProactiveAction);
      results.push({
        input: cand.input,
        eval1: scoreSum / validRuns - actionPenalty,
        sampleState: representativeState,
      });
    }
  }

  if (results.length === 0) {
    return pruned[0]!.input;
  }

  results.sort((a, b) => b.eval1 - a.eval1);

  // Если лучший ход мгновенно выигрывает бой — берём сразу!
  if (results[0]!.eval1 >= 50_000) {
    return results[0]!.input;
  }

  // Шаг 2: Симметричный 5-ply роллаут на топ-M кандидатах (в 2 сидах для устойчивости к RNG).
  const topCount = Math.min(TOP_FOR_ROLLOUT, results.length);
  let bestInput = results[0]!.input;
  let bestCombined = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < topCount; i += 1) {
    const item = results[i]!;
    let combined = item.eval1;
    if (performance.now() < deadline) {
      const r1 = simulateSymmetricRollout(item.sampleState, botTeam, baseSeed + 9001 + i * 41);
      const r2 = simulateSymmetricRollout(item.sampleState, botTeam, baseSeed + 19007 + i * 73);
      const rolloutAvg = (r1 + r2) / 2;
      const actionPenalty = passiveActionPenalty(actor, item.input.action, hasProactiveAction);
      combined = item.eval1 * 0.42 + (rolloutAvg - actionPenalty) * 0.58;
    }
    if (combined > bestCombined) {
      bestCombined = combined;
      bestInput = item.input;
    }
  }

  return bestInput;
}
