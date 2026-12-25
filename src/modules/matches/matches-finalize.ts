import {
  type BattleEndedMeta,
  type BattleState,
  buildResultSnapshot,
  type MatchResultSnapshot,
} from '../../game/combat';
import { prisma } from '../../shared/db';
import type { Prisma } from '../../shared/generated/prisma/client';
import {
  BOT_MASTER_DAILY_LIMIT,
  BOT_MASTER_PTS_CAP,
  computeBotMasterPtsChange,
  computePtsChange,
  isMasterBotMatchRulesRated,
} from '../rating/pts';
import { isBotDifficulty } from './bot-players';
import { cancelBotMatch } from './bot-runner';
import { durationSeconds, rulesOf } from './matches-mapper';
import type { MatchesModel } from './model';

export type MatchFinishedPayload = {
  readonly matchId: string;
  readonly winnerPlayerId: string | null;
};

export type MatchFinishedListener = (payload: MatchFinishedPayload) => Promise<void> | void;

const matchFinishedListeners = new Set<MatchFinishedListener>();

/**
 * Регистрирует обработчик завершения боя (например, продвижение сетки турнира).
 */
export function registerMatchFinishedListener(listener: MatchFinishedListener): () => void {
  matchFinishedListeners.add(listener);
  return () => {
    matchFinishedListeners.delete(listener);
  };
}

async function notifyMatchFinished(payload: MatchFinishedPayload): Promise<void> {
  for (const listener of matchFinishedListeners) {
    try {
      await listener(payload);
    } catch (error) {
      console.error('[matches] matchFinished listener failed', error);
    }
  }
}

/**
 * Завершает бой: сохраняет resultSnapshot, начисляет ПТС (StickyFingaz / PvE «Мастер») и уведомляет турнирную сетку.
 */
