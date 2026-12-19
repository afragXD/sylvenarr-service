import { describe, expect, test } from 'bun:test';

import { applyFairStop, beginFairPhase, selectTrader, summarizeFair } from '../../economy/fair';
import { addItem } from '../../items/inventory';
import { DEFAULT_MATCH_RULES } from '../../matchRules';
import { beginPerkPhase } from '../../perks/offers';
import { listPilotAbilities, PILOT_CLASS_CODES } from '../abilities/registry';
import { enslaveUnit, grantEffect } from '../effects';
import { applyAction, createBattleState, toBattleSummary } from '../engine';
import type { HeroCatalogEntry } from '../types';

function hero(code: string, overrides: Partial<HeroCatalogEntry> = {}): HeroCatalogEntry {
  return {
    code,
    displayName: code,
    health: 220,
    damage: 30,
    armor: 5,
    initiative: 20,
    dodge: 0,
    luck: 0,
    accuracy: 100,
    power: 30,
    mana: 15,
    gold: 200,
    merchant: 0.1,
    size: 1,
    ...overrides,
  };
}

describe('Inquisitor slot 5 Silence (Немота) & UI mana gating', () => {
  test('slot 5 logs explicit Немота message on proc and resist message on miss', () => {
    // Roll succeeds with low random values (hit + silence proc)
    const procState = (() => {
      const heroes = new Map([
        [
          'Inquisitor',
          hero('Inquisitor', {
            displayName: 'Инквизитор',
            initiative: 99,
            accuracy: 100,
            mana: 10,
          }),
        ],
        ['Titan', hero('Titan', { displayName: 'Титан', initiative: 10 })],
      ]);
      const state = createBattleState({
        matchId: 'inq-silence-proc',
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'inq', playerId: 'h', heroClassCode: 'Inquisitor', row: 0, pickOrder: 1 },
          { id: 'tit', playerId: 'g', heroClassCode: 'Titan', row: 0, pickOrder: 1 },
        ],
        heroes,
      });
      // Force deterministic randInt: Math.random = 0.01 -> hit + silence proc (2 <= 53)
      const origRandom = Math.random;
      Math.random = () => 0.01;
      try {
        state.activeUnitId = 'inq';
        state.turnPlayerId = 'h';
        const res = applyAction(state, {
          playerId: 'h',
          unitId: 'inq',
          action: 'ability',
          slot: 5,
          targetId: 'tit',
        });
        expect(res.ok).toBe(true);
      } finally {
        Math.random = origRandom;
      }
      return state;
    })();

    const titan = procState.units.find((u) => u.id === 'tit')!;
    expect(titan.effects.some((e) => e.id === 'SILENCE' && e.rounds === 2)).toBe(true);
    expect(procState.log.some((line) => /Немот/i.test(line))).toBe(true);

    // Roll misses silence when Math.random returns 0.98 on the silence check
    const heroes = new Map([
      [
        'Inquisitor',
        hero('Inquisitor', { displayName: 'Инквизитор', initiative: 99, accuracy: 200, mana: 10 }),
      ],
      ['Mermaid', hero('Mermaid', { displayName: 'Русалка', initiative: 10, dodge: 0 })],
    ]);
    const missState = createBattleState({
      matchId: 'inq-silence-miss',
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      picks: [
        { id: 'inq', playerId: 'h', heroClassCode: 'Inquisitor', row: 0, pickOrder: 1 },
        { id: 'mer', playerId: 'g', heroClassCode: 'Mermaid', row: 0, pickOrder: 1 },
      ],
      heroes,
    });
    const origRandom = Math.random;
    Math.random = () => 0.95;
    try {
      missState.activeUnitId = 'inq';
      missState.turnPlayerId = 'h';
      const res = applyAction(missState, {
        playerId: 'h',
        unitId: 'inq',
        action: 'ability',
        slot: 5,
        targetId: 'mer',
      });
      expect(res.ok).toBe(true);
    } finally {
      Math.random = origRandom;
    }
    const mermaid = missState.units.find((u) => u.id === 'mer')!;
    expect(mermaid.effects.some((e) => e.id === 'SILENCE')).toBe(false);
    expect(missState.log.some((line) => /немот/i.test(line))).toBe(true);
  });

  test('SILENCE disables mana-spending abilities in listPilotAbilities across all mana heroes', () => {
    const manaHeroes: Array<{ code: string; manaSlots: number[]; freeSlots: number[] }> = [
      { code: 'Titan', manaSlots: [2, 4], freeSlots: [1, 3] },
      { code: 'Abbess', manaSlots: [1, 3, 4, 5], freeSlots: [] },
      { code: 'Archlich', manaSlots: [1, 2, 3, 4], freeSlots: [] },
      { code: 'Inquisitor', manaSlots: [2, 3, 4, 5], freeSlots: [1] },
      { code: 'Witch', manaSlots: [2, 4, 5], freeSlots: [1, 3] },
      { code: 'EvilTree', manaSlots: [2, 4, 5], freeSlots: [1, 3] },
      { code: 'Oracle', manaSlots: [1, 5], freeSlots: [3, 4] },
      { code: 'Paladin', manaSlots: [3, 5], freeSlots: [1, 2] },
      { code: 'Demiurge', manaSlots: [1, 3, 4, 5], freeSlots: [] },
      { code: 'Incub', manaSlots: [1, 2, 3], freeSlots: [] },
      { code: 'Herbalist', manaSlots: [2], freeSlots: [1, 3, 4] },
      { code: 'Marauder', manaSlots: [5], freeSlots: [1, 2, 3, 4] },
    ];

    for (const item of manaHeroes) {
      expect(PILOT_CLASS_CODES).toContain(item.code);
      const heroes = new Map([
        [item.code, hero(item.code, { mana: 20, initiative: 50 })],
        ['Knight', hero('Knight', { initiative: 10 })],
      ]);
      const state = createBattleState({
        matchId: `silence-${item.code}`,
        hostPlayerId: 'h',
        guestPlayerId: 'g',
        picks: [
          { id: 'u1', playerId: 'h', heroClassCode: item.code, row: 0, pickOrder: 1 },
          { id: 'u2', playerId: 'h', heroClassCode: 'Knight', row: 1, pickOrder: 2 },
          { id: 'e1', playerId: 'g', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
        ],
        heroes,
      });
      const actor = state.units.find((u) => u.id === 'u1')!;
      actor.ultaCharges = 2;
      grantEffect(actor, 'SILENCE', 2, 0);

      const listed = listPilotAbilities(state, actor);
      for (const slot of item.manaSlots) {
        const meta = listed.find((a) => a.slot === slot);
        expect(meta?.disabledReason).toBe('Немота — нельзя тратить ману');
      }
      for (const slot of item.freeSlots) {
        const meta = listed.find((a) => a.slot === slot);
        expect(meta?.disabledReason).toBeNull();
      }
    }
  });

  test('Patriarch slot 3 resurrect is disabled and cannot open prompt under SILENCE', () => {
    const heroes = new Map([
      ['Patriarch', hero('Patriarch', { mana: 20, initiative: 50 })],
      ['Knight', hero('Knight', { initiative: 10 })],
    ]);
    const state = createBattleState({
      matchId: 'silence-patriarch',
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      picks: [
        { id: 'pat', playerId: 'h', heroClassCode: 'Patriarch', row: 1, pickOrder: 1 },
        { id: 'ally', playerId: 'h', heroClassCode: 'Knight', row: 0, pickOrder: 2 },
        { id: 'foe', playerId: 'g', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
      ],
      heroes,
    });
    const pat = state.units.find((u) => u.id === 'pat')!;
    const ally = state.units.find((u) => u.id === 'ally')!;
    ally.alive = false;
    ally.health = 0;
    state.graveyard.push({
      unitId: ally.id,
      heroClassCode: ally.heroClassCode,
      displayName: ally.displayName,
      team: 0,
      forbiddenResurrect: false,
    });
    grantEffect(pat, 'SILENCE', 2, 0);

    const slot3 = listPilotAbilities(state, pat).find((a) => a.slot === 3);
    expect(slot3?.disabledReason).toBe('Немота — нельзя тратить ману');

    state.activeUnitId = 'pat';
    state.turnPlayerId = 'h';
    const res = applyAction(state, {
      playerId: 'h',
      unitId: 'pat',
      action: 'ability',
      slot: 3,
    });
    expect(res.ok).toBe(false);
    expect(state.pendingPrompt).toBeNull();
  });
});

