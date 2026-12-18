import { mulberry32 } from '../combat/test/seededRandom';
import { generateRandomTeam, listPlayableHeroCodes, loadHeroCatalog } from './catalog';
import { runBattle } from './runner';
import type {
  BalancePatch,
  BotPolicyName,
  FairMode,
  FuzzFinding,
  FuzzReport,
  ReplayStep,
  RosterMode,
  SimBattleConfig,
} from './types';

export type FuzzOptions = {
  readonly runs?: number;
  readonly seed?: number;
  readonly fairMode?: FairMode;
  readonly patch?: BalancePatch;
  readonly maxSteps?: number;
};

/**
 * Генерирует готовый `bun test` код, воспроизводящий бой шаг за шагом через `withSeed`.
 */
export function generateRegressionTestCode(
  config: SimBattleConfig,
  replay: ReadonlyArray<ReplayStep>,
  title = 'repro-sim-bug'
): string {
  const hostJson = JSON.stringify(config.host);
  const guestJson = JSON.stringify(config.guest);
  const rulesJson = JSON.stringify(config.rules ?? {});
  const stepsJson = JSON.stringify(
    replay.map((step) => step.input),
    null,
    2
  );

  return `import { describe, expect, test } from 'bun:test';

import { applyAction, createBattleState } from './engine';
import { withSeed } from './test/seededRandom';
import { buildDraftPicks, checkBattleInvariants, loadHeroCatalog, resolveBattleRules } from '../sim';

describe('${title}', () => {
  test('seed=${config.seed} воспроизводится без нарушений инвариантов', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules(${rulesJson});
    const picks = buildDraftPicks({
      hostPlayerId: 'sim_host',
      guestPlayerId: 'sim_guest',
      host: ${hostJson},
      guest: ${guestJson},
      catalog,
      maxRowSize: rules.maxRowSize,
    });
    const actions = ${stepsJson} as const;

    withSeed(${config.seed}, () => {
      const state = createBattleState({
        matchId: 'repro_${config.seed}',
        hostPlayerId: 'sim_host',
        guestPlayerId: 'sim_guest',
        picks,
        heroes: catalog,
        rules,
      });
      for (let i = 0; i < actions.length; i += 1) {
        const res = applyAction(state, actions[i]!);
        expect(res.ok).toBe(true);
        expect(checkBattleInvariants(state, i + 1)).toEqual([]);
      }
    });
  });
});
`;
}

/**
 * Фаззинг боевого движка: прогоняет разнообразные составы (unique/dupes/mono),
 * политики (random/tactical), уровни и режимы ярмарки для поиска крашей и инвариантных багов.
 */
export function runFuzzSuite(options: FuzzOptions = {}): FuzzReport {
  const startedAt = performance.now();
  const runs = Math.max(1, options.runs ?? 100);
  const baseSeed = options.seed ?? 202601;
  const fairMode = options.fairMode ?? 'both';
  const rng = mulberry32(baseSeed ^ 0x51f15e);
  const catalog = loadHeroCatalog(options.patch);
  const pool = listPlayableHeroCodes();

  const teamSizes = [1, 2, 3, 4, 6] as const;
  const startLevels = [1, 1, 5, 10, 15] as const;
  const rosterModes: ReadonlyArray<RosterMode> = ['unique', 'dupes', 'mono'];
  const policies: ReadonlyArray<BotPolicyName> = ['random', 'tactical'];

  const findingsMap = new Map<string, FuzzFinding>();
  let completedGames = 0;
  let failedGames = 0;
  let totalViolations = 0;

  for (let i = 0; i < runs; i += 1) {
    const teamSize = teamSizes[Math.floor(rng() * teamSizes.length)]!;
    const rosterMode = rosterModes[Math.floor(rng() * rosterModes.length)]!;
    const startingLevel = startLevels[Math.floor(rng() * startLevels.length)]!;
    const hostPolicy = policies[Math.floor(rng() * policies.length)]!;
    const guestPolicy = policies[Math.floor(rng() * policies.length)]!;
    const fairEnabled = fairMode === 'both' ? i % 2 === 1 : fairMode === 'on';

    const host = generateRandomTeam({ teamSize, pool, catalog, rosterMode, rng });
    const guest = generateRandomTeam({ teamSize, pool, catalog, rosterMode, rng });
    const battleSeed = baseSeed + i;

    const config: SimBattleConfig = {
      matchId: `fuzz_${battleSeed}`,
      host,
      guest,
      seed: battleSeed,
      hostPolicy,
      guestPolicy,
      maxSteps: options.maxSteps ?? 500,
      patch: options.patch,
      recordReplay: true,
      rules: {
        startingLevel,
        fairEnabled,
        fairFrequency: 3,
      },
    };

    const result = runBattle(config);
    if (result.violations.length === 0) {
      completedGames += 1;
      continue;
    }

    failedGames += 1;
    totalViolations += result.violations.length;

    const first = result.violations[0]!;
    const sig = `${first.code}|${first.heroClassCode ?? 'none'}|${first.message.replace(/\d+/g, '#')}`;
    const existing = findingsMap.get(sig);
    if (existing) {
      findingsMap.set(sig, { ...existing, count: existing.count + 1 });
    } else {
      findingsMap.set(sig, {
        signature: sig,
        code: first.code,
        count: 1,
        sampleMessage: first.message,
        sampleHeroClassCode: first.heroClassCode,
        sampleSeed: battleSeed,
        sampleConfig: config,
        sampleReplay: result.replay ?? [],
      });
    }
  }

  const findings = [...findingsMap.values()].sort((a, b) => b.count - a.count);

  return {
    runs,
    fairMode,
    completedGames,
    failedGames,
    totalViolations,
    elapsedMs: Math.round(performance.now() - startedAt),
    findings,
  };
}
