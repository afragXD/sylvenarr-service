import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { healWithCrit } from '../abilities/angel';
import { chargeDueBeforeBump } from '../abilities/charge-hints';
import { applyAbility, runPreChoice } from '../abilities/registry';
import { createSummon } from '../abilities/summon';
import { weaponReachOf } from '../abilities/targets';
import { delEffect, grantEffect, hasEffect } from '../effects';
import { applyAction, createBattleState } from '../engine';
import { levelUpUnit } from '../level';
import { setImmunity, setWard } from '../resists';
import { applyCatalogStats } from '../transform';
import type { BattleState, BattleUnit, HeroClassStats } from '../types';

const hero = (code: string, overrides: Partial<HeroClassStats> = {}): HeroClassStats => ({
  code,
  displayName: code,
  health: 120,
  damage: 25,
  armor: 10,
  initiative: 30,
  dodge: 0,
  luck: 0,
  accuracy: 100,
  power: 30,
  mana: 20,
  maxMana: 20,
  gold: 100,
  size: 1,
  ...overrides,
});

function buildBattle(
  picks: Array<{ id: string; team: 0 | 1; code: string; row?: 0 | 1 }>,
  extraHeroes: Record<string, Partial<HeroClassStats>> = {},
  maxRowSize?: number
): BattleState {
  const heroes = new Map<string, HeroClassStats>();
  for (const p of picks) {
    if (!heroes.has(p.code)) {
      heroes.set(p.code, hero(p.code, extraHeroes[p.code]));
    }
  }
  for (const [code, overrides] of Object.entries(extraHeroes)) {
    heroes.set(code, hero(code, overrides));
  }
  return createBattleState({
    matchId: 'audit-abilities-fixes',
    hostPlayerId: 'h',
    guestPlayerId: 'g',
    picks: picks.map((p, idx) => ({
      id: p.id,
      playerId: p.team === 0 ? 'h' : 'g',
      heroClassCode: p.code,
      row: p.row ?? 0,
      pickOrder: idx + 1,
    })),
    heroes,
    rules: {
      maxRounds: 20,
      maxTeamSize: 8,
      maxRowSize: maxRowSize ?? 4,
      healthBonus: 0.65,
      startingLevel: 1,
    },
  });
}

function getUnit(state: BattleState, id: string): BattleUnit {
  const found = state.units.find((u) => u.id === id);
  if (!found) {
    throw new Error(`Unit not found: ${id}`);
  }
  return found;
}

let randomSpy: ReturnType<typeof spyOn> | null = null;

afterEach(() => {
  randomSpy?.mockRestore();
  randomSpy = null;
});

