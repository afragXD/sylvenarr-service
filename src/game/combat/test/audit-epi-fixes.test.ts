import { afterEach, describe, expect, test } from 'bun:test';

import { getItemUsage } from '../../items/usages';
import { clearItemUsagesForTests } from '../../items/usages/index';
import { applyPerkPick } from '../../perks/actions';
import { applyPerkInstant } from '../../perks/apply';
import { defaultWeaponReach } from '../abilities/targets';
import { dealDamage } from '../damage';
import { createBattleState } from '../engine';
import { isUnhumanClass } from '../races';
import type { HeroClassStats } from '../types';

const hero = (code: string, extra: Partial<HeroClassStats> = {}): HeroClassStats => ({
  code,
  displayName: code,
  health: 200,
  damage: 50,
  armor: 0,
  initiative: 10,
  dodge: 0,
  luck: 0,
  accuracy: 100,
  power: 20,
  mana: 10,
  maxMana: 10,
  gold: 100,
  size: 1,
  ...extra,
});

function makeBattle(
  hostPicks: ReadonlyArray<{ id: string; code: string; row?: number }>,
  guestPicks: ReadonlyArray<{ id: string; code: string; row?: number }>,
  opts?: { fairEnabled?: boolean }
) {
  const allCodes = new Set([...hostPicks.map((p) => p.code), ...guestPicks.map((p) => p.code)]);
  const heroes = new Map<string, HeroClassStats>(
    [...allCodes].map((code) => [code, hero(code)] as const)
  );
  return createBattleState({
    matchId: 'audit-epi-fixes',
    hostPlayerId: 'h',
    guestPlayerId: 'g',
    picks: [
      ...hostPicks.map((p, i) => ({
        id: p.id,
        playerId: 'h',
        heroClassCode: p.code,
        row: p.row ?? 0,
        pickOrder: i + 1,
      })),
      ...guestPicks.map((p, i) => ({
        id: p.id,
        playerId: 'g',
        heroClassCode: p.code,
        row: p.row ?? 0,
        pickOrder: i + 1,
      })),
    ],
    heroes,
    rules: {
      maxTeamSize: 8,
      maxRowSize: 4,
      maxRounds: 20,
      healthBonus: 1,
      startingLevel: 1,
      fairEnabled: opts?.fairEnabled ?? true,
      goldBonus: 1,
    },
  });
}

afterEach(() => {
  clearItemUsagesForTests();
});

