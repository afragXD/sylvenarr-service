import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { dealDamage } from '../damage';
import {
  BUFF_EFFECT_IDS,
  clearBuffs,
  clearDebuffs,
  DEBUFF_EFFECT_IDS,
  delEffect,
  grantEffect,
  hasEffect,
  healUnit,
  tickEffectsOnTurnStart,
  tryStun,
} from '../effects';
import { setEffectState } from '../effects/context';
import { pilotLevelUps } from '../levelup/pilots';
import { normalizeUnit } from '../morale';
import { changeResist } from '../resists';
import type { BattleState, BattleUnit } from '../types';

const makeUnit = (overrides: Partial<BattleUnit> = {}): BattleUnit => ({
  id: 'u1',
  playerId: 'p1',
  team: 0,
  heroClassCode: 'Knight',
  displayName: 'Knight',
  row: 0,
  column: 0,
  maxHp: 200,
  health: 200,
  damage: 40,
  armor: 20,
  initiative: 20,
  dodge: 10,
  luck: 0,
  accuracy: 100,
  power: 10,
  mana: 5,
  maxMana: 5,
  wasEffected: false,
  lvl: 1,
  hiddenLvl: 1,
  defending: false,
  alive: true,
  effects: [],
  resists: {},
  isSummon: false,
  summonerId: null,
  horseIsDead: false,
  authority: 0,
  maxSummons: 0,
  cumRage: 0,
  lichGrade: 0,
  isLichSummon: false,
  ultaCharges: 0,
  soulShatterCasts: 0,
  darts: 0,
  deathNote: 0,
  deathNoteCd: 0,
  mindCloudCd: 0,
  ectoplasmCd: 0,
  tortureLightningCd: 0,
  telekinesisCd: 0,
  crystalCharmsCd: 0,
  soulShatterCd: 0,
  momentPowerCd: 0,
  gun: 0,
  impPolymorphCd: 0,
  degradationCd: 0,
  darkRitualCd: 0,
  darkVeilCd: 0,
  forbiddenResurrect: false,
  polymorphSavedArmor: -1,
  transformParentCode: null,
  critBank: 0,
  armorPenetration: 0,
  dodgeBank: 0,
  enslavedOriginTeam: null,
  enslavedOriginPlayerId: null,
  morale: 0,
  lives: 0,
  illness: false,
  illnessKind: null,
  ...overrides,
});

const makeState = (units: BattleUnit[], fairEnabled = false): BattleState =>
  ({
    matchId: 'test',
    stage: 1,
    log: [],
    units,
    graveyard: [],
    rules: {
      maxRounds: 20,
      healthBonus: 1,
      startingLevel: 1,
      fairEnabled,
      goldBonus: 1,
    },
    catalog: {
      Knight: {
        code: 'Knight',
        name: 'Рыцарь',
        health: 200,
        damage: 30,
        armor: 15,
        initiative: 20,
        dodge: 5,
        luck: 0,
        accuracy: 95,
        power: 0,
        mana: 0,
        size: 1,
        baseResists: {},
      },
      Imp: {
        code: 'Imp',
        name: 'Бес',
        health: 50,
        damage: 10,
        armor: 0,
        initiative: 15,
        dodge: 5,
        luck: 0,
        accuracy: 90,
        power: 0,
        mana: 0,
        size: 1,
        baseResists: {},
      },
    },
  }) as unknown as BattleState;

afterEach(() => {
  setEffectState(makeState([]));
});

