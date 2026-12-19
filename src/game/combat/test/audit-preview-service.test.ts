import { describe, expect, test } from 'bun:test';
import { Value } from '@sinclair/typebox/value';
import { MatchesModel } from '../../../modules/matches/model';
import { listPilotAbilities } from '../abilities';
import { chargeHintFor } from '../abilities/charge-hints';
import { dealDamage, estimateDamageRange } from '../damage';
import { grantEffect } from '../effects';
import { applyAction, createBattleState, toBattleSummary } from '../engine';
import { ROW_BACK, ROW_FRONT } from '../settings';
import type { HeroClassStats } from '../types';

function hero(code: string, overrides: Partial<HeroClassStats> = {}): HeroClassStats {
  return {
    code,
    displayName: code,
    health: 200,
    damage: 40,
    armor: 20,
    initiative: 50,
    dodge: 10,
    luck: 10,
    accuracy: 95,
    power: 40,
    mana: 10,
    maxMana: 10,
    gold: 100,
    size: 1,
    morale: 0,
    ...overrides,
  };
}

function makeState(
  hostCode: string,
  guestCode: string,
  opts: {
    hostStats?: Partial<HeroClassStats>;
    guestStats?: Partial<HeroClassStats>;
    hostRow?: number;
    guestRow?: number;
    extraPicks?: Array<{
      id: string;
      playerId: string;
      heroClassCode: string;
      row: number;
      pickOrder: number;
    }>;
    extraHeroes?: Array<[string, HeroClassStats]>;
  } = {}
) {
  const heroes = new Map<string, HeroClassStats>([
    [hostCode, hero(hostCode, { initiative: 99, ...opts.hostStats })],
    [guestCode, hero(guestCode, { initiative: 10, ...opts.guestStats })],
    ...(opts.extraHeroes ?? []),
  ]);
  return createBattleState({
    matchId: 'audit-preview-service',
    hostPlayerId: 'h',
    guestPlayerId: 'g',
    picks: [
      {
        id: 'p1',
        playerId: 'h',
        heroClassCode: hostCode,
        row: opts.hostRow ?? ROW_FRONT,
        pickOrder: 1,
      },
      {
        id: 'e1',
        playerId: 'g',
        heroClassCode: guestCode,
        row: opts.guestRow ?? ROW_FRONT,
        pickOrder: 1,
      },
      ...(opts.extraPicks ?? []),
    ],
    heroes,
  });
}

describe('Block 2 (service): BattleUnit serialization & Elysia schemas', () => {
  test('summarizeBattle serializes dodgeBank, armorPenetration, healRate, cumRage, gun, darts, authority', () => {
    const state = makeState('OrcKing', 'Witch');
    const orc = state.units.find((u) => u.id === 'p1')!;
    const witch = state.units.find((u) => u.id === 'e1')!;
    orc.dodgeBank = 2;
    orc.armorPenetration = 0.25;
    orc.healRate = 1.25;
    orc.cumRage = 0.4;
    orc.authority = 3;
    witch.gun = 4;
    witch.darts = 2;

    const summary = toBattleSummary(state);
    const sOrc = summary.units.find((u) => u.id === 'p1')!;
    const sWitch = summary.units.find((u) => u.id === 'e1')!;

    expect(sOrc.dodgeBank).toBe(2);
    expect(sOrc.armorPenetration).toBe(0.25);
    expect(sOrc.healRate).toBe(1.25);
    expect(sOrc.cumRage).toBe(0.4);
    expect(sOrc.authority).toBe(3);
    expect(sWitch.gun).toBe(4);
    expect(sWitch.darts).toBe(2);

    // Schema validation for both populated units and legacy snapshots without optional fields.
    expect(Value.Check(MatchesModel.battleUnit, sOrc)).toBe(true);
    const {
      dodgeBank: _db,
      armorPenetration: _ap,
      healRate: _hr,
      cumRage: _cr,
      gun: _gun,
      darts: _darts,
      authority: _auth,
      ...legacyUnit
    } = sOrc;
    expect(Value.Check(MatchesModel.battleUnit, legacyUnit)).toBe(true);
  });

  test('MatchesModel.abilityInfo accepts hint field', () => {
    const state = makeState('Witch', 'Knight');
    const summary = toBattleSummary(state);
    const slot1 = summary.abilities.find((a) => a.slot === 1)!;
    expect(typeof slot1.hint).toBe('string');
    expect(Value.Check(MatchesModel.abilityInfo, slot1)).toBe(true);
  });
});

