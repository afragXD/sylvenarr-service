import { runSingleTournament, type TournamentOptions } from './tournament';
import type { AbDiffReport, AbHeroDelta, BalancePatch } from './types';

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * A/B сравнение базовых статов против баланс-патча на идентичных сидах и составах.
 */
export function runAbPatchComparison(input: {
  readonly patch: BalancePatch;
  readonly mode: TournamentOptions['mode'];
  readonly runs?: number;
  readonly seed?: number;
  readonly policy?: TournamentOptions['policy'];
  readonly fairEnabled?: boolean;
  readonly rosterMode?: TournamentOptions['rosterMode'];
  readonly heroes?: ReadonlyArray<string>;
  readonly squads?: TournamentOptions['squads'];
  readonly rules?: TournamentOptions['rules'];
}): AbDiffReport {
  const startedAt = performance.now();
  const fairEnabled = input.fairEnabled ?? false;

  const baseOptions: TournamentOptions = {
    mode: input.mode,
    runs: input.runs,
    seed: input.seed ?? 2026,
    policy: input.policy ?? 'tactical',
    rosterMode: input.rosterMode ?? 'mixed',
    heroes: input.heroes,
    squads: input.squads,
    rules: input.rules,
  };

  const baseline = runSingleTournament(baseOptions, fairEnabled);
  const candidate = runSingleTournament({ ...baseOptions, patch: input.patch }, fairEnabled);

  const patchMap = new Map(candidate.heroes.map((h) => [h.code, h]));
  const deltas: AbHeroDelta[] = [];

  for (const baseHero of baseline.heroes) {
    const patchHero = patchMap.get(baseHero.code);
    if (!patchHero) {
      continue;
    }
    deltas.push({
      code: baseHero.code,
      displayName: baseHero.displayName,
      baseWinRate: baseHero.winRate,
      patchWinRate: patchHero.winRate,
      deltaWinRate: round1(patchHero.winRate - baseHero.winRate),
      baseAvgRounds: baseHero.avgRounds,
      patchAvgRounds: patchHero.avgRounds,
      baseTier: baseHero.tier,
      patchTier: patchHero.tier,
    });
  }

  deltas.sort(
    (a, b) => Math.abs(b.deltaWinRate) - Math.abs(a.deltaWinRate) || a.code.localeCompare(b.code)
  );

  return {
    patchName: input.patch.name ?? 'custom-patch',
    mode: input.mode,
    fairEnabled,
    totalGamesPerArm: baseline.totalGames,
    elapsedMs: Math.round(performance.now() - startedAt),
    deltas,
  };
}
