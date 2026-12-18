import { applyAction, createBattleState, toBattleSummary } from '../combat/engine';
import { mulberry32 } from '../combat/test/seededRandom';
import type { BattleState, BattleUnit } from '../combat/types';
import { chooseBotAction } from './bot';
import { buildDraftPicks, loadHeroCatalog, resolveBattleRules } from './catalog';
import { generateRegressionTestCode } from './fuzz';
import { checkBattleInvariants } from './invariants';
import type {
  BotPolicyName,
  InvariantViolation,
  ReplayStep,
  SimActionInput,
  SimBattleConfig,
  SimUnitPatch,
} from './types';

type ActiveSession = {
  readonly id: string;
  readonly config: SimBattleConfig;
  readonly state: BattleState;
  readonly rng: () => number;
  readonly replay: ReplayStep[];
  stepCount: number;
};

function withRng<T>(rng: () => number, fn: () => T): T {
  const original = Math.random;
  Math.random = rng;
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

function asInt(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error('Некорректное числовое значение патча');
  }
  return Math.trunc(value);
}

/**
 * Применяет патч статов к юниту в песочнице (аналог `creator-matches/patch-unit.ts`).
 */
export function applySimUnitPatch(unit: BattleUnit, patch: SimUnitPatch): void {
  if (patch.maxHp !== undefined) {
    unit.maxHp = Math.max(1, asInt(patch.maxHp));
  }
  if (patch.health !== undefined) {
    unit.health = asInt(patch.health);
  }
  if (patch.damage !== undefined) {
    unit.damage = asInt(patch.damage);
  }
  if (patch.armor !== undefined) {
    unit.armor = asInt(patch.armor);
  }
  if (patch.initiative !== undefined) {
    unit.initiative = asInt(patch.initiative);
  }
  if (patch.dodge !== undefined) {
    unit.dodge = asInt(patch.dodge);
  }
  if (patch.luck !== undefined) {
    unit.luck = asInt(patch.luck);
  }
  if (patch.accuracy !== undefined) {
    unit.accuracy = asInt(patch.accuracy);
  }
  if (patch.power !== undefined) {
    unit.power = asInt(patch.power);
  }
  if (patch.mana !== undefined) {
    unit.mana = asInt(patch.mana);
  }
  if (patch.maxMana !== undefined) {
    unit.maxMana = Math.max(0, asInt(patch.maxMana));
  }
  if (patch.morale !== undefined) {
    unit.morale = asInt(patch.morale);
  }
  if (patch.ultaCharges !== undefined) {
    unit.ultaCharges = Math.max(0, asInt(patch.ultaCharges));
  }
  if (patch.critBank !== undefined) {
    unit.critBank = Math.max(0, asInt(patch.critBank));
  }
  if (patch.lvl !== undefined) {
    unit.lvl = Math.max(1, asInt(patch.lvl));
    unit.hiddenLvl = Math.max(unit.hiddenLvl, unit.lvl);
  }
  const minHp = unit.alive ? 1 : 0;
  unit.health = Math.min(unit.maxHp, Math.max(minHp, unit.health));
  unit.mana = Math.min(unit.maxMana, Math.max(0, unit.mana));
}

/**
 * In-memory менеджер интерактивных сессий симулятора (для MCP-сервера и CLI `step`).
 */
export class SimSessionManager {
  private readonly sessions = new Map<string, ActiveSession>();
  private counter = 0;

  createSession(config: SimBattleConfig): {
    sessionId: string;
    summary: ReturnType<typeof toBattleSummary>;
    violations: InvariantViolation[];
  } {
    this.counter += 1;
    const sessionId = config.matchId ?? `sess_${this.counter}_${config.seed}`;
    const catalog = loadHeroCatalog(config.patch);
    const rules = resolveBattleRules(config.rules, config.patch);
    const picks = buildDraftPicks({
      hostPlayerId: 'sim_host',
      guestPlayerId: 'sim_guest',
      host: config.host,
      guest: config.guest,
      catalog,
      maxRowSize: rules.maxRowSize,
    });

    const rng = mulberry32(config.seed);
    const state = withRng(rng, () =>
      createBattleState({
        matchId: sessionId,
        hostPlayerId: 'sim_host',
        guestPlayerId: 'sim_guest',
        picks,
        heroes: catalog,
        rules,
      })
    );

    const session: ActiveSession = {
      id: sessionId,
      config,
      state,
      rng,
      replay: [],
      stepCount: 0,
    };
    this.sessions.set(sessionId, session);
    return {
      sessionId,
      summary: toBattleSummary(state),
      violations: checkBattleInvariants(state, 0),
    };
  }