describe('Block 2 (service): estimateDamageRange parity with dealDamage', () => {
  test('accounts for armorPenetration, LIFE_THREAD, CORPSE_BONUS, DARK_CREATURES_SLAYER, NONHUMAN_SLAYER', () => {
    const state = makeState('Knight', 'Zombie', {
      hostStats: { damage: 50, armor: 10, accuracy: 100, luck: 0 },
      guestStats: { damage: 20, armor: 20, dodge: 0, health: 5000 },
      extraPicks: [
        { id: 'dead1', playerId: 'h', heroClassCode: 'Ally', row: ROW_BACK, pickOrder: 2 },
      ],
      extraHeroes: [['Ally', hero('Ally')]],
    });
    const atk = state.units.find((u) => u.id === 'p1')!;
    const def = state.units.find((u) => u.id === 'e1')!;
    const dead = state.units.find((u) => u.id === 'dead1')!;
    dead.alive = false;
    dead.health = 0;

    atk.armorPenetration = 0.5;
    atk.health = Math.floor(atk.maxHp * 0.5); // 50% missing HP -> LIFE_THREAD x1.5
    grantEffect(atk, 'LIFE_THREAD', 2, 0);
    atk.perks = ['CORPSE_BONUS', 'DARK_CREATURES_SLAYER'];

    const est = estimateDamageRange(atk, def, { kind: 'melee', forceHit: true }, state);
    expect(est.hitChance).toBe(100);
    // armor = 20 * 0.5 = 10; base = 50 - 10 + 0..2 = 40..42
    // mult = 1.5 (LIFE_THREAD) * 1.15 (1 corpse) * 1.2 (DARK_CREATURES_SLAYER) = 2.07
    expect(est.minDamage).toBe(Math.round(40 * 1.5 * 1.15 * 1.2));
    expect(est.maxDamage).toBe(Math.round(42 * 1.5 * 1.15 * 1.2));

    for (let i = 0; i < 15; i += 1) {
      def.health = 5000;
      const dealt = dealDamage(atk, def, { kind: 'melee', forceHit: true }, state);
      expect(dealt).toBeGreaterThanOrEqual(est.minDamage);
      expect(dealt).toBeLessThanOrEqual(est.maxDamage);
    }

    // NONHUMAN_SLAYER vs Titan (melee)
    def.heroClassCode = 'Titan';
    atk.perks = ['NONHUMAN_SLAYER'];
    const titanEst = estimateDamageRange(atk, def, { kind: 'melee', forceHit: true }, state);
    expect(titanEst.minDamage).toBe(Math.round(40 * 1.5 * 1.2));
    expect(titanEst.maxDamage).toBe(Math.round(42 * 1.5 * 1.2));
  });

  test('accounts for forceHit, evadeCoef, dodgeBank, critChanceBonus, and negative luck with critBank', () => {
    const state = makeState('Knight', 'Assassin', {
      hostStats: { accuracy: 95, luck: 15 },
      guestStats: { dodge: 20 },
    });
    const atk = state.units.find((u) => u.id === 'p1')!;
    const def = state.units.find((u) => u.id === 'e1')!;

    // Default evadeCoef=1: miss = 20 + 1 + 95 - 95 = 21 -> hit = 79
    expect(estimateDamageRange(atk, def, { kind: 'melee' }).hitChance).toBe(79);
    // Custom evadeCoef=10: miss = 20 + 10 + 95 - 95 = 30 -> hit = 70
    expect(estimateDamageRange(atk, def, { kind: 'melee', evadeCoef: 10 }).hitChance).toBe(70);
    // dodgeBank forces 0% hit unless forceHit
    def.dodgeBank = 1;
    expect(estimateDamageRange(atk, def, { kind: 'melee' }).hitChance).toBe(0);
    expect(estimateDamageRange(atk, def, { kind: 'melee', forceHit: true }).hitChance).toBe(100);

    // critChanceBonus
    const withCritBonus = estimateDamageRange(atk, def, { kind: 'melee', critChanceBonus: 25 });
    expect(withCritBonus.critChance).toBe(40);
    expect(withCritBonus.critFailChance).toBe(0);

    // Negative luck ignores critBank and reports critFailChance
    atk.luck = -20;
    atk.critBank = 2;
    const negLuck = estimateDamageRange(atk, def, { kind: 'melee', critChanceBonus: 30 });
    expect(negLuck.critChance).toBe(0);
    expect(negLuck.critFailChance).toBe(20);
  });
});

