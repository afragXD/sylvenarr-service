import { describe, expect, test } from 'bun:test';

import { createBattleState } from '../../game/combat/engine';
import { buildDraftPicks, loadHeroCatalog, resolveBattleRules } from '../../game/sim/catalog';
import { isBotDifficulty, mapBotMeta } from './bot-players';
import { isBotsTurnInBattle } from './bot-runner';

describe('bot-players metadata', () => {
  test('isBotDifficulty и mapBotMeta корректно различают сложности', () => {
    expect(isBotDifficulty('random')).toBe(true);
    expect(isBotDifficulty('tactical')).toBe(true);
    expect(isBotDifficulty('master')).toBe(true);
    expect(isBotDifficulty('unknown')).toBe(false);
    expect(isBotDifficulty(null)).toBe(false);

    expect(mapBotMeta('random')).toEqual({ difficulty: 'random', label: 'Новичок' });
    expect(mapBotMeta('tactical')).toEqual({ difficulty: 'tactical', label: 'Тактик' });
    expect(mapBotMeta('master')).toEqual({ difficulty: 'master', label: 'Мастер' });
    expect(mapBotMeta(null)).toBeNull();
  });
});

describe('isBotsTurnInBattle', () => {
  test('корректно определяет ход бота в фазах combat, perks, fair и pendingPrompt', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules({ fairEnabled: true });
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [{ heroClassCode: 'Paladin', row: 0 }],
      guest: [{ heroClassCode: 'Knight', row: 0 }],
      catalog,
    });
    const state = createBattleState({
      matchId: 'bot-turn-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });

    const humanUnit = state.units.find((u) => u.playerId === 'human')!;
    const botUnit = state.units.find((u) => u.playerId === 'bot')!;

    // 1. combat
    state.phase = 'combat';
    state.turnPlayerId = 'human';
    expect(isBotsTurnInBattle(state, 'bot')).toBe(false);
    state.turnPlayerId = 'bot';
    expect(isBotsTurnInBattle(state, 'bot')).toBe(true);

    // 2. pendingPrompt перебивает turnPlayerId по владельцу юнита
    const basePrompt = {
      unitId: humanUnit.id,
      kind: 'test',
      slot: 1 as const,
      options: [{ id: 'a', label: 'A' }],
      context: {},
      source: 'ability' as const,
    };
    state.pendingPrompt = basePrompt;
    expect(isBotsTurnInBattle(state, 'bot')).toBe(false);
    state.pendingPrompt = { ...basePrompt, unitId: botUnit.id };
    expect(isBotsTurnInBattle(state, 'bot')).toBe(true);
    state.pendingPrompt = null;

    // 3. perks — бот ходит только пока его собственный offer не done
    state.phase = 'perks';
    state.perkOffers = [
      { unitId: humanUnit.id, playerId: 'human', done: false, options: [] },
      { unitId: botUnit.id, playerId: 'bot', done: false, options: [] },
    ];
    expect(isBotsTurnInBattle(state, 'bot')).toBe(true);
    state.perkOffers[1]!.done = true;
    expect(isBotsTurnInBattle(state, 'bot')).toBe(false);

    // 4. fair — проверяет turnTeam и stopped
    state.phase = 'fair';
    state.fair = {
      index: 1,
      shop: [],
      turnTeam: 0,
      stopped: [false, false],
      traderIds: [humanUnit.id, botUnit.id],
    };
    expect(isBotsTurnInBattle(state, 'bot')).toBe(false);
    state.fair.turnTeam = 1;
    expect(isBotsTurnInBattle(state, 'bot')).toBe(true);
    state.fair.stopped[1] = true;
    expect(isBotsTurnInBattle(state, 'bot')).toBe(false);
  });
});
