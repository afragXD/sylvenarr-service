import { randomBytes } from 'node:crypto';
import { getSpectatorCount } from '../../game/combat';
import {
  DEFAULT_MATCH_RULES,
  type MatchRules,
  parseMatchRules,
  resolveMatchRules,
} from '../../game/matchRules';
import {
  computeSeriesUpdate,
  generateSingleEliminationBracket,
  resolveGameHostGuest,
} from '../../game/tournament/bracket';
import { prisma } from '../../shared/db';
import type { Prisma } from '../../shared/generated/prisma/client';
import { MatchesService, registerMatchFinishedListener } from '../matches/service';
import { publishTournamentUpdated } from './hub';
import type { TournamentsModel } from './model';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/** Простая in-process блокировка на пару сетки (предотвращает двойной запуск партии). */
const matchLocks = new Map<string, Promise<unknown>>();

function withTournamentMatchLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = matchLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  matchLocks.set(key, next);
  void next.finally(() => {
    if (matchLocks.get(key) === next) {
      matchLocks.delete(key);
    }
  });
  return next;
}

function generateTournamentInviteCode(length = 8): string {
  const bytes = randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    const byte = bytes[i] ?? 0;
    code += INVITE_ALPHABET[byte % INVITE_ALPHABET.length] ?? 'A';
  }
  return code;
}

function slugifyTitle(title: string): string {
  const lower = title.trim().toLowerCase();
  let transliterated = '';
  for (const ch of lower) {
    transliterated += CYRILLIC_TO_LATIN[ch] ?? ch;
  }
  const clean = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return clean.length > 0 ? clean : 'tournament';
}

async function createUniqueSlug(title: string): Promise<string> {
  const base = slugifyTitle(title);
  const existing = await prisma.tournament.findUnique({
    where: { slug: base },
    select: { id: true },
  });
  if (!existing) {
    return base;
  }
  for (let suffix = 2; suffix <= 20; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    const clash = await prisma.tournament.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!clash) {
      return candidate;
    }
  }
  return `${base}-${randomBytes(2).toString('hex')}`;
}

function parseOptionalDate(
  value: string | null | undefined,
  fieldLabel: string
): { ok: true; value: Date | null | undefined } | { ok: false; message: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (value === null || value.trim() === '') {
    return { ok: true, value: null };
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, message: `Некорректная дата: ${fieldLabel}` };
  }
  return { ok: true, value: parsed };
}

function defaultTournamentRules(input?: Partial<MatchRules>): Partial<MatchRules> {
  return {
    ...DEFAULT_MATCH_RULES,
    rated: false,
    allowDrawOffer: false,
    spectatorsAllowed: true,
    presetsAllowed: true,
    ...input,
  };
}

const playerBriefSelect = {
  id: true,
  displayName: true,
  avatarUrl: true,
  pts: true,
} as const;

const simplePlayerSelect = {
  id: true,
  displayName: true,
  avatarUrl: true,
} as const;

const tournamentDetailInclude = {
  createdBy: { select: simplePlayerSelect },
  winner: { select: playerBriefSelect },
  participants: {
    orderBy: [{ seed: 'asc' }, { registeredAt: 'asc' }],
    include: { player: { select: playerBriefSelect } },
  },
  invites: {
    orderBy: { createdAt: 'desc' },
    include: {
      player: { select: playerBriefSelect },
      invitedBy: { select: simplePlayerSelect },
    },
  },
  rounds: {
    orderBy: { roundNumber: 'asc' },
  },
  matches: {
    orderBy: [{ roundNumber: 'asc' }, { slotIndex: 'asc' }],
    include: {
      round: { select: { scheduledAt: true } },
      player1: { select: playerBriefSelect },
      player2: { select: playerBriefSelect },
      games: {
        orderBy: { gameNumber: 'asc' },
      },
    },
  },
} satisfies Prisma.TournamentInclude;

type TournamentDetailRow = Prisma.TournamentGetPayload<{
  include: typeof tournamentDetailInclude;
}>;

type ViewerContext = {
  readonly playerId: string | null;
  readonly isStaff: boolean;
};

function mapDetail(
  row: TournamentDetailRow,
  viewer: ViewerContext
): TournamentsModel.tournamentDetail {
  const isRegistered = Boolean(
    viewer.playerId && row.participants.some((item) => item.playerId === viewer.playerId)
  );
  const myInvite = viewer.playerId
    ? (row.invites.find((item) => item.playerId === viewer.playerId) ?? null)
    : null;

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    coverUrl: row.coverUrl,
    visibility: row.visibility,
    format: row.format,
    status: row.status,
    seedingMode: row.seedingMode,
    maxParticipants: row.maxParticipants,
    participantsCount: row.participants.length,
    bestOf: row.bestOf,
    finalBestOf: row.finalBestOf,
    hasThirdPlaceMatch: row.hasThirdPlaceMatch,
    minPts: row.minPts,
    maxPts: row.maxPts,
    registrationStartsAt: row.registrationStartsAt?.toISOString() ?? null,
    registrationEndsAt: row.registrationEndsAt?.toISOString() ?? null,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    checkInWindowMinutes: row.checkInWindowMinutes,
    rules: resolveMatchRules(row.rules),
    createdBy: row.createdBy,
    winner: row.winner,
    isRegistered,
    myInviteStatus: myInvite?.status ?? null,
    myInviteId: myInvite?.id ?? null,
    inviteCode: viewer.isStaff ? row.inviteCode : null,
    createdAt: row.createdAt.toISOString(),
    participants: row.participants.map((item) => ({
      id: item.id,
      player: item.player,
      seed: item.seed,
      status: item.status,
      finalPlacement: item.finalPlacement,
      registeredAt: item.registeredAt.toISOString(),
    })),
    invites: viewer.isStaff
      ? row.invites.map((item) => ({
          id: item.id,
          player: item.player,
          invitedBy: item.invitedBy,
          status: item.status,
          message: item.message,
          respondedAt: item.respondedAt?.toISOString() ?? null,
          createdAt: item.createdAt.toISOString(),
        }))
      : [],
    rounds: row.rounds.map((round) => ({
      id: round.id,
      roundNumber: round.roundNumber,
      name: round.name,
      isThirdPlace: round.isThirdPlace,
      bestOf: round.bestOf,
      scheduledAt: round.scheduledAt?.toISOString() ?? null,
    })),
    matches: row.matches.map((match) => {
      const activeGame = [...match.games]
        .reverse()
        .find((game) => game.matchId !== null && game.finishedAt === null);
      const activeMatchId = match.status === 'in_progress' ? (activeGame?.matchId ?? null) : null;
      const effectiveScheduled = match.scheduledAt ?? match.round.scheduledAt;

      return {
        id: match.id,
        roundId: match.roundId,
        roundNumber: match.roundNumber,
        slotIndex: match.slotIndex,
        isThirdPlace: match.isThirdPlace,
        status: match.status,
        bestOf: match.bestOf,
        player1: match.player1,
        player2: match.player2,
        player1Score: match.player1Score,
        player2Score: match.player2Score,
        winnerId: match.winnerId,
        player1Ready: Boolean(match.player1ReadyAt),
        player2Ready: Boolean(match.player2ReadyAt),
        scheduledAt: match.scheduledAt?.toISOString() ?? null,
        effectiveScheduledAt: effectiveScheduled?.toISOString() ?? null,
        nextMatchId: match.nextMatchId,
        nextMatchSlot: match.nextMatchSlot,
        loserNextMatchId: match.loserNextMatchId,
        loserNextMatchSlot: match.loserNextMatchSlot,
        walkoverNote: match.walkoverNote,
        activeMatchId,
        spectatorCount: activeMatchId ? getSpectatorCount(activeMatchId) : 0,
        games: match.games.map((game) => ({
          id: game.id,
          gameNumber: game.gameNumber,
          matchId: game.matchId,
          winnerPlayerId: game.winnerPlayerId,
          outcome: game.outcome,
          createdAt: game.createdAt.toISOString(),
          finishedAt: game.finishedAt?.toISOString() ?? null,
        })),
      };
    }),
  };
}

