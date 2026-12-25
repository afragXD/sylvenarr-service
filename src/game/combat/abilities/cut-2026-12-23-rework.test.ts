import { describe, expect, test } from 'bun:test';

import { heroSeeds } from '../../../../prisma/seed-data/heroes';
import { grantEffect, hasEffect, tickEffectsOnTurnEnd } from '../effects';
import { applyAction, createBattleState } from '../engine';
import { levelUpUnit } from '../level';
import { withSeed } from '../test/seededRandom';
import type { BattleState, HeroClassStats } from '../types';
import { antipaladinAbilities } from './antipaladin';
import { slotCd } from './cooldowns';
import { goldGolemAbilities } from './gold-golem';
import { knightAbilities } from './knight';
import { marauderAbilities } from './marauder';
import { paladinAbilities } from './paladin';
import { pyroAbilities } from './pyro';
import { listPilotAbilities } from './registry';
import { witchAbilities } from './witch';

const hero = (code: string, overrides: Partial<HeroClassStats> = {}): HeroClassStats => ({
  code,
  displayName: code,
  health: 220,
  damage: 25,
  armor: 10,
  initiative: 40,
  dodge: 0,
  luck: 0,
  accuracy: 95,
  power: 25,
  mana: 10,
  maxMana: 10,
  gold: 300,
  size: 1,
  morale: 0,
  ...overrides,
});

function unit(state: BattleState, id: string) {
  const found = state.units.find((item) => item.id === id);
  if (!found) {
    throw new Error(`unit ${id} not found`);
  }
  return found;
}

