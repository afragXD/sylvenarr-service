import { hasEffect } from '../combat/effects';
import { toBattleSummary } from '../combat/engine';
import { ROW_FRONT } from '../combat/settings';
import type { AbilityInfo, BattleState, BattleUnit } from '../combat/types';
import { buyPrice, economyOn, teamGold } from '../economy';
import { getItem, type ItemCatalogEntry } from '../items/catalog';
import { ITEM_PERK_BY_CATEGORY } from '../perks/catalog';
import { chooseMasterBotAction } from './bot-master';
import type { BotChooseOptions, BotPolicyName, SimActionInput } from './types';

type ScoredAction = {
  readonly input: SimActionInput;
  readonly score: number;
};

function pickRandom<T>(items: ReadonlyArray<T>): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

/**
 * Выбор действия в фазе перков (`phase === 'perks'`).
 */
function choosePerkAction(
  state: BattleState,
  policy: BotPolicyName,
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
  if (policy === 'random') {
    const chosen = pickRandom(available);
    return {
      playerId: offer.playerId,
      unitId: offer.unitId,
      action: 'perk_pick',
      perkId: chosen.id,
    };
  }
  // Tactical: приоритет боевым/универсальным перкам (kind === 'other'), затем перкам предметов.
  const sorted = [...available].sort((a, b) => {
    const scoreA = a.kind === 'other' ? 2 : 1;
    const scoreB = b.kind === 'other' ? 2 : 1;
    return scoreB - scoreA;
  });
  return {
    playerId: offer.playerId,
    unitId: offer.unitId,
    action: 'perk_pick',
    perkId: sorted[0]!.id,
  };
}

/**
 * Выбор действия в фазе ярмарки (`phase === 'fair'`).
 */
