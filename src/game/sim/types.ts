import type { AbilitySlot, BattleAction, BattleRules, HeroClassStats } from '../combat/types';

/** Поддерживаемые политики ботов для авто-симуляции и PvE. */
export type BotPolicyName = 'random' | 'tactical' | 'master';

/** Дополнительные параметры выбора хода бота (для живых PvE-матчей). */
export type BotChooseOptions = {
  /** Если задан — бот выбирает действие строго для этого игрока (критично в фазе perks). */
  readonly botPlayerId?: string;
  /** Максимальный бюджет времени (мс) для поискового ИИ `master`. */
  readonly maxThinkMs?: number;
};

/** Режим генерации составов отрядов в командных турнирах. */
export type RosterMode = 'unique' | 'dupes' | 'mono' | 'mixed';

/** Режим экономики (ярмарка, перки, предметы). */
export type FairMode = 'off' | 'on' | 'both';

/** Оверрайд базовых статов одного героя (для тестирования баланс-патчей до миграции). */
export type HeroStatOverride = Partial<Omit<HeroClassStats, 'code'>>;

/** JSON-описание баланс-патча: правки статов героев и/или правил боя. */
export type BalancePatch = {
  readonly name?: string;
  readonly heroes?: Readonly<Record<string, HeroStatOverride>>;
  readonly rules?: Partial<BattleRules>;
};

/** Слот героя в отряде. */
export type TeamSlotSpec = {
  readonly heroClassCode: string;
  readonly row?: 0 | 1;
};

/** Описание готового отряда (пресет, кастомный отряд или выгрузка из БД). */
export type SquadSpec = {
  readonly id: string;
  readonly label: string;
  readonly teamSize: number;
  readonly fairEnabled?: boolean;
  readonly slots: ReadonlyArray<TeamSlotSpec>;
};

/** Пара реальных отрядов из завершённого матча. */
export type MatchPairSpec = {
  readonly id: string;
  readonly label: string;
  readonly fairEnabled: boolean;
  readonly host: ReadonlyArray<TeamSlotSpec>;
  readonly guest: ReadonlyArray<TeamSlotSpec>;
};

/** Входные параметры одного действия в движке. */
export type SimActionInput = {
  readonly playerId: string;
  readonly unitId: string;
  readonly action: BattleAction;
  readonly targetId?: string;
  readonly slot?: AbilitySlot;
  readonly choice?: string;
  readonly itemCode?: number;
  readonly perkId?: string;
};

/** Конфигурация одного симулируемого боя. */
export type SimBattleConfig = {
  readonly matchId?: string;
  readonly host: ReadonlyArray<TeamSlotSpec>;
  readonly guest: ReadonlyArray<TeamSlotSpec>;
  readonly rules?: Partial<BattleRules>;
  readonly seed: number;
  readonly hostPolicy?: BotPolicyName;
  readonly guestPolicy?: BotPolicyName;
  readonly maxSteps?: number;
  readonly patch?: BalancePatch;
  readonly recordReplay?: boolean;
};

/** Зафиксированное нарушение инварианта или ошибка движка. */
export type InvariantViolation = {
  readonly code:
    | 'ENGINE_THROW'
    | 'NON_FINITE_STAT'
    | 'HP_OUT_OF_BOUNDS'
    | 'MANA_OUT_OF_BOUNDS'
    | 'ALIVE_HP_MISMATCH'
    | 'EMPTY_PENDING_PROMPT'
    | 'MISSING_ACTIVE_UNIT'
    | 'SOFTLOCK'
    | 'ACTION_REJECTED'
    | 'MAX_STEPS_EXCEEDED';
  readonly step: number;
  readonly stage: number;
  readonly message: string;
  readonly heroClassCode?: string;
  readonly unitId?: string;
};

/** Агрегированная телеметрия юнита за один бой. */
export type UnitBattleTelemetry = {
  readonly unitId: string;
  readonly team: 0 | 1;
  readonly heroClassCode: string;
  readonly displayName: string;
  readonly damageDealt: number;
  readonly healingDone: number;
  readonly kills: number;
  readonly survived: boolean;
  readonly actionsTaken: number;
  readonly finalHp: number;
  readonly maxHp: number;
};

/** Шаг реплея для воспроизведения боя. */
export type ReplayStep = {
  readonly step: number;
  readonly stage: number;
  readonly phase: string;
  readonly input: SimActionInput;
};

