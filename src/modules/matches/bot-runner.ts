import { chooseCounterDraftPick } from '../../game/bot';
import { type BattleState, getBattleStore } from '../../game/combat';
import { resolveTurnPlayerId } from '../../game/draft/rules';
import { resolveMatchRules } from '../../game/matchRules';
import { chooseBotAction, type SimActionInput } from '../../game/sim';
import { prisma } from '../../shared/db';
import { withBattleLock } from './battle-lock';
import { type BotDifficulty, isBotDifficulty } from './bot-players';
import { MatchesService } from './service';

/** Пауза перед контрпиком бота на драфте (мс). */
export const BOT_DRAFT_DELAY_MS = 550;
/** Ускоренная пауза при серии пиков бота (например, когда игрок загрузил пресет). */
export const BOT_DRAFT_CHAIN_DELAY_MS = 320;
/** Пауза перед самым первым ходом бота в бою (поверх оверлея «Отряды собраны»). */
export const BOT_FIRST_TURN_DELAY_MS = 2200;
/** Обычная пауза между ходами бота в бою, чтобы игрок видел лог и SFX. */
export const BOT_ACTION_DELAY_MS = 850;
/** Короткая пауза для подшагов бота (pendingPrompt, перки, ярмарка). */
export const BOT_SUBSTEP_DELAY_MS = 380;

const MAX_CONSECUTIVE_BOT_STEPS = 60;

type ScheduledEntry = {
  readonly kind: 'draft' | 'battle';
  readonly timer: ReturnType<typeof setTimeout>;
};

const scheduled = new Map<string, ScheduledEntry>();
const streakCounter = new Map<string, number>();

/**
 * Проверяет, принадлежит ли текущий ход / промпт / перк / торг боту `botPlayerId`.
 */
export function isBotsTurnInBattle(state: BattleState, botPlayerId: string): boolean {
  if (state.outcome !== 'ongoing') {
    return false;
  }
  const phase = state.phase ?? 'combat';
  if (phase === 'perks') {
    return Boolean(
      state.perkOffers?.some((offer) => !offer.done && offer.playerId === botPlayerId)
    );
  }
  if (phase === 'fair') {
    if (!state.fair) {
      return false;
    }
    const botTeam: 0 | 1 = botPlayerId === state.hostPlayerId ? 0 : 1;
    return state.fair.turnTeam === botTeam && !state.fair.stopped[botTeam];
  }
  if (state.pendingPrompt) {
    const promptActor = state.units.find((u) => u.id === state.pendingPrompt?.unitId);
    return promptActor?.playerId === botPlayerId;
  }
  return state.turnPlayerId === botPlayerId;
}

/**
 * Безопасное резервное действие для бота (гарантирует отсутствие софтлока).
 */
function fallbackBotBattleAction(state: BattleState, botPlayerId: string): SimActionInput | null {
  const phase = state.phase ?? 'combat';
  if (phase === 'perks') {
    const offer = state.perkOffers?.find((item) => !item.done && item.playerId === botPlayerId);
    if (!offer) {
      return null;
    }
    return { playerId: offer.playerId, unitId: offer.unitId, action: 'perk_skip' };
  }
  if (phase === 'fair' && state.fair) {
    const botTeam: 0 | 1 = botPlayerId === state.hostPlayerId ? 0 : 1;
    if (state.fair.turnTeam !== botTeam || state.fair.stopped[botTeam]) {
      return null;
    }
    return {
      playerId: botPlayerId,
      unitId: state.fair.traderIds[botTeam],
      action: 'fair_stop',
    };
  }
  if (state.pendingPrompt && state.pendingPrompt.options.length > 0) {
    const prompt = state.pendingPrompt;
    const actor = state.units.find((u) => u.id === prompt.unitId);
    if (!actor || actor.playerId !== botPlayerId) {
      return null;
    }
    const cancelOpt = prompt.options.find((opt) => opt.id === 'cancel');
    const first = cancelOpt ?? prompt.options[0]!;
    return (prompt.source ?? 'ability') === 'item'
      ? {
          playerId: botPlayerId,
          unitId: actor.id,
          action: 'item',
          itemCode: prompt.itemCode ?? undefined,
          choice: first.id,
        }
      : {
          playerId: botPlayerId,
          unitId: actor.id,
          action: 'ability',
          slot: prompt.slot ?? undefined,
          choice: first.id,
        };
  }
  if (state.activeUnitId && state.turnPlayerId === botPlayerId) {
    return {
      playerId: botPlayerId,
      unitId: state.activeUnitId,
      action: 'defend',
    };
  }
  return null;
}