describe('Block 2 (service): abilityMeta preview metadata fixes', () => {
  test('removes fake attackKind / static heal on Zombie 3, Antipaladin 3, Incub 1, Patriarch 2', () => {
    const zState = makeState('Zombie', 'Knight');
    const zSlot3 = listPilotAbilities(zState, zState.units[0]!).find((a) => a.slot === 3)!;
    expect(zSlot3.attackKind).toBeUndefined();

    const apState = makeState('Antipaladin', 'Knight');
    const apSlot3 = listPilotAbilities(apState, apState.units[0]!).find((a) => a.slot === 3)!;
    expect(apSlot3.attackKind).toBeUndefined();
    expect(apSlot3.previewSource).toBe('ARROWS');

    const incState = makeState('Incub', 'Knight');
    const incSlot1 = listPilotAbilities(incState, incState.units[0]!).find((a) => a.slot === 1)!;
    expect(incSlot1.attackKind).toBeUndefined();
    expect(incSlot1.previewSource).toBe('MIND');

    const patState = makeState('Patriarch', 'Knight');
    const patSlot2 = listPilotAbilities(patState, patState.units[0]!).find((a) => a.slot === 2)!;
    expect(patSlot2.previewHealMin).toBeUndefined();
    expect(patSlot2.previewHealMax).toBeUndefined();
  });

  test('exposes accurate preview metadata for DemonLord, Detective, Knight, Marauder/Werewolf, OrcKing, Paladin, Titan', () => {
    const dl = makeState('DemonLord', 'Knight');
    const dlAbilities = listPilotAbilities(dl, dl.units[0]!);
    expect(dlAbilities.find((a) => a.slot === 2)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'WEAPON',
      previewDamageMult: 2,
    });
    expect(dlAbilities.find((a) => a.slot === 3)).toMatchObject({
      attackKind: 'magic',
      previewSource: 'FIRE',
      previewArmorIgnore: 0.2,
    });

    const det = makeState('Detective', 'Knight', { hostRow: ROW_BACK });
    const detAbilities = listPilotAbilities(det, det.units[0]!);
    expect(detAbilities.find((a) => a.slot === 4)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'WEAPON',
      previewDamageMult: 0.5,
      previewArmorIgnore: 0.1,
    });
    expect(detAbilities.find((a) => a.slot === 5)).toMatchObject({
      previewSource: 'WEAPON',
    });
    expect(detAbilities.find((a) => a.slot === 5)?.attackKind).toBeUndefined();

    const kn = makeState('Knight', 'OrcKing');
    expect(listPilotAbilities(kn, kn.units[0]!).find((a) => a.slot === 2)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'WEAPON',
      previewDamageMult: 0.75,
    });

    const mar = makeState('Marauder', 'Knight');
    const marAbilities = listPilotAbilities(mar, mar.units[0]!);
    expect(marAbilities.find((a) => a.slot === 2)).toMatchObject({
      attackKind: 'ranged',
      previewSource: 'ARROWS',
      previewDamageMult: 0.5,
      previewArmorIgnore: 0.1,
    });
    expect(marAbilities.find((a) => a.slot === 3)).toMatchObject({
      attackKind: 'ranged',
      previewSource: 'ARROWS',
      previewDamageMult: 1.25,
      previewArmorIgnore: 0.1,
    });
    expect(marAbilities.find((a) => a.slot === 5)).toMatchObject({
      previewSource: 'FIRE',
    });
    expect(marAbilities.find((a) => a.slot === 5)?.attackKind).toBeUndefined();

    const ww = makeState('Werewolf', 'Knight');
    expect(listPilotAbilities(ww, ww.units[0]!).find((a) => a.slot === 2)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'WEAPON',
    });

    const orc = makeState('OrcKing', 'Knight');
    const orcAbilities = listPilotAbilities(orc, orc.units[0]!);
    expect(orcAbilities.find((a) => a.slot === 3)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'WEAPON',
      previewDamageMult: 0.75,
      previewArmorIgnore: 0.5,
    });
    expect(orcAbilities.find((a) => a.slot === 4)).toMatchObject({
      attackKind: 'ranged',
      previewSource: 'ARROWS',
      previewDamageMult: 0.5,
    });

    const pal = makeState('Paladin', 'Knight', { hostRow: ROW_BACK });
    const palAbilities = listPilotAbilities(pal, pal.units[0]!);
    expect(palAbilities.find((a) => a.slot === 3)).toMatchObject({
      attackKind: 'magic',
      previewSource: 'HOLY',
      previewDamageMult: 1.1,
      previewArmorIgnore: 0.15,
    });
    expect(palAbilities.find((a) => a.slot === 4)).toMatchObject({
      attackKind: 'melee',
      previewSource: 'HOLY',
    });

    const tit = makeState('Titan', 'Knight');
    expect(listPilotAbilities(tit, tit.units[0]!).find((a) => a.slot === 5)).toMatchObject({
      attackKind: 'magic',
      previewSource: 'EARTH',
      previewDamageMult: 0.75,
    });
  });
});