describe('Block 1 — Ability & Transform audit fixes', () => {
  test('#1 Angel healWithCrit never crit-fails on Undead/Demon ally when luck > 0', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0); // randInt(1,100) === 1
    const state = buildBattle([
      { id: 'angel', team: 0, code: 'Angel' },
      { id: 'lich', team: 0, code: 'Archlich' },
      { id: 'foe', team: 1, code: 'Knight' },
    ]);
    const angel = getUnit(state, 'angel');
    const lich = getUnit(state, 'lich');
    angel.luck = 50;
    angel.morale = 20;
    lich.health = 20;

    const result = healWithCrit(state, angel, lich, 30);
    expect(result).toBe(30);
    expect(lich.health).toBe(50);
    expect(angel.morale).toBe(20);
  });

  test('#1 Angel healWithCrit still crit-fails when luck < 0', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0);
    const state = buildBattle([
      { id: 'angel', team: 0, code: 'Angel' },
      { id: 'lich', team: 0, code: 'Archlich' },
      { id: 'foe', team: 1, code: 'Knight' },
    ]);
    const angel = getUnit(state, 'angel');
    const lich = getUnit(state, 'lich');
    angel.luck = -50;
    angel.morale = 20;
    lich.health = 100;

    const result = healWithCrit(state, angel, lich, 20);
    expect(result).toBeLessThan(0);
    expect(lich.health).toBeLessThan(100);
    expect(angel.morale).toBe(15);
  });

  test('#2 OrcKing dealDamage passes state (LIFE_FETTERS + PAIN_REFLECT + counter markDeadIfNeeded)', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0.99); // no crit/miss
    const state = buildBattle(
      [
        { id: 'orc', team: 0, code: 'OrcKing' },
        { id: 'foe', team: 1, code: 'Knight' },
        { id: 'linked', team: 1, code: 'Knight' },
      ],
      {
        OrcKing: { accuracy: 100, luck: 0, damage: 30 },
        Knight: { health: 200, armor: 0, dodge: 0, luck: 0 },
      }
    );
    const orc = getUnit(state, 'orc');
    const foe = getUnit(state, 'foe');
    const linked = getUnit(state, 'linked');
    foe.fettersTargetId = linked.id;
    grantEffect(linked, 'LIFE_FETTERS', 2, 0);

    // Slot 1 (Бердыш)
    const beforeLinked = linked.health;
    const r1 = applyAbility(state, orc, { slot: 1, targetId: foe.id });
    expect(r1.status).toBe('done');
    expect(linked.health).toBeLessThan(beforeLinked);

    // Slot 3 (Кастет)
    const beforeLinked2 = linked.health;
    const r3 = applyAbility(state, orc, { slot: 3, targetId: foe.id });
    expect(r3.status).toBe('done');
    expect(linked.health).toBeLessThan(beforeLinked2);

    // Slot 4 (Топоры)
    const beforeLinked3 = linked.health;
    const r4 = applyAbility(state, orc, { slot: 4, targetId: foe.id });
    expect(r4.status).toBe('pending');
    expect(linked.health).toBeLessThan(beforeLinked3);
  });

  test('#3 GoldGolem Резонанс силы scales properly at lvl >= 16 (no collapse to +1)', () => {
    const state = buildBattle([
      { id: 'golem', team: 0, code: 'GoldGolem' },
      { id: 'ally', team: 0, code: 'Archlich' },
      { id: 'foe', team: 1, code: 'Knight' },
    ]);
    const golem = getUnit(state, 'golem');
    const ally = getUnit(state, 'ally');
    golem.lvl = 16; // frac = 0.25 + 16*0.05 = 1.05
    ally.power = 40;

    const outcome = applyAbility(state, golem, { slot: 4 });
    expect(outcome.status).toBe('done');
    // +105% of 40 = +42 -> power becomes 82
    expect(ally.power).toBe(82);
  });

  test('#6 Herbalist clearDebuffs passes state so IMPISH reverts class and armor', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0);
    const state = buildBattle(
      [
        { id: 'herb', team: 0, code: 'Herbalist' },
        { id: 'ally', team: 0, code: 'Knight' },
        { id: 'witch', team: 1, code: 'Witch' },
      ],
      {
        Imp: { displayName: 'Бес', health: 40, damage: 5, armor: 0 },
        Knight: { armor: 20 },
      }
    );
    const herb = getUnit(state, 'herb');
    const ally = getUnit(state, 'ally');
    const witch = getUnit(state, 'witch');

    const cast = applyAbility(state, witch, { slot: 5, targetId: ally.id });
    expect(cast.status).toBe('done');
    expect(ally.heroClassCode).toBe('Imp');
    expect(ally.armor).toBe(0);

    const cleanse = applyAbility(state, herb, { slot: 3, targetId: ally.id });
    expect(cleanse.status).toBe('done');
    expect(ally.heroClassCode).toBe('Knight');
    expect(ally.armor).toBe(20);
    expect(hasEffect(ally, 'IMPISH')).toBe(false);
  });

  test('#7 Witch Превращение vs REFLECTION does not permanently turn target into 0-armor Imp', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0);
    const state = buildBattle(
      [
        { id: 'witch', team: 0, code: 'Witch' },
        { id: 'golem', team: 1, code: 'GoldGolem' },
      ],
      {
        Imp: { displayName: 'Бес', health: 40, damage: 5, armor: 0 },
        GoldGolem: { armor: 25 },
      }
    );
    const witch = getUnit(state, 'witch');
    const golem = getUnit(state, 'golem');
    // GoldGolem starts with REFLECTION
    expect(hasEffect(golem, 'REFLECTION')).toBe(true);
    state.activeUnitId = witch.id;
    state.turnPlayerId = witch.playerId;

    const res = applyAction(state, {
      playerId: 'h',
      unitId: witch.id,
      action: 'ability',
      slot: 5,
      targetId: golem.id,
    });
    expect(res.ok).toBe(true);
    // Target with REFLECTION must NOT become 0-armor Imp
    expect(golem.heroClassCode).toBe('GoldGolem');
    expect(golem.armor).toBe(25);
    expect(hasEffect(golem, 'IMPISH')).toBe(false);
    // Reflected IMPISH hit Witch and can revert cleanly
    expect(hasEffect(witch, 'IMPISH')).toBe(true);
    expect(witch.heroClassCode).toBe('Imp');
    delEffect(witch, 'IMPISH', state);
    expect(witch.heroClassCode).toBe('Witch');
  });

  test('#9 chargeDueBeforeBump does not grant hidden-before charges on level drain (ind <= 0)', () => {
    expect(chargeDueBeforeBump('Paladin', 7, 1, 1)).toBe(true);
    expect(chargeDueBeforeBump('Paladin', 7, 1, -1)).toBe(false);
    expect(chargeDueBeforeBump('DemonLord', 5, 1, -1)).toBe(false);
    expect(chargeDueBeforeBump('Oracle', 6, 1, -1)).toBe(false);
    expect(chargeDueBeforeBump('BeerElemental', 6, 1, -1)).toBe(false);
    expect(chargeDueBeforeBump('Patriarch', 7, 1, -1)).toBe(false);
  });

  test('#10 Ectoplasm splits even when master is already at maxSummons cap', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0); // roll <= chance
    const state = buildBattle(
      [
        { id: 'demi', team: 0, code: 'Demiurge' },
        { id: 'foe', team: 1, code: 'Knight' },
      ],
      { Ectoplasm: { health: 60, damage: 10 } }
    );
    const demi = getUnit(state, 'demi');
    demi.maxSummons = 1;
    const ecto = createSummon(state, { summoner: demi, heroCode: 'Ectoplasm', row: 0 });
    expect(ecto).not.toBeNull();
    ecto!.health = 30; // wounded

    runPreChoice(state, ecto!);
    const ectos = state.units.filter((u) => u.alive && u.heroClassCode === 'Ectoplasm');
    expect(ectos.length).toBe(2);
    expect(demi.maxSummons).toBe(1); // restored
  });

  test('#11 transform.ts updates weaponReach and preserves level-up stats on revert', () => {
    const state = buildBattle(
      [
        { id: 'ash', team: 0, code: 'Assassin' },
        { id: 'mara', team: 0, code: 'Marauder' },
        { id: 'knight', team: 1, code: 'Knight' },
      ],
      { Werewolf: { health: 140, damage: 30, armor: 5 } }
    );
    const ash = getUnit(state, 'ash');
    const mara = getUnit(state, 'mara');

    // Level up Assassin and Marauder before transforming
    levelUpUnit(ash, 4, state);
    levelUpUnit(mara, 4, state);
    const ashDmgBefore = ash.damage;
    const ashHpBefore = ash.maxHp;
    const maraDmgBefore = mara.damage;
    const maraHpBefore = mara.maxHp;

    // Assassin mimics Knight -> reach becomes 2
    expect(weaponReachOf(ash)).toBe(1);
    expect(applyCatalogStats(state, ash, 'Knight')).toBe(true);
    expect(weaponReachOf(ash)).toBe(2);

    // Revert Assassin -> reach back to 1, level-up stats preserved
    expect(applyCatalogStats(state, ash, 'Assassin', { resistMode: 'restore' })).toBe(true);
    expect(weaponReachOf(ash)).toBe(1);
    expect(ash.damage).toBe(ashDmgBefore);
    expect(ash.maxHp).toBe(ashHpBefore);

    // Marauder -> Werewolf -> revert preserves level-up stats
    expect(applyCatalogStats(state, mara, 'Werewolf')).toBe(true);
    expect(applyCatalogStats(state, mara, 'Marauder', { resistMode: 'restore' })).toBe(true);
    expect(mara.damage).toBe(maraDmgBefore);
    expect(mara.maxHp).toBe(maraHpBefore);
  });

  test('#12 IMITATION immunity/ward blocks Assassin mimic & Demiurge phantom', () => {
    const state = buildBattle([
      { id: 'ash', team: 0, code: 'Assassin', row: 0 },
      { id: 'demi', team: 0, code: 'Demiurge', row: 1 },
      { id: 'foeDemi', team: 1, code: 'Demiurge', row: 1 },
      { id: 'foeAbb', team: 1, code: 'Abbess', row: 0 },
    ]);
    const ash = getUnit(state, 'ash');
    const demi = getUnit(state, 'demi');
    const foeDemi = getUnit(state, 'foeDemi');
    const foeAbb = getUnit(state, 'foeAbb');

    // Demiurge is immune to IMITATION
    const mimicDemi = applyAbility(state, ash, { slot: 2, targetId: foeDemi.id });
    expect(mimicDemi.status).toBe('done');
    expect(ash.heroClassCode).toBe('Assassin');

    // Abbess has 1 IMITATION ward -> blocks Demiurge phantom once, consumes ward
    expect(foeAbb.resists.IMITATION?.wardCharges).toBe(1);
    const copyAbb1 = applyAbility(state, demi, { slot: 2, targetId: foeAbb.id });
    expect(copyAbb1.status).toBe('done');
    expect(state.units.filter((u) => u.isSummon).length).toBe(0);
    expect(foeAbb.resists.IMITATION?.wardCharges).toBeUndefined();

    // Second copy succeeds after ward consumed
    demi.mana = 20;
    const copyAbb2 = applyAbility(state, demi, { slot: 2, targetId: foeAbb.id });
    expect(copyAbb2.status).toBe('done');
    expect(state.units.filter((u) => u.isSummon).length).toBe(1);
  });

  test('#12 MOVEMENT immunity/ward, CHAINED, and maxRowSize block forced row moves', () => {
    randomSpy = spyOn(Math, 'random').mockReturnValue(0);
    const state = buildBattle([
      { id: 'inq', team: 0, code: 'Inquisitor' },
      { id: 'dl', team: 1, code: 'DemonLord', row: 0 },
      { id: 'drake', team: 1, code: 'Dracolich', row: 0 },
      { id: 'chained', team: 1, code: 'Knight', row: 0 },
    ]);
    const inq = getUnit(state, 'inq');
    const dl = getUnit(state, 'dl');
    const drake = getUnit(state, 'drake');
    const chained = getUnit(state, 'chained');
    grantEffect(chained, 'CHAINED', 2, 0);

    // DemonLord is immune to MOVEMENT
    inq.mana = 20;
    applyAbility(state, inq, { slot: 3, targetId: dl.id });
    expect(dl.row).toBe(0);

    // Dracolich has 1 MOVEMENT ward
    inq.telekinesisCd = 0;
    inq.mana = 20;
    applyAbility(state, inq, { slot: 3, targetId: drake.id });
    expect(drake.row).toBe(0);
    expect(drake.resists.MOVEMENT?.wardCharges).toBeUndefined();

    // CHAINED blocks Telekinesis
    inq.telekinesisCd = 0;
    inq.mana = 20;
    applyAbility(state, inq, { slot: 3, targetId: chained.id });
    expect(chained.row).toBe(0);

    // maxRowSize blocks Telekinesis when target row is full
    const backFill = buildBattle(
      [
        { id: 'inq', team: 0, code: 'Inquisitor' },
        { id: 'front', team: 1, code: 'Knight', row: 0 },
        { id: 'b1', team: 1, code: 'Knight', row: 1 },
        { id: 'b2', team: 1, code: 'Knight', row: 1 },
      ],
      {},
      2
    );
    const inq2 = getUnit(backFill, 'inq');
    const front = getUnit(backFill, 'front');
    applyAbility(backFill, inq2, { slot: 3, targetId: front.id });
    expect(front.row).toBe(0);
  });

  test('#13 Dracolich & Patriarch cancel returns keepTurn: true and Patriarch avoids MAGIC_SHACKLES burn on cancel', () => {
    const state = buildBattle([
      { id: 'drake', team: 0, code: 'Dracolich', row: 0 },
      { id: 'pat', team: 0, code: 'Patriarch', row: 1 },
      { id: 'deadUndead', team: 0, code: 'Archlich', row: 1 },
      { id: 'foe', team: 1, code: 'Knight', row: 0 },
    ]);
    const drake = getUnit(state, 'drake');
    const pat = getUnit(state, 'pat');
    const dead = getUnit(state, 'deadUndead');
    dead.alive = false;
    dead.health = 0;
    state.graveyard.push({
      unitId: dead.id,
      team: 0,
      heroClassCode: 'Archlich',
      displayName: 'Archlich',
      forbiddenResurrect: false,
    });

    // Dracolich cancel
    const dOpen = applyAbility(state, drake, { slot: 4 });
    expect(dOpen.status).toBe('pending');
    const dCancel = applyAbility(state, drake, { slot: 4, choice: 'cancel' });
    expect(dCancel).toEqual({ status: 'done', keepTurn: true });

    // Patriarch with MAGIC_SHACKLES: open + cancel must NOT burn HP or spend mana
    grantEffect(pat, 'MAGIC_SHACKLES', 2, 10);
    const patHpBefore = pat.health;
    const patManaBefore = pat.mana;
    const pOpen = applyAbility(state, pat, { slot: 3 });
    expect(pOpen.status).toBe('pending');
    expect(pat.health).toBe(patHpBefore);
    expect(pat.mana).toBe(patManaBefore);

    const pCancel = applyAbility(state, pat, { slot: 3, choice: 'cancel' });
    expect(pCancel).toEqual({ status: 'done', keepTurn: true });
    expect(pat.health).toBe(patHpBefore);
    expect(pat.mana).toBe(patManaBefore);
  });

  test('#14 Self-sacrifice skills (GoblinShaman, Pyro, Zombie) ignore FINALSTRIKE / lives', () => {
    const state = buildBattle(
      [
        { id: 'orc', team: 0, code: 'OrcKing' },
        { id: 'pyro', team: 0, code: 'Pyro' },
        { id: 'zombie', team: 0, code: 'Zombie' },
        { id: 'foe', team: 1, code: 'Knight' },
      ],
      { GoblinShaman: { health: 60 } }
    );
    const orc = getUnit(state, 'orc');
    const pyro = getUnit(state, 'pyro');
    const zombie = getUnit(state, 'zombie');
    const foe = getUnit(state, 'foe');
    const shaman = createSummon(state, { summoner: orc, heroCode: 'GoblinShaman', row: 1 })!;

    for (const u of [shaman, pyro, zombie]) {
      setWard(u, 'FINALSTRIKE', 1);
      u.lives = 1;
    }

    orc.health = 50;
    applyAbility(state, shaman, { slot: 3 });
    expect(shaman.alive).toBe(false);

    applyAbility(state, pyro, { slot: 5 });
    expect(pyro.alive).toBe(false);

    applyAbility(state, zombie, { slot: 4, targetId: foe.id });
    expect(zombie.alive).toBe(false);
  });

  test('#15 Archlich Поглотить душу routes through markDeadIfNeeded (graveyard, summons, ERUPTION)', () => {
    const state = buildBattle(
      [
        { id: 'lich', team: 0, code: 'Archlich' },
        { id: 'orc', team: 0, code: 'OrcKing' },
        { id: 'foe', team: 1, code: 'Knight' },
      ],
      { GoblinTrapper: { health: 50 } }
    );
    const lich = getUnit(state, 'lich');
    const orc = getUnit(state, 'orc');
    const goblin = createSummon(state, { summoner: orc, heroCode: 'GoblinTrapper', row: 0 })!;
    setWard(orc, 'FINALSTRIKE', 1);
    orc.lives = 1;

    const outcome = applyAbility(state, lich, { slot: 5, targetId: orc.id });
    expect(outcome.status).toBe('done');
    expect(orc.alive).toBe(false);
    expect(state.graveyard.some((g) => g.unitId === orc.id)).toBe(true);
    expect(goblin.alive).toBe(false);
  });

  test('#16 EvilTree preChoice does not overwrite stronger ROW_FORTIFY from Мудрость', () => {
    const state = buildBattle([
      { id: 'tree', team: 0, code: 'EvilTree', row: 0 },
      { id: 'ally', team: 0, code: 'Knight', row: 0 },
      { id: 'foe', team: 1, code: 'Knight', row: 0 },
    ]);
    const tree = getUnit(state, 'tree');
    const ally = getUnit(state, 'ally');
    tree.lvl = 6; // preChoice bonus = 2 + 1 = 3; wisdom bonus = 4 + 2 = 6
    delEffect(ally, 'ROW_FORTIFY');
    grantEffect(ally, 'ROW_FORTIFY', 4, 6);

    runPreChoice(state, tree);
    const buff = ally.effects.find((e) => e.id === 'ROW_FORTIFY');
    expect(buff?.power).toBe(6);
    expect(buff?.rounds).toBe(4);
  });

  test('#17 Zombie harmWithDeath deals 0 at 100% DEATH resist and transfers LIFE_FETTERS', () => {
    const state = buildBattle([
      { id: 'z', team: 0, code: 'Zombie' },
      { id: 'immune100', team: 1, code: 'Knight', row: 0 },
      { id: 'normal', team: 1, code: 'Knight', row: 0 },
      { id: 'linked', team: 1, code: 'Knight', row: 1 },
    ]);
    const z = getUnit(state, 'z');
    const immune100 = getUnit(state, 'immune100');
    const normal = getUnit(state, 'normal');
    const linked = getUnit(state, 'linked');

    // 100% resist (non-immune) -> 0 damage
    immune100.resists.DEATH = { value: 100 };
    const hpBefore100 = immune100.health;
    z.ultaCharges = 2;
    applyAbility(state, z, { slot: 2, targetId: immune100.id });
    expect(immune100.health).toBe(hpBefore100);

    // LIFE_FETTERS transfer on non-blocked damage
    normal.fettersTargetId = linked.id;
    grantEffect(linked, 'LIFE_FETTERS', 2, 0);
    const linkedBefore = linked.health;
    applyAbility(state, z, { slot: 2, targetId: normal.id });
    expect(linked.health).toBeLessThan(linkedBefore);
  });

  test('#18 Target validation happens before trySpendMana (no MP loss / MAGIC_SHACKLES burn on reject)', () => {
    const state = buildBattle([
      { id: 'abb', team: 0, code: 'Abbess' },
      { id: 'demi', team: 0, code: 'Demiurge' },
      { id: 'tree', team: 0, code: 'EvilTree' },
      { id: 'inq', team: 0, code: 'Inquisitor' },
      { id: 'mara', team: 0, code: 'Marauder' },
      { id: 'ora', team: 0, code: 'Oracle' },
      { id: 'pat', team: 0, code: 'Patriarch' },
      { id: 'witch', team: 0, code: 'Witch' },
      { id: 'foe', team: 1, code: 'Knight' },
    ]);
    const cases: Array<[string, 1 | 2 | 3 | 4 | 5]> = [
      ['abb', 1],
      ['abb', 2],
      ['abb', 3],
      ['abb', 5],
      ['demi', 1],
      ['demi', 2],
      ['demi', 3],
      ['tree', 2],
      ['tree', 4],
      ['tree', 5],
      ['inq', 2],
      ['inq', 3],
      ['inq', 4],
      ['inq', 5],
      ['mara', 5],
      ['ora', 1],
      ['ora', 2],
      ['ora', 5],
      ['pat', 1],
      ['pat', 2],
      ['witch', 2],
      ['witch', 4],
      ['witch', 5],
    ];
    for (const [id, slot] of cases) {
      const actor = getUnit(state, id);
      actor.mana = 20;
      const hpBefore = actor.health;
      if (!hasEffect(actor, 'MAGIC_SHACKLES')) {
        grantEffect(actor, 'MAGIC_SHACKLES', 3, 10);
      }
      const outcome = applyAbility(state, actor, { slot, targetId: 'non-existent-id' });
      expect(outcome.status).toBe('reject');
      expect(actor.mana).toBe(20);
      expect(actor.health).toBe(hpBefore);
    }

    // Demiurge slot 2 rejects without spending 5 MP if no phantom space
    const fullState = buildBattle(
      [
        { id: 'demi', team: 0, code: 'Demiurge', row: 0 },
        { id: 'ally', team: 0, code: 'Knight', row: 1 },
        { id: 'foe', team: 1, code: 'Knight', row: 0 },
      ],
      {},
      1
    );
    const demi2 = getUnit(fullState, 'demi');
    demi2.mana = 20;
    const noSpace = applyAbility(fullState, demi2, { slot: 2, targetId: 'foe' });
    expect(noSpace.status).toBe('reject');
    expect(demi2.mana).toBe(20);
  });

  test('#16 Minor: Assassin dart, Detective shotgun, Marauder dark flame, DemonLord Katavasia respect resists & LIFE_FETTERS', () => {
    const state = buildBattle([
      { id: 'ash', team: 0, code: 'Assassin' },
      { id: 'det', team: 0, code: 'Detective' },
      { id: 'mara', team: 0, code: 'Marauder' },
      { id: 'dl', team: 0, code: 'DemonLord' },
      { id: 'foe', team: 1, code: 'Knight', row: 0 },
      { id: 'linked', team: 1, code: 'Knight', row: 1 },
    ]);
    const ash = getUnit(state, 'ash');
    const det = getUnit(state, 'det');
    const mara = getUnit(state, 'mara');
    const dl = getUnit(state, 'dl');
    const foe = getUnit(state, 'foe');
    const linked = getUnit(state, 'linked');

    // Immunity to WEAPON blocks Assassin dart and Detective shotgun
    setImmunity(foe, 'WEAPON');
    const foeHp = foe.health;
    ash.darts = 1;
    applyAbility(state, ash, { slot: 4, targetId: foe.id });
    expect(foe.health).toBe(foeHp);

    det.gun = 1;
    applyAbility(state, det, { slot: 5, targetId: foe.id });
    expect(foe.health).toBe(foeHp);

    // Immunity to FIRE blocks Marauder slot 5
    setImmunity(foe, 'FIRE');
    applyAbility(state, mara, { slot: 5, targetId: foe.id });
    expect(foe.health).toBe(foeHp);

    // LIFE_FETTERS transfers DemonLord Katavasia damage
    foe.fettersTargetId = linked.id;
    grantEffect(linked, 'LIFE_FETTERS', 2, 0);
    const linkedBefore = linked.health;
    dl.ultaCharges = 1;
    applyAbility(state, dl, { slot: 5 });
    expect(linked.health).toBeLessThan(linkedBefore);
  });
});