function nextBattleDelay(state: BattleState): number {
  const phase = state.phase ?? 'combat';
  if (phase === 'perks' || phase === 'fair' || state.pendingPrompt) {
    return BOT_SUBSTEP_DELAY_MS;
  }
  return BOT_ACTION_DELAY_MS;
}

/**
 * Отменяет запланированные ходы бота по матчу (при отмене, сдаче или финале боя).
 */
export function cancelBotMatch(matchId: string): void {
  const existing = scheduled.get(matchId);
  if (existing) {
    clearTimeout(existing.timer);
    scheduled.delete(matchId);
  }
  streakCounter.delete(matchId);
}

/**
 * Сбрасывает счётчик подряд идущих ходов бота (вызывается после хода человека).
 */
export function resetBotStreak(matchId: string): void {
  streakCounter.delete(matchId);
}

/**
 * Планирует следующий ход бота на этапе драфта (дедуплицировано по matchId).
 */
export function scheduleBotDraftStep(matchId: string, delayMs: number = BOT_DRAFT_DELAY_MS): void {
  if (scheduled.has(matchId)) {
    return;
  }
  const timer = setTimeout(() => {
    scheduled.delete(matchId);
    void runBotDraftStep(matchId).catch((error) => {
      console.error('[bot-runner] draft step failed', matchId, error);
    });
  }, delayMs);
  scheduled.set(matchId, { kind: 'draft', timer });
}

/**
 * Планирует следующий ход бота в бою (дедуплицировано по matchId).
 */
export function scheduleBotBattleStep(
  matchId: string,
  delayMs: number = BOT_ACTION_DELAY_MS
): void {
  if (scheduled.has(matchId)) {
    return;
  }
  const timer = setTimeout(() => {
    scheduled.delete(matchId);
    void runBotBattleStep(matchId).catch((error) => {
      console.error('[bot-runner] battle step failed', matchId, error);
    });
  }, delayMs);
  scheduled.set(matchId, { kind: 'battle', timer });
}

/**
 * Идемпотентная проверка: если матч с ботом в `drafting`/`fighting` и ход сейчас у бота
 * (например, после рестарта сервера или реконнекта), немедленно планирует шаг бота.
 */
export async function scheduleBotIfNeeded(matchId: string): Promise<void> {
  if (scheduled.has(matchId)) {
    return;
  }
  const row = await prisma.match.findUnique({
    where: { id: matchId },
    select: {
      id: true,
      status: true,
      hostId: true,
      guestId: true,
      botDifficulty: true,
      rules: true,
      picks: {
        orderBy: { pickOrder: 'asc' },
        select: {
          id: true,
          playerId: true,
          heroClassCode: true,
          row: true,
          pickOrder: true,
          source: true,
          heroClass: { select: { displayName: true, size: true } },
        },
      },
    },
  });
  if (!row || !row.guestId || !isBotDifficulty(row.botDifficulty)) {
    return;
  }
  if (row.status === 'drafting') {
    const rules = resolveMatchRules(row.rules);
    const picks = row.picks.map((pick) => ({
      id: pick.id,
      playerId: pick.playerId,
      heroClassCode: pick.heroClassCode,
      displayName: pick.heroClass.displayName,
      size: pick.heroClass.size,
      row: pick.row,
      pickOrder: pick.pickOrder,
      source: pick.source ?? ('draft' as const),
    }));
    const turnPlayerId = resolveTurnPlayerId(picks, row.hostId, row.guestId, {
      initialTeamSize: rules.initialTeamSize,
      maxRowSize: rules.maxRowSize,
      heroDupes: rules.heroDupes,
      bannedHeroCodes: rules.bannedHeroCodes,
    });
    if (turnPlayerId === row.guestId) {
      scheduleBotDraftStep(matchId, BOT_DRAFT_CHAIN_DELAY_MS);
    }
    return;
  }
  if (row.status === 'fighting') {
    const state = await getBattleStore().get(matchId);
    if (state && isBotsTurnInBattle(state, row.guestId)) {
      scheduleBotBattleStep(matchId, BOT_ACTION_DELAY_MS);
    }
  }
}