describe('Block 1 audit fixes: economy, perks, items, races', () => {
  test('#19a: Titan starts with GRAND_MERCHANT merchant bonus +0.25', () => {
    const state = makeBattle([{ id: 'h1', code: 'Titan' }], [{ id: 'g1', code: 'Assassin' }]);
    const titan = state.units.find((u) => u.id === 'h1')!;
    expect(titan.perks).toContain('GRAND_MERCHANT');
    expect(titan.merchant).toBe(0.25);
  });

  test('#19e: items 207 and 407 heart attack kills target (not invoker) and respects artificial', () => {
    const originalRandom = Math.random;
    Math.random = () => 0; // chancePercent(2) and chancePercent(4) both trigger
    try {
      for (const code of [207, 407] as const) {
        const state = makeBattle(
          [
            { id: 'h1', code: 'Knight' },
            { id: 'h2', code: 'Paladin' },
          ],
          [{ id: 'g1', code: 'Assassin' }]
        );
        const invoker = state.units.find((u) => u.id === 'h1')!;
        const target = state.units.find((u) => u.id === 'h2')!;
        const out = getItemUsage(code)({ state, invoker, target, itemCode: code });
        expect(out.status).toBe('done');
        expect(invoker.alive).toBe(true);
        expect(target.alive).toBe(false);
        expect(target.health).toBe(0);
      }

      // Target with artificial: true (item 762) is immune to heart attack
      for (const code of [207, 407] as const) {
        const state = makeBattle(
          [
            { id: 'h1', code: 'Knight' },
            { id: 'h2', code: 'Paladin' },
          ],
          [{ id: 'g1', code: 'Assassin' }]
        );
        const invoker = state.units.find((u) => u.id === 'h1')!;
        const target = state.units.find((u) => u.id === 'h2')!;
        target.artificial = true;
        const out = getItemUsage(code)({ state, invoker, target, itemCode: code });
        expect(out.status).toBe('done');
        expect(invoker.alive).toBe(true);
        expect(target.alive).toBe(true);
        expect(target.health).toBeGreaterThan(0);
      }

      // Innately artificial class (GoldGolem) is immune to heart attack
      for (const code of [207, 407] as const) {
        const state = makeBattle(
          [
            { id: 'h1', code: 'Knight' },
            { id: 'h2', code: 'GoldGolem' },
          ],
          [{ id: 'g1', code: 'Assassin' }]
        );
        const invoker = state.units.find((u) => u.id === 'h1')!;
        const golem = state.units.find((u) => u.id === 'h2')!;
        const out = getItemUsage(code)({ state, invoker, target: golem, itemCode: code });
        expect(out.status).toBe('done');
        expect(golem.alive).toBe(true);
        expect(golem.health).toBeGreaterThan(0);
      }
    } finally {
      Math.random = originalRandom;
    }
  });

  test('#19f: item 428 rejects non-summon and levels summon by exactly +2', () => {
    const state = makeBattle(
      [
        { id: 'h1', code: 'Incub' },
        { id: 'h2', code: 'Paladin' },
      ],
      [{ id: 'g1', code: 'Assassin' }]
    );
    const invoker = state.units.find((u) => u.id === 'h1')!;
    const heroAlly = state.units.find((u) => u.id === 'h2')!;

    const rejected = getItemUsage(428)({ state, invoker, target: heroAlly, itemCode: 428 });
    expect(rejected).toEqual({ status: 'reject', message: 'Цель не призванное существо.' });
    expect(heroAlly.lvl).toBe(1);

    // Mark as summon and force Math.random = 0 (which used to roll 1 in randInt(1, 2))
    heroAlly.isSummon = true;
    heroAlly.summonerId = invoker.id;
    const originalRandom = Math.random;
    Math.random = () => 0;
    try {
      const ok = getItemUsage(428)({ state, invoker, target: heroAlly, itemCode: 428 });
      expect(ok.status).toBe('done');
      expect(heroAlly.lvl).toBe(3);
    } finally {
      Math.random = originalRandom;
    }
  });

  test('#19g: item 619 raises lower-level summon to master level and never lowers higher-level summon', () => {
    const state = makeBattle(
      [
        { id: 'h1', code: 'OrcKing' },
        { id: 'h2', code: 'GoblinTrapper' },
      ],
      [{ id: 'g1', code: 'Assassin' }]
    );
    const master = state.units.find((u) => u.id === 'h1')!;
    const summon = state.units.find((u) => u.id === 'h2')!;
    summon.isSummon = true;
    summon.summonerId = master.id;

    // Lower than master -> leveled up to master's level
    master.lvl = 5;
    summon.lvl = 2;
    const up = getItemUsage(619)({ state, invoker: master, target: summon, itemCode: 619 });
    expect(up.status).toBe('done');
    expect(summon.lvl).toBe(5);

    // Higher than master -> stays at higher level (never lowered)
    master.lvl = 3;
    summon.lvl = 7;
    const keep = getItemUsage(619)({ state, invoker: master, target: summon, itemCode: 619 });
    expect(keep.status).toBe('done');
    expect(summon.lvl).toBe(7);
  });

  test('#19h: UNHUMAN_CODES includes legacy RACES.NONHUMAN classes + Titan and works with NONHUMAN_SLAYER', () => {
    const nonhumans = [
      'Titan',
      'OrcKing',
      'GoblinShaman',
      'GoblinTrapper',
      'Herbalist',
      'Pyro',
      'Mermaid',
      'Knight',
    ];
    for (const code of nonhumans) {
      expect(isUnhumanClass(code)).toBe(true);
    }
    for (const code of ['Assassin', 'Paladin', 'Archlich', 'DemonLord', 'Oracle', 'GoldGolem']) {
      expect(isUnhumanClass(code)).toBe(false);
    }

    const state = makeBattle(
      [{ id: 'h1', code: 'Assassin' }],
      [
        { id: 'g1', code: 'OrcKing' },
        { id: 'g2', code: 'Paladin' },
      ]
    );
    const attacker = state.units.find((u) => u.id === 'h1')!;
    const orc = state.units.find((u) => u.id === 'g1')!;
    const paladin = state.units.find((u) => u.id === 'g2')!;
    attacker.perks = ['NONHUMAN_SLAYER'];
    attacker.luck = 0;

    const originalRandom = Math.random;
    Math.random = () => 0;
    try {
      const dmgVsOrc = dealDamage(
        attacker,
        orc,
        { kind: 'melee', forceHit: true, noCounter: true },
        state
      );
      const dmgVsPaladin = dealDamage(
        attacker,
        paladin,
        { kind: 'melee', forceHit: true, noCounter: true },
        state
      );
      expect(dmgVsOrc).toBe(60); // 50 * 1.2
      expect(dmgVsPaladin).toBe(50); // 50 * 1.0
    } finally {
      Math.random = originalRandom;
    }
  });

  test('Minor: LONGWEAPON falls back to defaultWeaponReach(unit.heroClassCode) when weaponReach is undefined', () => {
    const state = makeBattle(
      [
        { id: 'h1', code: 'Knight' },
        { id: 'h2', code: 'Assassin' },
      ],
      [{ id: 'g1', code: 'Paladin' }]
    );
    const knight = state.units.find((u) => u.id === 'h1')!;
    const assassin = state.units.find((u) => u.id === 'h2')!;
    expect(defaultWeaponReach('Knight')).toBe(2);
    expect(defaultWeaponReach('Assassin')).toBe(1);

    // Simulate legacy snapshot without weaponReach
    Reflect.deleteProperty(knight, 'weaponReach');
    Reflect.deleteProperty(assassin, 'weaponReach');

    applyPerkInstant(state, knight, 'LONGWEAPON');
    applyPerkInstant(state, assassin, 'LONGWEAPON');

    expect(knight.weaponReach).toBe(3);
    expect(assassin.weaponReach).toBe(2);
  });

  test('Minor: applyPerkPick safely returns unavailable when unit is missing or dead instead of throwing', () => {
    const state = makeBattle([{ id: 'h1', code: 'Knight' }], [{ id: 'g1', code: 'Assassin' }]);
    state.phase = 'perks';
    state.perkOffers = [
      {
        unitId: 'missing-unit',
        playerId: 'h',
        options: [
          { id: 'LONGWEAPON', name: 'Умелый хват', description: '', kind: 'other', learned: false },
        ],
        done: false,
      },
      {
        unitId: 'h1',
        playerId: 'h',
        options: [
          { id: 'LONGWEAPON', name: 'Умелый хват', description: '', kind: 'other', learned: false },
        ],
        done: false,
      },
    ];

    const missingRes = applyPerkPick(state, {
      playerId: 'h',
      unitId: 'missing-unit',
      perkId: 'LONGWEAPON',
    });
    expect(missingRes).toEqual({ ok: false, message: 'Юнит недоступен' });

    const knight = state.units.find((u) => u.id === 'h1')!;
    knight.alive = false;
    const deadRes = applyPerkPick(state, {
      playerId: 'h',
      unitId: 'h1',
      perkId: 'LONGWEAPON',
    });
    expect(deadRes).toEqual({ ok: false, message: 'Юнит недоступен' });
  });
});