export async function finalizeBattleOutcome(input: {
  readonly matchId: string;
  readonly winnerPlayerId: string | null;
  readonly state: BattleState;
  readonly hostDisplayName: string;
  readonly guestDisplayName: string;
}): Promise<BattleEndedMeta | null> {
  cancelBotMatch(input.matchId);
  const match = await prisma.match.findUnique({
    where: { id: input.matchId },
    include: {
      host: { select: { id: true, pts: true, isBot: true } },
      guest: { select: { id: true, pts: true, isBot: true } },
    },
  });
  if (!match || !match.guestId || !match.guest) {
    return null;
  }
  const hostId = match.hostId;
  const guestId = match.guestId;
  const outcome =
    input.winnerPlayerId === null ? 'draw' : input.winnerPlayerId === hostId ? 'a_win' : 'b_win';
  const rules = rulesOf(match);
  const isBotMatch = Boolean(match.botDifficulty || match.guest.isBot || match.host.isBot);

  const allPicks = await prisma.matchPick.findMany({
    where: { matchId: input.matchId },
    orderBy: { pickOrder: 'asc' },
    select: {
      playerId: true,
      heroClassCode: true,
      row: true,
      pickOrder: true,
      source: true,
    },
  });
  const draftOrder = allPicks.map((pick) => ({
    pickOrder: pick.pickOrder,
    team: (pick.playerId === hostId ? 0 : 1) as 0 | 1,
    heroClassCode: pick.heroClassCode,
    row: pick.row,
    source: pick.source ?? ('draft' as const),
  }));
  const snapshot = buildResultSnapshot({
    state: input.state,
    hostDisplayName: input.hostDisplayName,
    guestDisplayName: input.guestDisplayName,
    draftOrder,
  });

  const picks = isBotMatch ? [] : allPicks;
  const pickIncrements = picks.map((pick) =>
    prisma.heroPickStat.upsert({
      where: {
        playerId_heroClassCode: {
          playerId: pick.playerId,
          heroClassCode: pick.heroClassCode,
        },
      },
      create: {
        playerId: pick.playerId,
        heroClassCode: pick.heroClassCode,
        pickCount: 1,
      },
      update: {
        pickCount: { increment: 1 },
      },
    })
  );

  const finishedAt = new Date();
  const finishOps = [
    prisma.match.update({
      where: { id: input.matchId },
      data: {
        status: 'finished',
        winnerPlayerId: input.winnerPlayerId,
        finishedAt,
        resultSnapshot: snapshot as unknown as Prisma.InputJsonValue,
      },
    }),
    ...pickIncrements,
    prisma.matchPick.deleteMany({ where: { matchId: input.matchId } }),
  ];

  if (isBotMatch) {
    const hostResult: 'win' | 'loss' | 'draw' =
      outcome === 'draw' ? 'draw' : outcome === 'a_win' ? 'win' : 'loss';
    let canAwardMasterPts =
      match.botDifficulty === 'master' &&
      hostResult !== 'draw' &&
      isMasterBotMatchRulesRated(rules) &&
      match.host.pts < BOT_MASTER_PTS_CAP;

    if (canAwardMasterPts) {
      const since24h = new Date(finishedAt.getTime() - 24 * 60 * 60 * 1000);
      const recentCount = await prisma.ratingEntry.count({
        where: {
          playerId: hostId,
          isBotMatch: true,
          createdAt: { gte: since24h },
        },
      });
      if (recentCount >= BOT_MASTER_DAILY_LIMIT) {
        canAwardMasterPts = false;
      }
    }

    if (!canAwardMasterPts) {
      await prisma.$transaction(finishOps);
      await notifyMatchFinished({
        matchId: input.matchId,
        winnerPlayerId: input.winnerPlayerId,
      });
      return {
        durationSeconds: durationSeconds(match.fightingStartedAt, finishedAt),
        ratings: [],
      };
    }

    const botChange = computeBotMasterPtsChange({
      playerPts: match.host.pts,
      outcome: hostResult,
    });

    await prisma.$transaction([
      ...finishOps,
      prisma.player.update({
        where: { id: hostId },
        data: { pts: botChange.ptsAfter },
      }),
      prisma.ratingEntry.create({
        data: {
          playerId: hostId,
          result: hostResult,
          matchId: input.matchId,
          ptsBefore: match.host.pts,
          ptsDelta: botChange.delta,
          ptsAfter: botChange.ptsAfter,
          isBotMatch: true,
        },
      }),
    ]);
    await notifyMatchFinished({
      matchId: input.matchId,
      winnerPlayerId: input.winnerPlayerId,
    });
    return {
      durationSeconds: durationSeconds(match.fightingStartedAt, finishedAt),
      ratings: [
        {
          playerId: hostId,
          ptsBefore: match.host.pts,
          ptsAfter: botChange.ptsAfter,
          ptsDelta: botChange.delta,
        },
      ],
    };
  }

  if (!rules.rated) {
    await prisma.$transaction(finishOps);
    await notifyMatchFinished({
      matchId: input.matchId,
      winnerPlayerId: input.winnerPlayerId,
    });
    return {
      durationSeconds: durationSeconds(match.fightingStartedAt, finishedAt),
      ratings: [],
    };
  }

  const change = computePtsChange({
    ptsA: match.host.pts,
    ptsB: match.guest.pts,
    outcome,
  });

  const hostResult = outcome === 'draw' ? 'draw' : outcome === 'a_win' ? 'win' : 'loss';
  const guestResult = outcome === 'draw' ? 'draw' : outcome === 'b_win' ? 'win' : 'loss';

  await prisma.$transaction([
    ...finishOps,
    prisma.player.update({
      where: { id: hostId },
      data: { pts: change.ptsAfterA },
    }),
    prisma.player.update({
      where: { id: guestId },
      data: { pts: change.ptsAfterB },
    }),
    prisma.ratingEntry.create({
      data: {
        playerId: hostId,
        result: hostResult,
        matchId: input.matchId,
        ptsBefore: match.host.pts,
        ptsDelta: change.deltaA,
        ptsAfter: change.ptsAfterA,
      },
    }),
    prisma.ratingEntry.create({
      data: {
        playerId: guestId,
        result: guestResult,
        matchId: input.matchId,
        ptsBefore: match.guest.pts,
        ptsDelta: change.deltaB,
        ptsAfter: change.ptsAfterB,
      },
    }),
  ]);
  await notifyMatchFinished({
    matchId: input.matchId,
    winnerPlayerId: input.winnerPlayerId,
  });
  return {
    durationSeconds: durationSeconds(match.fightingStartedAt, finishedAt),
    ratings: [
      {
        playerId: hostId,
        ptsBefore: match.host.pts,
        ptsAfter: change.ptsAfterA,
        ptsDelta: change.deltaA,
      },
      {
        playerId: guestId,
        ptsBefore: match.guest.pts,
        ptsAfter: change.ptsAfterB,
        ptsDelta: change.deltaB,
      },
    ],
  };
}

function parseResultSnapshot(value: unknown): MatchResultSnapshot | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const snap = value as Partial<MatchResultSnapshot>;
  if (!snap.host || !snap.guest || !Array.isArray(snap.log)) {
    return null;
  }
  return snap as MatchResultSnapshot;
}

function unitFromPick(pick: {
  id: string;
  heroClassCode: string;
  row: number;
  heroClass: { displayName: string };
}): MatchesModel.matchHistoryUnit {
  return {
    pickId: pick.id,
    heroClassCode: pick.heroClassCode,
    displayName: pick.heroClass.displayName,
    row: pick.row,
    column: 0,
    maxHp: 0,
    health: 0,
    alive: true,
    damage: 0,
    armor: 0,
    initiative: 0,
    lvl: 1,
  };
}