/** Результат прогона одного боя. */
export type BattleRunResult = {
  readonly seed: number;
  readonly outcome: 'ongoing' | 'host_win' | 'guest_win' | 'draw';
  readonly winnerSide: 0 | 1 | null;
  readonly rounds: number;
  readonly steps: number;
  readonly fairEnabled: boolean;
  readonly violations: ReadonlyArray<InvariantViolation>;
  readonly unitStats: ReadonlyArray<UnitBattleTelemetry>;
  readonly logTail: ReadonlyArray<string>;
  readonly replay?: ReadonlyArray<ReplayStep>;
};

/** Тир героя по винрейту в баланс-аудите. */
export type BalanceTier = 'OP' | 'Strong' | 'Balanced' | 'Weak' | 'UP';

/** Итоговая строка по одному герою в турнире. */
export type HeroBalanceRow = {
  readonly code: string;
  readonly displayName: string;
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly winRate: number;
  readonly ciLow: number;
  readonly ciHigh: number;
  readonly avgRounds: number;
  readonly avgDamage: number;
  readonly avgHeal: number;
  readonly survivalRate: number;
  readonly tier: BalanceTier;
};

/** Запись о матчапе (лучшие/худшие соперники). */
export type MatchupEdge = {
  readonly heroCode: string;
  readonly opponentCode: string;
  readonly games: number;
  readonly wins: number;
  readonly winRate: number;
};

/** Отчёт по турниру в одном режиме экономики. */
export type TournamentSingleReport = {
  readonly mode: '1v1' | '2v2' | '3v3' | '4v4' | '8v8' | 'squads';
  readonly fairEnabled: boolean;
  readonly rosterMode: RosterMode;
  readonly policy: BotPolicyName;
  readonly totalGames: number;
  readonly draws: number;
  readonly avgRounds: number;
  readonly anomaliesCount: number;
  readonly elapsedMs: number;
  readonly heroes: ReadonlyArray<HeroBalanceRow>;
  readonly squads?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly games: number;
    readonly wins: number;
    readonly losses: number;
    readonly draws: number;
    readonly winRate: number;
  }>;
  readonly hardestMatchups: ReadonlyArray<MatchupEdge>;
};

/** Полный отчёт турнира (один режим или сравнение без ярмарки vs с ярмаркой). */
export type TournamentReport = {
  readonly fairMode: FairMode;
  readonly off?: TournamentSingleReport;
  readonly on?: TournamentSingleReport;
};

/** Дельта по одному герою в A/B сравнении баланс-патча. */
export type AbHeroDelta = {
  readonly code: string;
  readonly displayName: string;
  readonly baseWinRate: number;
  readonly patchWinRate: number;
  readonly deltaWinRate: number;
  readonly baseAvgRounds: number;
  readonly patchAvgRounds: number;
  readonly baseTier: BalanceTier;
  readonly patchTier: BalanceTier;
};

/** Отчёт A/B сравнения патча. */
export type AbDiffReport = {
  readonly patchName: string;
  readonly mode: '1v1' | '2v2' | '3v3' | '4v4' | '8v8' | 'squads';
  readonly fairEnabled: boolean;
  readonly totalGamesPerArm: number;
  readonly elapsedMs: number;
  readonly deltas: ReadonlyArray<AbHeroDelta>;
};

/** Группировка найденных багов при фаззинге. */
export type FuzzFinding = {
  readonly signature: string;
  readonly code: InvariantViolation['code'];
  readonly count: number;
  readonly sampleMessage: string;
  readonly sampleHeroClassCode?: string;
  readonly sampleSeed: number;
  readonly sampleConfig: SimBattleConfig;
  readonly sampleReplay: ReadonlyArray<ReplayStep>;
};

/** Отчёт фаззинга движка. */
export type FuzzReport = {
  readonly runs: number;
  readonly fairMode: FairMode;
  readonly completedGames: number;
  readonly failedGames: number;
  readonly totalViolations: number;
  readonly elapsedMs: number;
  readonly findings: ReadonlyArray<FuzzFinding>;
};

/** Патч юнита в живой интерактивной сессии (аналог creator-matches). */
export type SimUnitPatch = {
  readonly maxHp?: number;
  readonly health?: number;
  readonly damage?: number;
  readonly armor?: number;
  readonly initiative?: number;
  readonly dodge?: number;
  readonly luck?: number;
  readonly accuracy?: number;
  readonly power?: number;
  readonly mana?: number;
  readonly maxMana?: number;
  readonly morale?: number;
  readonly ultaCharges?: number;
  readonly critBank?: number;
  readonly lvl?: number;
};
