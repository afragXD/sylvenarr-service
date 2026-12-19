import { economyOn } from '../../economy';
import { addPerkToUnit, applyPerkInstant, pickUnlearnedPerkId } from '../../perks/apply';
import { dealDamage, formatLastLogDamage, markDeadIfNeeded, randInt } from '../damage';
import { effectLogLabel } from '../effect-labels';
import { delEffect, grantEffect, healUnit, trySpendMana } from '../effects';
import { levelUpUnit } from '../level';
import type { AbilityInfo, AbilitySlot, BattleState, BattleUnit } from '../types';
import { cdReason, setSlotCd, tickSlotCds } from './cooldowns';
import { alliesOf, enemiesOf, ownRowAllies } from './targets';
import type { AbilityHandler, AbilityOutcome } from './types';

type WisdomLesson = 'focus' | 'strength' | 'crit' | 'armor';

function abilityMeta(state: BattleState, actor: BattleUnit, slot: AbilitySlot): AbilityInfo {
  switch (slot) {
    case 1: {
      const allies = alliesOf(state, actor);
      return {
        slot: 1,
        label: 'Шёпот леса',
        needsTarget: true,
        disabledReason: allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 2: {
      const targets = enemiesOf(state, actor);
      return {
        slot: 2,
        label: 'Опутать корнями',
        needsTarget: true,
        attackKind: 'magic',
        previewSource: 'EARTH',
        previewDamageMult: 1.2,
        previewArmorIgnore: 0.4,
        disabledReason:
          cdReason(actor, 2, 2) ??
          (actor.mana < 1 ? 'Нужно 1 МР' : targets.length === 0 ? 'Нет целей' : null),
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 3: {
      const targets = enemiesOf(state, actor);
      return {
        slot: 3,
        label: 'Запретное слово',
        needsTarget: true,
        disabledReason: targets.length === 0 ? 'Нет целей' : null,
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 4: {
      const allies = alliesOf(state, actor);
      return {
        slot: 4,
        label: 'Мудрость',
        needsTarget: true,
        disabledReason:
          actor.mana < 3 ? 'Нужно 3 МР' : allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 5: {
      const allies = alliesOf(state, actor);
      return {
        slot: 5,
        label: 'Взращивание',
        needsTarget: true,
        disabledReason:
          actor.mana < 4 ? 'Нужно 4 МР' : allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
  }
}

/**
 * EvilTree: focus+lucky, root heal-share, INTERDICT, random buff, levelup grant; preChoice row armor.
 */
export const evilTreeAbilities: AbilityHandler = {
  listAbilities(state, actor) {
    return ([1, 2, 3, 4, 5] as AbilitySlot[]).map((slot) => abilityMeta(state, actor, slot));
  },

  preChoice(state, actor) {
    tickSlotCds(actor);
    const bonus = 2 + Math.floor(actor.lvl / 5);
    for (const ally of ownRowAllies(state, actor)) {
      const existing = ally.effects.find((effect) => effect.id === 'ROW_FORTIFY');
      if (existing) {
        if (existing.power > bonus || (existing.power === bonus && existing.rounds > 1)) {
          continue;
        }
        delEffect(ally, 'ROW_FORTIFY');
      }
      grantEffect(ally, 'ROW_FORTIFY', 1, bonus);
    }
    state.log.push(`${actor.displayName} укрепляет броню ряда на ${bonus}.`);
  },

  apply(state, actor, input): AbilityOutcome {
    const meta = abilityMeta(state, actor, input.slot);
    if (meta.disabledReason) {
      return { status: 'reject', message: meta.disabledReason };
    }

    if (input.slot === 1) {
      const target = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      grantEffect(target, 'FOCUSED', 1 + Math.floor(actor.lvl / 4), 20 + actor.lvl * 2);
      grantEffect(target, 'LUCKY', 1 + Math.floor(actor.lvl / 5), 10 + actor.lvl * 2);
      state.log.push(
        `${actor.displayName}: шёпот леса — ${target.displayName} сосредоточен и удачлив.`
      );
      return { status: 'done' };
    }

    if (input.slot === 2) {
      const target = enemiesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const err = trySpendMana(actor, 1);
      if (err) {
        return { status: 'reject', message: err };
      }
      setSlotCd(actor, 2, 2);
      const damage = dealDamage(
        actor,
        target,
        {
          kind: 'magic',
          damageMult: 1.2,
          armorIgnore: 0.4,
          source: 'EARTH',
        },
        state
      );
      if (damage === 0) {
        state.log.push(`${actor.displayName}: корни — промах.`);
        return { status: 'done' };
      }
      state.log.push(
        `${actor.displayName} опутывает ${target.displayName} ${formatLastLogDamage(damage)}.`
      );
      grantEffect(target, 'SLOW', 1 + Math.floor(actor.lvl / 5), 15 + actor.lvl);
      markDeadIfNeeded(state, target);
      const row = ownRowAllies(state, actor);
      if (row.length > 0) {
        const share = Math.floor(damage / row.length);
        for (const ally of row) {
          const healed = healUnit(ally, share);
          if (healed > 0) {
            state.log.push(`${ally.displayName} восстанавливает ${healed} ОЗ от корней.`);
          }
        }
        const weakest = [...row].sort((a, b) => a.health / a.maxHp - b.health / b.maxHp)[0];
        if (weakest) {
          const bonus = Math.floor(damage * 0.35);
          const healed = healUnit(weakest, bonus);
          if (healed > 0) {
            state.log.push(`${weakest.displayName} получает ещё ${healed} ОЗ от сока корней.`);
          }
        }
      }
      return { status: 'done' };
    }

    if (input.slot === 3) {
      const target = enemiesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      // CUT-2026-11-01c AC-4: Запретное слово — 2 раунда (было 2+L//4 / «3»).
      grantEffect(target, 'INTERDICT', 2, 1);
      state.log.push(
        `${actor.displayName}: запретное слово — ${target.displayName} не получает лечения.`
      );
      return { status: 'done' };
    }

    if (input.slot === 4) {
      const target = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const err = trySpendMana(actor, 3);
      if (err) {
        return { status: 'reject', message: err };
      }
      const rounds = 3 + Math.floor(actor.lvl / 4);
      const lessons: WisdomLesson[] = ['focus', 'strength', 'crit', 'armor'];
      const lesson = lessons[randInt(0, lessons.length - 1)]!;
      if (lesson === 'focus') {
        grantEffect(target, 'FOCUSED', rounds, 20 + actor.lvl * 2);
        grantEffect(target, 'LUCKY', rounds, 10 + actor.lvl * 2);
        state.log.push(
          `${actor.displayName}: мудрость — ${target.displayName} учит сосредоточенность (${rounds} р.).`
        );
      } else if (lesson === 'strength') {
        grantEffect(target, 'STRENGTH', rounds, 20 + actor.lvl * 2);
        state.log.push(
          `${actor.displayName}: мудрость — ${target.displayName} получает «${effectLogLabel('STRENGTH')}» (${rounds} р.).`
        );
      } else if (lesson === 'crit') {
        const bank = 1 + Math.floor(actor.lvl / 4);
        target.critBank += bank;
        state.log.push(
          `${actor.displayName}: мудрость — ${target.displayName} получает ${bank} гарант. крит.`
        );
      } else {
        const armorBonus = 4 + Math.floor(actor.lvl / 3);
        const existing = target.effects.find((effect) => effect.id === 'ROW_FORTIFY');
        if (existing && existing.power < armorBonus) {
          delEffect(target, 'ROW_FORTIFY');
        }
        grantEffect(target, 'ROW_FORTIFY', rounds, armorBonus);
        state.log.push(
          `${actor.displayName}: мудрость — ${target.displayName} укрепляет броню (${rounds} р.).`
        );
      }
      if (economyOn(state)) {
        const perkId = pickUnlearnedPerkId(target);
        if (perkId) {
          addPerkToUnit(target, perkId);
          applyPerkInstant(state, target, perkId);
        }
      }
      return { status: 'done' };
    }

    if (input.slot === 5) {
      const target = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const err = trySpendMana(actor, 4);
      if (err) {
        return { status: 'reject', message: err };
      }
      // CUT-2026-11-01c AC-4: 1 + level // 5 (заменяет прежнее +3).
      const levels = 1 + Math.floor(actor.lvl / 5);
      levelUpUnit(target, levels, state);
      state.log.push(
        `${actor.displayName}: взращивание — ${target.displayName} получает +${levels} уровней.`
      );
      return { status: 'done' };
    }

    return { status: 'reject', message: 'Используйте защиту / ожидание' };
  },
};