export abstract class TournamentsService {
  /**
   * Список турниров. Черновики видны только admin/creator при includeDrafts=true.
   */
  static async listTournaments(input: {
    readonly status?: TournamentsModel.tournamentStatus;
    readonly visibility?: TournamentsModel.visibility;
    readonly includeDrafts?: boolean;
    readonly viewer: ViewerContext;
  }): Promise<TournamentsModel.tournamentSummary[]> {
    const canSeeDrafts = input.viewer.isStaff && Boolean(input.includeDrafts);
    const where: Prisma.TournamentWhereInput = {
      ...(input.visibility ? { visibility: input.visibility } : {}),
      ...(input.status
        ? input.status === 'draft' && !canSeeDrafts
          ? { id: '00000000-0000-0000-0000-000000000000' }
          : { status: input.status }
        : canSeeDrafts
          ? {}
          : { status: { not: 'draft' } }),
    };

    const rows = await prisma.tournament.findMany({
      where,
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        createdBy: { select: simplePlayerSelect },
        winner: { select: playerBriefSelect },
        _count: { select: { participants: true } },
        ...(input.viewer.playerId
          ? {
              participants: {
                where: { playerId: input.viewer.playerId },
                select: { id: true },
              },
              invites: {
                where: { playerId: input.viewer.playerId },
                select: { status: true },
              },
            }
          : {}),
      },
    });

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      coverUrl: row.coverUrl,
      visibility: row.visibility,
      format: row.format,
      status: row.status,
      seedingMode: row.seedingMode,
      maxParticipants: row.maxParticipants,
      participantsCount: row._count.participants,
      bestOf: row.bestOf,
      finalBestOf: row.finalBestOf,
      hasThirdPlaceMatch: row.hasThirdPlaceMatch,
      minPts: row.minPts,
      maxPts: row.maxPts,
      registrationStartsAt: row.registrationStartsAt?.toISOString() ?? null,
      registrationEndsAt: row.registrationEndsAt?.toISOString() ?? null,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
      checkInWindowMinutes: row.checkInWindowMinutes,
      rules: resolveMatchRules(row.rules),
      createdBy: row.createdBy,
      winner: row.winner,
      isRegistered:
        'participants' in row && Array.isArray(row.participants) && row.participants.length > 0,
      myInviteStatus:
        'invites' in row && Array.isArray(row.invites) && row.invites[0]
          ? row.invites[0].status
          : null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /**
   * Полная карточка турнира по slug или UUID.
   */
  static async getBySlugOrId(
    slugOrId: string,
    viewer: ViewerContext
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 403 | 404; message: string }
  > {
    const key = slugOrId.trim();
    const row = await prisma.tournament.findFirst({
      where: UUID_RE.test(key) ? { OR: [{ id: key }, { slug: key }] } : { slug: key },
      include: tournamentDetailInclude,
    });
    if (!row) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (row.status === 'draft' && !viewer.isStaff) {
      return { ok: false, status: 403, message: 'Турнир ещё не опубликован' };
    }
    return { ok: true, tournament: mapDetail(row, viewer) };
  }

