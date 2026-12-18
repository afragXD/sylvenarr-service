export { runAbPatchComparison } from './ab';
export { chooseBotAction } from './bot';
export {
  buildDraftPicks,
  DEFAULT_SIM_RULES,
  generateRandomTeam,
  listPlayableHeroCodes,
  loadBuiltInSquads,
  loadHeroCatalog,
  parseTeamSpec,
  preferredRowForClass,
  resolveBattleRules,
} from './catalog';
export {
  formatAbDiffMarkdown,
  formatFuzzMarkdown,
  formatMatchSeriesMarkdown,
  formatTournamentMarkdown,
} from './format';
export { type FuzzOptions, generateRegressionTestCode, runFuzzSuite } from './fuzz';
export { checkBattleInvariants } from './invariants';
export { runBattle } from './runner';
export { applySimUnitPatch, SimSessionManager } from './session';
export {
  runSingleTournament,
  runTournament,
  type TournamentOptions,
} from './tournament';
export type {
  AbDiffReport,
  AbHeroDelta,
  BalancePatch,
  BalanceTier,
  BattleRunResult,
  BotPolicyName,
  FairMode,
  FuzzFinding,
  FuzzReport,
  HeroBalanceRow,
  HeroStatOverride,
  InvariantViolation,
  MatchPairSpec,
  MatchupEdge,
  ReplayStep,
  RosterMode,
  SimActionInput,
  SimBattleConfig,
  SimUnitPatch,
  SquadSpec,
  TeamSlotSpec,
  TournamentReport,
  TournamentSingleReport,
  UnitBattleTelemetry,
} from './types';
