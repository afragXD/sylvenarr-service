import { describe, expect, test } from 'bun:test';

import { DEFAULT_MATCH_RULES, parseMatchRules, resolveMatchRules } from './matchRules';

describe('parseMatchRules', () => {
  test('empty input → defaults', () => {
    const result = parseMatchRules({});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules).toEqual(DEFAULT_MATCH_RULES);
    }
  });

  test('clamps out-of-range fields', () => {
    const result = parseMatchRules({
      initialTeamSize: 99,
      maxTeamSize: 99,
      maxRowSize: 99,
      maxRounds: 99,
      healthBonus: 2,
      startingLevel: 99,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules.initialTeamSize).toBe(6);
      expect(result.rules.maxTeamSize).toBe(8);
      expect(result.rules.maxRowSize).toBe(4);
      expect(result.rules.maxRounds).toBe(40);
      expect(result.rules.healthBonus).toBe(1);
      expect(result.rules.startingLevel).toBe(30);
    }
  });

  test('defaults startingLevel to 1', () => {
    const result = parseMatchRules({});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules.startingLevel).toBe(1);
    }
  });

  test('fails when initial > maxTeam', () => {
    const result = parseMatchRules({
      initialTeamSize: 6,
      maxTeamSize: 4,
      maxRowSize: 4,
    });
    expect(result.ok).toBe(false);
  });

  test('fails when initial > maxRowSize * 2', () => {
    const result = parseMatchRules({
      initialTeamSize: 5,
      maxTeamSize: 8,
      maxRowSize: 2,
    });
    expect(result.ok).toBe(false);
  });

  test('resolveMatchRules falls back on invalid cross-field', () => {
    const rules = resolveMatchRules({
      initialTeamSize: 6,
      maxTeamSize: 2,
    });
    expect(rules).toEqual(DEFAULT_MATCH_RULES);
  });

  test('missing heroDupes → allow', () => {
    const result = parseMatchRules({ initialTeamSize: 3 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules.heroDupes).toBe('allow');
    }
  });

  test('accepts heroDupes uniqueMatch', () => {
    const result = parseMatchRules({ heroDupes: 'uniqueMatch' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules.heroDupes).toBe('uniqueMatch');
    }
  });

  test('unknown heroDupes → allow', () => {
    const result = parseMatchRules({ heroDupes: 'nope' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rules.heroDupes).toBe('allow');
    }
  });

  test('defaults rated to true; accepts friendly', () => {
    const def = parseMatchRules({});
    expect(def.ok).toBe(true);
    if (def.ok) {
      expect(def.rules.rated).toBe(true);
    }
    const friendly = parseMatchRules({ rated: false });
    expect(friendly.ok).toBe(true);
    if (friendly.ok) {
      expect(friendly.rules.rated).toBe(false);
    }
  });

  test('defaults presetsAllowed, allowDrawOffer, spectatorsAllowed, bannedHeroCodes', () => {
    const def = parseMatchRules({});
    expect(def.ok).toBe(true);
    if (def.ok) {
      expect(def.rules.presetsAllowed).toBe(true);
      expect(def.rules.allowDrawOffer).toBe(true);
      expect(def.rules.spectatorsAllowed).toBe(true);
      expect(def.rules.bannedHeroCodes).toEqual([]);
    }

    const custom = parseMatchRules({
      presetsAllowed: false,
      allowDrawOffer: false,
      spectatorsAllowed: false,
      bannedHeroCodes: ['Archlich', 'Archlich', '  ', 'Titan'],
    });
    expect(custom.ok).toBe(true);
    if (custom.ok) {
      expect(custom.rules.presetsAllowed).toBe(false);
      expect(custom.rules.allowDrawOffer).toBe(false);
      expect(custom.rules.spectatorsAllowed).toBe(false);
      expect(custom.rules.bannedHeroCodes).toEqual(['Archlich', 'Titan']);
    }
  });
});
