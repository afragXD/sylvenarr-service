import { economyOn, spendTeamGold, teamGold } from '../../economy';
import { dealDamage, formatLastLogDamage, markDeadIfNeeded, randInt } from '../damage';
import { delEffect, grantEffect, healUnit } from '../effects';
import { levelUpUnit } from '../level';
import type { AbilityInfo, AbilitySlot, BattleState, BattleUnit } from '../types';
import { cdReason, setSlotCd, tickSlotCds } from './cooldowns';
import { alliesOf, isConcealedFrom, meleeOrAll, neighbourBehind, ownRowAllies } from './targets';
import type { AbilityHandler, AbilityOutcome } from './types';

function allyCorpseTargets(state: BattleState, actor: BattleUnit): BattleUnit[] {
  return state.graveyard
    .filter((entry) => entry.team === actor.team)
    .map((entry) => state.units.find((item) => item.id === entry.unitId))
    .filter((unit): unit is BattleUnit => Boolean(unit && !unit.alive && unit.team === actor.team));
}

function removeCorpseFromBattle(state: BattleState, unitId: string): void {
  state.units = state.units.filter((unit) => unit.id !== unitId);
  state.graveyard = state.graveyard.filter((entry) => entry.unitId !== unitId);
  state.doneIds = state.doneIds.filter((id) => id !== unitId);
  state.delayedIds = state.delayedIds.filter((id) => id !== unitId);
  state.preChoiceDoneIds = state.preChoiceDoneIds.filter((id) => id !== unitId);
  if (state.activeUnitId === unitId) {
    state.activeUnitId = null;
  }
}