  private getOrThrow(sessionId: string): ActiveSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Сессия не найдена: ${sessionId}`);
    }
    return session;
  }

  getState(sessionId: string) {
    const session = this.getOrThrow(sessionId);
    return {
      sessionId,
      stepCount: session.stepCount,
      summary: toBattleSummary(session.state),
      violations: checkBattleInvariants(session.state, session.stepCount),
    };
  }

  applyStep(
    sessionId: string,
    input: SimActionInput
  ): {
    ok: boolean;
    message?: string;
    stepCount: number;
    newLogs: string[];
    summary: ReturnType<typeof toBattleSummary>;
    violations: InvariantViolation[];
  } {
    const session = this.getOrThrow(sessionId);
    const logLenBefore = session.state.log.length;
    const phaseBefore = session.state.phase ?? 'combat';
    const stageBefore = session.state.stage;

    const result = withRng(session.rng, () => applyAction(session.state, input));
    if (result.ok) {
      session.stepCount += 1;
      session.replay.push({
        step: session.stepCount,
        stage: stageBefore,
        phase: phaseBefore,
        input,
      });
    }

    return {
      ok: result.ok,
      message: result.ok ? undefined : result.message,
      stepCount: session.stepCount,
      newLogs: session.state.log.slice(logLenBefore),
      summary: toBattleSummary(session.state),
      violations: checkBattleInvariants(session.state, session.stepCount),
    };
  }

  autoStep(
    sessionId: string,
    options: {
      readonly steps?: number;
      readonly policy?: BotPolicyName;
      readonly stopOnPlayerId?: string;
    } = {}
  ) {
    const session = this.getOrThrow(sessionId);
    const limit = Math.max(1, options.steps ?? 20);
    const policy = options.policy ?? 'tactical';
    const logLenBefore = session.state.log.length;
    let executed = 0;
    const violations: InvariantViolation[] = [];

    while (session.state.outcome === 'ongoing' && executed < limit) {
      if (
        options.stopOnPlayerId &&
        (session.state.phase ?? 'combat') === 'combat' &&
        session.state.turnPlayerId === options.stopOnPlayerId
      ) {
        break;
      }
      const action = withRng(session.rng, () => chooseBotAction(session.state, policy));
      if (!action) {
        break;
      }
      const res = this.applyStep(sessionId, action);
      executed += 1;
      violations.push(...res.violations);
      if (!res.ok) {
        break;
      }
    }

    return {
      sessionId,
      executed,
      stepCount: session.stepCount,
      newLogs: session.state.log.slice(logLenBefore),
      summary: toBattleSummary(session.state),
      violations,
    };
  }

  patchUnit(sessionId: string, unitId: string, patch: SimUnitPatch) {
    const session = this.getOrThrow(sessionId);
    const unit = session.state.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new Error(`Юнит не найден: ${unitId}`);
    }
    applySimUnitPatch(unit, patch);
    return {
      sessionId,
      unitId,
      summary: toBattleSummary(session.state),
      violations: checkBattleInvariants(session.state, session.stepCount),
    };
  }

  exportTest(sessionId: string, title?: string): string {
    const session = this.getOrThrow(sessionId);
    return generateRegressionTestCode(
      session.config,
      session.replay,
      title ?? `session-${sessionId}`
    );
  }

  /**
   * Сериализует конфиг и реплей сессии в JSON (для CLI `sim step --file`).
   */
  serializeSession(sessionId: string): string {
    const session = this.getOrThrow(sessionId);
    return JSON.stringify(
      {
        sessionId: session.id,
        config: session.config,
        replay: session.replay,
      },
      null,
      2
    );
  }

  /**
   * Восстанавливает сессию из сериализованного JSON, детерминированно проигрывая `replay`.
   */
  restoreSession(rawJson: string): string {
    const parsed = JSON.parse(rawJson) as {
      sessionId: string;
      config: SimBattleConfig;
      replay: ReplayStep[];
    };
    const { sessionId } = this.createSession({ ...parsed.config, matchId: parsed.sessionId });
    for (const step of parsed.replay) {
      this.applyStep(sessionId, step.input);
    }
    return sessionId;
  }
}
