import { hasEffect } from '../combat/effects';
import type { BattleState } from '../combat/types';
import type { InvariantViolation } from './types';

const NUMERIC_STAT_KEYS = [
  'health',
  'maxHp',
  'damage',
  'armor',
  'initiative',
  'dodge',
  'luck',
  'accuracy',
  'power',
  'mana',
  'maxMana',
  'morale',
  'lvl',
] as const;

/**
 * Проверяет инварианты `BattleState` после шага движка.
 * Возвращает список найденных нарушений (пустой массив = состояние консистентно).
 */
export function checkBattleInvariants(state: BattleState, step: number): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  for (const unit of state.units) {
    for (const key of NUMERIC_STAT_KEYS) {
      const value = unit[key];
      if (!Number.isFinite(value)) {
        violations.push({
          code: 'NON_FINITE_STAT',
          step,
          stage: state.stage,
          unitId: unit.id,
          heroClassCode: unit.heroClassCode,
          message: `Нечисловое значение ${key}=${String(value)} у ${unit.heroClassCode} (${unit.id})`,
        });
      }
    }

    if (unit.maxHp < 1) {
      violations.push({
        code: 'HP_OUT_OF_BOUNDS',
        step,
        stage: state.stage,
        unitId: unit.id,
        heroClassCode: unit.heroClassCode,
        message: `maxHp=${unit.maxHp} < 1 у ${unit.heroClassCode} (${unit.id})`,
      });
    }

    const allowOverheal = hasEffect(unit, 'IMAGINARY_HEALTH');
    if (unit.alive && !allowOverheal && unit.health > unit.maxHp) {
      violations.push({
        code: 'HP_OUT_OF_BOUNDS',
        step,
        stage: state.stage,
        unitId: unit.id,
        heroClassCode: unit.heroClassCode,
        message: `health=${unit.health} > maxHp=${unit.maxHp} у ${unit.heroClassCode} (${unit.id})`,
      });
    }

    if (unit.mana < 0 || (unit.maxMana > 0 && unit.mana > unit.maxMana)) {
      violations.push({
        code: 'MANA_OUT_OF_BOUNDS',
        step,
        stage: state.stage,
        unitId: unit.id,
        heroClassCode: unit.heroClassCode,
        message: `mana=${unit.mana} вне [0, ${unit.maxMana}] у ${unit.heroClassCode} (${unit.id})`,
      });
    }

    if (unit.alive && unit.health <= 0) {
      violations.push({
        code: 'ALIVE_HP_MISMATCH',
        step,
        stage: state.stage,
        unitId: unit.id,
        heroClassCode: unit.heroClassCode,
        message: `Юнит ${unit.heroClassCode} (${unit.id}) помечен alive=true при health=${unit.health}`,
      });
    }

    if (!unit.alive && unit.health > 0) {
      violations.push({
        code: 'ALIVE_HP_MISMATCH',
        step,
        stage: state.stage,
        unitId: unit.id,
        heroClassCode: unit.heroClassCode,
        message: `Юнит ${unit.heroClassCode} (${unit.id}) помечен alive=false при health=${unit.health}`,
      });
    }
  }

  if (state.teams) {
    for (let teamIdx = 0; teamIdx < 2; teamIdx += 1) {
      const gold = state.teams[teamIdx]?.gold ?? 0;
      if (!Number.isFinite(gold) || gold < 0) {
        violations.push({
          code: 'NON_FINITE_STAT',
          step,
          stage: state.stage,
          message: `Некорректное золото команды ${teamIdx}: ${String(gold)}`,
        });
      }
    }
  }

  if (state.pendingPrompt && state.pendingPrompt.options.length === 0) {
    violations.push({
      code: 'EMPTY_PENDING_PROMPT',
      step,
      stage: state.stage,
      unitId: state.pendingPrompt.unitId,
      message: `Пустой pendingPrompt kind=${state.pendingPrompt.kind} без вариантов выбора`,
    });
  }

  const phase = state.phase ?? 'combat';
  if (state.outcome === 'ongoing' && phase === 'combat') {
    const active = state.units.find((u) => u.id === state.activeUnitId);
    if (!active || !active.alive || !state.turnPlayerId) {
      violations.push({
        code: 'MISSING_ACTIVE_UNIT',
        step,
        stage: state.stage,
        message: `Нет живого активного юнита в фазе combat (activeUnitId=${String(state.activeUnitId)}, turnPlayerId=${String(state.turnPlayerId)})`,
      });
    }
  }

  return violations;
}
