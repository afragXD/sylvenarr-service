import { applyAction, createBattleState } from '../combat/engine';
import { withSeed } from '../combat/test/seededRandom';
import type { BattleState } from '../combat/types';
import { economyOn } from '../economy';
import { chooseBotAction } from './bot';
import { buildDraftPicks, loadHeroCatalog, resolveBattleRules } from './catalog';
import { checkBattleInvariants } from './invariants';
import type {
  BattleRunResult,
  BotPolicyName,
  InvariantViolation,
  ReplayStep,
  SimActionInput,
  SimBattleConfig,
  UnitBattleTelemetry,
} from './types';

const DEFAULT_MAX_STEPS = 600;
const SOFTLOCK_STREAK_LIMIT = 14;

type MutableUnitStat = {
  unitId: string;
  team: 0 | 1;
  heroClassCode: string;
  displayName: string;
  damageDealt: number;
  healingDone: number;
  kills: number;
  actionsTaken: number;
};

function snapshotHp(state: BattleState): Map<string, { hp: number; alive: boolean; team: 0 | 1 }> {
  const map = new Map<string, { hp: number; alive: boolean; team: 0 | 1 }>();
  for (const unit of state.units) {
    map.set(unit.id, { hp: Math.max(0, unit.health), alive: unit.alive, team: unit.team });
  }
  return map;
}

function fallbackAction(state: BattleState): SimActionInput | null {
  const phase = state.phase ?? 'combat';
  if (phase === 'perks') {
    const offer = state.perkOffers?.find((o) => !o.done);
    if (!offer) {
      return null;
    }
    return { playerId: offer.playerId, unitId: offer.unitId, action: 'perk_skip' };
  }
  if (phase === 'fair' && state.fair) {
    const team = state.fair.turnTeam;
    return {
      playerId: team === 0 ? state.hostPlayerId : state.guestPlayerId,
      unitId: state.fair.traderIds[team],
      action: 'fair_stop',
    };
  }
  if (state.pendingPrompt && state.pendingPrompt.options.length > 0) {
    const prompt = state.pendingPrompt;
    const actor = state.units.find((u) => u.id === prompt.unitId);
    if (!actor) {
      return null;
    }
    const choice = prompt.options[0]!.id;
    return (prompt.source ?? 'ability') === 'item'
      ? {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'item',
          itemCode: prompt.itemCode,
          choice,
        }
      : {
          playerId: actor.playerId,
          unitId: actor.id,
          action: 'ability',
          slot: prompt.slot,
          choice,
        };
  }
  if (state.activeUnitId && state.turnPlayerId) {
    return {
      playerId: state.turnPlayerId,
      unitId: state.activeUnitId,
      action: 'defend',
    };
  }
  return null;
}

function activePolicyForState(
  state: BattleState,
  hostPolicy: BotPolicyName,
  guestPolicy: BotPolicyName
): BotPolicyName {
  const phase = state.phase ?? 'combat';
  if (phase === 'perks') {
    const offer = state.perkOffers?.find((o) => !o.done);
    return offer?.playerId === state.hostPlayerId ? hostPolicy : guestPolicy;
  }
  if (phase === 'fair' && state.fair) {
    return state.fair.turnTeam === 0 ? hostPolicy : guestPolicy;
  }
  return state.turnPlayerId === state.hostPlayerId ? hostPolicy : guestPolicy;
}

/**
 * Выполняет один детерминированный бой целиком в памяти с проверкой инвариантов.
 */
