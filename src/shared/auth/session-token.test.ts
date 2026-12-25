import { describe, expect, test } from 'bun:test';

import {
  readCookieFromHeader,
  SESSION_MAX_AGE_SECONDS,
  signPlayerSession,
  verifyPlayerSession,
} from './session-token';

const TEST_SECRET = 'test-hmac-secret-key-at-least-32-chars';
const PLAYER_UUID = '550e8400-e29b-41d4-a716-446655440000';
const OTHER_UUID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

describe('session-token (HMAC-SHA256)', () => {
  test('signs and verifies a valid player UUID token', () => {
    const nowSec = 1_800_000_000;
    const token = signPlayerSession(PLAYER_UUID, { nowSec, secret: TEST_SECRET });
    expect(token.startsWith(`v1.${PLAYER_UUID}.${nowSec}.`)).toBe(true);

    const verified = verifyPlayerSession(token, {
      nowSec: nowSec + 3600,
      secret: TEST_SECRET,
    });
    expect(verified).toBe(PLAYER_UUID);
  });

  test('rejects raw unsigned UUID (blocks DevTools account takeover from /rating)', () => {
    expect(verifyPlayerSession(PLAYER_UUID, { secret: TEST_SECRET })).toBeNull();
  });

  test('rejects token when playerId is swapped to another UUID', () => {
    const nowSec = 1_800_000_000;
    const token = signPlayerSession(PLAYER_UUID, { nowSec, secret: TEST_SECRET });
    const forged = token.replace(PLAYER_UUID, OTHER_UUID);
    expect(verifyPlayerSession(forged, { nowSec, secret: TEST_SECRET })).toBeNull();
  });

  test('rejects token signed with a different secret or tampered signature', () => {
    const nowSec = 1_800_000_000;
    const token = signPlayerSession(PLAYER_UUID, { nowSec, secret: TEST_SECRET });
    expect(
      verifyPlayerSession(token, { nowSec, secret: 'wrong-secret-key-1234567890' })
    ).toBeNull();

    const tampered = `${token.slice(0, -2)}ab`;
    expect(verifyPlayerSession(tampered, { nowSec, secret: TEST_SECRET })).toBeNull();
  });

  test('rejects expired token and non-UUID payloads', () => {
    const nowSec = 1_800_000_000;
    const token = signPlayerSession(PLAYER_UUID, { nowSec, secret: TEST_SECRET });
    expect(
      verifyPlayerSession(token, {
        nowSec: nowSec + SESSION_MAX_AGE_SECONDS + 1,
        secret: TEST_SECRET,
      })
    ).toBeNull();

    expect(() => signPlayerSession('not-a-uuid', { nowSec, secret: TEST_SECRET })).toThrow();
    expect(verifyPlayerSession('', { secret: TEST_SECRET })).toBeNull();
    expect(verifyPlayerSession(null, { secret: TEST_SECRET })).toBeNull();
  });

  test('extracts and URL-decodes named cookie from Cookie header', () => {
    const token = signPlayerSession(PLAYER_UUID, { nowSec: 1_800_000_000, secret: TEST_SECRET });
    const header = `theme=dark; playerId=${encodeURIComponent(token)}; foo=bar`;
    expect(readCookieFromHeader(header, 'playerId')).toBe(token);
    expect(readCookieFromHeader(header, 'missing')).toBeNull();
    expect(readCookieFromHeader(null, 'playerId')).toBeNull();
  });
});