  /**
   * Входящие приглашения текущего игрока.
   */
  static async listMyInvites(playerId: string): Promise<TournamentsModel.myInviteItem[]> {
    const rows = await prisma.tournamentInvite.findMany({
      where: {
        playerId,
        status: { in: ['pending', 'accepted', 'declined'] },
        tournament: { status: { not: 'draft' } },
      },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        invitedBy: { select: simplePlayerSelect },
        tournament: {
          include: {
            _count: { select: { participants: true } },
          },
        },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      invitedBy: row.invitedBy,
      tournament: {
        id: row.tournament.id,
        slug: row.tournament.slug,
        title: row.tournament.title,
        status: row.tournament.status,
        visibility: row.tournament.visibility,
        startsAt: row.tournament.startsAt.toISOString(),
        maxParticipants: row.tournament.maxParticipants,
        participantsCount: row.tournament._count.participants,
      },
    }));
  }

  /**
   * Создание нового турнира (только admin/creator).
   */
  static async createTournament(
    createdById: string,
    body: TournamentsModel.createBody
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400; message: string }
  > {
    const title = body.title.trim();
    if (title.length < 3) {
      return { ok: false, status: 400, message: 'Название должно быть не короче 3 символов' };
    }

    const startsAtParsed = parseOptionalDate(body.startsAt, 'Дата старта турнира');
    if (!startsAtParsed.ok || !startsAtParsed.value) {
      return { ok: false, status: 400, message: 'Укажите корректную дату старта турнира' };
    }
    const regStartsParsed = parseOptionalDate(body.registrationStartsAt, 'Старт регистрации');
    if (!regStartsParsed.ok) {
      return { ok: false, status: 400, message: regStartsParsed.message };
    }
    const regEndsParsed = parseOptionalDate(body.registrationEndsAt, 'Конец регистрации');
    if (!regEndsParsed.ok) {
      return { ok: false, status: 400, message: regEndsParsed.message };
    }
    const endsAtParsed = parseOptionalDate(body.endsAt, 'Дата окончания турнира');
    if (!endsAtParsed.ok) {
      return { ok: false, status: 400, message: endsAtParsed.message };
    }

    if (body.minPts != null && body.maxPts != null && body.minPts > body.maxPts) {
      return {
        ok: false,
        status: 400,
        message: 'Минимальный ПТС не может быть больше максимального',
      };
    }

    const parsedRules = parseMatchRules(defaultTournamentRules(body.rules));
    if (!parsedRules.ok) {
      return { ok: false, status: 400, message: parsedRules.message };
    }

    const visibility = body.visibility ?? 'open';
    const slug = await createUniqueSlug(title);
    const inviteCode = visibility === 'closed' ? generateTournamentInviteCode() : null;

    const created = await prisma.tournament.create({
      data: {
        slug,
        title,
        description: body.description?.trim() ?? '',
        visibility,
        format: body.format ?? 'single_elimination',
        status: body.status ?? 'draft',
        seedingMode: body.seedingMode ?? 'pts_desc',
        maxParticipants: body.maxParticipants ?? 16,
        bestOf: body.bestOf ?? 1,
        finalBestOf: body.finalBestOf ?? 3,
        hasThirdPlaceMatch: body.hasThirdPlaceMatch ?? false,
        inviteCode,
        minPts: body.minPts ?? null,
        maxPts: body.maxPts ?? null,
        registrationStartsAt: regStartsParsed.value ?? null,
        registrationEndsAt: regEndsParsed.value ?? null,
        startsAt: startsAtParsed.value,
        endsAt: endsAtParsed.value ?? null,
        checkInWindowMinutes: body.checkInWindowMinutes ?? 15,
        rules: parsedRules.rules as Prisma.InputJsonValue,
        createdById,
      },
      include: tournamentDetailInclude,
    });

    return {
      ok: true,
      tournament: mapDetail(created, { playerId: createdById, isStaff: true }),
    };
  }

  /**
   * Обновление параметров турнира (admin/creator).
   */
  static async updateTournament(
    tournamentId: string,
    actorId: string,
    body: TournamentsModel.updateBody
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }

    const lockedBracket = existing.status === 'running' || existing.status === 'finished';
    const data: Prisma.TournamentUpdateInput = {};

    if (body.title !== undefined) {
      const trimmed = body.title.trim();
      if (trimmed.length < 3) {
        return { ok: false, status: 400, message: 'Название должно быть не короче 3 символов' };
      }
      data.title = trimmed;
    }
    if (body.description !== undefined) {
      data.description = body.description.trim();
    }

    const startsAtParsed = parseOptionalDate(body.startsAt, 'Дата старта');
    if (!startsAtParsed.ok) {
      return { ok: false, status: 400, message: startsAtParsed.message };
    }
    if (startsAtParsed.value) {
      data.startsAt = startsAtParsed.value;
    }

    const regStartsParsed = parseOptionalDate(body.registrationStartsAt, 'Старт регистрации');
    if (!regStartsParsed.ok) {
      return { ok: false, status: 400, message: regStartsParsed.message };
    }
    if (regStartsParsed.value !== undefined) {
      data.registrationStartsAt = regStartsParsed.value;
    }

    const regEndsParsed = parseOptionalDate(body.registrationEndsAt, 'Конец регистрации');
    if (!regEndsParsed.ok) {
      return { ok: false, status: 400, message: regEndsParsed.message };
    }
    if (regEndsParsed.value !== undefined) {
      data.registrationEndsAt = regEndsParsed.value;
    }

    const endsAtParsed = parseOptionalDate(body.endsAt, 'Дата окончания');
    if (!endsAtParsed.ok) {
      return { ok: false, status: 400, message: endsAtParsed.message };
    }
    if (endsAtParsed.value !== undefined) {
      data.endsAt = endsAtParsed.value;
    }

    if (body.checkInWindowMinutes !== undefined) {
      data.checkInWindowMinutes = body.checkInWindowMinutes;
    }

    if (!lockedBracket) {
      if (body.visibility !== undefined) {
        data.visibility = body.visibility;
        if (body.visibility === 'closed' && !existing.inviteCode) {
          data.inviteCode = generateTournamentInviteCode();
        }
      }
      if (body.seedingMode !== undefined) {
        data.seedingMode = body.seedingMode;
      }
      if (body.maxParticipants !== undefined) {
        data.maxParticipants = body.maxParticipants;
      }
      if (body.bestOf !== undefined) {
        data.bestOf = body.bestOf;
      }
      if (body.finalBestOf !== undefined) {
        data.finalBestOf = body.finalBestOf;
      }
      if (body.hasThirdPlaceMatch !== undefined) {
        data.hasThirdPlaceMatch = body.hasThirdPlaceMatch;
      }
      if (body.minPts !== undefined) {
        data.minPts = body.minPts;
      }
      if (body.maxPts !== undefined) {
        data.maxPts = body.maxPts;
      }
      const nextMinPts = body.minPts !== undefined ? body.minPts : existing.minPts;
      const nextMaxPts = body.maxPts !== undefined ? body.maxPts : existing.maxPts;
      if (nextMinPts != null && nextMaxPts != null && nextMinPts > nextMaxPts) {
        return {
          ok: false,
          status: 400,
          message: 'Минимальный ПТС не может быть больше максимального',
        };
      }
      if (body.rules !== undefined) {
        const merged = { ...resolveMatchRules(existing.rules), ...body.rules };
        const parsed = parseMatchRules(merged);
        if (!parsed.ok) {
          return { ok: false, status: 400, message: parsed.message };
        }
        data.rules = parsed.rules as Prisma.InputJsonValue;
      }
    }

    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data,
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
    };
  }

  /**
   * Обновление обложки турнира.
   */
  static async updateCoverUrl(
    tournamentId: string,
    actorId: string,
    coverUrl: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 404; message: string }
  > {
    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data: { coverUrl },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
    };
  }

  /**
   * Смена статуса турнира: draft <-> registration, либо cancelled.
   */
  static async changeStatus(
    tournamentId: string,
    actorId: string,
    nextStatus: 'draft' | 'registration' | 'cancelled'
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (existing.status === 'finished') {
      return { ok: false, status: 400, message: 'Завершённый турнир нельзя изменить' };
    }
    if (existing.status === 'running' && nextStatus !== 'cancelled') {
      return {
        ok: false,
        status: 400,
        message: 'Идущий турнир можно только отменить или доиграть до конца',
      };
    }

    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data: { status: nextStatus },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
    };
  }

  /**
   * Удаление черновика или отменённого турнира.
   */
  static async deleteTournament(
    tournamentId: string
  ): Promise<{ ok: true } | { ok: false; status: 400 | 404; message: string }> {
    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      return {
        ok: false,
        status: 400,
        message: 'Удалять можно только черновик или отменённый турнир',
      };
    }
    await prisma.tournament.delete({ where: { id: tournamentId } });
    return { ok: true };
  }

  /**
   * Перегенерация инвайт-кода для закрытого турнира.
   */
  static async regenerateInviteCode(
    tournamentId: string,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (existing.visibility !== 'closed') {
      return {
        ok: false,
        status: 400,
        message: 'Инвайт-код используется только в закрытых турнирах',
      };
    }
    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data: { inviteCode: generateTournamentInviteCode() },
      include: tournamentDetailInclude,
    });
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
    };
  }

  /**
   * Запись игрока на открытый турнир.
   */
  static async registerForOpenTournament(
    tournamentId: string,
    playerId: string,
    isStaff: boolean
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 403 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: { _count: { select: { participants: true } } },
    });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.visibility !== 'open') {
      return {
        ok: false,
        status: 403,
        message: 'Это закрытый турнир: вход только по приглашению или коду',
      };
    }
    if (tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Регистрация на этот турнир сейчас закрыта' };
    }

    const now = new Date();
    if (tournament.registrationStartsAt && now < tournament.registrationStartsAt) {
      return { ok: false, status: 400, message: 'Регистрация ещё не открылась' };
    }
    if (tournament.registrationEndsAt && now > tournament.registrationEndsAt) {
      return { ok: false, status: 400, message: 'Срок регистрации уже истёк' };
    }

    const already = await prisma.tournamentParticipant.findUnique({
      where: { tournamentId_playerId: { tournamentId, playerId } },
    });
    if (already) {
      return { ok: false, status: 400, message: 'Вы уже записаны на этот турнир' };
    }
    if (tournament._count.participants >= tournament.maxParticipants) {
      return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
    }

    const player = await prisma.player.findUnique({
      where: { id: playerId },
      select: { pts: true },
    });
    if (!player) {
      return { ok: false, status: 404, message: 'Игрок не найден' };
    }
    if (tournament.minPts !== null && player.pts < tournament.minPts) {
      return {
        ok: false,
        status: 403,
        message: `Требуется рейтинг не ниже ${tournament.minPts} ПТС`,
      };
    }
    if (tournament.maxPts !== null && player.pts > tournament.maxPts) {
      return {
        ok: false,
        status: 403,
        message: `Допуск для игроков с рейтингом не выше ${tournament.maxPts} ПТС`,
      };
    }

    await prisma.tournamentParticipant.create({
      data: { tournamentId, playerId },
    });

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
  }

  /**
   * Отмена собственной регистрации (пока открыт набор).
   */
  static async withdrawRegistration(
    tournamentId: string,
    playerId: string,
    isStaff: boolean
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Отменить участие можно только до старта сетки' };
    }
    const existing = await prisma.tournamentParticipant.findUnique({
      where: { tournamentId_playerId: { tournamentId, playerId } },
    });
    if (!existing) {
      return { ok: false, status: 400, message: 'Вы не числитесь в участниках турнира' };
    }

    await prisma.tournamentParticipant.delete({
      where: { id: existing.id },
    });

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
  }

  /**
   * Вступление в закрытый турнир по инвайт-коду или секретной ссылке.
   */
  static async joinByInviteCode(
    rawCode: string,
    playerId: string,
    isStaff: boolean
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const code = rawCode.trim().toUpperCase();
    const tournament = await prisma.tournament.findUnique({
      where: { inviteCode: code },
      include: { _count: { select: { participants: true } } },
    });
    if (!tournament || tournament.visibility !== 'closed') {
      return { ok: false, status: 404, message: 'Турнир с таким кодом приглашения не найден' };
    }
    if (tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Набор участников в этот турнир уже закрыт' };
    }

    const already = await prisma.tournamentParticipant.findUnique({
      where: { tournamentId_playerId: { tournamentId: tournament.id, playerId } },
    });
    if (already) {
      const loaded = await prisma.tournament.findUniqueOrThrow({
        where: { id: tournament.id },
        include: tournamentDetailInclude,
      });
      return { ok: true, tournament: mapDetail(loaded, { playerId, isStaff }) };
    }

    if (tournament._count.participants >= tournament.maxParticipants) {
      return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
    }

    await prisma.$transaction([
      prisma.tournamentParticipant.create({
        data: { tournamentId: tournament.id, playerId },
      }),
      prisma.tournamentInvite.updateMany({
        where: { tournamentId: tournament.id, playerId, status: 'pending' },
        data: { status: 'accepted', respondedAt: new Date() },
      }),
    ]);

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournament.id },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournament.id);
    return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
  }

  /**
   * Отправка персональных приглашений в закрытый турнир (admin/creator).
   */
  static async sendInvites(input: {
    readonly tournamentId: string;
    readonly invitedById: string;
    readonly playerIds: ReadonlyArray<string>;
    readonly message?: string | null;
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({ where: { id: input.tournamentId } });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'draft' && tournament.status !== 'registration') {
      return {
        ok: false,
        status: 400,
        message: 'Приглашения можно отправлять только до старта сетки',
      };
    }

    const uniquePlayerIds = [...new Set(input.playerIds.filter((id) => UUID_RE.test(id)))];
    if (uniquePlayerIds.length === 0) {
      return { ok: false, status: 400, message: 'Выберите хотя бы одного игрока' };
    }

    const existingPlayers = await prisma.player.findMany({
      where: { id: { in: uniquePlayerIds } },
      select: { id: true },
    });
    const validIds = existingPlayers.map((player) => player.id);
    if (validIds.length === 0) {
      return { ok: false, status: 404, message: 'Указанные игроки не найдены' };
    }

    const cleanMessage = input.message?.trim() || null;

    await prisma.$transaction(
      validIds.map((playerId) =>
        prisma.tournamentInvite.upsert({
          where: {
            tournamentId_playerId: {
              tournamentId: input.tournamentId,
              playerId,
            },
          },
          create: {
            tournamentId: input.tournamentId,
            playerId,
            invitedById: input.invitedById,
            status: 'pending',
            message: cleanMessage,
          },
          update: {
            invitedById: input.invitedById,
            status: 'pending',
            message: cleanMessage,
            respondedAt: null,
          },
        })
      )
    );

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: input.tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(input.tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: input.invitedById, isStaff: true }),
    };
  }

  /**
   * Отзыв приглашения (admin/creator).
   */
  static async revokeInvite(
    tournamentId: string,
    inviteId: string,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 404; message: string }
  > {
    const invite = await prisma.tournamentInvite.findFirst({
      where: { id: inviteId, tournamentId },
    });
    if (!invite) {
      return { ok: false, status: 404, message: 'Приглашение не найдено' };
    }
    await prisma.tournamentInvite.update({
      where: { id: invite.id },
      data: { status: 'revoked', respondedAt: new Date() },
    });
    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
    };
  }

  /**
   * Ответ игрока на персональное приглашение (accept / decline).
   */
  static async respondToInvite(input: {
    readonly inviteId: string;
    readonly playerId: string;
    readonly isStaff: boolean;
    readonly action: 'accept' | 'decline';
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 403 | 404; message: string }
  > {
    const invite = await prisma.tournamentInvite.findUnique({
      where: { id: input.inviteId },
      include: {
        tournament: {
          include: { _count: { select: { participants: true } } },
        },
      },
    });
    if (!invite) {
      return { ok: false, status: 404, message: 'Приглашение не найдено' };
    }
    if (invite.playerId !== input.playerId) {
      return { ok: false, status: 403, message: 'Это приглашение адресовано другому игроку' };
    }
    if (invite.status !== 'pending') {
      return { ok: false, status: 400, message: 'Приглашение уже не активно' };
    }

    if (input.action === 'decline') {
      await prisma.tournamentInvite.update({
        where: { id: invite.id },
        data: { status: 'declined', respondedAt: new Date() },
      });
      const updated = await prisma.tournament.findUniqueOrThrow({
        where: { id: invite.tournamentId },
        include: tournamentDetailInclude,
      });
      publishTournamentUpdated(invite.tournamentId);
      return {
        ok: true,
        tournament: mapDetail(updated, { playerId: input.playerId, isStaff: input.isStaff }),
      };
    }

    if (invite.tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Регистрация на этот турнир сейчас закрыта' };
    }

    const already = await prisma.tournamentParticipant.findUnique({
      where: {
        tournamentId_playerId: {
          tournamentId: invite.tournamentId,
          playerId: input.playerId,
        },
      },
    });

    if (!already && invite.tournament._count.participants >= invite.tournament.maxParticipants) {
      return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
    }

    await prisma.$transaction([
      prisma.tournamentInvite.update({
        where: { id: invite.id },
        data: { status: 'accepted', respondedAt: new Date() },
      }),
      ...(already
        ? []
        : [
            prisma.tournamentParticipant.create({
              data: {
                tournamentId: invite.tournamentId,
                playerId: input.playerId,
              },
            }),
          ]),
    ]);

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: invite.tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(invite.tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: input.playerId, isStaff: input.isStaff }),
    };
  }

  /**
   * Ручное добавление участника организатором.
   */
  static async addParticipantManually(
    tournamentId: string,
    playerId: string,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: { _count: { select: { participants: true } } },
    });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'draft' && tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Нельзя менять состав после старта сетки' };
    }
    const player = await prisma.player.findUnique({
      where: { id: playerId },
      select: { id: true },
    });
    if (!player) {
      return { ok: false, status: 404, message: 'Игрок не найден' };
    }
    const existing = await prisma.tournamentParticipant.findUnique({
      where: { tournamentId_playerId: { tournamentId, playerId } },
    });
    if (!existing) {
      if (tournament._count.participants >= tournament.maxParticipants) {
        return { ok: false, status: 400, message: 'Достигнут лимит участников' };
      }
      await prisma.tournamentParticipant.create({
        data: { tournamentId, playerId },
      });
    }

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
  }

  /**
   * Удаление участника организатором (до старта сетки).
   */
  static async removeParticipant(
    tournamentId: string,
    playerId: string,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'draft' && tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Нельзя удалять участников после старта сетки' };
    }
    await prisma.tournamentParticipant.deleteMany({
      where: { tournamentId, playerId },
    });

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
  }

  /**
   * Ручная расстановка посевов (до старта сетки).
   */
  static async updateSeeds(
    tournamentId: string,
    seeds: ReadonlyArray<{ playerId: string; seed: number }>,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'draft' && tournament.status !== 'registration') {
      return { ok: false, status: 400, message: 'Посев нельзя менять после старта сетки' };
    }

    await prisma.$transaction(
      seeds.map((entry) =>
        prisma.tournamentParticipant.updateMany({
          where: { tournamentId, playerId: entry.playerId },
          data: { seed: entry.seed },
        })
      )
    );

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
  }

  /**
   * Формирует турнирную сетку (Single Elimination) и переводит турнир в running.
   */
  static async startTournament(
    tournamentId: string,
    actorId: string
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        participants: {
          include: { player: { select: { id: true, pts: true } } },
        },
      },
    });
    if (!tournament) {
      return { ok: false, status: 404, message: 'Турнир не найден' };
    }
    if (tournament.status !== 'registration' && tournament.status !== 'draft') {
      return {
        ok: false,
        status: 400,
        message: 'Сетку можно сформировать только до старта турнира',
      };
    }
    if (tournament.participants.length < 2) {
      return { ok: false, status: 400, message: 'Для запуска турнира нужно минимум 2 участника' };
    }

    const bracket = generateSingleEliminationBracket({
      participants: tournament.participants.map((item) => ({
        playerId: item.playerId,
        pts: item.player.pts,
        manualSeed: item.seed,
        registeredAtMs: item.registeredAt.getTime(),
      })),
      seedingMode: tournament.seedingMode,
      bestOf: tournament.bestOf,
      finalBestOf: tournament.finalBestOf,
      hasThirdPlaceMatch: tournament.hasThirdPlaceMatch,
    });

    await prisma.$transaction(async (tx) => {
      await tx.tournamentMatch.deleteMany({ where: { tournamentId } });
      await tx.tournamentRound.deleteMany({ where: { tournamentId } });

      for (const assignment of bracket.seeds) {
        await tx.tournamentParticipant.update({
          where: {
            tournamentId_playerId: {
              tournamentId,
              playerId: assignment.playerId,
            },
          },
          data: { seed: assignment.seed, status: 'registered', finalPlacement: null },
        });
      }

      const roundIdByNumber = new Map<number, string>();
      for (const round of bracket.rounds) {
        const createdRound = await tx.tournamentRound.create({
          data: {
            tournamentId,
            roundNumber: round.roundNumber,
            name: round.name,
            isThirdPlace: round.isThirdPlace,
            bestOf: round.bestOf,
            scheduledAt: round.roundNumber === 1 ? tournament.startsAt : null,
          },
          select: { id: true },
        });
        roundIdByNumber.set(round.roundNumber, createdRound.id);
      }

      const matchIdByKey = new Map<string, string>();
      for (const match of bracket.matches) {
        const roundId = roundIdByNumber.get(match.roundNumber);
        if (!roundId) {
          continue;
        }
        const createdMatch = await tx.tournamentMatch.create({
          data: {
            tournamentId,
            roundId,
            roundNumber: match.roundNumber,
            slotIndex: match.slotIndex,
            isThirdPlace: match.isThirdPlace,
            bestOf: match.bestOf,
            status: match.status,
            player1Id: match.player1Id,
            player2Id: match.player2Id,
            winnerId: match.winnerId,
          },
          select: { id: true },
        });
        matchIdByKey.set(match.key, createdMatch.id);
      }

      for (const match of bracket.matches) {
        const matchId = matchIdByKey.get(match.key);
        const nextMatchId = match.nextMatchKey
          ? (matchIdByKey.get(match.nextMatchKey) ?? null)
          : null;
        const loserNextMatchId = match.loserNextMatchKey
          ? (matchIdByKey.get(match.loserNextMatchKey) ?? null)
          : null;
        if (!matchId || (!nextMatchId && !loserNextMatchId)) {
          continue;
        }
        await tx.tournamentMatch.update({
          where: { id: matchId },
          data: {
            nextMatchId,
            nextMatchSlot: match.nextMatchSlot,
            loserNextMatchId,
            loserNextMatchSlot: match.loserNextMatchSlot,
          },
        });
      }

      await tx.tournament.update({
        where: { id: tournamentId },
        data: { status: 'running', winnerPlayerId: null },
      });
    });

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
  }

  /**
   * Обновление расписания / bestOf раунда (admin/creator).
   */
  static async updateRound(
    tournamentId: string,
    roundId: string,
    actorId: string,
    body: TournamentsModel.updateRoundBody
  ): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const round = await prisma.tournamentRound.findFirst({
      where: { id: roundId, tournamentId },
    });
    if (!round) {
      return { ok: false, status: 404, message: 'Раунд не найден' };
    }
    const schedParsed = parseOptionalDate(body.scheduledAt, 'Время раунда');
    if (!schedParsed.ok) {
      return { ok: false, status: 400, message: schedParsed.message };
    }

    await prisma.$transaction(async (tx) => {
      await tx.tournamentRound.update({
        where: { id: round.id },
        data: {
          ...(schedParsed.value !== undefined ? { scheduledAt: schedParsed.value } : {}),
          ...(body.bestOf !== undefined ? { bestOf: body.bestOf } : {}),
        },
      });
      if (body.bestOf !== undefined) {
        await tx.tournamentMatch.updateMany({
          where: { roundId: round.id, status: { in: ['pending', 'scheduled', 'ready_check'] } },
          data: { bestOf: body.bestOf },
        });
      }
    });

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(tournamentId);
    return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
  }

  /**
   * Готовность игрока к бою в своей паре сетки.
   * При обоюдной готовности автоматически создаёт реальный Match в статусе drafting.
   */
  static toggleMatchReady(input: {
    readonly tournamentId: string;
    readonly tournamentMatchId: string;
    readonly playerId: string;
    readonly isStaff: boolean;
    readonly ready?: boolean;
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail; launchedMatchId: string | null }
    | { ok: false; status: 400 | 403 | 404; message: string }
  > {
    return withTournamentMatchLock(input.tournamentMatchId, () =>
      TournamentsService.toggleMatchReadyUnlocked(input)
    );
  }

  private static async toggleMatchReadyUnlocked(input: {
    readonly tournamentId: string;
    readonly tournamentMatchId: string;
    readonly playerId: string;
    readonly isStaff: boolean;
    readonly ready?: boolean;
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail; launchedMatchId: string | null }
    | { ok: false; status: 400 | 403 | 404; message: string }
  > {
    const match = await prisma.tournamentMatch.findFirst({
      where: { id: input.tournamentMatchId, tournamentId: input.tournamentId },
      include: {
        tournament: true,
        games: { orderBy: { gameNumber: 'asc' } },
      },
    });
    if (!match) {
      return { ok: false, status: 404, message: 'Пара сетки не найдена' };
    }
    if (match.tournament.status !== 'running') {
      return { ok: false, status: 400, message: 'Турнир сейчас не активен' };
    }
    if (match.player1Id !== input.playerId && match.player2Id !== input.playerId) {
      return { ok: false, status: 403, message: 'Вы не участник этой пары' };
    }
    if (!match.player1Id || !match.player2Id) {
      return { ok: false, status: 400, message: 'Соперник ещё не определён' };
    }
    if (match.status === 'in_progress') {
      const activeGame = [...match.games]
        .reverse()
        .find((game) => game.matchId !== null && game.finishedAt === null);
      const loaded = await prisma.tournament.findUniqueOrThrow({
        where: { id: input.tournamentId },
        include: tournamentDetailInclude,
      });
      return {
        ok: true,
        tournament: mapDetail(loaded, { playerId: input.playerId, isStaff: input.isStaff }),
        launchedMatchId: activeGame?.matchId ?? null,
      };
    }
    if (match.status !== 'ready_check' && match.status !== 'scheduled') {
      return { ok: false, status: 400, message: 'Сейчас нельзя отметить готовность для этой пары' };
    }

    const isP1 = match.player1Id === input.playerId;
    const currentReady = isP1 ? Boolean(match.player1ReadyAt) : Boolean(match.player2ReadyAt);
    const nextReady = input.ready ?? !currentReady;
    const now = new Date();

    const p1ReadyAt = isP1 ? (nextReady ? now : null) : match.player1ReadyAt;
    const p2ReadyAt = !isP1 ? (nextReady ? now : null) : match.player2ReadyAt;

    let launchedMatchId: string | null = null;
    if (p1ReadyAt && p2ReadyAt) {
      const launched = await TournamentsService.launchNextGameUnlocked({
        tournamentMatchId: match.id,
        player1Id: match.player1Id,
        player2Id: match.player2Id,
        nextGameNumber: match.games.length + 1,
        rules: resolveMatchRules(match.tournament.rules),
        startedAt: match.startedAt,
      });
      if (!launched.ok) {
        return { ok: false, status: 400, message: launched.message };
      }
      launchedMatchId = launched.matchId;
    } else {
      await prisma.tournamentMatch.update({
        where: { id: match.id },
        data: {
          status: 'ready_check',
          player1ReadyAt: p1ReadyAt,
          player2ReadyAt: p2ReadyAt,
        },
      });
    }

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: input.tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(input.tournamentId, launchedMatchId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: input.playerId, isStaff: input.isStaff }),
      launchedMatchId,
    };
  }

  private static async launchNextGameUnlocked(input: {
    readonly tournamentMatchId: string;
    readonly player1Id: string;
    readonly player2Id: string;
    readonly nextGameNumber: number;
    readonly rules: MatchRules;
    readonly startedAt: Date | null;
  }): Promise<{ ok: true; matchId: string } | { ok: false; message: string }> {
    const { hostId, guestId } = resolveGameHostGuest({
      gameNumber: input.nextGameNumber,
      player1Id: input.player1Id,
      player2Id: input.player2Id,
    });
    const created = await MatchesService.createPairedMatch({
      hostId,
      guestId,
      rules: input.rules,
    });
    if (!created.ok) {
      return created;
    }

    await prisma.$transaction([
      prisma.tournamentMatchGame.create({
        data: {
          tournamentMatchId: input.tournamentMatchId,
          gameNumber: input.nextGameNumber,
          matchId: created.matchId,
        },
      }),
      prisma.tournamentMatch.update({
        where: { id: input.tournamentMatchId },
        data: {
          status: 'in_progress',
          player1ReadyAt: null,
          player2ReadyAt: null,
          startedAt: input.startedAt ?? new Date(),
        },
      }),
    ]);

    return { ok: true, matchId: created.matchId };
  }

  /**
   * Управление парой сетки организатором: перенос времени, принудительный запуск, сброс или тех. победа.
   */
  static updateMatchByAdmin(input: {
    readonly tournamentId: string;
    readonly tournamentMatchId: string;
    readonly actorId: string;
    readonly body: TournamentsModel.updateMatchBody;
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    return withTournamentMatchLock(input.tournamentMatchId, () =>
      TournamentsService.updateMatchByAdminUnlocked(input)
    );
  }

  private static async updateMatchByAdminUnlocked(input: {
    readonly tournamentId: string;
    readonly tournamentMatchId: string;
    readonly actorId: string;
    readonly body: TournamentsModel.updateMatchBody;
  }): Promise<
    | { ok: true; tournament: TournamentsModel.tournamentDetail }
    | { ok: false; status: 400 | 404; message: string }
  > {
    const match = await prisma.tournamentMatch.findFirst({
      where: { id: input.tournamentMatchId, tournamentId: input.tournamentId },
      include: {
        tournament: true,
        games: { orderBy: { gameNumber: 'asc' } },
      },
    });
    if (!match) {
      return { ok: false, status: 404, message: 'Пара сетки не найдена' };
    }

    let launchedMatchId: string | null = null;

    // 1. Перенос времени пары
    if (input.body.scheduledAt !== undefined) {
      const parsed = parseOptionalDate(input.body.scheduledAt, 'Время боя');
      if (!parsed.ok) {
        return { ok: false, status: 400, message: parsed.message };
      }
      await prisma.tournamentMatch.update({
        where: { id: match.id },
        data: { scheduledAt: parsed.value },
      });
    }

    // 2. Сброс зависшей активной партии
    if (input.body.resetActiveGame && match.status === 'in_progress') {
      const activeGame = [...match.games]
        .reverse()
        .find((game) => game.matchId !== null && game.finishedAt === null);
      if (activeGame) {
        await prisma.$transaction([
          ...(activeGame.matchId
            ? [
                prisma.match.updateMany({
                  where: { id: activeGame.matchId, status: { not: 'finished' } },
                  data: { status: 'cancelled' },
                }),
              ]
            : []),
          prisma.tournamentMatchGame.delete({ where: { id: activeGame.id } }),
          prisma.tournamentMatch.update({
            where: { id: match.id },
            data: { status: 'ready_check', player1ReadyAt: null, player2ReadyAt: null },
          }),
        ]);
      }
    }

    // 3. Принудительный запуск партии организатором
    if (input.body.forceStart) {
      if (!match.player1Id || !match.player2Id) {
        return { ok: false, status: 400, message: 'Для запуска нужны оба игрока' };
      }
      if (match.status === 'finished' || match.status === 'bye') {
        return { ok: false, status: 400, message: 'Эта пара уже завершена' };
      }
      if (match.status !== 'in_progress') {
        const launched = await TournamentsService.launchNextGameUnlocked({
          tournamentMatchId: match.id,
          player1Id: match.player1Id,
          player2Id: match.player2Id,
          nextGameNumber: match.games.length + 1,
          rules: resolveMatchRules(match.tournament.rules),
          startedAt: match.startedAt,
        });
        if (!launched.ok) {
          return { ok: false, status: 400, message: launched.message };
        }
        launchedMatchId = launched.matchId;
      }
    }

    // 4. Техническая победа (Walkover)
    if (input.body.walkoverWinnerId) {
      if (match.status === 'finished' || match.status === 'bye') {
        return { ok: false, status: 400, message: 'Эта пара уже завершена' };
      }
      const winnerId = input.body.walkoverWinnerId;
      if (winnerId !== match.player1Id && winnerId !== match.player2Id) {
        return { ok: false, status: 400, message: 'Победитель должен быть одним из игроков пары' };
      }
      const loserId = winnerId === match.player1Id ? match.player2Id : match.player1Id;
      const winsNeeded = Math.ceil(Math.max(1, match.bestOf) / 2);
      const isP1 = winnerId === match.player1Id;
      const now = new Date();

      const activeGame = [...match.games]
        .reverse()
        .find((game) => game.matchId !== null && game.finishedAt === null);

      await prisma.$transaction(async (tx) => {
        if (activeGame?.matchId) {
          await tx.match.updateMany({
            where: { id: activeGame.matchId, status: { not: 'finished' } },
            data: { status: 'cancelled' },
          });
          await tx.tournamentMatchGame.update({
            where: { id: activeGame.id },
            data: {
              winnerPlayerId: winnerId,
              outcome: isP1 ? 'walkover_p1' : 'walkover_p2',
              finishedAt: now,
            },
          });
        } else {
          await tx.tournamentMatchGame.create({
            data: {
              tournamentMatchId: match.id,
              gameNumber: match.games.length + 1,
              winnerPlayerId: winnerId,
              outcome: isP1 ? 'walkover_p1' : 'walkover_p2',
              finishedAt: now,
            },
          });
        }

        await tx.tournamentMatch.update({
          where: { id: match.id },
          data: {
            status: 'finished',
            winnerId,
            player1Score: isP1 ? Math.max(match.player1Score, winsNeeded) : match.player1Score,
            player2Score: !isP1 ? Math.max(match.player2Score, winsNeeded) : match.player2Score,
            player1ReadyAt: null,
            player2ReadyAt: null,
            walkoverNote: input.body.walkoverNote?.trim() || 'Техническая победа',
            finishedAt: now,
          },
        });
      });

      await TournamentsService.advanceAfterSeriesWin({
        tournamentId: match.tournamentId,
        finishedMatchId: match.id,
        winnerId,
        loserId,
      });
    }

    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: input.tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(input.tournamentId, launchedMatchId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: input.actorId, isStaff: true }),
    };
  }

  /**
   * Хук завершения боевого Match: обновляет серию Bo1/Bo3 и продвигает победителя по сетке.
   */
  static async onMatchFinished(input: {
    readonly matchId: string;
    readonly winnerPlayerId: string | null;
  }): Promise<void> {
    const game = await prisma.tournamentMatchGame.findUnique({
      where: { matchId: input.matchId },
      select: { id: true, tournamentMatchId: true, finishedAt: true },
    });
    if (!game || game.finishedAt) {
      return;
    }

    await withTournamentMatchLock(game.tournamentMatchId, async () => {
      const currentGame = await prisma.tournamentMatchGame.findUnique({
        where: { id: game.id },
        include: { tournamentMatch: true },
      });
      if (!currentGame || currentGame.finishedAt) {
        return;
      }

      const tm = currentGame.tournamentMatch;
      if (!tm.player1Id || !tm.player2Id || tm.status === 'finished') {
        return;
      }

      const series = computeSeriesUpdate({
        bestOf: tm.bestOf,
        player1Id: tm.player1Id,
        player2Id: tm.player2Id,
        player1Score: tm.player1Score,
        player2Score: tm.player2Score,
        gameWinnerId: input.winnerPlayerId,
      });
      const now = new Date();

      await prisma.$transaction([
        prisma.tournamentMatchGame.update({
          where: { id: currentGame.id },
          data: {
            winnerPlayerId: input.winnerPlayerId,
            outcome: series.outcome,
            finishedAt: now,
          },
        }),
        prisma.tournamentMatch.update({
          where: { id: tm.id },
          data: {
            player1Score: series.player1Score,
            player2Score: series.player2Score,
            player1ReadyAt: null,
            player2ReadyAt: null,
            ...(series.seriesFinished
              ? {
                  status: 'finished',
                  winnerId: series.winnerId,
                  finishedAt: now,
                }
              : {
                  status: 'ready_check',
                }),
          },
        }),
      ]);

      if (series.seriesFinished && series.winnerId) {
        await TournamentsService.advanceAfterSeriesWin({
          tournamentId: tm.tournamentId,
          finishedMatchId: tm.id,
          winnerId: series.winnerId,
          loserId: series.loserId,
        });
      }

      publishTournamentUpdated(tm.tournamentId);
    });
  }

  /**
   * Продвигает победителя (и проигравшего полуфинала при матче за 3-е место) и завершает турнир.
   */
  private static async advanceAfterSeriesWin(input: {
    readonly tournamentId: string;
    readonly finishedMatchId: string;
    readonly winnerId: string;
    readonly loserId: string | null;
  }): Promise<void> {
    const finished = await prisma.tournamentMatch.findUnique({
      where: { id: input.finishedMatchId },
    });
    if (!finished) {
      return;
    }

    // 1. Продвинуть победителя в следующий раунд
    if (finished.nextMatchId && finished.nextMatchSlot) {
      const next = await prisma.tournamentMatch.findUnique({
        where: { id: finished.nextMatchId },
      });
      if (next) {
        const nextPlayer1Id = finished.nextMatchSlot === 1 ? input.winnerId : next.player1Id;
        const nextPlayer2Id = finished.nextMatchSlot === 2 ? input.winnerId : next.player2Id;
        const nextStatus =
          next.status === 'pending' && nextPlayer1Id && nextPlayer2Id ? 'ready_check' : next.status;
        await prisma.tournamentMatch.update({
          where: { id: next.id },
          data: {
            player1Id: nextPlayer1Id,
            player2Id: nextPlayer2Id,
            status: nextStatus,
          },
        });
      }
    }

    // 2. Отправить проигравшего в матч за 3-е место (или пометить выбывшим)
    if (input.loserId) {
      if (finished.loserNextMatchId && finished.loserNextMatchSlot) {
        const loserNext = await prisma.tournamentMatch.findUnique({
          where: { id: finished.loserNextMatchId },
        });
        if (loserNext) {
          const nextPlayer1Id =
            finished.loserNextMatchSlot === 1 ? input.loserId : loserNext.player1Id;
          const nextPlayer2Id =
            finished.loserNextMatchSlot === 2 ? input.loserId : loserNext.player2Id;
          const nextStatus =
            loserNext.status === 'pending' && nextPlayer1Id && nextPlayer2Id
              ? 'ready_check'
              : loserNext.status;
          await prisma.tournamentMatch.update({
            where: { id: loserNext.id },
            data: {
              player1Id: nextPlayer1Id,
              player2Id: nextPlayer2Id,
              status: nextStatus,
            },
          });
        }
      } else {
        await prisma.tournamentParticipant.updateMany({
          where: { tournamentId: input.tournamentId, playerId: input.loserId },
          data: { status: 'eliminated' },
        });
      }
    }

    // 3. Проверка завершения турнира (финал и матч за 3-е место)
    const allMatches = await prisma.tournamentMatch.findMany({
      where: { tournamentId: input.tournamentId },
    });
    const finalMatch = allMatches.find((item) => !item.isThirdPlace && item.nextMatchId === null);
    const thirdPlaceMatch = allMatches.find((item) => item.isThirdPlace) ?? null;

    if (!finalMatch || finalMatch.status !== 'finished' || !finalMatch.winnerId) {
      return;
    }
    if (thirdPlaceMatch && thirdPlaceMatch.status !== 'finished') {
      return;
    }

    const finalWinnerId = finalMatch.winnerId;
    const finalLoserId =
      finalMatch.player1Id === finalWinnerId ? finalMatch.player2Id : finalMatch.player1Id;

    await prisma.$transaction(async (tx) => {
      await tx.tournamentParticipant.updateMany({
        where: { tournamentId: input.tournamentId, playerId: finalWinnerId },
        data: { finalPlacement: 1, status: 'registered' },
      });
      if (finalLoserId) {
        await tx.tournamentParticipant.updateMany({
          where: { tournamentId: input.tournamentId, playerId: finalLoserId },
          data: { finalPlacement: 2, status: 'eliminated' },
        });
      }
      if (thirdPlaceMatch?.winnerId) {
        const thirdId = thirdPlaceMatch.winnerId;
        const fourthId =
          thirdPlaceMatch.player1Id === thirdId
            ? thirdPlaceMatch.player2Id
            : thirdPlaceMatch.player1Id;
        await tx.tournamentParticipant.updateMany({
          where: { tournamentId: input.tournamentId, playerId: thirdId },
          data: { finalPlacement: 3, status: 'eliminated' },
        });
        if (fourthId) {
          await tx.tournamentParticipant.updateMany({
            where: { tournamentId: input.tournamentId, playerId: fourthId },
            data: { finalPlacement: 4, status: 'eliminated' },
          });
        }
      }

      const tourney = await tx.tournament.findUnique({
        where: { id: input.tournamentId },
        select: { endsAt: true },
      });
      await tx.tournament.update({
        where: { id: input.tournamentId },
        data: {
          status: 'finished',
          winnerPlayerId: finalWinnerId,
          endsAt: tourney?.endsAt ?? new Date(),
        },
      });
    });
  }
}

registerMatchFinishedListener(({ matchId, winnerPlayerId }) =>
  TournamentsService.onMatchFinished({ matchId, winnerPlayerId })
);
