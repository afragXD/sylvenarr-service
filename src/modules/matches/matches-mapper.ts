import {
  type BattleSummary,
  getBattleStore,
  getSpectatorCount,
  toBattleSummary,
  toSpectatorBattleSummary,
} from '../../game/combat';
import { type DraftLimits, resolveTurnPlayerId, teamSize } from '../../game/draft/rules';
import type { DraftPick } from '../../game/draft/types';
import { type MatchRules, resolveMatchRules } from '../../game/matchRules';
import { prisma } from '../../shared/db';
import { mapBotMeta } from './bot-players';
import type { MatchesModel } from './model';

export type PickRow = {
  id: string;
  playerId: string;
  heroClassCode: string;
  row: number;
  pickOrder: number;
  source: 'draft' | 'preset';
  heroClass: { displayName: string; size: number };
};

export type TournamentGameRow = {
  gameNumber: number;
  tournamentMatch: {
    id: string;
    bestOf: number;
    round: { name: string };
    tournament: { id: string; slug: string; title: string };
  };
};

export type MatchRow = {
  id: string;
  status: MatchesModel.matchStatus;
  inviteCode: string;
  hostId: string;
  guestId: string | null;
  winnerPlayerId: string | null;
  fightingStartedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  rules: unknown;
  botDifficulty?: string | null;
  host: { id: string; displayName: string; avatarUrl: string | null; isBot?: boolean };
  guest: { id: string; displayName: string; avatarUrl: string | null; isBot?: boolean } | null;
  picks: PickRow[];
  tournamentGame?: TournamentGameRow | null;
};

export const tournamentGameInclude = {
  select: {
    gameNumber: true,
    tournamentMatch: {
      select: {
        id: true,
        bestOf: true,
        round: { select: { name: true } },
        tournament: { select: { id: true, slug: true, title: true } },
      },
    },
  },
} as const;

