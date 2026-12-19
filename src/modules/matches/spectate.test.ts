import { describe, expect, test } from 'bun:test';

import {
  type BattleHubPayload,
  createBattleState,
  getSpectatorCount,
  type HeroClassStats,
  MAX_SPECTATORS_PER_MATCH,
  publishBattle,
  publishDraftUpdated,
  subscribeBattle,
  toBattleSummary,
  toSpectatorBattleSummary,
} from '../../game/combat';
import { pickRandomValid, validatePick } from '../../game/draft/rules';
import { publishTournamentUpdated, subscribeTournament } from '../tournaments/hub';
import { MatchesService } from './service';

function makeHeroStats(code: string, displayName: string): HeroClassStats {
  return {
    code,
    displayName,
    health: 120,
    damage: 25,
    armor: 5,
    initiative: 50,
    dodge: 10,
    luck: 10,
    accuracy: 85,
    power: 15,
    mana: 5,
    maxMana: 5,
    gold: 10,
    size: 1,
    morale: 0,
  };
}

describe('spectator battle summary & hub', () => {
  test('toSpectatorBattleSummary strips private perk offers, prompts, and action targets', () => {
    const heroes = new Map<string, HeroClassStats>([
      ['Knight', makeHeroStats('Knight', 'Рыцарь')],
      ['Oracle', makeHeroStats('Oracle', 'Оракул')],
    ]);
    const state = createBattleState({
      matchId: 'spectate-test-1',
      hostPlayerId: 'host-1',
      guestPlayerId: 'guest-1',
      picks: [
        { id: 'pick-1', playerId: 'host-1', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
        { id: 'pick-2', playerId: 'guest-1', heroClassCode: 'Oracle', row: 1, pickOrder: 2 },
      ],
      heroes,
    });
    state.pendingPrompt = {
      unitId: state.units[0]?.id ?? 'u1',
      kind: 'choose_target',
      slot: 2,
      options: [{ id: 'opt-1', label: 'Секретный выбор' }],
      source: 'ability',
      itemCode: undefined,
      context: {},
    };
    state.perkOffers = [
      {
        unitId: state.units[0]?.id ?? 'u1',
        playerId: 'host-1',
        done: false,
        options: [
          {
            id: 'perk-1',
            name: 'Тайный навык',
            description: 'Не должен утечь зрителю',
            kind: 'other',
            learned: false,
          },
        ],
      },
    ];

    const full = toBattleSummary(state);
    const spectator = toSpectatorBattleSummary(state);

    expect(full.pendingPrompt).not.toBeNull();
    expect(full.perkOffers?.[0]?.options).toHaveLength(1);

    expect(spectator.pendingPrompt).toBeNull();
    expect(spectator.legalTargetIds).toEqual([]);
    expect(spectator.legalSkillTargetIds).toEqual([]);
    expect(spectator.abilities).toEqual([]);
    expect(spectator.perkOffers?.[0]?.done).toBe(false);
    expect(spectator.perkOffers?.[0]?.options).toEqual([]);
    expect(spectator.units).toHaveLength(2);
    expect(spectator.stage).toBe(full.stage);
  });

  test('hub delivers full battle to participant, sanitized battle to spectator, and tracks counts', () => {
    const matchId = `hub-test-${Date.now()}`;
    const participantEvents: BattleHubPayload[] = [];
    const spectatorEvents: BattleHubPayload[] = [];

    const unsubP = subscribeBattle(
      matchId,
      (payload) => participantEvents.push(payload),
      'participant'
    );
    const unsubS1 = subscribeBattle(
      matchId,
      (payload) => spectatorEvents.push(payload),
      'spectator'
    );
    const unsubS2 = subscribeBattle(matchId, () => undefined, 'spectator');

    expect(unsubP).not.toBeNull();
    expect(unsubS1).not.toBeNull();
    expect(unsubS2).not.toBeNull();
    expect(getSpectatorCount(matchId)).toBe(2);

    const heroes = new Map<string, HeroClassStats>([
      ['Knight', makeHeroStats('Knight', 'Рыцарь')],
      ['Oracle', makeHeroStats('Oracle', 'Оракул')],
    ]);
    const state = createBattleState({
      matchId,
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      picks: [
        { id: 'p1', playerId: 'h', heroClassCode: 'Knight', row: 0, pickOrder: 1 },
        { id: 'p2', playerId: 'g', heroClassCode: 'Oracle', row: 1, pickOrder: 2 },
      ],
      heroes,
    });
    state.pendingPrompt = {
      unitId: state.units[0]?.id ?? 'u1',
      kind: 'choice',
      slot: 1,
      options: [{ id: 'x', label: 'X' }],
      source: 'ability',
      itemCode: undefined,
      context: {},
    };

    publishBattle(
      matchId,
      'battle:state',
      toBattleSummary(state),
      undefined,
      toSpectatorBattleSummary(state)
    );
    publishDraftUpdated(matchId);

    const pBattle = participantEvents.find((event) => event.type === 'battle:state');
    const sBattle = spectatorEvents.find((event) => event.type === 'battle:state');
    expect(pBattle?.type === 'battle:state' && pBattle.battle.pendingPrompt !== null).toBe(true);
    expect(sBattle?.type === 'battle:state' && sBattle.battle.pendingPrompt === null).toBe(true);
    expect(spectatorEvents.some((event) => event.type === 'match:draft-updated')).toBe(true);

    unsubS1?.();
    unsubS2?.();
    unsubP?.();
    expect(getSpectatorCount(matchId)).toBe(0);
  });

  test('hub enforces MAX_SPECTATORS_PER_MATCH limit', () => {
    const matchId = `limit-test-${Date.now()}`;
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < MAX_SPECTATORS_PER_MATCH; i += 1) {
      const unsub = subscribeBattle(matchId, () => undefined, 'spectator');
      expect(unsub).not.toBeNull();
      if (unsub) {
        unsubs.push(unsub);
      }
    }
    expect(subscribeBattle(matchId, () => undefined, 'spectator')).toBeNull();
    // Участник всё равно может подключиться даже при заполненных зрителях
    const participantUnsub = subscribeBattle(matchId, () => undefined, 'participant');
    expect(participantUnsub).not.toBeNull();
    participantUnsub?.();
    for (const unsub of unsubs) {
      unsub();
    }
    expect(getSpectatorCount(matchId)).toBe(0);
  });

  test('MatchesService.mapMatch hides inviteCode and preset picks for spectators', () => {
    const now = new Date();
    const dto = MatchesService.mapMatch(
      {
        id: 'm-1',
        status: 'drafting',
        inviteCode: 'SECRET',
        hostId: 'host-1',
        guestId: 'guest-1',
        winnerPlayerId: null,
        fightingStartedAt: null,
        finishedAt: null,
        createdAt: now,
        rules: { initialTeamSize: 3, spectatorsAllowed: true, presetsAllowed: true },
        host: { id: 'host-1', displayName: 'Host', avatarUrl: null },
        guest: { id: 'guest-1', displayName: 'Guest', avatarUrl: null },
        picks: [
          {
            id: 'pk-1',
            playerId: 'host-1',
            heroClassCode: 'Knight',
            row: 0,
            pickOrder: 1,
            source: 'preset',
            heroClass: { displayName: 'Рыцарь', size: 1 },
          },
        ],
        tournamentGame: null,
      },
      null,
      'other-viewer'
    );

    expect(dto.viewerRole).toBe('spectator');
    expect(dto.inviteCode).toBe('');
    expect(dto.draft.hostPicks[0]?.displayName).toBe('Скрыто');
    expect(dto.draft.hostPicks[0]?.heroClassCode).toBe('');
  });

  test('draft rules enforce bannedHeroCodes in validatePick and pickRandomValid', () => {
    const bannedCheck = validatePick({
      picks: [],
      playerId: 'p1',
      hero: { code: 'Archlich', displayName: 'Архилич', size: 1, isPlayable: true },
      row: 1,
      limits: {
        initialTeamSize: 3,
        maxRowSize: 4,
        heroDupes: 'allow',
        bannedHeroCodes: ['Archlich'],
      },
    });
    expect(bannedCheck.ok).toBe(false);

    const randomPick = pickRandomValid({
      picks: [],
      playerId: 'p1',
      heroes: [
        { code: 'Archlich', displayName: 'Архилич', size: 1, isPlayable: true },
        { code: 'Knight', displayName: 'Рыцарь', size: 1, isPlayable: true },
      ],
      limits: {
        initialTeamSize: 3,
        maxRowSize: 4,
        heroDupes: 'allow',
        bannedHeroCodes: ['Archlich'],
      },
    });
    expect(randomPick?.hero.code).toBe('Knight');
  });

  test('tournament hub broadcasts updates with launchedMatchId', () => {
    const received: Array<{ tournamentId: string; launchedMatchId?: string | null }> = [];
    const unsub = subscribeTournament('t-1', (payload) => received.push(payload));
    publishTournamentUpdated('t-1', 'match-42');
    unsub();
    expect(received).toEqual([
      { type: 'tournament:updated', tournamentId: 't-1', launchedMatchId: 'match-42' } as never,
    ]);
  });
});