/**
 * История завершённых матчей игрока.
 */
export async function listPlayerMatchHistory(
  playerId: string
): Promise<MatchesModel.matchHistoryItem[]> {
  const rows = await prisma.match.findMany({
    where: {
      status: 'finished',
      OR: [{ hostId: playerId }, { guestId: playerId }],
    },
    orderBy: { finishedAt: 'desc' },
    take: 50,
    include: {
      host: { select: { id: true, displayName: true, avatarUrl: true } },
      guest: { select: { id: true, displayName: true, avatarUrl: true } },
    },
  });

  return rows.map((row) => {
    const isHost = row.hostId === playerId;
    const opponent = isHost ? row.guest : row.host;
    let result: 'win' | 'loss' | 'draw' = 'draw';
    if (row.winnerPlayerId === playerId) {
      result = 'win';
    } else if (row.winnerPlayerId) {
      result = 'loss';
    }
    return {
      id: row.id,
      result,
      opponentName: opponent?.displayName ?? '—',
      opponentAvatarUrl: opponent?.avatarUrl ?? null,
      finishedAt: (row.finishedAt ?? row.updatedAt).toISOString(),
      durationSeconds: durationSeconds(row.fightingStartedAt, row.finishedAt),
      isBotMatch: Boolean(row.botDifficulty),
      botDifficulty: isBotDifficulty(row.botDifficulty) ? row.botDifficulty : null,
    };
  });
}

/**
 * Детали завершённого матча для участника.
 */
export async function getPlayerMatchHistoryDetail(
  playerId: string,
  matchId: string
): Promise<
  | { ok: true; detail: MatchesModel.matchHistoryDetail }
  | { ok: false; message: string; status: 403 | 404 }
> {
  const row = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      host: { select: { id: true, displayName: true, avatarUrl: true } },
      guest: { select: { id: true, displayName: true, avatarUrl: true } },
    },
  });
  if (!row) {
    return { ok: false, message: 'Матч не найден', status: 404 };
  }
  if (row.hostId !== playerId && row.guestId !== playerId) {
    return { ok: false, message: 'Нет доступа к матчу', status: 403 };
  }
  if (row.status !== 'finished') {
    return { ok: false, message: 'Матч ещё не завершён', status: 404 };
  }

  const isHost = row.hostId === playerId;
  const opponent = isHost ? row.guest : row.host;
  let result: 'win' | 'loss' | 'draw' = 'draw';
  if (row.winnerPlayerId === playerId) {
    result = 'win';
  } else if (row.winnerPlayerId) {
    result = 'loss';
  }

  const snapshot = parseResultSnapshot(row.resultSnapshot);
  let hostUnits: MatchesModel.matchHistoryUnit[] = snapshot?.host.units ?? [];
  let guestUnits: MatchesModel.matchHistoryUnit[] = snapshot?.guest.units ?? [];
  if (!snapshot) {
    const picks = await prisma.matchPick.findMany({
      where: { matchId },
      orderBy: { pickOrder: 'asc' },
      include: { heroClass: { select: { code: true, displayName: true } } },
    });
    hostUnits = picks
      .filter((pick) => pick.playerId === row.hostId)
      .map((pick) => unitFromPick(pick));
    guestUnits = picks
      .filter((pick) => pick.playerId === row.guestId)
      .map((pick) => unitFromPick(pick));
  }

  return {
    ok: true,
    detail: {
      id: row.id,
      result,
      opponentName: opponent?.displayName ?? '—',
      opponentAvatarUrl: opponent?.avatarUrl ?? null,
      finishedAt: (row.finishedAt ?? row.updatedAt).toISOString(),
      durationSeconds: durationSeconds(row.fightingStartedAt, row.finishedAt),
      isBotMatch: Boolean(row.botDifficulty),
      botDifficulty: isBotDifficulty(row.botDifficulty) ? row.botDifficulty : null,
      stage: snapshot?.stage ?? null,
      outcome: snapshot?.outcome ?? null,
      hasSnapshot: snapshot !== null,
      log: snapshot?.log ?? [],
      host: {
        playerId: row.hostId,
        displayName: snapshot?.host.displayName ?? row.host.displayName,
        avatarUrl: row.host.avatarUrl,
        units: hostUnits,
      },
      guest: {
        playerId: row.guestId ?? '',
        displayName: snapshot?.guest.displayName ?? row.guest?.displayName ?? '—',
        avatarUrl: row.guest?.avatarUrl ?? null,
        units: guestUnits,
      },
    },
  };
}
