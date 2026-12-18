import { mulberry32 } from '../combat/test/seededRandom';
import type { BattleRules } from '../combat/types';
import {
  generateRandomTeam,
  listPlayableHeroCodes,
  loadBuiltInSquads,
  loadHeroCatalog,
} from './catalog';
import { runBattle } from './runner';
import type {
  BalancePatch,
  BalanceTier,
  BattleRunResult,
  BotPolicyName,
  FairMode,
  HeroBalanceRow,
  MatchupEdge,
  RosterMode,
  SquadSpec,
  TeamSlotSpec,
  TournamentReport,
  TournamentSingleReport,
} from './types';

type HeroAccumulator = {
  code: string;
  displayName: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  totalRounds: number;
  totalDamage: number;
  totalHeal: number;
  survivals: number;
};

type MatchupAccumulator = {
  games: number;
  wins: number;
};

/** 95% доверительный интервал Вилсона для доли побед. */
function wilsonInterval(wins: number, games: number): { low: number; high: number } {
  if (games <= 0) {
    return { low: 0, high: 0 };
  }
  const z = 1.96;
  const p = wins / games;
  const denom = 1 + (z * z) / games;
  const center = (p + (z * z) / (2 * games)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * games)) / games)) / denom;
  return {
    low: Math.max(0, Math.round((center - half) * 1000) / 10),
    high: Math.min(100, Math.round((center + half) * 1000) / 10),
  };
}