describe('ENSLAVED unit in Fair and Perk phases', () => {
  test('enslaved hero trades for its original team and does not cancel 1v1 fair', () => {
    const heroes = new Map([
      [
        'Mermaid',
        hero('Mermaid', { displayName: 'Русалка', merchant: 0.05, gold: 150, initiative: 30 }),
      ],
      ['Titan', hero('Titan', { displayName: 'Титан', merchant: 0.5, gold: 300, initiative: 40 })],
    ]);
    const state = createBattleState({
      matchId: 'fair-enslave-1v1',
      hostPlayerId: 'host',
      guestPlayerId: 'guest',
      rules: { ...DEFAULT_MATCH_RULES, fairEnabled: true, fairFrequency: 5, shopSize: 6 },
      picks: [
        { id: 'mer', playerId: 'host', heroClassCode: 'Mermaid', row: 0, pickOrder: 1 },
        { id: 'tit', playerId: 'guest', heroClassCode: 'Titan', row: 0, pickOrder: 1 },
      ],
      heroes,
    });
    const mermaid = state.units.find((u) => u.id === 'mer')!;
    const titan = state.units.find((u) => u.id === 'tit')!;

    // Mermaid enslaves Titan right before round 5->6 fair boundary
    enslaveUnit(titan, mermaid);
    expect(titan.team).toBe(0);
    expect(titan.enslavedOriginTeam).toBe(1);

    state.stage = 6; // s = stage - 1 = 5 -> Fair 1
    expect(selectTrader(state, 0)?.id).toBe('mer');
    expect(selectTrader(state, 1)?.id).toBe('tit');
    expect(beginFairPhase(state)).toBe(true);
    expect(state.fair?.traderIds).toEqual(['mer', 'tit']);

    const summary = toBattleSummary(state);
    const summaryTitan = summary.units.find((u) => u.id === 'tit');
    expect(summaryTitan?.enslavedOriginTeam).toBe(1);

    // Whichever side goes first, guest can act with Titan when it's team 1's turn, while host cannot use Titan
    if (state.fair!.turnTeam === 0) {
      expect(applyFairStop(state, { playerId: 'host', unitId: 'tit' }).ok).toBe(false);
      expect(applyFairStop(state, { playerId: 'host', unitId: 'mer' }).ok).toBe(true);
    }
    expect(state.fair!.turnTeam).toBe(1);
    expect(applyFairStop(state, { playerId: 'guest', unitId: 'tit' }).ok).toBe(true);
  });

  test('enslaved hero receives perk offer for its original owner, not the enslaver', () => {
    const heroes = new Map([
      ['Mermaid', hero('Mermaid', { displayName: 'Русалка' })],
      ['Titan', hero('Titan', { displayName: 'Титан' })],
    ]);
    const state = createBattleState({
      matchId: 'perk-enslave',
      hostPlayerId: 'host',
      guestPlayerId: 'guest',
      rules: { ...DEFAULT_MATCH_RULES, fairEnabled: true, fairFrequency: 5 },
      picks: [
        { id: 'mer', playerId: 'host', heroClassCode: 'Mermaid', row: 0, pickOrder: 1 },
        { id: 'tit', playerId: 'guest', heroClassCode: 'Titan', row: 0, pickOrder: 1 },
      ],
      heroes,
    });
    const mermaid = state.units.find((u) => u.id === 'mer')!;
    const titan = state.units.find((u) => u.id === 'tit')!;
    enslaveUnit(titan, mermaid);

    state.stage = 5; // s = 4 -> Perk Day
    expect(beginPerkPhase(state)).toBe(true);
    const titanOffer = state.perkOffers?.find((o) => o.unitId === 'tit');
    expect(titanOffer?.playerId).toBe('guest');
  });

  test('summarizeFair includes description, category, tier, and quantity for own sellByTeam items', () => {
    const heroes = new Map([
      ['Titan', hero('Titan', { displayName: 'Титан', merchant: 0.2 })],
      ['Knight', hero('Knight', { displayName: 'Рыцарь' })],
    ]);
    const state = createBattleState({
      matchId: 'fair-sell-meta',
      hostPlayerId: 'host',
      guestPlayerId: 'guest',
      rules: { ...DEFAULT_MATCH_RULES, fairEnabled: true, fairFrequency: 5 },
      picks: [
        { id: 'tit', playerId: 'host', heroClassCode: 'Titan', row: 0, pickOrder: 1 },
        { id: 'kni', playerId: 'guest', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
      ],
      heroes,
    });
    addItem(state, 0, 117, 2);
    state.stage = 6;
    expect(beginFairPhase(state)).toBe(true);
    const summary = summarizeFair(state);
    const ownEntry = summary?.sellByTeam[0]?.find((i) => i.code === 117);
    expect(ownEntry).toBeTruthy();
    expect(ownEntry?.description?.length).toBeGreaterThan(3);
    expect(ownEntry?.category).toBe(7);
    expect(ownEntry?.tier).toBe(1);
    expect(ownEntry?.quantity).toBe(2);
  });
});
