import { economyOn } from '../../economy';
import { getItem } from '../../items/catalog';
import { addItem } from '../../items/inventory';
import { dealDamage, formatLastLogDamage, markDeadIfNeeded, randInt } from '../damage';
import {
  DEBUFF_EFFECT_IDS,
  delEffect,
  grantEffect,
  hasEffect,
  healUnit,
  trySpendMana,
} from '../effects';
import type { AbilityInfo, AbilitySlot, BattleState, BattleUnit } from '../types';
import { cdReason, setSlotCd, tickSlotCds } from './cooldowns';
import { alliesOf, enemiesOf, ownRowAllies } from './targets';
import type { AbilityHandler, AbilityOutcome } from './types';

/** Пул «Изготовить зелье» (0 — неудача). */
const POTION_CRAFT_POOL = [237, 147, 307, 367, 207, 0, 0, 117] as const;

function abilityMeta(state: BattleState, actor: BattleUnit, slot: AbilitySlot): AbilityInfo {
  switch (slot) {
    case 1: {
      const allies = alliesOf(state, actor);
      return {
        slot: 1,
        label: 'Бодрящий эликсир',
        needsTarget: true,
        disabledReason: allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 2:
      return {
        slot: 2,
        label: 'Укрепляющие пары',
        needsTarget: false,
        disabledReason: actor.mana < 1 ? 'Нужно 1 МР' : null,
        legalTargetIds: [],
      };
    case 3: {
      const allies = alliesOf(state, actor);
      return {
        slot: 3,
        label: 'Компот гномов',
        needsTarget: true,
        disabledReason: allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 4:
      return {
        slot: 4,
        label: economyOn(state) ? 'Изготовить зелье' : 'Зелье поддержки',
        needsTarget: false,
        disabledReason: null,
        legalTargetIds: [],
      };
    case 5: {
      const targets = enemiesOf(state, actor);
      const graves =
        state.graveyard.filter((entry) => entry.team === actor.team).length +
        state.units.filter((unit) => !unit.alive && unit.team === actor.team && unit.isSummon)
          .length;
      return {
        slot: 5,
        label: 'Праща',
        needsTarget: true,
        attackKind: 'ranged',
        previewSource: 'ARROWS',
        previewDamageMult: 1 + 0.15 * graves,
        previewArmorIgnore: (50 + actor.lvl) / 100,
        disabledReason: cdReason(actor, 5) ?? (targets.length === 0 ? 'Нет целей' : null),
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
  }
}

/**
 * Herbalist: баффы, cleanse, крафт расходника (при economyOn).
 */
export const herbalistAbilities: AbilityHandler = {
  listAbilities(state, actor) {
    return ([1, 2, 3, 4, 5] as AbilitySlot[]).map((slot) => abilityMeta(state, actor, slot));
  },

  preChoice(_state, actor) {
    tickSlotCds(actor);
  },

  apply(state, actor, input): AbilityOutcome {
    const meta = abilityMeta(state, actor, input.slot);
    if (meta.disabledReason) {
      return { status: 'reject', message: meta.disabledReason };
    }

    if (input.slot === 1) {
      const target = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Нужен союзник' };
      }
      // CUT-2026-11-01c AC-4 / Р-5: +min(0.5+0.05L, 0.95) как round(damage×X), длительность 1+L//9.
      const frac = Math.min(0.5 + 0.05 * actor.lvl, 0.95);
      const atk = Math.round(target.damage * frac);
      grantEffect(target, 'STRENGTH', 1 + Math.floor(actor.lvl / 9), atk);
      state.log.push(`${actor.displayName} усиливает ${target.displayName}.`);
      return { status: 'done' };
    }

    if (input.slot === 2) {
      const err = trySpendMana(actor, 1);
      if (err) {
        return { status: 'reject', message: err };
      }
      for (const ally of ownRowAllies(state, actor)) {
        const atk = Math.max(1, Math.round(ally.damage * 0.25));
        grantEffect(ally, 'STRENGTH', 1, atk);
        grantEffect(ally, 'FOCUSED', 1, 20 + actor.lvl);
      }
      state.log.push(`${actor.displayName}: укрепляющие пары на ряд.`);
      return { status: 'done' };
    }

    if (input.slot === 3) {
      const target = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Нужен союзник' };
      }
      for (const unit of target.id === actor.id ? [actor] : [target, actor]) {
        for (const id of DEBUFF_EFFECT_IDS) {
          if (hasEffect(unit, id)) {
            delEffect(unit, id, state);
          }
        }
      }
      state.log.push(
        target.id === actor.id
          ? `${actor.displayName} снимает дебаффы с себя.`
          : `${actor.displayName} снимает дебаффы с ${target.displayName} и с себя.`
      );
      return { status: 'done' };
    }

    if (input.slot === 4) {
      if (!economyOn(state)) {
        const healed = healUnit(actor, 15 + randInt(actor.lvl * 2, actor.lvl * 3));
        grantEffect(actor, 'STONEFLESH', 2, 15 + actor.lvl * 2);
        state.log.push(
          `${actor.displayName} пьёт зелье поддержки (+${healed} ОЗ, каменная плоть).`
        );
        return { status: 'done' };
      }
      const code = POTION_CRAFT_POOL[randInt(0, POTION_CRAFT_POOL.length - 1)]!;
      if (code === 0) {
        state.log.push(
          `${actor.displayName} не смогла изготовить что-то путное — одно мутное варево.`
        );
        return { status: 'done' };
      }
      addItem(state, actor.team, code, 1);
      const item = getItem(code);
      state.log.push(`${actor.displayName} изготавливает ${item?.name ?? `предмет ${code}`}!`);
      if (randInt(1, 100) <= 10 * actor.lvl) {
        state.log.push(`${actor.displayName} может сделать дополнительный ход!`);
        return { status: 'done', keepTurn: true };
      }
      return { status: 'done' };
    }

    if (input.slot === 5) {
      const target = enemiesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const graves =
        state.graveyard.filter((entry) => entry.team === actor.team).length +
        state.units.filter((unit) => !unit.alive && unit.team === actor.team && unit.isSummon)
          .length;
      const damageMult = 1 + 0.15 * graves;
      const armorIgnore = (50 + actor.lvl) / 100;
      const damage = dealDamage(
        actor,
        target,
        { kind: 'ranged', damageMult, armorIgnore, source: 'ARROWS' },
        state
      );
      setSlotCd(actor, 5, 2);
      if (damage === 0) {
        state.log.push(`${actor.displayName}: праща — промах.`);
        return { status: 'done' };
      }
      state.log.push(
        `${actor.displayName} бьёт пращой ${target.displayName} ${formatLastLogDamage(damage)}${graves > 0 ? ` (+${graves * 15}% за могилы)` : ''}.`
      );
      markDeadIfNeeded(state, target);
      return { status: 'done' };
    }

    return { status: 'reject', message: 'Используйте защиту / ожидание' };
  },
};
