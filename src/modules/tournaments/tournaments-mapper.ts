import { randomBytes } from 'node:crypto';

import { getSpectatorCount } from '../../game/combat';
import { DEFAULT_MATCH_RULES, type MatchRules, resolveMatchRules } from '../../game/matchRules';
import { prisma } from '../../shared/db';
import type { Prisma } from '../../shared/generated/prisma/client';
import type { TournamentsModel } from './model';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

export function withTournamentMatchLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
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

export function generateTournamentInviteCode(length = 8): string {
  const bytes = randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    const byte = bytes[i] ?? 0;
    code += INVITE_ALPHABET[byte % INVITE_ALPHABET.length] ?? 'A';
  }
  return code;
}

export function slugifyTitle(title: string): string {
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

export async function createUniqueSlug(title: string): Promise<string> {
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

export function parseOptionalDate(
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

export function defaultTournamentRules(input?: Partial<MatchRules>): Partial<MatchRules> {
  return {
    ...DEFAULT_MATCH_RULES,
    rated: false,
    allowDrawOffer: false,
    spectatorsAllowed: true,
    presetsAllowed: true,
    ...input,
  };
}

export const playerBriefSelect = {
  id: true,
  displayName: true,
  avatarUrl: true,
  pts: true,
} as const;

export const simplePlayerSelect = {
  id: true,
  displayName: true,
  avatarUrl: true,
} as const;

export const tournamentDetailInclude = {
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

export type TournamentDetailRow = Prisma.TournamentGetPayload<{
  include: typeof tournamentDetailInclude;
}>;

export type ViewerContext = {
  readonly playerId: string | null;
  readonly isStaff: boolean;
};

export function mapDetail(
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