describe('Block 2 (service): charge-hints & Archlich evolution prompts', () => {
  test('chargeHintFor omits Werewolf 4, includes Detective 2 & 3, fixes Witch gender typo', () => {
    const wwState = makeState('Werewolf', 'Knight');
    expect(chargeHintFor(wwState.units[0]!, wwState, 4)).toBeNull();

    const detState = makeState('Detective', 'Knight');
    const det = detState.units[0]!;
    expect(chargeHintFor(det, detState, 2)).toContain('Старт 2');
    expect(chargeHintFor(det, detState, 3)).toContain('Старт 2');

    const witchState = makeState('Witch', 'Knight');
    const witchHint = chargeHintFor(witchState.units[0]!, witchState, 1);
    expect(witchHint).toContain('следующее пополнение через');
    expect(witchHint).not.toContain('следующее через');
  });

  test('Archlich final evolution prompt descriptions reflect GhostWarrior and EvilTree mechanics', () => {
    const state = makeState('Archlich', 'Knight', {
      hostRow: ROW_BACK,
      extraPicks: [
        {
          id: 's1',
          playerId: 'h',
          heroClassCode: 'SkeletonChampion',
          row: ROW_FRONT,
          pickOrder: 2,
        },
      ],
      extraHeroes: [
        ['SkeletonChampion', hero('SkeletonChampion')],
        ['GhostWarrior', hero('GhostWarrior')],
        ['EvilTree', hero('EvilTree')],
      ],
    });
    const lich = state.units.find((u) => u.id === 'p1')!;
    const skel = state.units.find((u) => u.id === 's1')!;
    skel.isSummon = true;
    skel.summonerId = lich.id;
    skel.isLichSummon = true;
    skel.lichGrade = 4;
    lich.mana = 10;
    state.activeUnitId = lich.id;
    state.turnPlayerId = 'h';

    applyAction(state, {
      playerId: 'h',
      unitId: lich.id,
      action: 'ability',
      slot: 2,
      targetId: skel.id,
    });

    const prompt = state.pendingPrompt;
    expect(prompt?.kind).toBe('lich_final_form');
    const ghostOpt = prompt?.options.find((o) => o.id === 'ghost');
    const treeOpt = prompt?.options.find((o) => o.id === 'tree');
    expect(ghostOpt?.description).not.toContain('вампиризм');
    expect(ghostOpt?.description).not.toContain('урон растёт со смертями');
    expect(treeOpt?.description).not.toContain('Хуорн');
    expect(treeOpt?.description).not.toContain('сопротивление оружию ряду');
    expect(treeOpt?.description).toContain('броня ряду');
  });
});