function classifyTier(winRatePct: number): BalanceTier {
  if (winRatePct >= 60) {
    return 'OP';
  }
  if (winRatePct >= 55) {
    return 'Strong';
  }
  if (winRatePct >= 45) {
    return 'Balanced';
  }
  if (winRatePct >= 40) {
    return 'Weak';
  }
  return 'UP';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function recordBattleIntoStats(
  result: BattleRunResult,
  hostSlots: ReadonlyArray<TeamSlotSpec>,
  guestSlots: ReadonlyArray<TeamSlotSpec>,
  heroAcc: Map<string, HeroAccumulator>,
  matchupAcc: Map<string, MatchupAccumulator>,
  catalog: ReturnType<typeof loadHeroCatalog>
): void {
  const hostUnique = new Set(hostSlots.map((s) => s.heroClassCode));
  const guestUnique = new Set(guestSlots.map((s) => s.heroClassCode));

  // Учитываем результат на уровне каждого юнита (если дубли — каждый слот даёт вклад в статы).
  for (const unit of result.unitStats) {
    let acc = heroAcc.get(unit.heroClassCode);
    if (!acc) {
      acc = {
        code: unit.heroClassCode,
        displayName: catalog.get(unit.heroClassCode)?.displayName ?? unit.displayName,
        games: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        totalRounds: 0,
        totalDamage: 0,
        totalHeal: 0,
        survivals: 0,
      };
      heroAcc.set(unit.heroClassCode, acc);
    }
    acc.games += 1;
    acc.totalRounds += result.rounds;
    acc.totalDamage += unit.damageDealt;
    acc.totalHeal += unit.healingDone;
    if (unit.survived) {
      acc.survivals += 1;
    }
    if (result.winnerSide === null) {
      acc.draws += 1;
    } else if (result.winnerSide === unit.team) {
      acc.wins += 1;
    } else {
      acc.losses += 1;
    }
  }

  // Матрица контрпиков (только для 1v1 или незеркальных пар классов).
  if (hostUnique.size === 1 && guestUnique.size === 1) {
    const a = [...hostUnique][0]!;
    const b = [...guestUnique][0]!;
    if (a !== b) {
      const keyAB = `${a}|${b}`;
      const keyBA = `${b}|${a}`;
      const edgeAB = matchupAcc.get(keyAB) ?? { games: 0, wins: 0 };
      const edgeBA = matchupAcc.get(keyBA) ?? { games: 0, wins: 0 };
      edgeAB.games += 1;
      edgeBA.games += 1;
      if (result.winnerSide === 0) {
        edgeAB.wins += 1;
      } else if (result.winnerSide === 1) {
        edgeBA.wins += 1;
      }
      matchupAcc.set(keyAB, edgeAB);
      matchupAcc.set(keyBA, edgeBA);
    }
  }
}

function finalizeHeroRows(heroAcc: Map<string, HeroAccumulator>): HeroBalanceRow[] {
  const rows: HeroBalanceRow[] = [];
  for (const acc of heroAcc.values()) {
    const winRate = acc.games > 0 ? round1((acc.wins / acc.games) * 100) : 0;
    const ci = wilsonInterval(acc.wins, acc.games);
    rows.push({
      code: acc.code,
      displayName: acc.displayName,
      games: acc.games,
      wins: acc.wins,
      losses: acc.losses,
      draws: acc.draws,
      winRate,
      ciLow: ci.low,
      ciHigh: ci.high,
      avgRounds: acc.games > 0 ? round1(acc.totalRounds / acc.games) : 0,
      avgDamage: acc.games > 0 ? Math.round(acc.totalDamage / acc.games) : 0,
      avgHeal: acc.games > 0 ? Math.round(acc.totalHeal / acc.games) : 0,
      survivalRate: acc.games > 0 ? round1((acc.survivals / acc.games) * 100) : 0,
      tier: classifyTier(winRate),
    });
  }
  rows.sort((a, b) => b.winRate - a.winRate || b.wins - a.wins || a.code.localeCompare(b.code));
  return rows;
}

function finalizeHardestMatchups(matchupAcc: Map<string, MatchupAccumulator>): MatchupEdge[] {
  const edges: MatchupEdge[] = [];
  for (const [key, acc] of matchupAcc.entries()) {
    if (acc.games < 2) {
      continue;
    }
    const [heroCode, opponentCode] = key.split('|');
    const winRate = round1((acc.wins / acc.games) * 100);
    if (winRate >= 80 || winRate <= 20) {
      edges.push({
        heroCode: heroCode!,
        opponentCode: opponentCode!,
        games: acc.games,
        wins: acc.wins,
        winRate,
      });
    }
  }
  edges.sort((a, b) => Math.abs(b.winRate - 50) - Math.abs(a.winRate - 50) || b.games - a.games);
  return edges.slice(0, 20);
}

export type TournamentOptions = {
  readonly mode: '1v1' | '2v2' | '3v3' | '4v4' | '8v8' | 'squads';
  readonly runs?: number;
  readonly seed?: number;
  readonly policy?: BotPolicyName;
  readonly fairMode?: FairMode;
  readonly rosterMode?: RosterMode;
  readonly heroes?: ReadonlyArray<string>;
  readonly squads?: ReadonlyArray<SquadSpec>;
  readonly rules?: Partial<BattleRules>;
  readonly patch?: BalancePatch;
};

function teamSizeFromMode(mode: TournamentOptions['mode']): number {
  switch (mode) {
    case '1v1':
      return 1;
    case '2v2':
      return 2;
    case '3v3':
      return 3;
    case '4v4':
      return 4;
    case '8v8':
      return 8;
    default:
      return 4;
  }
}

/**
 * Запускает один прогон турнира в фиксированном режиме экономики (`fairEnabled`).
 */
export function runSingleTournament(
  options: TournamentOptions,
  fairEnabled: boolean
): TournamentSingleReport {
  const startedAt = performance.now();
  const policy = options.policy ?? 'tactical';
  const rosterMode = options.rosterMode ?? 'mixed';
  const baseSeed = options.seed ?? 2026;
  const catalog = loadHeroCatalog(options.patch);
  const pool =
    options.heroes && options.heroes.length > 0 ? [...options.heroes] : listPlayableHeroCodes();

  const heroAcc = new Map<string, HeroAccumulator>();
  const matchupAcc = new Map<string, MatchupAccumulator>();
  const rules: Partial<BattleRules> = { ...(options.rules ?? {}), fairEnabled };

  let totalGames = 0;
  let draws = 0;
  let totalRounds = 0;
  let anomaliesCount = 0;
  let nextSeed = baseSeed;

  const squadStats = new Map<
    string,
    { id: string; label: string; games: number; wins: number; losses: number; draws: number }
  >();

  const executePair = (
    host: ReadonlyArray<TeamSlotSpec>,
    guest: ReadonlyArray<TeamSlotSpec>,
    hostSquadId?: string,
    guestSquadId?: string
  ) => {
    const pair: ReadonlyArray<{
      h: ReadonlyArray<TeamSlotSpec>;
      g: ReadonlyArray<TeamSlotSpec>;
      hId?: string;
      gId?: string;
    }> = [
      { h: host, g: guest, hId: hostSquadId, gId: guestSquadId },
      { h: guest, g: host, hId: guestSquadId, gId: hostSquadId },
    ];

    for (const match of pair) {
      const seed = nextSeed;
      nextSeed += 1;
      const res = runBattle({
        host: match.h,
        guest: match.g,
        rules,
        seed,
        hostPolicy: policy,
        guestPolicy: policy,
        patch: options.patch,
      });
      totalGames += 1;
      totalRounds += res.rounds;
      if (res.winnerSide === null) {
        draws += 1;
      }
      anomaliesCount += res.violations.length;
      recordBattleIntoStats(res, match.h, match.g, heroAcc, matchupAcc, catalog);

      if (match.hId && match.gId) {
        const hs = squadStats.get(match.hId);
        const gs = squadStats.get(match.gId);
        if (hs && gs) {
          hs.games += 1;
          gs.games += 1;
          if (res.winnerSide === 0) {
            hs.wins += 1;
            gs.losses += 1;
          } else if (res.winnerSide === 1) {
            gs.wins += 1;
            hs.losses += 1;
          } else {
            hs.draws += 1;
            gs.draws += 1;
          }
        }
      }
    }
  };

  if (options.mode === '1v1') {
    const pairsPerMatchup = Math.max(1, options.runs ?? 1);
    for (let i = 0; i < pool.length; i += 1) {
      for (let j = i + 1; j < pool.length; j += 1) {
        const a: TeamSlotSpec[] = [{ heroClassCode: pool[i]! }];
        const b: TeamSlotSpec[] = [{ heroClassCode: pool[j]! }];
        for (let r = 0; r < pairsPerMatchup; r += 1) {
          executePair(a, b);
        }
      }
    }
  } else if (options.mode === 'squads') {
    const squads =
      options.squads && options.squads.length > 0 ? options.squads : loadBuiltInSquads();
    for (const squad of squads) {
      squadStats.set(squad.id, {
        id: squad.id,
        label: squad.label,
        games: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      });
    }
    const pairsPerMatchup = Math.max(1, options.runs ?? 2);
    for (let i = 0; i < squads.length; i += 1) {
      for (let j = i + 1; j < squads.length; j += 1) {
        for (let r = 0; r < pairsPerMatchup; r += 1) {
          executePair(squads[i]!.slots, squads[j]!.slots, squads[i]!.id, squads[j]!.id);
        }
      }
    }
  } else {
    // Командные форматы 2v2 / 3v3 / 4v4 / 8v8.
    const teamSize = teamSizeFromMode(options.mode);
    const pairCount = Math.max(1, options.runs ?? 30);
    const rng = mulberry32(baseSeed ^ 0x9e3779b9);

    for (let p = 0; p < pairCount; p += 1) {
      const host = generateRandomTeam({ teamSize, pool, catalog, rosterMode, rng });
      const guest = generateRandomTeam({ teamSize, pool, catalog, rosterMode, rng });
      if (host.length === 0 || guest.length === 0) {
        continue;
      }
      executePair(host, guest);
    }
  }

  const squadRows =
    options.mode === 'squads'
      ? [...squadStats.values()]
          .map((s) => ({
            ...s,
            winRate: s.games > 0 ? round1((s.wins / s.games) * 100) : 0,
          }))
          .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins)
      : undefined;

  return {
    mode: options.mode,
    fairEnabled,
    rosterMode,
    policy,
    totalGames,
    draws,
    avgRounds: totalGames > 0 ? round1(totalRounds / totalGames) : 0,
    anomaliesCount,
    elapsedMs: Math.round(performance.now() - startedAt),
    heroes: finalizeHeroRows(heroAcc),
    ...(squadRows ? { squads: squadRows } : {}),
    hardestMatchups: finalizeHardestMatchups(matchupAcc),
  };
}

/**
 * Запускает баланс-турнир в режиме `fairMode: 'off' | 'on' | 'both'`.
 */
export function runTournament(options: TournamentOptions): TournamentReport {
  const fairMode = options.fairMode ?? 'off';
  const off =
    fairMode === 'off' || fairMode === 'both' ? runSingleTournament(options, false) : undefined;
  const on =
    fairMode === 'on' || fairMode === 'both' ? runSingleTournament(options, true) : undefined;
  return { fairMode, off, on };
}