function abilityMeta(state: BattleState, actor: BattleUnit, slot: AbilitySlot): AbilityInfo {
  switch (slot) {
    case 1: {
      const targets = meleeOrAll(state, actor, false);
      return {
        slot: 1,
        label: 'Копьё',
        needsTarget: true,
        attackKind: 'melee',
        previewDamageMult: 1.05,
        disabledReason: targets.length === 0 ? 'Нет целей' : null,
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 2: {
      const targets = meleeOrAll(state, actor, true);
      return {
        slot: 2,
        label: 'Пика',
        needsTarget: true,
        attackKind: 'melee',
        previewSource: 'WEAPON',
        previewDamageMult: 0.75,
        disabledReason: actor.horseIsDead
          ? 'Конь погиб'
          : targets.length === 0
            ? 'Нет целей'
            : null,
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
    case 3: {
      const cost = 100 + actor.lvl * 2;
      const allies = alliesOf(state, actor);
      return {
        slot: 3,
        label: 'Баллада',
        needsTarget: true,
        disabledReason:
          teamGold(state, actor.team) < cost
            ? `Нужно ${cost} золота`
            : allies.length === 0
              ? 'Нет целей'
              : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 4: {
      const allies = alliesOf(state, actor).filter((unit) => unit.id !== actor.id);
      return {
        slot: 4,
        label: 'Охрана',
        needsTarget: true,
        disabledReason: allies.length === 0 ? 'Нет союзников' : null,
        legalTargetIds: allies.map((unit) => unit.id),
      };
    }
    case 5: {
      const targets = allyCorpseTargets(state, actor);
      return {
        slot: 5,
        label: 'Падение дисциплины',
        needsTarget: true,
        disabledReason:
          cdReason(actor, 5, 3) ?? (targets.length === 0 ? 'Нет трупов союзников' : null),
        legalTargetIds: targets.map((unit) => unit.id),
      };
    }
  }
}

/**
 * Knight: слоты 1–5 + preChoice броня ряду.
 */
export const knightAbilities: AbilityHandler = {
  listAbilities(state, actor) {
    return ([1, 2, 3, 4, 5] as AbilitySlot[]).map((slot) => abilityMeta(state, actor, slot));
  },

  preChoice(state, actor) {
    tickSlotCds(actor);
    if (randInt(1, 100) > 65 + actor.lvl) {
      return;
    }
    const bonus = 1 + Math.floor(actor.lvl / 5);
    for (const ally of ownRowAllies(state, actor)) {
      const gained = ally.knightRowArmor ?? 0;
      const add = Math.min(bonus, Math.max(0, 20 - gained));
      if (add <= 0) {
        continue;
      }
      ally.armor += add;
      ally.knightRowArmor = gained + add;
    }
    state.log.push(`${actor.displayName} укрепляет доспехи ряда.`);
  },

  apply(state, actor, input): AbilityOutcome {
    const meta = abilityMeta(state, actor, input.slot);
    if (meta.disabledReason) {
      return { status: 'reject', message: meta.disabledReason };
    }

    if (input.slot === 1) {
      const target = resolveTarget(state, actor, input.targetId, false);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const damage = dealDamage(
        actor,
        target,
        {
          kind: 'melee',
          damageMult: 1.05,
          armorIgnore: 0,
          noCounter: true,
        },
        state
      );
      if (damage === 0) {
        state.log.push(`${actor.displayName} промахнулся копьём по ${target.displayName}.`);
      } else {
        state.log.push(
          `${actor.displayName} бьёт копьём ${target.displayName} ${formatLastLogDamage(damage)}.`
        );
        markDeadIfNeeded(state, target);
        maybeKillHorse(actor, state);
        if (target.alive && randInt(1, 100) <= 50 + actor.lvl * 2) {
          const behind = neighbourBehind(state, target);
          if (behind && !isConcealedFrom(actor, behind)) {
            const splash = dealDamage(
              actor,
              behind,
              {
                kind: 'melee',
                damageMult: 0.6,
                armorIgnore: 0,
              },
              state
            );
            if (splash > 0) {
              state.log.push(
                `Копьё задевает ${behind.displayName} ${formatLastLogDamage(splash)}.`
              );
              markDeadIfNeeded(state, behind);
            }
          }
        }
      }
      return { status: 'done' };
    }

    if (input.slot === 2) {
      if (actor.horseIsDead) {
        return { status: 'reject', message: 'Конь погиб' };
      }
      const target = resolveTarget(state, actor, input.targetId, true);
      if (!target) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      const damage = dealDamage(
        actor,
        target,
        { kind: 'melee', damageMult: 0.75, armorIgnore: 0 },
        state
      );
      if (damage === 0) {
        state.log.push(`${actor.displayName}: удар пикой — промах.`);
      } else {
        state.log.push(
          `${actor.displayName} наносит кавалерийский удар по ${target.displayName} ${formatLastLogDamage(damage)}.`
        );
        markDeadIfNeeded(state, target);
        maybeKillHorse(actor, state);
      }
      return { status: 'done' };
    }

    if (input.slot === 3) {
      const cost = 100 + actor.lvl * 2;
      const ally = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!ally) {
        return { status: 'reject', message: 'Цель не найдена' };
      }
      if (!spendTeamGold(state, actor.team, cost)) {
        return { status: 'reject', message: `Нужно ${cost} золота` };
      }
      // economyOn — прежний прирост бота (20+2L); иначе текущий 11-01c (15+L).
      const atk = economyOn(state) ? 20 + actor.lvl * 2 : 15 + actor.lvl;
      grantEffect(ally, 'STRENGTH', 1 + Math.floor(actor.lvl / 5), atk);
      grantEffect(ally, 'BLESSED', 2, 0.5);
      delEffect(ally, 'POISON');
      delEffect(ally, 'BURNING');
      delEffect(ally, 'BLEEDING');
      state.log.push(
        `${actor.displayName} исполняет боевую балладу для ${ally.displayName} (−${cost} золота, +${atk} силы).`
      );
      return { status: 'done' };
    }

    if (input.slot === 4) {
      const ally = alliesOf(state, actor).find((unit) => unit.id === input.targetId);
      if (!ally || ally.id === actor.id) {
        return { status: 'reject', message: 'Нужен союзник' };
      }
      grantEffect(ally, 'GUARDED', 2);
      state.log.push(`${ally.displayName} под охраной ${actor.displayName}.`);
      return { status: 'done' };
    }

    // slot 5 — Падение дисциплины: поедание трупа союзника (КД 3)
    const corpse = allyCorpseTargets(state, actor).find((unit) => unit.id === input.targetId);
    if (!corpse) {
      return { status: 'reject', message: 'Труп союзника не найден' };
    }
    const gainedLevels = Math.max(1, Math.floor(corpse.lvl / 2));
    const corpseName = corpse.displayName;
    setSlotCd(actor, 5, 3);
    removeCorpseFromBattle(state, corpse.id);
    levelUpUnit(actor, gainedLevels, state);
    const healed = healUnit(actor, 10 * gainedLevels);
    state.log.push(
      `${actor.displayName} (падение дисциплины) пожирает труп ${corpseName}: +${gainedLevels} ур., +${healed} ОЗ.`
    );
    return { status: 'done' };
  },
};

function resolveTarget(
  state: BattleState,
  actor: BattleUnit,
  targetId: string | undefined,
  ignoreMelee: boolean
): BattleUnit | undefined {
  const targets = meleeOrAll(state, actor, ignoreMelee);
  return (targetId ? targets.find((unit) => unit.id === targetId) : undefined) ?? targets[0];
}

/**
 * Лошадь гибнет при HP ≤ 50%.
 */
export function maybeKillHorse(actor: BattleUnit, state: BattleState): void {
  if (actor.heroClassCode !== 'Knight' || actor.horseIsDead) {
    return;
  }
  if (actor.health <= actor.maxHp * 0.5) {
    actor.horseIsDead = true;
    actor.initiative = Math.max(1, Math.floor(actor.initiative / 2));
    state.log.push(`Конь ${actor.displayName} погибает — пика недоступна.`);
  }
}