describe('CUT-2026-12-23: правки Мародёра, Пиромана, Паладина, Кентавра, Антипаладина и Золотого голема', () => {
  test('1. Мародёр → Оборотень → Мародёр сохраняет заработанные уровни и статы', () => {
    withSeed(42, () => {
      const state = createBattleState({
        matchId: 'cut23-marauder-werewolf',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'm1', playerId: 'h', heroClassCode: 'Marauder', row: 1, pickOrder: 1 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
        ],
        heroes: new Map([
          ['Marauder', hero('Marauder', { health: 210, damage: 24, initiative: 56, luck: 8 })],
          ['Werewolf', hero('Werewolf', { health: 210, damage: 12, initiative: 56, luck: 8 })],
          ['Dummy', hero('Dummy', { health: 500, initiative: 1 })],
        ]),
      });

      const actor = unit(state, 'm1');
      actor.ultaCharges = 1;
      // Набираем 5 уровней за Мародёра.
      levelUpUnit(actor, 5, state);
      expect(actor.lvl).toBe(6);
      const dmgBeforeTransform = actor.damage;
      const powerBeforeTransform = actor.power;
      expect(dmgBeforeTransform).toBeGreaterThan(40);

      const toWolf = marauderAbilities.apply(state, actor, { slot: 4 });
      expect(toWolf.status).toBe('done');
      expect(actor.heroClassCode).toBe('Werewolf');
      expect(actor.damage).toBe(dmgBeforeTransform);
      expect(actor.power).toBe(powerBeforeTransform);
      expect(actor.lvl).toBe(6);
      expect(actor.initiative).toBe(28);
      expect(actor.resists.WEAPON?.wardCharges).toBe(1);

      // Набираем ещё 2 уровня в форме Оборотня (растут damage и maxHp).
      const maxHpBeforeWolfLvls = actor.maxHp;
      levelUpUnit(actor, 2, state);
      expect(actor.lvl).toBe(8);
      const dmgAfterWolfLvls = actor.damage;
      const maxHpAfterWolfLvls = actor.maxHp;
      expect(dmgAfterWolfLvls).toBeGreaterThan(dmgBeforeTransform);
      expect(maxHpAfterWolfLvls).toBeGreaterThan(maxHpBeforeWolfLvls);

      // Активный HASTE должен корректно учитываться при возврате инициативы Мародёра.
      grantEffect(actor, 'HASTE', 2, 20);
      const calm = marauderAbilities.apply(state, actor, { slot: 3 });
      expect(calm.status).toBe('done');
      expect(actor.heroClassCode).toBe('Marauder');
      expect(actor.damage).toBe(dmgAfterWolfLvls);
      expect(actor.maxHp).toBe(maxHpAfterWolfLvls);
      expect(actor.resists.WEAPON?.wardCharges).toBeUndefined();
      expect(actor.initiative).toBe(56 + 20);
    });
  });

  test('2. Пироман: базовая атака 20 в сиде и прирост 2 + ⌊lvl/3⌋ за уровень (с откатом при −1)', () => {
    const pyroSeed = heroSeeds.find((item) => item.code === 'Pyro');
    expect(pyroSeed?.damage).toBe(20);

    const state = createBattleState({
      matchId: 'cut23-pyro-growth',
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      picks: [
        { id: 'p1', playerId: 'h', heroClassCode: 'Pyro', row: 1, pickOrder: 1 },
        { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
      ],
      heroes: new Map([
        ['Pyro', hero('Pyro', { damage: 20, power: 23 })],
        ['Dummy', hero('Dummy', { initiative: 1 })],
      ]),
    });
    const pyro = unit(state, 'p1');
    // L1→L2 (+2), L2→L3 (+2), L3→L4 (+3), L4→L5 (+3), L5→L6 (+3), L6→L7 (+4) = +17
    levelUpUnit(pyro, 6, state);
    expect(pyro.lvl).toBe(7);
    expect(pyro.damage).toBe(20 + 17);
    expect(pyro.power).toBe(23 + 17);

    // Понижение на 1 уровень (L7→L6): снимает 2 + floor(7/3) = 4
    levelUpUnit(pyro, -1, state);
    expect(pyro.lvl).toBe(6);
    expect(pyro.damage).toBe(20 + 17 - 4);
  });

  test('3. Пироман «Адреналин»: не тратит ход, КД 5, 2 атаки подряд обе с −10 точности, затем спадает', () => {
    withSeed(101, () => {
      const state = createBattleState({
        matchId: 'cut23-pyro-adrenaline',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'p1', playerId: 'h', heroClassCode: 'Pyro', row: 1, pickOrder: 1 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
        ],
        heroes: new Map([
          ['Pyro', hero('Pyro', { damage: 20, power: 23, accuracy: 88, initiative: 90 })],
          ['Dummy', hero('Dummy', { health: 600, armor: 0, initiative: 10 })],
        ]),
      });

      const pyro = unit(state, 'p1');
      // Даже если уже висит FOCUSED +15, Адреналин честно снижает точность на 10.
      grantEffect(pyro, 'FOCUSED', 2, 15);
      expect(pyro.accuracy).toBe(103);
      expect(state.activeUnitId).toBe('p1');

      const adr = applyAction(state, {
        playerId: 'h',
        unitId: 'p1',
        action: 'ability',
        slot: 4,
      });
      expect(adr.ok).toBe(true);
      expect(state.activeUnitId).toBe('p1');
      expect(slotCd(pyro, 4)).toBe(5);
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(true);
      expect(pyro.accuracy).toBe(93);

      // Повторное нажатие сразу на КД запрещено.
      const adrAgain = applyAction(state, {
        playerId: 'h',
        unitId: 'p1',
        action: 'ability',
        slot: 4,
      });
      expect(adrAgain.ok).toBe(false);

      // 1-е действие: Паровой арбалет (точность 93). Ход остаётся у Пиромана и дебафф НЕ спадает!
      const shot1 = applyAction(state, {
        playerId: 'h',
        unitId: 'p1',
        action: 'ability',
        slot: 2,
        targetId: 'e1',
      });
      expect(shot1.ok).toBe(true);
      expect(state.activeUnitId).toBe('p1');
      expect(state.doneIds).not.toContain('p1');
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(true);
      expect(pyro.accuracy).toBe(93);

      // 2-е действие: Огнемёт (точность всё ещё 93!). После 2-й атаки дебафф спадает и ход уходит врагу.
      const shot2 = applyAction(state, {
        playerId: 'h',
        unitId: 'p1',
        action: 'ability',
        slot: 1,
      });
      expect(shot2.ok).toBe(true);
      expect(state.doneIds).toContain('p1');
      expect(state.activeUnitId).toBe('e1');
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(false);
      expect(pyro.accuracy).toBe(103);

      // КД тикает на старте следующего хода Пиромана.
      pyroAbilities.preChoice?.(state, pyro);
      expect(slotCd(pyro, 4)).toBe(4);
    });
  });

  test('3b. Пироман «Адреналин» + wait: после отложенного хода обе атаки всё равно с −10 точности', () => {
    withSeed(102, () => {
      const state = createBattleState({
        matchId: 'cut23-pyro-adrenaline-wait',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'p1', playerId: 'h', heroClassCode: 'Pyro', row: 1, pickOrder: 1 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
        ],
        heroes: new Map([
          ['Pyro', hero('Pyro', { damage: 20, accuracy: 88, initiative: 90 })],
          ['Dummy', hero('Dummy', { health: 600, armor: 0, initiative: 10 })],
        ]),
      });

      const pyro = unit(state, 'p1');
      expect(
        applyAction(state, { playerId: 'h', unitId: 'p1', action: 'ability', slot: 4 }).ok
      ).toBe(true);
      expect(pyro.accuracy).toBe(78);

      // Откладываем ход.
      expect(applyAction(state, { playerId: 'h', unitId: 'p1', action: 'wait' }).ok).toBe(true);
      expect(state.activeUnitId).toBe('e1');
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(true);

      // Враг встаёт в защиту → ход возвращается Пироману в delayedPhase.
      expect(applyAction(state, { playerId: 'g', unitId: 'e1', action: 'defend' }).ok).toBe(true);
      expect(state.activeUnitId).toBe('p1');
      expect(pyro.accuracy).toBe(78);

      // 1-я атака — дебафф остаётся, ход остаётся у Пиромана.
      expect(
        applyAction(state, {
          playerId: 'h',
          unitId: 'p1',
          action: 'ability',
          slot: 2,
          targetId: 'e1',
        }).ok
      ).toBe(true);
      expect(state.activeUnitId).toBe('p1');
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(true);
      expect(pyro.accuracy).toBe(78);

      // 2-я атака — дебафф спадает, начинается раунд 2.
      expect(
        applyAction(state, { playerId: 'h', unitId: 'p1', action: 'ability', slot: 1 }).ok
      ).toBe(true);
      expect(hasEffect(pyro, 'ADRENALINE')).toBe(false);
      expect(pyro.accuracy).toBe(88);
    });
  });

  test('4. Паладин «Святое копьё» бьёт по всей колонне (+25% по нежити/демонам)', () => {
    withSeed(77, () => {
      const state = createBattleState({
        matchId: 'cut23-paladin-column',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'pal', playerId: 'h', heroClassCode: 'Paladin', row: 1, pickOrder: 1 },
          { id: 'f0', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
          { id: 'f1', playerId: 'g', heroClassCode: 'Side', row: 0, pickOrder: 2 },
          { id: 'b0', playerId: 'g', heroClassCode: 'Archlich', row: 1, pickOrder: 3 },
        ],
        heroes: new Map([
          ['Paladin', hero('Paladin', { damage: 40, accuracy: 100, initiative: 90 })],
          ['Dummy', hero('Dummy', { health: 300, armor: 0, initiative: 10 })],
          ['Side', hero('Side', { health: 300, armor: 0, initiative: 10 })],
          ['Archlich', hero('Archlich', { health: 300, armor: 0, initiative: 10 })],
        ]),
      });

      const pal = unit(state, 'pal');
      const frontCol0 = unit(state, 'f0');
      const frontCol1 = unit(state, 'f1');
      const backCol0 = unit(state, 'b0');

      const frontCol0Before = frontCol0.health;
      const frontCol1Before = frontCol1.health;
      const backCol0Before = backCol0.health;

      const res = paladinAbilities.apply(state, pal, { slot: 4, targetId: 'f0' });
      expect(res.status).toBe('done');
      expect(pal.row).toBe(0);
      expect(hasEffect(pal, 'HASTE')).toBe(true);
      // Поражены обе цели в колонне 0 (f0 и b0), а соседняя колонна (f1) не задета.
      expect(frontCol0.health).toBeLessThan(frontCol0Before);
      expect(backCol0.health).toBeLessThan(backCol0Before);
      expect(frontCol1.health).toBe(frontCol1Before);
      // По Архиличу (нежить) урон выше (+25% от нечестивых и -20% резист HOLY).
      expect(backCol0Before - backCol0.health).toBeGreaterThan(frontCol0Before - frontCol0.health);
    });
  });

  test('5. Рыцарь-кентавр «Падение дисциплины»: ест труп союзника, +N ур., +10*N ОЗ, КД 3', () => {
    withSeed(55, () => {
      const state = createBattleState({
        matchId: 'cut23-knight-corpse',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'k1', playerId: 'h', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
          { id: 'a1', playerId: 'h', heroClassCode: 'Ally', row: 1, pickOrder: 2 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Enemy', row: 0, pickOrder: 1 },
          { id: 'e2', playerId: 'g', heroClassCode: 'EnemyDead', row: 1, pickOrder: 2 },
        ],
        heroes: new Map([
          ['Knight', hero('Knight', { health: 210 })],
          ['Ally', hero('Ally')],
          ['Enemy', hero('Enemy')],
          ['EnemyDead', hero('EnemyDead')],
        ]),
      });

      const knight = unit(state, 'k1');
      const ally = unit(state, 'a1');
      const deadEnemy = unit(state, 'e2');

      // Вражеский труп нельзя съесть.
      deadEnemy.alive = false;
      deadEnemy.health = 0;
      state.graveyard.push({
        unitId: 'e2',
        team: 1,
        heroClassCode: 'EnemyDead',
        displayName: 'EnemyDead',
        forbiddenResurrect: false,
      });
      let slot5 = listPilotAbilities(state, knight).find((a) => a.slot === 5)!;
      expect(slot5.disabledReason).toBe('Нет трупов союзников');

      // Союзный труп 7 уровня → N = floor(7/2) = 3, лечение 30 ОЗ.
      ally.lvl = 7;
      ally.alive = false;
      ally.health = 0;
      state.graveyard.push({
        unitId: 'a1',
        team: 0,
        heroClassCode: 'Ally',
        displayName: 'Ally',
        forbiddenResurrect: false,
      });
      knight.health = 80;

      slot5 = listPilotAbilities(state, knight).find((a) => a.slot === 5)!;
      expect(slot5.disabledReason).toBeNull();
      expect(slot5.legalTargetIds).toEqual(['a1']);

      const res = knightAbilities.apply(state, knight, { slot: 5, targetId: 'a1' });
      expect(res.status).toBe('done');
      expect(knight.lvl).toBe(4);
      expect(knight.health).toBe(110);
      expect(slotCd(knight, 5)).toBe(3);
      expect(state.graveyard.some((g) => g.unitId === 'a1')).toBe(false);
      expect(state.units.some((u) => u.id === 'a1')).toBe(false);

      // preChoice тикает КД.
      knightAbilities.preChoice?.(state, knight);
      expect(slotCd(knight, 5)).toBe(2);
    });
  });

  test('6. Антипаладин «Начистить топор» (слот 4) и Золотой голем «Руна берсерка» (слот 5)', () => {
    withSeed(99, () => {
      const state = createBattleState({
        matchId: 'cut23-apal-golem',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'ap', playerId: 'h', heroClassCode: 'Antipaladin', row: 0, pickOrder: 1 },
          { id: 'gg', playerId: 'h', heroClassCode: 'GoldGolem', row: 0, pickOrder: 2 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
        ],
        heroes: new Map([
          ['Antipaladin', hero('Antipaladin', { damage: 24, armor: 30 })],
          ['GoldGolem', hero('GoldGolem', { damage: 35, armor: 25 })],
          ['Dummy', hero('Dummy', { initiative: 1 })],
        ]),
      });

      const apal = unit(state, 'ap');
      const golem = unit(state, 'gg');
      apal.lvl = 5;
      golem.lvl = 10;

      // Антипаладин слот 4: Начистить топор (без цели, без КД).
      const apalSlot4 = listPilotAbilities(state, apal).find((a) => a.slot === 4)!;
      expect(apalSlot4.label).toBe('Начистить топор');
      expect(apalSlot4.needsTarget).toBe(false);
      expect(apalSlot4.disabledReason).toBeNull();

      const beforeDmg = apal.damage;
      const sharpen = antipaladinAbilities.apply(state, apal, { slot: 4 });
      expect(sharpen.status).toBe('done');
      const gained = apal.damage - beforeDmg;
      expect(gained).toBeGreaterThanOrEqual(5 + Math.floor(5 / 2));
      expect(gained).toBeLessThanOrEqual(7 + Math.floor(5 / 2));
      expect(slotCd(apal, 4)).toBe(0);

      // Золотой голем слот 5: Руна берсерка (КД 2, броня → атака ×(1 + L%), точный откат).
      const golemSlot5 = listPilotAbilities(state, golem).find((a) => a.slot === 5)!;
      expect(golemSlot5.label).toBe('Руна берсерка');
      expect(golemSlot5.needsTarget).toBe(true);
      expect(golemSlot5.legalTargetIds).toEqual(['ap']);

      const dmgBeforeRune = apal.damage;
      const rune = goldGolemAbilities.apply(state, golem, { slot: 5, targetId: 'ap' });
      expect(rune.status).toBe('done');
      expect(slotCd(golem, 5)).toBe(2);
      expect(apal.armor).toBe(0);
      expect(apal.damage).toBe(dmgBeforeRune + Math.round(30 * 1.1));

      // На КД слот 5 недоступен, preChoice тикает КД.
      expect(goldGolemAbilities.apply(state, golem, { slot: 5, targetId: 'ap' }).status).toBe(
        'reject'
      );
      goldGolemAbilities.preChoice?.(state, golem);
      expect(slotCd(golem, 5)).toBe(1);

      // Откат Руны берсерка возвращает точную броню и атаку.
      apal.effects.find((effect) => effect.id === 'BERSERK')!.fresh = undefined;
      tickEffectsOnTurnEnd(apal, state);
      expect(apal.armor).toBe(30);
      expect(apal.damage).toBe(dmgBeforeRune);
    });
  });

  test('7. Ведьма «Револьвер» (слот 1): без двойного выстрела, ровно −1 патрон и без +5 морали', () => {
    withSeed(777, () => {
      const state = createBattleState({
        matchId: 'cut23-witch-single-shot',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'w1', playerId: 'h', heroClassCode: 'Witch', row: 1, pickOrder: 1 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Dummy', row: 0, pickOrder: 1 },
        ],
        heroes: new Map([
          ['Witch', hero('Witch', { damage: 25, accuracy: 100, luck: 0, morale: 0 })],
          ['Dummy', hero('Dummy', { health: 9999, armor: 0, dodge: 0, initiative: 1 })],
        ]),
      });
      const witch = unit(state, 'w1');
      const foe = unit(state, 'e1');
      witch.gun = 50;
      witch.morale = 0;

      for (let i = 0; i < 40; i += 1) {
        const gunBefore = witch.gun;
        foe.health = 5000;
        const outcome = witchAbilities.apply(state, witch, { slot: 1, targetId: 'e1' });
        expect(outcome.status).toBe('done');
        expect(witch.gun).toBe(gunBefore - 1);
      }
      expect(witch.morale).toBe(0);
      expect(state.log.some((line) => line.includes('Второй выстрел'))).toBe(false);
    });
  });

  test('8. Детектив: базовая инициатива повышена с 44 до 48', () => {
    const detectiveSeed = heroSeeds.find((seed) => seed.code === 'Detective');
    expect(detectiveSeed?.initiative).toBe(48);
  });
});