export const matchInclude = {
  host: { select: { id: true, displayName: true, avatarUrl: true, isBot: true } },
  guest: { select: { id: true, displayName: true, avatarUrl: true, isBot: true } },
  picks: {
    orderBy: { pickOrder: 'asc' as const },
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
  tournamentGame: tournamentGameInclude,
};

export function rulesOf(row: { rules: unknown }): MatchRules {
  return resolveMatchRules(row.rules);
}

export function draftLimitsOf(row: { rules: unknown }): DraftLimits {
  const rules = rulesOf(row);
  return {
    initialTeamSize: rules.initialTeamSize,
    maxRowSize: rules.maxRowSize,
    heroDupes: rules.heroDupes,
    bannedHeroCodes: rules.bannedHeroCodes,
  };
}

export function durationSeconds(startedAt: Date | null, finishedAt: Date | null): number | null {
  if (!startedAt || !finishedAt) {
    return null;
  }
  return Math.max(0, Math.floor((finishedAt.getTime() - startedAt.getTime()) / 1000));
}

export function mapTournamentContext(
  game: TournamentGameRow | null | undefined
): MatchesModel.matchTournamentContext | null {
  if (!game) {
    return null;
  }
  return {
    tournamentId: game.tournamentMatch.tournament.id,
    tournamentSlug: game.tournamentMatch.tournament.slug,
    tournamentTitle: game.tournamentMatch.tournament.title,
    tournamentMatchId: game.tournamentMatch.id,
    roundName: game.tournamentMatch.round.name,
    gameNumber: game.gameNumber,
    bestOf: game.tournamentMatch.bestOf,
  };
}

function draftEntryOf(picks: ReadonlyArray<DraftPick>, playerId: string): MatchesModel.draftEntry {
  const own = picks.filter((pick) => pick.playerId === playerId);
  if (own.length === 0) {
    return 'empty';
  }
  if (own.some((pick) => pick.source === 'preset')) {
    return 'preset';
  }
  return 'draft';
}

function redactPicksForViewer(
  picks: ReadonlyArray<DraftPick>,
  status: MatchesModel.matchStatus,
  viewerId: string | null | undefined
): DraftPick[] {
  if (status !== 'drafting') {
    return [...picks];
  }
  const presetOwners = new Set(
    picks.filter((pick) => pick.source === 'preset').map((pick) => pick.playerId)
  );
  return picks.map((pick) => {
    if (!presetOwners.has(pick.playerId)) {
      return pick;
    }
    if (viewerId && pick.playerId === viewerId) {
      return pick;
    }
    return {
      ...pick,
      heroClassCode: '',
      displayName: 'Скрыто',
    };
  });
}

export function toDraftPicks(picks: ReadonlyArray<PickRow>): DraftPick[] {
  return picks.map((pick) => ({
    id: pick.id,
    playerId: pick.playerId,
    heroClassCode: pick.heroClassCode,
    displayName: pick.heroClass.displayName,
    size: pick.heroClass.size,
    row: pick.row,
    pickOrder: pick.pickOrder,
    source: pick.source ?? 'draft',
  }));
}

/**
 * Преобразует матч из БД в DTO с draft (+ battle при наличии).
 */
export function mapMatchDto(
  row: MatchRow,
  battle: BattleSummary | null = null,
  viewerId: string | null = null
): MatchesModel.match {
  const picks = toDraftPicks(row.picks);
  const visible = redactPicksForViewer(picks, row.status, viewerId);
  const rules = rulesOf(row);
  const limits = draftLimitsOf(row);
  const guestId = row.guestId ?? '';
  const hostSize = teamSize(picks, row.hostId);
  const guestSize = guestId ? teamSize(picks, guestId) : 0;
  const turnPlayerId =
    row.status === 'drafting' && row.guestId
      ? resolveTurnPlayerId(picks, row.hostId, row.guestId, limits)
      : null;
  const rawRules =
    typeof row.rules === 'object' && row.rules !== null
      ? (row.rules as Record<string, unknown>)
      : {};
  const hostPresetName =
    typeof rawRules.hostPresetName === 'string' ? rawRules.hostPresetName : null;
  const guestPresetName =
    typeof rawRules.guestPresetName === 'string' ? rawRules.guestPresetName : null;

  const isParticipant = Boolean(viewerId && (viewerId === row.hostId || viewerId === row.guestId));
  const viewerRole: 'participant' | 'spectator' = isParticipant ? 'participant' : 'spectator';

  return {
    id: row.id,
    status: row.status,
    inviteCode: isParticipant ? row.inviteCode : '',
    host: row.host,
    guest: row.guest,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    winnerPlayerId: row.winnerPlayerId,
    durationSeconds: durationSeconds(row.fightingStartedAt, row.finishedAt),
    myRating: null,
    spectatorCount: getSpectatorCount(row.id),
    viewerRole,
    tournamentContext: mapTournamentContext(row.tournamentGame),
    bot: mapBotMeta(row.botDifficulty),
    rules,
    draft: {
      turnPlayerId,
      hostPicks: visible.filter((pick) => pick.playerId === row.hostId),
      guestPicks: guestId ? visible.filter((pick) => pick.playerId === guestId) : [],
      hostSize,
      guestSize,
      initialTeamSize: rules.initialTeamSize,
      hostEntry: draftEntryOf(picks, row.hostId),
      guestEntry: guestId ? draftEntryOf(picks, guestId) : 'empty',
      hostPresetName,
      guestPresetName,
    },
    battle,
  };
}

async function loadMyRating(
  matchId: string,
  playerId: string
): Promise<MatchesModel.matchMyRating | null> {
  const entry = await prisma.ratingEntry.findFirst({
    where: { matchId, playerId },
    select: { ptsBefore: true, ptsAfter: true, ptsDelta: true },
  });
  if (!entry || entry.ptsBefore === null || entry.ptsAfter === null || entry.ptsDelta === null) {
    return null;
  }
  return {
    ptsBefore: entry.ptsBefore,
    ptsAfter: entry.ptsAfter,
    ptsDelta: entry.ptsDelta,
  };
}

/**
 * DTO матча с подгрузкой battle state из store и рейтинга зрителя.
 */
export async function mapMatchWithBattleDto(
  row: MatchRow,
  viewerId: string | null = null
): Promise<MatchesModel.match> {
  const isParticipant = Boolean(viewerId && (viewerId === row.hostId || viewerId === row.guestId));
  let battle: BattleSummary | null = null;
  if (row.status === 'fighting' || row.status === 'finished') {
    const state = await getBattleStore().get(row.id);
    if (state) {
      battle = isParticipant ? toBattleSummary(state) : toSpectatorBattleSummary(state);
    }
  }
  const match = mapMatchDto(row, battle, viewerId);
  if (row.status === 'finished' && isParticipant && viewerId) {
    match.myRating = await loadMyRating(row.id, viewerId);
  }
  return match;
}
