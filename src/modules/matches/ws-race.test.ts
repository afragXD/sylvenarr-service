import { describe, expect, test } from 'bun:test';

import { getSpectatorCount } from '../../game/combat';
import { signPlayerSession } from '../../shared/auth/session-token';
import { PLAYER_COOKIE_NAME } from '../../shared/constants/session';
import { handleMatchWsClose, handleMatchWsOpen, type MatchWsLookupRow } from './ws';

const HOST_UUID = '550e8400-e29b-41d4-a716-446655440000';
const GUEST_UUID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

describe('matches WebSocket open/close race & signed session auth', () => {
  test('does not leak zombie spectator subscription if socket closes while DB lookup is pending', async () => {
    const matchId = '11111111-2222-4333-8444-555555555555';
    let resolveMatch!: (value: MatchWsLookupRow | null) => void;
    const pendingLookup = new Promise<MatchWsLookupRow | null>((resolve) => {
      resolveMatch = resolve;
    });

    let lookupCalls = 0;
    const sentFrames: string[] = [];
    const fakeWs = {
      data: {
        params: { id: matchId },
        request: new Request('http://localhost:4000/matches/ws/test'),
      },
      send: (payload: string) => {
        sentFrames.push(payload);
      },
      close: () => {},
    };

    handleMatchWsOpen(fakeWs, {
      findMatch: () => {
        lookupCalls += 1;
        return pendingLookup;
      },
      getBattleState: async () => null,
    });
    // Клиент закрывает сокет до того, как завершился запрос в БД
    handleMatchWsClose(fakeWs);

    resolveMatch({
      hostId: HOST_UUID,
      guestId: GUEST_UUID,
      status: 'fighting',
      rules: { spectatorsAllowed: true },
      botDifficulty: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect(lookupCalls).toBe(1);
    expect(getSpectatorCount(matchId)).toBe(0);
    expect(sentFrames).toEqual([]);
  });

  test('treats unsigned raw UUID cookie as spectator, and signed HMAC cookie as participant', async () => {
    const matchId = '22222222-3333-4444-8555-666666666666';
    const findMatch = async (): Promise<MatchWsLookupRow> => ({
      hostId: HOST_UUID,
      guestId: GUEST_UUID,
      status: 'fighting',
      rules: { spectatorsAllowed: true },
      botDifficulty: null,
    });

    const forgedWs = {
      data: {
        params: { id: matchId },
        request: new Request('http://localhost:4000/matches/ws/test', {
          headers: { cookie: `${PLAYER_COOKIE_NAME}=${HOST_UUID}` },
        }),
      },
      send: () => {},
      close: () => {},
    };

    handleMatchWsOpen(forgedWs, { findMatch, getBattleState: async () => null });
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect((forgedWs.data as { role?: string }).role).toBe('spectator');
    expect(getSpectatorCount(matchId)).toBe(1);
    handleMatchWsClose(forgedWs);
    expect(getSpectatorCount(matchId)).toBe(0);

    const validCookie = signPlayerSession(HOST_UUID);
    const participantWs = {
      data: {
        params: { id: matchId },
        request: new Request('http://localhost:4000/matches/ws/test', {
          headers: { cookie: `${PLAYER_COOKIE_NAME}=${encodeURIComponent(validCookie)}` },
        }),
      },
      send: () => {},
      close: () => {},
    };

    handleMatchWsOpen(participantWs, { findMatch, getBattleState: async () => null });
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect((participantWs.data as { role?: string }).role).toBe('participant');
    handleMatchWsClose(participantWs);
  });
});