async function runBotDraftStep(matchId: string): Promise<void> {
  let needsNextDraftStep = false;

  await withBattleLock(matchId, async () => {
    const row = await prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        status: true,
        hostId: true,
        guestId: true,
        botDifficulty: true,
        rules: true,
        picks: {
          orderBy: { pickOrder: 'asc' },
          select: {
            id: true,
            playerId: true,
            heroClassCode: true,
            row: true,
            pickOrder: true,
            source: true,
            heroClass: { select: { displayName: true, size: true } },
          },
        },
      },
    });
    if (!row || row.status !== 'drafting' || !row.guestId || !isBotDifficulty(row.botDifficulty)) {
      return;
    }

    const rules = resolveMatchRules(row.rules);
    const limits = {
      initialTeamSize: rules.initialTeamSize,
      maxRowSize: rules.maxRowSize,
      heroDupes: rules.heroDupes,
      bannedHeroCodes: rules.bannedHeroCodes,
    };
    const picks = row.picks.map((pick) => ({
      id: pick.id,
      playerId: pick.playerId,
      heroClassCode: pick.heroClassCode,
      displayName: pick.heroClass.displayName,
      size: pick.heroClass.size,
      row: pick.row,
      pickOrder: pick.pickOrder,
      source: pick.source ?? ('draft' as const),
    }));

    const turnPlayerId = resolveTurnPlayerId(picks, row.hostId, row.guestId, limits);
    if (turnPlayerId !== row.guestId) {
      return;
    }

    const heroes = await prisma.heroClass.findMany({
      where: { isPlayable: true },
      select: { code: true, displayName: true, size: true, isPlayable: true },
    });

    const chosen = chooseCounterDraftPick({
      picks,
      botPlayerId: row.guestId,
      enemyPlayerId: row.hostId,
      heroes,
      difficulty: row.botDifficulty as BotDifficulty,
      limits,
      fairEnabled: rules.fairEnabled,
    });
    if (!chosen) {
      return;
    }

    const result = await MatchesService.draftPick({
      matchId: row.id,
      playerId: row.guestId,
      heroCode: chosen.hero.code,
      row: chosen.row,
    });
    if (!result.ok) {
      console.error('[bot-runner] bot draftPick rejected:', result.message);
      return;
    }

    if (result.match.status === 'drafting' && result.match.draft.turnPlayerId === row.guestId) {
      needsNextDraftStep = true;
    }
  });

  if (needsNextDraftStep) {
    scheduleBotDraftStep(matchId, BOT_DRAFT_CHAIN_DELAY_MS);
  }
}

async function runBotBattleStep(matchId: string): Promise<void> {
  let nextDelayMs: number | null = null;

  await withBattleLock(matchId, async () => {
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        status: true,
        hostId: true,
        guestId: true,
        botDifficulty: true,
      },
    });
    if (
      !match ||
      match.status !== 'fighting' ||
      !match.guestId ||
      !isBotDifficulty(match.botDifficulty)
    ) {
      cancelBotMatch(matchId);
      return;
    }

    const botPlayerId = match.guestId;
    const difficulty = match.botDifficulty;
    const state = await getBattleStore().get(matchId);
    if (!state || state.outcome !== 'ongoing') {
      cancelBotMatch(matchId);
      return;
    }
    if (!isBotsTurnInBattle(state, botPlayerId)) {
      return;
    }

    const currentStreak = (streakCounter.get(matchId) ?? 0) + 1;
    if (currentStreak > MAX_CONSECUTIVE_BOT_STEPS) {
      console.error('[bot-runner] exceeded max consecutive bot steps for match', matchId);
      cancelBotMatch(matchId);
      return;
    }
    streakCounter.set(matchId, currentStreak);

    let chosen = chooseBotAction(state, difficulty, { botPlayerId });
    if (!chosen) {
      chosen = fallbackBotBattleAction(state, botPlayerId);
    }
    if (!chosen) {
      return;
    }

    let applied = await MatchesService.applyBotBattleActionUnlocked({
      matchId,
      playerId: botPlayerId,
      unitId: chosen.unitId,
      action: chosen.action,
      targetId: chosen.targetId,
      slot: chosen.slot,
      choice: chosen.choice,
      itemCode: chosen.itemCode,
      perkId: chosen.perkId,
    });

    if (!applied.ok) {
      const fallback = fallbackBotBattleAction(state, botPlayerId);
      if (fallback) {
        applied = await MatchesService.applyBotBattleActionUnlocked({
          matchId,
          playerId: botPlayerId,
          unitId: fallback.unitId,
          action: fallback.action,
          targetId: fallback.targetId,
          slot: fallback.slot,
          choice: fallback.choice,
          itemCode: fallback.itemCode,
          perkId: fallback.perkId,
        });
      }
      if (!applied.ok) {
        console.error('[bot-runner] bot battle action rejected:', applied.message);
        return;
      }
    }

    const afterState = await getBattleStore().get(matchId);
    if (!afterState || afterState.outcome !== 'ongoing') {
      cancelBotMatch(matchId);
      return;
    }
    if (isBotsTurnInBattle(afterState, botPlayerId)) {
      nextDelayMs = nextBattleDelay(afterState);
    }
  });

  if (nextDelayMs !== null) {
    scheduleBotBattleStep(matchId, nextDelayMs);
  }
}
