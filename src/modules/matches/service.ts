import {
  applyAction,
  type BattleState,
  createBattleState,
  forceDraw,
  forceSurrender,
  getBattleStore,
  getSpectatorCount,
  type HeroClassStats,
  publishBattle,
  publishDraftUpdated,
  toBattleSummary,
  toSpectatorBattleSummary,
} from '../../game/combat';
import {
  isDraftComplete,
  pickRandomValid,
  resolveTurnPlayerId,
  validateMovePick,
  validatePick,
} from '../../game/draft/rules';
import type { DraftPick } from '../../game/draft/types';
import { type MatchRules, parseMatchRules } from '../../game/matchRules';
import { prisma } from '../../shared/db';
import type { Prisma } from '../../shared/generated/prisma/client';
import { createInviteCode } from '../../utils/create-invite-code';
import { PresetsService } from '../presets/service';
import { isMasterBotMatchRulesRated } from '../rating/pts';
import { withBattleLock } from './battle-lock';
import { type BotDifficulty, ensureBotPlayer } from './bot-players';
import {
  BOT_DRAFT_CHAIN_DELAY_MS,
  BOT_FIRST_TURN_DELAY_MS,
  cancelBotMatch,
  resetBotStreak,
  scheduleBotBattleStep,
  scheduleBotDraftStep,
  scheduleBotIfNeeded,
} from './bot-runner';
import {
  finalizeBattleOutcome,
  getPlayerMatchHistoryDetail,
  listPlayerMatchHistory,
  registerMatchFinishedListener,
} from './matches-finalize';
import {
  draftLimitsOf,
  type MatchRow,
  mapMatchDto,
  mapMatchWithBattleDto,
  mapTournamentContext,
  matchInclude,
  rulesOf,
  toDraftPicks,
  tournamentGameInclude,
} from './matches-mapper';
import type { MatchesModel } from './model';

export { registerMatchFinishedListener };

type BattleActionInput = {
  readonly matchId: string;
  readonly playerId: string;
  readonly unitId: string;
  readonly action:
    | 'attack'
    | 'defend'
    | 'wait'
    | 'skill'
    | 'ability'
    | 'move'
    | 'item'
    | 'perk_pick'
    | 'perk_skip'
    | 'fair_buy'
    | 'fair_sell'
    | 'fair_sell_all'
    | 'fair_stop';
  readonly targetId?: string;
  readonly slot?: 1 | 2 | 3 | 4 | 5;
  readonly choice?: string;
  readonly itemCode?: number;
  readonly perkId?: string;
};

export abstract class MatchesService {
  private static toDraftPicks = toDraftPicks;

  static mapMatch = mapMatchDto;

  static mapMatchWithBattle = mapMatchWithBattleDto;