describe('Block 1 — core combat, effects & levelup audit fixes', () => {
  test('Critical #4: innate armorPenetration works when fairEnabled = false', () => {
    const atk = makeUnit({
      id: 'atk',
      heroClassCode: 'DemonLord',
      damage: 120,
      armorPenetration: 0.5,
      luck: 0,
    });
    const def = makeUnit({ id: 'def', team: 1, armor: 100, health: 300, maxHp: 300 });
    const stateOff = makeState([atk, def], false);

    const dealtOff = dealDamage(atk, def, { kind: 'melee', forceHit: true }, stateOff);
    // 120 - 100*(1 - 0.5) + [0..2] = 70..72 (without AP it would be 20..22).
    expect(dealtOff).toBeGreaterThanOrEqual(70);
    expect(dealtOff).toBeLessThanOrEqual(72);

    def.health = 300;
    const stateOn = makeState([atk, def], true);
    const dealtOn = dealDamage(atk, def, { kind: 'melee', forceHit: true }, stateOn);
    expect(dealtOn).toBeGreaterThanOrEqual(70);
    expect(dealtOn).toBeLessThanOrEqual(72);
  });

  test('Critical #5: CHAMELEON and LUCKY cap applied delta so normalizeUnit does not cause stat loss', () => {
    const u = makeUnit({ dodge: 30, luck: 50 });

    grantEffect(u, 'CHAMELEON', 2, 27);
    expect(u.dodge).toBe(45);
    normalizeUnit(u);
    expect(u.dodge).toBe(45);
    delEffect(u, 'CHAMELEON');
    expect(u.dodge).toBe(30);

    grantEffect(u, 'LUCKY', 2, 20);
    expect(u.luck).toBe(60);
    normalizeUnit(u);
    expect(u.luck).toBe(60);
    delEffect(u, 'LUCKY');
    expect(u.luck).toBe(50);
  });

  test('Critical #6: reverseEffect for IMPISH/INFECTED preserves transformParentCode when state is missing', () => {
    const impUnit = makeUnit({
      heroClassCode: 'Imp',
      displayName: 'Бес',
      transformParentCode: 'Knight',
      polymorphSavedArmor: 15,
      armor: 0,
    });
    grantEffect(impUnit, 'IMPISH', 2, 0);
    // Removing without state must NOT wipe transformParentCode.
    delEffect(impUnit, 'IMPISH');
    expect(impUnit.transformParentCode).toBe('Knight');

    // Removing WITH state reverts back to Knight and clears transformParentCode.
    const state = makeState([impUnit]);
    grantEffect(impUnit, 'IMPISH', 2, 0);
    clearDebuffs(impUnit, state);
    expect(impUnit.heroClassCode).toBe('Knight');
    expect(impUnit.transformParentCode).toBeNull();

    // Same for INFECTED without state.
    const wolf = makeUnit({
      heroClassCode: 'Werewolf',
      transformParentCode: 'Knight',
    });
    grantEffect(wolf, 'INFECTED', 2, 0);
    delEffect(wolf, 'INFECTED');
    expect(wolf.transformParentCode).toBe('Knight');
  });

  test('Major #8: Knight level-drain (L4 -> L3) subtracts armor instead of adding +1', () => {
    const knight = makeUnit({ heroClassCode: 'Knight', lvl: 4, hiddenLvl: 4, armor: 20 });
    const state = makeState([knight]);
    pilotLevelUps.Knight!(knight, -1, state);
    // -2 base armor - 1 from floor(3/4) - floor(4/4) = -3 total => 17.
    expect(knight.lvl).toBe(3);
    expect(knight.armor).toBe(17);

    // Leveling back up L3 -> L4 restores +3 armor => 20.
    pilotLevelUps.Knight!(knight, 1, state);
    expect(knight.lvl).toBe(4);
    expect(knight.armor).toBe(20);
  });

  test('Major #9: OrcKing level-drain does not grant free authority or maxSummons', () => {
    const orc = makeUnit({
      heroClassCode: 'OrcKing',
      lvl: 10,
      hiddenLvl: 30, // divisible by both 6 and 10
      authority: 2,
      maxSummons: 2,
    });
    const state = makeState([orc]);

    pilotLevelUps.OrcKing!(orc, -1, state);
    expect(orc.authority).toBe(2);
    expect(orc.maxSummons).toBe(2);

    // Positive level-up at hiddenLvl=30 DOES grant both.
    pilotLevelUps.OrcKing!(orc, 1, state);
    expect(orc.authority).toBe(3);
    expect(orc.maxSummons).toBe(3);
  });

  test('Major #17: DoT deals 0 damage at 100% resist and transfers non-zero DoT via LIFE_FETTERS', () => {
    const immuneLike = makeUnit({ id: 'u1', health: 100, maxHp: 100 });
    changeResist(immuneLike, 'FIRE', 100);
    grantEffect(immuneLike, 'BURNING', 2, 1);
    const state1 = makeState([immuneLike]);
    const log1 = tickEffectsOnTurnStart(immuneLike, state1);
    expect(immuneLike.health).toBe(100);
    expect(log1).toHaveLength(0);

    // Non-zero DoT transfers via LIFE_FETTERS.
    const host = makeUnit({
      id: 'host',
      health: 150,
      maxHp: 200,
      fettersTargetId: 'linked',
    });
    const linked = makeUnit({ id: 'linked', team: 1, health: 150, maxHp: 200 });
    grantEffect(linked, 'LIFE_FETTERS', 2, 0);
    grantEffect(host, 'BURNING', 2, 1);
    const state2 = makeState([host, linked]);
    tickEffectsOnTurnStart(host, state2);
    const dotDealt = 150 - host.health;
    expect(dotDealt).toBeGreaterThan(0);
    expect(linked.health).toBe(150 - dotDealt);
  });

  test('Major #19b: IMMOLATION is a debuff (cleansable by clearDebuffs, not clearBuffs)', () => {
    expect(DEBUFF_EFFECT_IDS).toContain('IMMOLATION');
    expect(BUFF_EFFECT_IDS).not.toContain('IMMOLATION');

    const u = makeUnit();
    grantEffect(u, 'IMMOLATION', 2, 0.75);
    expect(clearBuffs(u)).toBe(0);
    expect(hasEffect(u, 'IMMOLATION')).toBe(true);

    clearDebuffs(u);
    expect(hasEffect(u, 'IMMOLATION')).toBe(false);
  });

  test('Major #19c: STUN_IMMUNE upgrades power on re-application (50% -> 100%)', () => {
    const target = makeUnit();
    const state = makeState([target]);
    grantEffect(target, 'STUN_IMMUNE', 2, 50);

    // Force 50% stun-immune roll to fail (randInt returns 100 > 50).
    const randSpy = spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      expect(tryStun(state, target, 1)).toBe(true);
    } finally {
      randSpy.mockRestore();
    }

    const imm = target.effects.find((e) => e.id === 'STUN_IMMUNE');
    expect(imm?.power).toBe(100);
    expect(imm?.rounds).toBe(5);

    // Lower power re-application must not downgrade 100 -> 50.
    grantEffect(target, 'STUN_IMMUNE', 1, 50);
    expect(imm?.power).toBe(100);
  });

  test('Major #19d: LOVE_SHACKLES copyLoveHeal respects INTERDICT on partner', () => {
    const a = makeUnit({ id: 'a', health: 100, maxHp: 200 });
    const b = makeUnit({ id: 'b', health: 100, maxHp: 200 });
    a.effects.push({ id: 'LOVE_SHACKLES', rounds: 3, power: 0, linkId: 'b' });
    b.effects.push({ id: 'LOVE_SHACKLES', rounds: 3, power: 0, linkId: 'a' });
    grantEffect(b, 'INTERDICT', 2, 1);

    const state = makeState([a, b]);
    setEffectState(state);

    expect(healUnit(a, 40)).toBe(40);
    expect(a.health).toBe(140);
    expect(b.health).toBe(100);

    // Once INTERDICT is removed, partner receives copied heal.
    delEffect(b, 'INTERDICT', state);
    expect(healUnit(a, 20)).toBe(20);
    expect(a.health).toBe(160);
    expect(b.health).toBe(120);
  });

  test('Minor: FIRESHIELD armor strip clamps at 0 and respects DESTROYARMOR resist', () => {
    const attacker = makeUnit({ id: 'atk', armor: 2, damage: 40, health: 200, maxHp: 200 });
    const defender = makeUnit({ id: 'def', team: 1, lvl: 10, armor: 0, health: 200, maxHp: 200 });
    grantEffect(defender, 'FIRESHIELD', 3, 0);
    const state = makeState([attacker, defender]);

    dealDamage(attacker, defender, { kind: 'melee', forceHit: true }, state);
    expect(attacker.armor).toBe(0);

    // DESTROYARMOR immunity prevents armor strip.
    attacker.armor = 15;
    attacker.resists.DESTROYARMOR = { value: 0, immune: true };
    dealDamage(attacker, defender, { kind: 'melee', forceHit: true }, state);
    expect(attacker.armor).toBe(15);
  });
});