export function runBattle(config: SimBattleConfig): BattleRunResult {
  const hostPlayerId = 'sim_host';
  const guestPlayerId = 'sim_guest';
  const hostPolicy = config.hostPolicy ?? 'tactical';
  const guestPolicy = config.guestPolicy ?? 'tactical';
  const maxSteps = config.maxSteps ?? DEFAULT_MAX_STEPS;

  const catalog = loadHeroCatalog(config.patch);
  const rules = resolveBattleRules(config.rules, config.patch);
  const picks = buildDraftPicks({
    hostPlayerId,
    guestPlayerId,
    host: config.host,
    guest: config.guest,
    catalog,
    maxRowSize: rules.maxRowSize,
  });

  return withSeed(config.seed, () => {
    const state = createBattleState({
      matchId: config.matchId ?? `sim_${config.seed}`,
      hostPlayerId,
      guestPlayerId,
      picks,
      heroes: catalog,
      rules,
    });

    const statsMap = new Map<string, MutableUnitStat>();
    for (const unit of state.units) {
      statsMap.set(unit.id, {
        unitId: unit.id,
        team: unit.team,
        heroClassCode: unit.heroClassCode,
        displayName: unit.displayName,
        damageDealt: 0,
        healingDone: 0,
        kills: 0,
        actionsTaken: 0,
      });
    }

    const violations: InvariantViolation[] = [];
    const replay: ReplayStep[] = [];
    let steps = 0;
    let staleStreak = 0;
    let prevProgressKey = '';

    violations.push(...checkBattleInvariants(state, 0));

    while (state.outcome === 'ongoing' && steps < maxSteps) {
      const policy = activePolicyForState(state, hostPolicy, guestPolicy);
      const chosen = chooseBotAction(state, policy) ?? fallbackAction(state);
      if (!chosen) {
        violations.push({
          code: 'SOFTLOCK',
          step: steps,
          stage: state.stage,
          message: 'Бот не смог подобрать ни одного действия при outcome=ongoing',
        });
        break;
      }

      const hpBefore = snapshotHp(state);
      const phaseBefore = state.phase ?? 'combat';
      const stageBefore = state.stage;
      steps += 1;

      if (config.recordReplay) {
        replay.push({
          step: steps,
          stage: stageBefore,
          phase: phaseBefore,
          input: chosen,
        });
      }

      let actionResult: { ok: boolean; message?: string };
      try {
        actionResult = applyAction(state, chosen);
      } catch (err) {
        const actorUnit = state.units.find((u) => u.id === chosen.unitId);
        violations.push({
          code: 'ENGINE_THROW',
          step: steps,
          stage: state.stage,
          unitId: chosen.unitId,
          heroClassCode: actorUnit?.heroClassCode,
          message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        });
        break;
      }

      if (!actionResult.ok) {
        const actorUnit = state.units.find((u) => u.id === chosen.unitId);
        violations.push({
          code: 'ACTION_REJECTED',
          step: steps,
          stage: state.stage,
          unitId: chosen.unitId,
          heroClassCode: actorUnit?.heroClassCode,
          message: `Отклонено ${chosen.action} (slot=${chosen.slot ?? '-'}, choice=${chosen.choice ?? '-'}): ${actionResult.message ?? 'unknown'}`,
        });
        const safe = fallbackAction(state);
        if (!safe) {
          break;
        }
        try {
          const fb = applyAction(state, safe);
          if (!fb.ok) {
            break;
          }
        } catch (err) {
          violations.push({
            code: 'ENGINE_THROW',
            step: steps,
            stage: state.stage,
            unitId: safe.unitId,
            message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          });
          break;
        }
      }

      // Обновляем телеметрию урона / лечения / убийств по дельтам HP.
      const actorStat = statsMap.get(chosen.unitId);
      if (actorStat && phaseBefore === 'combat') {
        actorStat.actionsTaken += 1;
        for (const unit of state.units) {
          const prev = hpBefore.get(unit.id);
          if (!prev) {
            continue;
          }
          const nowHp = Math.max(0, unit.health);
          const delta = nowHp - prev.hp;
          if (delta < 0 && unit.team !== actorStat.team) {
            actorStat.damageDealt += -delta;
          } else if (delta > 0 && unit.team === actorStat.team) {
            actorStat.healingDone += delta;
          }
          if (prev.alive && !unit.alive && unit.team !== actorStat.team) {
            actorStat.kills += 1;
          }
        }
      }

      const stepViolations = checkBattleInvariants(state, steps);
      if (stepViolations.length > 0) {
        violations.push(...stepViolations);
      }

      // Детектор софтлока (одинаковый stage, фаза, активный юнит и сумма HP).
      const totalHp = state.units.reduce((sum, u) => sum + Math.max(0, u.health), 0);
      const progressKey = `${state.stage}|${state.phase ?? 'combat'}|${state.activeUnitId ?? ''}|${state.pendingPrompt?.kind ?? ''}|${totalHp}|${state.fair?.shop.length ?? 0}`;
      if (progressKey === prevProgressKey) {
        staleStreak += 1;
        if (staleStreak >= SOFTLOCK_STREAK_LIMIT) {
          violations.push({
            code: 'SOFTLOCK',
            step: steps,
            stage: state.stage,
            unitId: state.activeUnitId ?? undefined,
            message: `Софтлок: состояние боя не меняется ${staleStreak} шагов подряд (${progressKey})`,
          });
          break;
        }
      } else {
        staleStreak = 0;
        prevProgressKey = progressKey;
      }
    }

    if (state.outcome === 'ongoing' && steps >= maxSteps) {
      violations.push({
        code: 'MAX_STEPS_EXCEEDED',
        step: steps,
        stage: state.stage,
        message: `Превышен лимит шагов (${maxSteps}) при stage=${state.stage}`,
      });
    }

    const unitStats: UnitBattleTelemetry[] = [];
    for (const stat of statsMap.values()) {
      const unit = state.units.find((u) => u.id === stat.unitId);
      unitStats.push({
        ...stat,
        survived: unit?.alive ?? false,
        finalHp: Math.max(0, unit?.health ?? 0),
        maxHp: unit?.maxHp ?? 1,
      });
    }

    const winnerSide: 0 | 1 | null =
      state.outcome === 'host_win' ? 0 : state.outcome === 'guest_win' ? 1 : null;

    return {
      seed: config.seed,
      outcome: state.outcome,
      winnerSide,
      rounds: state.stage,
      steps,
      fairEnabled: economyOn(state),
      violations,
      unitStats,
      logTail: state.log.slice(-25),
      ...(config.recordReplay ? { replay } : {}),
    };
  });
}
