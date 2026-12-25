import { addTeamGold, economyOn } from '../../economy';
import { addItem } from '../../items/inventory';
import { chargeGainedAfterBump, claimChargeIfDue } from '../abilities/charge-hints';
import { randInt } from '../damage';
import { addMana, healUnit } from '../effects';
import { changeResist, setWard } from '../resists';
import type { BattleUnit } from '../types';
import { bumpLevel } from './bump';
import type { ClassLevelUpFn } from './types';

function werewolfRage(unit: BattleUnit): number {
  return Math.round((2 - unit.health / unit.maxHp) * 100) / 100;
}

export const pilotLevelUps: Record<string, ClassLevelUpFn> = {
  Assassin(unit, ind, state) {
    if (claimChargeIfDue('Assassin', unit, state.stage, ind)) {
      unit.darts += randInt(1, 2);
      if (economyOn(state)) {
        addItem(state, unit.team, 107, 1);
      }
    }
    unit.deathNote += 3 * ind;
    unit.luck += randInt(1, 3) * ind;
    unit.damage += unit.lvl * ind;
    bumpLevel(unit, ind);
    // kira cooldown — вне скоупа (поле не портировано)
  },

  Paladin(unit, ind, state) {
    if (claimChargeIfDue('Paladin', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
      addMana(unit, 5);
      if (economyOn(state)) {
        addItem(state, unit.team, 475, 1);
      }
    }
    // Было rand(1,2)×⌊lvl/2⌋; чуть слабее — ⌊lvl/3⌋.
    unit.armor += randInt(1, 2) * Math.floor(unit.lvl / 3) * ind;
    unit.damage += (2 + Math.floor(unit.lvl / 4)) * ind;
    bumpLevel(unit, ind);
  },

  Inquisitor(unit, ind, state) {
    // Порт inquisitor.py: stage % 5 == 0 and ind > 0 (CUT-2026-11-01c AC-2).
    if (state.stage % 5 === 0 && ind > 0) {
      // CUT-2026-12-19: ослаблен скачок R5/R10 (+8 брони / +5 силы вместо +16 / +10).
      unit.armor += 8;
      unit.power += 5;
    }
    if (unit.health > 0) {
      const healed = healUnit(unit, randInt(10, 15 + unit.lvl) * ind);
      if (healed > 0) {
        state.log.push(`${unit.displayName} восстанавливает ${healed} ОЗ (усиление отряда).`);
      }
    }
    addMana(unit, randInt(1, 2) * ind);
    unit.damage += (randInt(1, 3) + Math.floor(unit.lvl / 3)) * ind;
    bumpLevel(unit, ind);
  },

  Detective(unit, ind, state) {
    if (state.stage % 5 === 0 && ind > 0) {
      unit.luck += 5;
      // steals += 1 из бота не переносим: поле в боте нигде не читается.
    }
    unit.dodge += randInt(1, 2) * ind;
    unit.damage += (Math.floor(unit.lvl / 2) + randInt(1, 3)) * ind;
    bumpLevel(unit, ind);
  },

  DemonLord(unit, ind, state) {
    if (claimChargeIfDue('DemonLord', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    unit.power += randInt(2, 4) * ind;
    unit.luck += 2 * ind;
    addMana(unit, ind);
    unit.armorPenetration += 0.04 * ind;
    unit.damage += (Math.floor(unit.lvl / 2) + randInt(1, 2)) * ind;
    unit.initiative += randInt(-2, 3) * ind;
    bumpLevel(unit, ind);
  },

  Abbess(unit, ind, state) {
    if (state.stage % 6 === 0 && ind > 0) {
      unit.dodgeBank += 1;
    }
    unit.power += (randInt(0, 2) + Math.floor(unit.lvl / 2)) * ind;
    addMana(unit, ind);
    unit.maxHp += 5 * ind;
    bumpLevel(unit, ind);
  },

  OrcKing(unit, ind, _state) {
    const luckGain = unit.luck <= 0 ? (Math.floor(unit.lvl / 2) + 3) * ind : 2 * ind;
    unit.luck += luckGain;
    unit.damage += (Math.floor(unit.lvl / 2) + 1) * ind;
    unit.accuracy += 2 * ind;
    if (ind > 0 && unit.hiddenLvl % 6 === 0) {
      unit.authority += 1;
    }
    if (ind > 0 && unit.hiddenLvl % 10 === 0) {
      unit.maxSummons += 1;
    }
    bumpLevel(unit, ind);
  },

  Marauder(unit, ind, state) {
    if (claimChargeIfDue('Marauder', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    unit.damage += (randInt(2, 5) + Math.floor(unit.lvl / 2)) * ind;
    // Честный доход за усиление отряда; сумма без изменений, строка в лог (AC-15).
    const goldGain = randInt(30, 50) * ind;
    if (goldGain !== 0) {
      addTeamGold(state, unit.team, goldGain);
      state.log.push(
        `${goldGain > 0 ? '+' : ''}${goldGain} золота: усиление отряда (${unit.displayName})`
      );
    }
    addMana(unit, ind);
    unit.power += (Math.floor(unit.lvl / 2) + 1) * ind;
    bumpLevel(unit, ind);
  },

  Werewolf(unit, ind, state) {
    if (claimChargeIfDue('Werewolf', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    // CUT-2026-11-01c AC-3: randInt(2,3) + L//2 (было 1..3).
    unit.damage += (randInt(2, 3) + Math.floor(unit.lvl / 2)) * ind;
    unit.luck += (Math.floor(unit.lvl / 2) + 1) * ind;
    const initShift = unit.effects.reduce((sum, effect) => {
      if (effect.id === 'HASTE' || effect.id === 'SLOW') {
        return sum + (typeof effect.applied === 'number' ? effect.applied : 0);
      }
      return sum;
    }, 0);
    unit.initiative = Math.max(1, Math.round(28 * werewolfRage(unit)) + initShift);
    unit.maxHp += (unit.lvl * 2 + randInt(1, 5)) * ind;
    if (ind > 0) {
      unit.morale -= randInt(4, 6);
    }
    bumpLevel(unit, ind);
  },

  Archlich(unit, ind, _state) {
    if (unit.hiddenLvl % 5 === 0 && ind > 0) {
      // radius += 1 — вне скоупа до использования в ability
      setWard(unit, 'FIRE', 1);
    }
    // Python: randint(0,2) * lvl // 2 * ind
    unit.power += Math.floor((randInt(0, 2) * unit.lvl) / 2) * ind;
    addMana(unit, randInt(1, 2) * ind);
    bumpLevel(unit, ind);
  },

  Witch(unit, ind, state) {
    if (claimChargeIfDue('Witch', unit, state.stage, ind)) {
      unit.gun += 4;
    }
    unit.damage += (randInt(2, 5) + Math.floor(unit.lvl / 2)) * ind;
    addMana(unit, ind * randInt(1, 2));
    unit.power += (Math.floor(unit.lvl / 2) + 3) * ind;
    changeResist(unit, 'EARTH', 3 * ind);
    changeResist(unit, 'MIND', 2 * ind);
    bumpLevel(unit, ind);
  },

  GhostWarrior(unit, ind, state) {
    // Ульта «Личный слуга»: +1 заряд каждые 5 раундов (как Мародёр/Пайро).
    if (claimChargeIfDue('GhostWarrior', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
      state.log.push(`${unit.displayName} получает заряд личного слуги (${unit.ultaCharges}).`);
    }
    healUnit(unit, 5 * ind);
    // CUT-2026-11-05 AC-5: слабее рост атаки (дизейблер).
    unit.damage += (1 + Math.floor(unit.lvl / 4)) * ind;
    unit.initiative += 2 * ind;
    bumpLevel(unit, ind);
  },

  Oracle(unit, ind, state) {
    if (claimChargeIfDue('Oracle', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    addMana(unit, 2 * ind);
    bumpLevel(unit, ind);
  },

  Herbalist(unit, ind, _state) {
    unit.armor += 2 * ind;
    unit.damage += randInt(2, 3) * ind;
    bumpLevel(unit, ind);
  },

  /** Исключение: сначала bump, потом статы. */
  Demiurge(unit, ind, _state) {
    bumpLevel(unit, ind);
    unit.power += 2 * ind;
    addMana(unit, randInt(1, 3) * Math.max(ind, 0));
    unit.armor += 2 * ind;
  },

  GoldGolem(unit, ind, _state) {
    unit.damage += 2 * ind;
    bumpLevel(unit, ind);
  },

  BeerElemental(unit, ind, state) {
    if (claimChargeIfDue('BeerElemental', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    unit.power += randInt(1, 2) * ind;
    unit.luck += 1 * ind;
    bumpLevel(unit, ind);
  },

  Knight(unit, ind, _state) {
    if (ind > 0 && !unit.horseIsDead && unit.health <= unit.maxHp * 0.5) {
      unit.initiative = Math.floor(unit.initiative / 2);
      unit.horseIsDead = true;
    }
    // CUT-2026-11-05 AC-3: +2 за уровень + абсолютная дельта ⌊lvl/4⌋ (L8 → 31, не 33).
    const armorFloorBefore = Math.floor(unit.lvl / 4);
    unit.armor += 2 * ind;
    unit.accuracy += 3 * ind;
    unit.damage += (randInt(1, 2) + Math.floor(unit.lvl / 3)) * ind;
    bumpLevel(unit, ind);
    unit.armor += Math.floor(unit.lvl / 4) - armorFloorBefore;
  },

  Mermaid(unit, ind, _state) {
    addMana(unit, ind);
    unit.power += (randInt(0, 1) + Math.floor(unit.lvl / 2)) * ind;
    const hiddenBefore = unit.hiddenLvl;
    bumpLevel(unit, ind);
    unit.ultaCharges += chargeGainedAfterBump('Mermaid', hiddenBefore, unit.hiddenLvl, ind);
  },

  Patriarch(unit, ind, state) {
    if (claimChargeIfDue('Patriarch', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    unit.armor += 3 * ind;
    unit.power += 4 * ind;
    addMana(unit, 1 * ind);
    bumpLevel(unit, ind);
  },

  Pyro(unit, ind, state) {
    unit.damage += (2 + Math.floor(unit.lvl / 3)) * ind;
    unit.power += (2 + Math.floor(unit.lvl / 3)) * ind;
    if (claimChargeIfDue('Pyro', unit, state.stage, ind)) {
      unit.ultaCharges += 1;
    }
    bumpLevel(unit, ind);
  },

  EvilTree(unit, ind, _state) {
    unit.damage += randInt(1, 3) * ind;
    unit.power += randInt(2, 3) * ind;
    addMana(unit, randInt(1, 2) * ind);
    bumpLevel(unit, ind);
  },

  Dracolich(unit, ind, _state) {
    unit.damage += 2 * ind;
    unit.power += 2 * ind;
    bumpLevel(unit, ind);
  },

  Antipaladin(unit, ind, _state) {
    // Броня: rand(1,2)×⌊lvl/4⌋.
    unit.armor += randInt(1, 2) * Math.floor(unit.lvl / 4) * ind;
    unit.damage += (randInt(1, 3) + Math.floor(unit.lvl / 3)) * ind;
    changeResist(unit, 'FINALSTRIKE', 2 * ind);
    changeResist(unit, 'WEAPON', ind);
    changeResist(unit, 'DEATH', ind);
    bumpLevel(unit, ind);
  },

  Angel(unit, ind, _state) {
    unit.power += randInt(1, 2) * ind;
    unit.initiative += randInt(1, 2) * ind;
    unit.dodge += ind;
    unit.luck += randInt(1, 2) * ind;
    bumpLevel(unit, ind);
  },

  Titan(unit, ind, _state) {
    // CUT-2026-11-05 AC-7: AP как у Демон-принца; рост урона/силы сопоставим с гигантами.
    unit.power += (Math.floor(unit.lvl / 4) + 3) * ind;
    unit.maxHp += 10 * ind;
    unit.damage += (Math.floor(unit.lvl / 3) + 2) * ind;
    unit.armorPenetration += 0.04 * ind;
    unit.luck += randInt(0, 1) * ind;
    addMana(unit, ind);
    bumpLevel(unit, ind);
  },

  Incub(unit, ind, _state) {
    unit.power += (2 + Math.floor(unit.lvl / 5)) * ind;
    unit.initiative += randInt(0, 1) * ind;
    unit.armor += ind;
    addMana(unit, randInt(2, 3) * ind);
    bumpLevel(unit, ind);
  },
};