function chooseFairAction(
  state: BattleState,
  policy: BotPolicyName,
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
  const gold = teamGold(state, team);

  const teamPerks = new Set(
    state.units
      .filter((u) => u.alive && (u.enslavedOriginTeam ?? u.team) === team)
      .flatMap((u) => u.perks ?? [])
  );

  const affordable = fair.shop
    .map((code) => getItem(code))
    .filter((item): item is ItemCatalogEntry => {
      if (!item || item.sellOnly) {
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

  if (policy === 'random') {
    if (Math.random() < 0.35) {
      return { playerId, unitId: traderId, action: 'fair_stop' };
    }
    const item = pickRandom(affordable);
    return { playerId, unitId: traderId, action: 'fair_buy', itemCode: item.code };
  }

  // Tactical: покупаем самый высокоуровневый доступный предмет.
  affordable.sort((a, b) => b.tier - a.tier || b.cost - a.cost);
  return {
    playerId,
    unitId: traderId,
    action: 'fair_buy',
    itemCode: affordable[0]!.code,
  };
}

/**
 * Ответ на активный `pendingPrompt` (способность или предмет).
 */
function choosePromptAction(
  state: BattleState,
  policy: BotPolicyName,
  botPlayerId?: string
): SimActionInput | null {
  const prompt = state.pendingPrompt;
  if (!prompt) {
    return null;
  }
  const actor = state.units.find((u) => u.id === prompt.unitId);
  if (!actor || prompt.options.length === 0) {
    return null;
  }
  if (botPlayerId && actor.playerId !== botPlayerId) {
    return null;
  }
  const nonCancel = prompt.options.filter((opt) => opt.id !== 'cancel');
  const pool = policy === 'tactical' && nonCancel.length > 0 ? nonCancel : prompt.options;
  const chosen = policy === 'random' ? pickRandom(pool) : pool[0]!;

  if ((prompt.source ?? 'ability') === 'item') {
    return {
      playerId: actor.playerId,
      unitId: actor.id,
      action: 'item',
      itemCode: prompt.itemCode,
      choice: chosen.id,
    };
  }
  return {
    playerId: actor.playerId,
    unitId: actor.id,
    action: 'ability',
    slot: prompt.slot,
    choice: chosen.id,
  };
}

/**
 * Оценивает ожидаемый урон способности по цели для эвристики `tactical`.
 */
function estimateAbilityScore(
  actor: BattleUnit,
  ability: AbilityInfo,
  target: BattleUnit | null,
  state: BattleState
): number {
  const isHeal = (ability.previewHealMax ?? 0) > 0;
  if (isHeal && target && target.team === actor.team) {
    const missingHp = Math.max(0, target.maxHp - target.health);
    if (missingHp === 0) {
      return 2;
    }
    const avgHeal = ((ability.previewHealMin ?? 0) + (ability.previewHealMax ?? 0)) / 2;
    const effectiveHeal = Math.min(missingHp, avgHeal);
    const urgency = target.health / Math.max(1, target.maxHp) < 0.5 ? 2.2 : 1.3;
    return effectiveHeal * urgency;
  }

  if (ability.attackKind && !ability.needsTarget) {
    const enemies = state.units.filter(
      (u) => u.alive && u.team !== actor.team && !hasEffect(u, 'INVISIBLE')
    );
    const baseStat =
      ability.attackKind === 'magic' ? Math.max(1, actor.power) : Math.max(1, actor.damage);
    const mult = ability.previewDamageMult ?? 1;
    const armorIgnore = ability.previewArmorIgnore ?? 0;
    let total = 0;
    for (const enemy of enemies) {
      const effArmor = Math.max(0, enemy.armor * (1 - armorIgnore));
      const raw = Math.max(1, baseStat * mult * (1 - effArmor / 100));
      const killBonus = enemy.health <= raw * 1.15 ? 60 : 0;
      total += raw + killBonus;
    }
    return total > 0 ? total : 10;
  }

  if (ability.attackKind && target && target.team !== actor.team) {
    const baseStat =
      ability.attackKind === 'magic' ? Math.max(1, actor.power) : Math.max(1, actor.damage);
    const mult = ability.previewDamageMult ?? 1;
    const armorIgnore = ability.previewArmorIgnore ?? 0;
    const effArmor = Math.max(0, target.armor * (1 - armorIgnore));
    const raw = Math.max(1, baseStat * mult * (1 - effArmor / 100));
    const killBonus = target.health <= raw * 1.15 ? 75 : 0;
    const lowHpBonus = (1 - target.health / Math.max(1, target.maxHp)) * 20;
    const slotBonus = ability.slot > 1 ? 8 : 0;
    return raw + killBonus + lowHpBonus + slotBonus;
  }

  // Бафф, призыв, контроль или массовая способность без явного превью урона.
  if (!ability.needsTarget) {
    return state.stage <= 2 ? 42 : 34;
  }
  if (target && target.team !== actor.team) {
    return 36 + (1 - target.health / Math.max(1, target.maxHp)) * 12;
  }
  if (target && target.team === actor.team) {
    return target.health / Math.max(1, target.maxHp) < 0.7 ? 38 : 26;
  }
  return 20;
}

/**
 * Собирает легальные действия предметов из инвентаря команды (при `economyOn`).
 */
function collectItemActions(state: BattleState, actor: BattleUnit): ScoredAction[] {
  if (!economyOn(state)) {
    return [];
  }
  const inv = state.teams?.[actor.team]?.inventory ?? [];
  if (inv.length === 0) {
    return [];
  }
  const perks = new Set(actor.perks ?? []);
  const seen = new Set<number>();
  const actions: ScoredAction[] = [];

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
    if (item.target === 'self') {
      actions.push({
        input: { playerId: actor.playerId, unitId: actor.id, action: 'item', itemCode: code },
        score: 28 + item.tier * 5,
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
      actions.push({
        input: {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'item',
          itemCode: code,
          targetId: target.id,
        },
        score: 30 + item.tier * 6,
      });
    }
  }
  return actions;
}

/**
 * Выбирает легальное действие для текущего состояния боя по заданной политике.
 */
export function chooseBotAction(
  state: BattleState,
  policy: BotPolicyName = 'tactical',
  options?: BotChooseOptions
): SimActionInput | null {
  if (state.outcome !== 'ongoing') {
    return null;
  }
  if (policy === 'master') {
    return chooseMasterBotAction(state, options);
  }
  const botPlayerId = options?.botPlayerId;
  const phase = state.phase ?? 'combat';
  if (phase === 'perks') {
    return choosePerkAction(state, policy, botPlayerId);
  }
  if (phase === 'fair') {
    return chooseFairAction(state, policy, botPlayerId);
  }
  if (state.pendingPrompt) {
    return choosePromptAction(state, policy, botPlayerId);
  }

  const actor = state.units.find((u) => u.id === state.activeUnitId);
  if (!actor || !actor.alive) {
    return null;
  }
  if (botPlayerId && actor.playerId !== botPlayerId) {
    return null;
  }

  const summary = toBattleSummary(state);
  const candidates: ScoredAction[] = [];

  // 1. Пилотные способности (слоты 1–5).
  for (const ability of summary.abilities) {
    if (ability.disabledReason !== null) {
      continue;
    }
    if (!ability.needsTarget) {
      candidates.push({
        input: {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'ability',
          slot: ability.slot,
        },
        score: estimateAbilityScore(actor, ability, null, state),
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
        score: estimateAbilityScore(actor, ability, target, state),
      });
    }
  }

  // 2. Обычная атака / скилл (для не-пилотных юнитов и саммонов).
  if (summary.abilities.length === 0) {
    for (const targetId of summary.legalTargetIds) {
      const target = state.units.find((u) => u.id === targetId) ?? null;
      const est = target ? Math.max(1, actor.damage * (1 - Math.max(0, target.armor) / 100)) : 20;
      const killBonus = target && target.health <= est * 1.15 ? 70 : 0;
      candidates.push({
        input: { playerId: actor.playerId, unitId: actor.id, action: 'attack', targetId },
        score: est + killBonus,
      });
    }
    for (const targetId of summary.legalSkillTargetIds) {
      candidates.push({
        input: { playerId: actor.playerId, unitId: actor.id, action: 'skill', targetId },
        score: 35,
      });
    }
  }

  // 3. Предметы (при включённой экономике).
  candidates.push(...collectItemActions(state, actor));

  // 4. Смена ряда (если нет CHAINED и есть место).
  if (!hasEffect(actor, 'CHAINED')) {
    const targetRow = actor.row === ROW_FRONT ? 1 : 0;
    const rowCount = state.units.filter(
      (u) => u.alive && u.team === actor.team && u.row === targetRow
    ).length;
    if (rowCount < state.rules.maxRowSize) {
      const noAttacks = candidates.length === 0;
      candidates.push({
        input: { playerId: actor.playerId, unitId: actor.id, action: 'move' },
        score: noAttacks && targetRow === ROW_FRONT ? 25 : 4,
      });
    }
  }

  // 5. Защита и ожидание всегда доступны.
  candidates.push({
    input: { playerId: actor.playerId, unitId: actor.id, action: 'defend' },
    score: 8,
  });
  if (!state.delayedPhase && !state.delayedIds.includes(actor.id)) {
    candidates.push({
      input: { playerId: actor.playerId, unitId: actor.id, action: 'wait' },
      score: 5,
    });
  }

  if (policy === 'random') {
    return pickRandom(candidates).input;
  }

  // Tactical: берём лучшее действие с небольшим шумом (±3) для разнообразия при равенстве.
  let best = candidates[0]!;
  let bestVal = best.score + (Math.random() * 6 - 3);
  for (let i = 1; i < candidates.length; i += 1) {
    const cand = candidates[i]!;
    const val = cand.score + (Math.random() * 6 - 3);
    if (val > bestVal) {
      best = cand;
      bestVal = val;
    }
  }
  return best.input;
}