  /**
   * Создаёт лобби в статусе waiting с снимком правил.
   */
  static async createMatch(
    hostId: string,
    rulesInput?: Partial<MatchRules> | null
  ): Promise<{ ok: true; match: MatchesModel.match } | { ok: false; message: string }> {
    const parsed = parseMatchRules(rulesInput ?? {});
    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }
    const inviteCode = createInviteCode();
    const row = await prisma.match.create({
      data: {
        hostId,
        inviteCode,
        status: 'waiting',
        rules: parsed.rules as Prisma.InputJsonValue,
      },
      include: matchInclude,
    });
    return { ok: true, match: MatchesService.mapMatch(row, null, hostId) };
  }

  /**
   * Создаёт матч против ИИ-бота сразу в статусе drafting.
   * Ничья по соглашению отключена; рейтинг (ПТС) допускается только на сложности `master`
   * при соблюдении честных правил (`rated: true`, отряд >= 3, без банов героев).
   */
  static async createBotMatch(
    hostId: string,
    input: {
      readonly difficulty: BotDifficulty;
      readonly rules?: Partial<MatchRules> | null;
    }
  ): Promise<{ ok: true; match: MatchesModel.match } | { ok: false; message: string }> {
    const parsed = parseMatchRules(input.rules ?? {});
    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }
    const allowRated = input.difficulty === 'master' && isMasterBotMatchRulesRated(parsed.rules);
    const rules: MatchRules = {
      ...parsed.rules,
      rated: allowRated,
      allowDrawOffer: false,
    };
    const botId = await ensureBotPlayer(input.difficulty);
    const inviteCode = createInviteCode();
    const row = await prisma.match.create({
      data: {
        hostId,
        guestId: botId,
        inviteCode,
        status: 'drafting',
        botDifficulty: input.difficulty,
        rules: rules as Prisma.InputJsonValue,
      },
      include: matchInclude,
    });
    return { ok: true, match: MatchesService.mapMatch(row, null, hostId) };
  }

  /**
   * Создаёт матч сразу с обоими игроками в статусе drafting (для турнирных серий).
   */
  static async createPairedMatch(input: {
    readonly hostId: string;
    readonly guestId: string;
    readonly rules: Partial<MatchRules>;
  }): Promise<{ ok: true; matchId: string } | { ok: false; message: string }> {
    const parsed = parseMatchRules(input.rules);
    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }
    const inviteCode = createInviteCode();
    const row = await prisma.match.create({
      data: {
        hostId: input.hostId,
        guestId: input.guestId,
        inviteCode,
        status: 'drafting',
        rules: parsed.rules as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return { ok: true, matchId: row.id };
  }

  /**
   * Присоединяет гостя к лобби по коду → drafting.
   */
  static async joinMatch(input: {
    readonly inviteCode: string;
    readonly guestId: string;
  }): Promise<{ ok: true; match: MatchesModel.match } | { ok: false; message: string }> {
    const normalizedCode = input.inviteCode.trim().toUpperCase();
    const existing = await prisma.match.findUnique({
      where: { inviteCode: normalizedCode },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч с таким кодом не найден' };
    }
    if (existing.status === 'cancelled') {
      return { ok: false, message: 'Матч отменён' };
    }
    if (existing.hostId === input.guestId) {
      return { ok: false, message: 'Нельзя присоединиться к своему матчу' };
    }
    if (existing.guestId && existing.guestId !== input.guestId) {
      return { ok: false, message: 'Матч уже заполнен' };
    }
    if (existing.guestId === input.guestId) {
      return {
        ok: true,
        match: MatchesService.mapMatch(existing, null, input.guestId),
      };
    }
    if (existing.status !== 'waiting') {
      return { ok: false, message: 'К этому матчу уже нельзя присоединиться' };
    }
    const row = await prisma.match.update({
      where: { id: existing.id },
      data: {
        guestId: input.guestId,
        status: 'drafting',
      },
      include: matchInclude,
    });
    publishDraftUpdated(existing.id);
    return { ok: true, match: MatchesService.mapMatch(row, null, input.guestId) };
  }

  /**
   * Возвращает матч по id (viewerId — для редакции чужого пресета).
   */
  static async findById(
    id: string,
    viewerId: string | null = null
  ): Promise<MatchesModel.match | null> {
    const row = await prisma.match.findUnique({
      where: { id },
      include: matchInclude,
    });
    if (!row) {
      return null;
    }
    if (row.botDifficulty && (row.status === 'drafting' || row.status === 'fighting')) {
      void scheduleBotIfNeeded(row.id);
    }
    return MatchesService.mapMatchWithBattle(row, viewerId);
  }

  /**
   * Возвращает матч в режиме зрителя (доступно и гостям).
   */
  static async findForSpectator(
    id: string
  ): Promise<
    { ok: true; match: MatchesModel.match } | { ok: false; status: 403 | 404; message: string }
  > {
    const row = await prisma.match.findUnique({
      where: { id },
      include: matchInclude,
    });
    if (!row) {
      return { ok: false, status: 404, message: 'Матч не найден' };
    }
    const rules = rulesOf(row);
    if (!rules.spectatorsAllowed) {
      return { ok: false, status: 403, message: 'Зрители отключены правилами этого боя' };
    }
    if (row.status === 'waiting' || row.status === 'cancelled') {
      return { ok: false, status: 403, message: 'Бой ещё не начался или был отменён' };
    }
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, null) };
  }

  /**
   * Список активных публичных боёв, за которыми можно наблюдать в реальном времени.
   */
  static async listLiveMatches(input?: {
    readonly onlyTournament?: boolean;
    readonly limit?: number;
  }): Promise<MatchesModel.liveMatchItem[]> {
    const limit = Math.min(Math.max(1, input?.limit ?? 24), 50);
    const rows = await prisma.match.findMany({
      where: {
        status: { in: ['drafting', 'fighting'] },
        guestId: { not: null },
        botDifficulty: null,
        ...(input?.onlyTournament ? { tournamentGame: { isNot: null } } : {}),
      },
      orderBy: [{ fightingStartedAt: 'desc' }, { createdAt: 'desc' }],
      take: limit * 2,
      include: {
        host: { select: { id: true, displayName: true, avatarUrl: true } },
        guest: { select: { id: true, displayName: true, avatarUrl: true } },
        tournamentGame: tournamentGameInclude,
      },
    });

    const visible = rows.filter((row) => rulesOf(row).spectatorsAllowed);
    const store = getBattleStore();
    const items = await Promise.all(
      visible.map(async (row) => {
        let stage: number | null = null;
        if (row.status === 'fighting') {
          const state = await store.get(row.id);
          stage = state?.stage ?? null;
        }
        const fightingStartedAt = row.fightingStartedAt?.toISOString() ?? null;
        const createdAt = row.createdAt.toISOString();
        const sortTime = Date.parse(fightingStartedAt ?? createdAt);
        return {
          sortTime,
          item: {
            id: row.id,
            status: row.status as 'drafting' | 'fighting',
            host: row.host,
            guest: row.guest,
            stage,
            spectatorCount: getSpectatorCount(row.id),
            rules: rulesOf(row),
            fightingStartedAt,
            createdAt,
            tournamentContext: mapTournamentContext(row.tournamentGame),
          },
        };
      })
    );

    items.sort((a, b) => {
      const tourneyDiff =
        Number(Boolean(b.item.tournamentContext)) - Number(Boolean(a.item.tournamentContext));
      if (tourneyDiff !== 0) {
        return tourneyDiff;
      }
      if (b.item.spectatorCount !== a.item.spectatorCount) {
        return b.item.spectatorCount - a.item.spectatorCount;
      }
      return b.sortTime - a.sortTime;
    });

    return items.slice(0, limit).map((entry) => entry.item);
  }

  /**
   * Проверяет, что игрок — участник матча.
   */
  private static isParticipant(row: MatchRow, playerId: string): boolean {
    return row.hostId === playerId || row.guestId === playerId;
  }

  /**
   * Пик героя в draft.
   */
  static async draftPick(input: {
    readonly matchId: string;
    readonly playerId: string;
    readonly heroCode: string;
    readonly row: number;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'drafting' || !existing.guestId) {
      return { ok: false, message: 'Сейчас нельзя выбирать героев', status: 400 };
    }

    const picks = MatchesService.toDraftPicks(existing.picks);
    if (picks.some((pick) => pick.playerId === input.playerId && pick.source === 'preset')) {
      return { ok: false, message: 'Отряд уже зафиксирован пресетом', status: 400 };
    }
    const limits = draftLimitsOf(existing);
    const turnPlayerId = resolveTurnPlayerId(picks, existing.hostId, existing.guestId, limits);
    if (turnPlayerId !== input.playerId) {
      return { ok: false, message: 'Сейчас не ваш ход', status: 400 };
    }

    const hero = await prisma.heroClass.findUnique({
      where: { code: input.heroCode },
      select: { code: true, displayName: true, size: true, isPlayable: true },
    });
    if (!hero) {
      return { ok: false, message: 'Класс героя не найден', status: 400 };
    }

    const validation = validatePick({
      picks,
      playerId: input.playerId,
      hero,
      row: input.row,
      limits,
    });
    if (!validation.ok) {
      return { ok: false, message: validation.message, status: 400 };
    }

    const nextOrder = existing.picks.length + 1;
    await prisma.matchPick.create({
      data: {
        matchId: existing.id,
        playerId: input.playerId,
        heroClassCode: hero.code,
        row: input.row,
        pickOrder: nextOrder,
        source: 'draft',
      },
    });

    const afterPicks: DraftPick[] = [
      ...picks,
      {
        id: 'pending',
        playerId: input.playerId,
        heroClassCode: hero.code,
        displayName: hero.displayName,
        size: hero.size,
        row: input.row,
        pickOrder: nextOrder,
        source: 'draft',
      },
    ];
    const drafted = isDraftComplete(afterPicks, existing.hostId, existing.guestId, limits);
    if (drafted && existing.guestId) {
      await MatchesService.startBattle({
        matchId: existing.id,
        hostId: existing.hostId,
        guestId: existing.guestId,
        rules: rulesOf(existing),
        isBotMatch: Boolean(existing.botDifficulty),
      });
    } else {
      publishDraftUpdated(existing.id);
      if (existing.botDifficulty && input.playerId !== existing.guestId) {
        const nextTurn = resolveTurnPlayerId(afterPicks, existing.hostId, existing.guestId, limits);
        if (nextTurn === existing.guestId) {
          scheduleBotDraftStep(existing.id);
        }
      }
    }

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return {
      ok: true,
      match: await MatchesService.mapMatchWithBattle(row, input.playerId),
    };
  }

  /**
   * Применить пресет отряда целиком (свой или глобальный).
   */
  static async draftPreset(input: {
    readonly matchId: string;
    readonly playerId: string;
    readonly presetId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'drafting' || !existing.guestId) {
      return { ok: false, message: 'Сейчас нельзя выбирать героев', status: 400 };
    }

    const picks = MatchesService.toDraftPicks(existing.picks);
    if (picks.some((pick) => pick.playerId === input.playerId)) {
      return {
        ok: false,
        message: 'Пресет можно взять только с пустым отрядом',
        status: 400,
      };
    }

    const rules = rulesOf(existing);
    if (!rules.presetsAllowed) {
      return {
        ok: false,
        message: 'Использование пресетов запрещено правилами матча',
        status: 400,
      };
    }
    if (rules.initialTeamSize < 3) {
      return {
        ok: false,
        message: 'Пресеты доступны при размере отряда от 3',
        status: 400,
      };
    }

    const preset = await PresetsService.getUsableByPlayer(input.presetId, input.playerId);
    if (!preset) {
      return { ok: false, message: 'Пресет не найден', status: 404 };
    }
    if (preset.teamSize !== rules.initialTeamSize) {
      return {
        ok: false,
        message: `Пресет на ${preset.teamSize}, в матче нужно ${rules.initialTeamSize}`,
        status: 400,
      };
    }

    const limits = draftLimitsOf(existing);
    let working = [...picks];
    const toCreate: Array<{
      heroClassCode: string;
      row: number;
      pickOrder: number;
    }> = [];
    let nextOrder = existing.picks.length + 1;

    for (const slot of [...preset.slots].sort((a, b) => a.slotOrder - b.slotOrder)) {
      const hero = {
        code: slot.heroClassCode,
        displayName: slot.heroClass.displayName,
        size: slot.heroClass.size,
        isPlayable: true,
      };
      const validation = validatePick({
        picks: working,
        playerId: input.playerId,
        hero,
        row: slot.row,
        limits,
      });
      if (!validation.ok) {
        return { ok: false, message: validation.message, status: 400 };
      }
      working = [
        ...working,
        {
          id: `pending-${nextOrder}`,
          playerId: input.playerId,
          heroClassCode: hero.code,
          displayName: hero.displayName,
          size: hero.size,
          row: slot.row,
          pickOrder: nextOrder,
          source: 'preset',
        },
      ];
      toCreate.push({
        heroClassCode: hero.code,
        row: slot.row,
        pickOrder: nextOrder,
      });
      nextOrder += 1;
    }

    await prisma.matchPick.createMany({
      data: toCreate.map((item) => ({
        matchId: existing.id,
        playerId: input.playerId,
        heroClassCode: item.heroClassCode,
        row: item.row,
        pickOrder: item.pickOrder,
        source: 'preset' as const,
      })),
    });

    // CUT AC-13 п.20: имя пресета рядом с ником в начале боя (хранится в rules JSON).
    const rawRules =
      typeof existing.rules === 'object' && existing.rules !== null
        ? (existing.rules as Record<string, unknown>)
        : {};
    const nextRules: Record<string, unknown> = {
      ...rules,
      hostPresetName:
        input.playerId === existing.hostId ? preset.name : (rawRules.hostPresetName ?? null),
      guestPresetName:
        input.playerId === existing.guestId ? preset.name : (rawRules.guestPresetName ?? null),
    };
    await prisma.match.update({
      where: { id: existing.id },
      data: { rules: nextRules as object },
    });

    const drafted = isDraftComplete(working, existing.hostId, existing.guestId, limits);
    if (drafted && existing.guestId) {
      await MatchesService.startBattle({
        matchId: existing.id,
        hostId: existing.hostId,
        guestId: existing.guestId,
        rules,
        isBotMatch: Boolean(existing.botDifficulty),
      });
    } else {
      publishDraftUpdated(existing.id);
      if (existing.botDifficulty && input.playerId !== existing.guestId) {
        const nextTurn = resolveTurnPlayerId(working, existing.hostId, existing.guestId, limits);
        if (nextTurn === existing.guestId) {
          scheduleBotDraftStep(existing.id, BOT_DRAFT_CHAIN_DELAY_MS);
        }
      }
    }

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return {
      ok: true,
      match: await MatchesService.mapMatchWithBattle(row, input.playerId),
    };
  }

  /**
   * Инициализирует бой и переводит матч в fighting.
   */
  private static async startBattle(input: {
    readonly matchId: string;
    readonly hostId: string;
    readonly guestId: string;
    readonly rules: MatchRules;
    readonly isBotMatch?: boolean;
  }): Promise<void> {
    const picks = await prisma.matchPick.findMany({
      where: { matchId: input.matchId },
      orderBy: { pickOrder: 'asc' },
    });
    const heroes = await prisma.heroClass.findMany();
    const heroMap = new Map<string, HeroClassStats>(
      heroes.map((hero) => [
        hero.code,
        {
          code: hero.code,
          displayName: hero.displayName,
          health: hero.health,
          damage: hero.damage,
          armor: hero.armor,
          initiative: hero.initiative,
          dodge: hero.dodge,
          luck: hero.luck,
          accuracy: hero.accuracy,
          power: hero.power,
          mana: hero.mana,
          maxMana: hero.maxMana,
          gold: hero.gold,
          size: hero.size,
          morale: hero.morale,
        },
      ])
    );

    const state = createBattleState({
      matchId: input.matchId,
      hostPlayerId: input.hostId,
      guestPlayerId: input.guestId,
      picks: picks.map((pick) => ({
        id: pick.id,
        playerId: pick.playerId,
        heroClassCode: pick.heroClassCode,
        row: pick.row,
        pickOrder: pick.pickOrder,
      })),
      heroes: heroMap,
      rules: {
        maxTeamSize: input.rules.maxTeamSize,
        maxRowSize: input.rules.maxRowSize,
        maxRounds: input.rules.maxRounds,
        healthBonus: input.rules.healthBonus,
        startingLevel: input.rules.startingLevel,
        fairEnabled: input.rules.fairEnabled,
        fairFrequency: input.rules.fairFrequency,
        shopSize: input.rules.shopSize,
        goldBonus: input.rules.goldBonus,
      },
    });
    await getBattleStore().set(state);
    await prisma.match.update({
      where: { id: input.matchId },
      data: { status: 'fighting', fightingStartedAt: new Date() },
    });
    publishDraftUpdated(input.matchId);
    publishBattle(
      input.matchId,
      'battle:state',
      toBattleSummary(state),
      undefined,
      toSpectatorBattleSummary(state)
    );
    if (input.isBotMatch) {
      scheduleBotBattleStep(input.matchId, BOT_FIRST_TURN_DELAY_MS);
    }
  }

  /**
   * Перенос своего пика на другой ряд.
   */
  static async moveDraftPick(input: {
    readonly matchId: string;
    readonly pickId: string;
    readonly playerId: string;
    readonly row: number;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'drafting') {
      return { ok: false, message: 'Сейчас нельзя менять расстановку', status: 400 };
    }

    const picks = MatchesService.toDraftPicks(existing.picks);
    const limits = draftLimitsOf(existing);
    const validation = validateMovePick({
      picks,
      pickId: input.pickId,
      playerId: input.playerId,
      row: input.row,
      limits,
    });
    if (!validation.ok) {
      return { ok: false, message: validation.message, status: 400 };
    }

    const target = picks.find((pick) => pick.id === input.pickId);
    if (!target) {
      return { ok: false, message: 'Пик не найден', status: 404 };
    }
    if (target.row === input.row) {
      return {
        ok: true,
        match: await MatchesService.mapMatchWithBattle(existing, input.playerId),
      };
    }

    await prisma.matchPick.update({
      where: { id: input.pickId },
      data: { row: input.row },
    });
    publishDraftUpdated(existing.id);

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return {
      ok: true,
      match: await MatchesService.mapMatchWithBattle(row, input.playerId),
    };
  }

  /**
   * Случайный валидный пик.
   */
  static async draftRandom(input: {
    readonly matchId: string;
    readonly playerId: string;
    readonly preferredRow?: number;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'drafting' || !existing.guestId) {
      return { ok: false, message: 'Сейчас нельзя выбирать героев', status: 400 };
    }

    const picks = MatchesService.toDraftPicks(existing.picks);
    if (picks.some((pick) => pick.playerId === input.playerId && pick.source === 'preset')) {
      return { ok: false, message: 'Отряд уже зафиксирован пресетом', status: 400 };
    }
    const limits = draftLimitsOf(existing);
    const turnPlayerId = resolveTurnPlayerId(picks, existing.hostId, existing.guestId, limits);
    if (turnPlayerId !== input.playerId) {
      return { ok: false, message: 'Сейчас не ваш ход', status: 400 };
    }

    const heroes = await prisma.heroClass.findMany({
      where: { isPlayable: true },
      select: { code: true, displayName: true, size: true, isPlayable: true },
    });
    const chosen = pickRandomValid({
      picks,
      playerId: input.playerId,
      heroes,
      preferredRow: input.preferredRow,
      limits,
    });
    if (!chosen) {
      return { ok: false, message: 'Нет доступных героев для случайного выбора', status: 400 };
    }

    return MatchesService.draftPick({
      matchId: input.matchId,
      playerId: input.playerId,
      heroCode: chosen.hero.code,
      row: chosen.row,
    });
  }

  /**
   * Отменяет матч (только host) из waiting/drafting.
   */
  static async cancelMatch(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 403 | 404 | 400 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (existing.hostId !== input.playerId) {
      return { ok: false, message: 'Отменить матч может только хост', status: 403 };
    }
    if (existing.status === 'cancelled') {
      return { ok: true, match: await MatchesService.mapMatchWithBattle(existing, input.playerId) };
    }
    if (existing.status !== 'waiting' && existing.status !== 'drafting') {
      return { ok: false, message: 'Матч нельзя отменить в текущем статусе', status: 400 };
    }
    const row = await prisma.match.update({
      where: { id: existing.id },
      data: { status: 'cancelled' },
      include: matchInclude,
    });
    cancelBotMatch(existing.id);
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  /**
   * Сдача в бою: поражение сдающегося, победа оппонента.
   */
  static surrenderMatch(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return withBattleLock(input.matchId, () => MatchesService.surrenderMatchUnlocked(input));
  }

  private static async surrenderMatchUnlocked(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'fighting') {
      return { ok: false, message: 'Сдаться можно только во время боя', status: 400 };
    }

    const store = getBattleStore();
    const state = await store.get(existing.id);
    if (!state) {
      return { ok: false, message: 'Состояние боя не найдено', status: 400 };
    }
    if (state.outcome !== 'ongoing') {
      return { ok: false, message: 'Бой уже завершён', status: 400 };
    }

    const surrenderNick =
      existing.hostId === input.playerId
        ? existing.host.displayName
        : (existing.guest?.displayName ?? 'Игрок');
    forceSurrender(state, input.playerId, surrenderNick);
    cancelBotMatch(existing.id);
    const resultMeta = await MatchesService.finalizeBattle({
      matchId: existing.id,
      winnerPlayerId: state.winnerPlayerId,
      state,
      hostDisplayName: existing.host.displayName,
      guestDisplayName: existing.guest?.displayName ?? '—',
    });
    await store.set(state);
    publishBattle(
      existing.id,
      'battle:ended',
      toBattleSummary(state),
      resultMeta ?? undefined,
      toSpectatorBattleSummary(state)
    );

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  /**
   * Предложить ничью. Повторный offer при чужом оффере = accept.
   */
  static offerDraw(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return withBattleLock(input.matchId, () => MatchesService.offerDrawUnlocked(input));
  }

  private static async offerDrawUnlocked(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const loaded = await MatchesService.loadFightingBattle(input);
    if (!loaded.ok) {
      return loaded;
    }
    const { existing, state, store } = loaded;
    if (!rulesOf(existing).allowDrawOffer) {
      return {
        ok: false,
        message: 'Предложение ничьей запрещено правилами матча',
        status: 400,
      };
    }

    if (state.drawOfferByPlayerId && state.drawOfferByPlayerId !== input.playerId) {
      return MatchesService.acceptDrawUnlocked(input);
    }
    if (state.drawOfferByPlayerId === input.playerId) {
      publishBattle(
        existing.id,
        'battle:state',
        toBattleSummary(state),
        undefined,
        toSpectatorBattleSummary(state)
      );
      const row = await prisma.match.findUniqueOrThrow({
        where: { id: existing.id },
        include: matchInclude,
      });
      return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
    }

    state.drawOfferByPlayerId = input.playerId;
    state.log.push('Предложена ничья.');
    await store.set(state);
    publishBattle(
      existing.id,
      'battle:state',
      toBattleSummary(state),
      undefined,
      toSpectatorBattleSummary(state)
    );

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  /**
   * Принять предложение ничьей.
   */
  static acceptDraw(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return withBattleLock(input.matchId, () => MatchesService.acceptDrawUnlocked(input));
  }

  private static async acceptDrawUnlocked(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const loaded = await MatchesService.loadFightingBattle(input);
    if (!loaded.ok) {
      return loaded;
    }
    const { existing, state, store } = loaded;

    if (!state.drawOfferByPlayerId) {
      return { ok: false, message: 'Нет предложения ничьей', status: 400 };
    }
    if (state.drawOfferByPlayerId === input.playerId) {
      return { ok: false, message: 'Нельзя принять своё предложение', status: 400 };
    }

    forceDraw(state);
    const resultMeta = await MatchesService.finalizeBattle({
      matchId: existing.id,
      winnerPlayerId: null,
      state,
      hostDisplayName: existing.host.displayName,
      guestDisplayName: existing.guest?.displayName ?? '—',
    });
    await store.set(state);
    publishBattle(
      existing.id,
      'battle:ended',
      toBattleSummary(state),
      resultMeta ?? undefined,
      toSpectatorBattleSummary(state)
    );

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  /**
   * Отклонить предложение ничьей.
   */
  static declineDraw(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return withBattleLock(input.matchId, () => MatchesService.declineDrawUnlocked(input));
  }

  private static async declineDrawUnlocked(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const loaded = await MatchesService.loadFightingBattle(input);
    if (!loaded.ok) {
      return loaded;
    }
    const { existing, state, store } = loaded;

    if (!state.drawOfferByPlayerId) {
      return { ok: false, message: 'Нет предложения ничьей', status: 400 };
    }
    if (state.drawOfferByPlayerId === input.playerId) {
      return { ok: false, message: 'Нельзя отклонить своё предложение', status: 400 };
    }

    state.drawOfferByPlayerId = null;
    state.log.push('Предложение ничьей отклонено.');
    await store.set(state);
    publishBattle(
      existing.id,
      'battle:state',
      toBattleSummary(state),
      undefined,
      toSpectatorBattleSummary(state)
    );

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  private static async loadFightingBattle(input: {
    readonly matchId: string;
    readonly playerId: string;
  }): Promise<
    | {
        ok: true;
        existing: MatchRow;
        state: BattleState;
        store: ReturnType<typeof getBattleStore>;
      }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'fighting') {
      return { ok: false, message: 'Доступно только во время боя', status: 400 };
    }
    const store = getBattleStore();
    const state = await store.get(existing.id);
    if (!state) {
      return { ok: false, message: 'Состояние боя не найдено', status: 400 };
    }
    if (state.outcome !== 'ongoing') {
      return { ok: false, message: 'Бой уже завершён', status: 400 };
    }
    // Backfill for battles started before drawOffer field existed.
    if (state.drawOfferByPlayerId === undefined) {
      state.drawOfferByPlayerId = null;
    }
    return { ok: true, existing: existing as MatchRow, state, store };
  }

  /**
   * Ход в бою.
   */
  static battleAction(
    input: BattleActionInput
  ): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return withBattleLock(input.matchId, () => MatchesService.battleActionUnlocked(input, false));
  }

  /**
   * Внутренний вызов хода бота из `bot-runner` (вызывается строго внутри `withBattleLock`).
   */
  static applyBotBattleActionUnlocked(
    input: BattleActionInput
  ): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    return MatchesService.battleActionUnlocked(input, true);
  }

  private static async battleActionUnlocked(
    input: BattleActionInput,
    isBotCall: boolean
  ): Promise<
    | { ok: true; match: MatchesModel.match }
    | { ok: false; message: string; status: 400 | 403 | 404 }
  > {
    const existing = await prisma.match.findUnique({
      where: { id: input.matchId },
      include: matchInclude,
    });
    if (!existing) {
      return { ok: false, message: 'Матч не найден', status: 404 };
    }
    if (!MatchesService.isParticipant(existing, input.playerId)) {
      return { ok: false, message: 'Вы не участник этого матча', status: 403 };
    }
    if (existing.status !== 'fighting') {
      return { ok: false, message: 'Бой сейчас недоступен', status: 400 };
    }

    const store = getBattleStore();
    const state = await store.get(existing.id);
    if (!state) {
      return { ok: false, message: 'Состояние боя не найдено', status: 400 };
    }

    const result = applyAction(state, {
      playerId: input.playerId,
      unitId: input.unitId,
      action: input.action,
      targetId: input.targetId,
      slot: input.slot,
      choice: input.choice,
      itemCode: input.itemCode,
      perkId: input.perkId,
    });
    if (!result.ok) {
      return { ok: false, message: result.message, status: 400 };
    }

    if (state.outcome !== 'ongoing') {
      const resultMeta = await MatchesService.finalizeBattle({
        matchId: existing.id,
        winnerPlayerId: state.winnerPlayerId,
        state,
        hostDisplayName: existing.host.displayName,
        guestDisplayName: existing.guest?.displayName ?? '—',
      });
      await store.set(state);
      const summary = toBattleSummary(state);
      publishBattle(
        existing.id,
        'battle:ended',
        summary,
        resultMeta ?? undefined,
        toSpectatorBattleSummary(state)
      );
    } else {
      await store.set(state);
      publishBattle(
        existing.id,
        'battle:state',
        toBattleSummary(state),
        undefined,
        toSpectatorBattleSummary(state)
      );
      if (existing.botDifficulty && !isBotCall) {
        resetBotStreak(existing.id);
        scheduleBotBattleStep(existing.id);
      }
    }

    const row = await prisma.match.findUniqueOrThrow({
      where: { id: existing.id },
      include: matchInclude,
    });
    return { ok: true, match: await MatchesService.mapMatchWithBattle(row, input.playerId) };
  }

  private static finalizeBattle = finalizeBattleOutcome;

  static listHistoryForPlayer = listPlayerMatchHistory;

  static getHistoryDetailForPlayer = getPlayerMatchHistoryDetail;
}
