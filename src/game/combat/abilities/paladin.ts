import {
  dealDamage,
  formatLastLogDamage,
  lastDealDamageResult,
  markDeadIfNeeded,
  randInt,
} from '../damage';
import { grantEffect, healUnit, manaReason, trySpendMana } from '../effects';
import { levelUpUnit } from '../level';
import { unholyDamageMult } from '../races';
import { rollSrcChance, setWard } from '../resists';
import { ROW_BACK, ROW_FRONT } from '../settings';
import type { AbilityInfo, AbilitySlot, BattleState, BattleUnit } from '../types';
import { enemiesInColumn, meleeOrAll, meleeTargets, moveToOtherRow } from './targets';
import type { AbilityHandler, AbilityOutcome } from './types';

/** Святое копьё: рывок в передний ряд, затем удар по правилам ближнего боя. */
function holySpearTargets(state: BattleState, actor: BattleUnit): BattleUnit[] {
  const virtualActor: BattleUnit = { ...actor, row: ROW_FRONT };
  const virtualState: BattleState = {
    ...state,
    units: state.units.map((unit) => (unit.id === actor.id ? virtualActor : unit)),
  };
  return meleeTargets(virtualState, virtualActor);
}

function abilityMeta(state: BattleState, actor: BattleUnit, slot: AbilitySlot): AbilityInfo {
  switch (slot) {
    case 1: {
      const targets = meleeOrAll(state, actor, false);
      return {
        slot: 1,
        label: 'Парные клинки',
        needsTarget: true,
        attackKind: 'melee',
        previewSource: 'WEAPON',
        previewDamageMult: 1.05,
        disabledReason: targets.length === 0 ? 'Нет целей' : null,
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 2:
      return {
        slot: 2,
        label: `Разжечь пламя (${actor.ultaCharges})`,
        needsTarget: false,
        disabledReason: actor.ultaCharges <= 0 ? 'Нет зарядов' : null,
        legalTargetIds: [],
      };
    case 3: {
      const targets = meleeTargets(state, actor);
      return {
        slot: 3,
        label: 'Разбить душу',
        needsTarget: true,
        attackKind: 'magic',
        previewSource: 'HOLY',
        previewDamageMult: 1.1,
        previewArmorIgnore: 0.15,
        disabledReason:
          actor.soulShatterCd > 0
            ? `Кулдаун ${actor.soulShatterCd} р.`
            : (manaReason(actor, 2) ?? (targets.length === 0 ? 'Нет целей' : null)),
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 4: {
      const targets = holySpearTargets(state, actor);
      return {
        slot: 4,
        label: 'Святое копьё',
        needsTarget: true,
        attackKind: 'melee',
        previewSource: 'HOLY',
        disabledReason:
          actor.row !== ROW_BACK ? 'Нужен задний ряд' : targets.length === 0 ? 'Нет целей' : null,
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 5:
      return {
        slot: 5,
        label: 'Военная молитва',
        needsTarget: false,
        disabledReason: manaReason(actor, 3),
        legalTargetIds: [],
      };
  }
}

/**
 * Paladin: двойной удар, пылающие мечи, святая магия, заряд, молитва.
 */
export const paladinAbilities: AbilityHandler = {
  listAbilities(state, actor) {
    return ([1, 2, 3, 4, 5] as AbilitySlot[]).map((slot) => abilityMeta(state, actor, slot));
  },

  preChoice(_state, actor) {
    if (actor.soulShatterCd > 0) {
      actor.soulShatterCd -= 1;
    }
  },

  apply(state, actor, input): AbilityOutcome {
    const meta = abilityMeta(state, actor, input.slot);
    if (meta.disabledReason) {
      return { status: 'reject', message: meta.disabledReason };
    }

    if (input.slot === 1) {
      const target = pickMelee(state, actor, input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      for (let i = 0; i < 2; i += 1) {
        if (!target.alive) {
          break;
        }
        const damage = dealDamage(
          actor,
          target,
          { kind: 'melee', damageMult: 1.05, armorIgnore: 0, source: 'WEAPON' },
          state
        );
        if (damage === 0) {
          state.log.push(`${actor.displayName}: клинок ${i + 1} — промах.`);
        } else {
          state.log.push(
            `${actor.displayName} бьёт парным клинком (${i + 1}) ${target.displayName} ${formatLastLogDamage(damage)}.`
          );
          markDeadIfNeeded(state, target);
        }
      }
      return { status: 'done' };
    }

    if (input.slot === 2) {
      actor.ultaCharges -= 1;
      setWard(actor, 'FIRE', 1);
      grantEffect(actor, 'FIREDWEAPON', Math.min(3, 2 + Math.floor(actor.lvl / 5)), 0);
      state.log.push(`${actor.displayName}: клинки окутаны святым пламенем; вард от Огня.`);
      return { status: 'done' };
    }

    if (input.slot === 3) {
      const target = meleeTargets(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const manaErr = trySpendMana(actor, 2);
      if (manaErr) {
        return { status: 'reject', message: manaErr };
      }
      actor.soulShatterCd = 3;
      // Порт MagicPattern(HOLY, meleeFlag): урон от силы, касание.
      const damage = dealDamage(
        actor,
        target,
        { kind: 'magic', damageMult: 1.1, armorIgnore: 0.15, source: 'HOLY' },
        state
      );
      const deal = lastDealDamageResult();
      if (deal.missed) {
        state.log.push(`${actor.displayName}: разбить душу — промах.`);
        return { status: 'done' };
      }
      if (damage > 0) {
        state.log.push(
          `${actor.displayName} разбивает душу ${target.displayName} ${formatLastLogDamage(damage)}.`
        );
      }
      // Chance(100, HOLY, LOWERINGLEVEL) — вард/иммун режут шанс и тратят заряд.
      if (rollSrcChance(state, target, 100, 'HOLY', 'LOWERINGLEVEL')) {
        const n = 1 + Math.floor(actor.lvl / 5);
        levelUpUnit(target, -n, state);
        levelUpUnit(actor, n, state);
        state.log.push(`${actor.displayName} поглощает ${n} уровней у ${target.displayName}.`);
      } else {
        state.log.push(
          `${actor.displayName}: душа ${target.displayName} устояла — уровни не поглощены.`
        );
      }
      markDeadIfNeeded(state, target);
      return { status: 'done' };
    }

    if (input.slot === 4) {
      const target = holySpearTargets(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      actor.row = ROW_FRONT;
      grantEffect(actor, 'HASTE', 2, 20);
      const column = enemiesInColumn(state, actor, target);
      const strikeTargets = [target, ...column.filter((unit) => unit.id !== target.id)];
      for (const enemy of strikeTargets) {
        if (!actor.alive || !enemy.alive) {
          continue;
        }
        const mult = unholyDamageMult(enemy);
        const damage = dealDamage(
          actor,
          enemy,
          { kind: 'melee', damageMult: mult, armorIgnore: 0, source: 'HOLY' },
          state
        );
        if (damage === 0) {
          state.log.push(`${actor.displayName}: святое копьё — промах по ${enemy.displayName}.`);
        } else {
          const vsUnholy = mult > 1;
          state.log.push(
            `${actor.displayName} вырывается вперёд копьём по ${enemy.displayName} ${formatLastLogDamage(damage)}${vsUnholy ? ' (+25% по нечестивым)' : ''}.`
          );
          markDeadIfNeeded(state, enemy);
        }
      }
      return { status: 'done' };
    }

    // slot 5
    const prayerErr = trySpendMana(actor, 3);
    if (prayerErr) {
      return { status: 'reject', message: prayerErr };
    }
    grantEffect(actor, 'REGENHP', 2 + Math.floor(actor.lvl / 5), 1.1);
    grantEffect(actor, 'STUN_IMMUNE', 3, 50);
    moveToOtherRow(actor);
    const hush = healUnit(actor, randInt(5, 12));
    state.log.push(
      `${actor.displayName} читает молитву (регенерация, защита от оглушения${hush > 0 ? `, +${hush} ОЗ` : ''}).`
    );
    return { status: 'done' };
  },
};

function pickMelee(
  state: BattleState,
  actor: BattleUnit,
  targetId: string | undefined
): BattleUnit | undefined {
  const targets = meleeOrAll(state, actor, false);
  return (targetId ? targets.find((unit) => unit.id === targetId) : undefined) ?? targets[0];
}
