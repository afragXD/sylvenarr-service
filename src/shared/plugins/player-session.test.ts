import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { signPlayerSession, verifyPlayerSession } from '../auth/session-token';
import { PLAYER_COOKIE_NAME } from '../constants/session';

const SAMPLE_PLAYER_ID = '550e8400-e29b-41d4-a716-446655440000';

const SAMPLE_PLAYER = {
  id: SAMPLE_PLAYER_ID,
  displayName: 'Архонт',
  avatarUrl: null,
  email: null,
  role: 'creator' as const,
  providers: ['yandex'],
  createdAt: '2026-12-01T00:00:00.000Z',
};

describe('playerSessionPlugin in production minified Elysia bundle', () => {
  test('bundled minified plugin handles optionalAuth (/players/me) and requireAuth without cookie crash', async () => {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, './player-session.ts')],
      target: 'bun',
      minify: { whitespace: true, syntax: true },
      external: ['pg', '@prisma/adapter-pg', 'ioredis'],
    });
    expect(built.success).toBe(true);

    const cacheRoot = join(import.meta.dir, '../../../node_modules');
    const tempDir = mkdtempSync(join(cacheRoot, '.session-test-'));
    const bundlePath = join(tempDir, 'player-session.min.mjs');
    writeFileSync(bundlePath, await built.outputs[0]!.text(), 'utf8');

    try {
      const { Elysia } = await import('elysia');
      const { createPlayerSessionPlugin } = (await import(pathToFileURL(bundlePath).href)) as {
        createPlayerSessionPlugin: typeof import('./player-session').createPlayerSessionPlugin;
      };
      const sessionPlugin = createPlayerSessionPlugin(async (id) =>
        id === SAMPLE_PLAYER_ID ? SAMPLE_PLAYER : null
      );
      const sub = new Elysia({ prefix: '/players' })
        .use(sessionPlugin)
        .get('/me', ({ viewer }) => viewer, { optionalAuth: true })
        .get('/presets', ({ player }) => ({ id: player.id }), { requireAuth: true })
        .get('/admin-only', ({ player }) => ({ id: player.id }), { requireAdmin: true })
        .get('/creator-only', ({ player }) => ({ id: player.id }), { requireCreator: true });
      const app = new Elysia({ aot: true, precompile: true }).use(sub);

      // 1. Гость на optionalAuth (/players/me) — 200 null (не 500 cookie[PLAYER_COOKIE_NAME])
      const guestMe = await app.handle(new Request('http://localhost/players/me'));
      const guestBody = await guestMe.text();
      expect(guestMe.status).toBe(200);
      expect(guestBody === '' || guestBody === 'null').toBe(true);

      // 2. Сырой UUID без HMAC на /players/me — 200 null
      const rawMe = await app.handle(
        new Request('http://localhost/players/me', {
          headers: { cookie: `${PLAYER_COOKIE_NAME}=${SAMPLE_PLAYER_ID}` },
        })
      );
      const rawBody = await rawMe.text();
      expect(rawMe.status).toBe(200);
      expect(rawBody === '' || rawBody === 'null').toBe(true);

      // 3. Валидный HMAC токен на /players/me — 200 + профиль игрока
      const token = signPlayerSession(SAMPLE_PLAYER_ID);
      const authedMe = await app.handle(
        new Request('http://localhost/players/me', {
          headers: { cookie: `${PLAYER_COOKIE_NAME}=${encodeURIComponent(token)}` },
        })
      );
      expect(authedMe.status).toBe(200);
      const parsedPlayer = (await authedMe.json()) as { id: string; displayName: string };
      expect(parsedPlayer.id).toBe(SAMPLE_PLAYER_ID);

      // 4. Защищённые роуты requireAuth / requireAdmin / requireCreator
      const guestPresets = await app.handle(new Request('http://localhost/players/presets'));
      expect(guestPresets.status).toBe(401);

      const rawPresets = await app.handle(
        new Request('http://localhost/players/presets', {
          headers: { cookie: `${PLAYER_COOKIE_NAME}=${SAMPLE_PLAYER_ID}` },
        })
      );
      expect(rawPresets.status).toBe(401);

      const cookieHeader = { cookie: `${PLAYER_COOKIE_NAME}=${encodeURIComponent(token)}` };
      expect(
        (
          await app.handle(
            new Request('http://localhost/players/presets', { headers: cookieHeader })
          )
        ).status
      ).toBe(200);
      expect(
        (
          await app.handle(
            new Request('http://localhost/players/admin-only', { headers: cookieHeader })
          )
        ).status
      ).toBe(200);
      expect(
        (
          await app.handle(
            new Request('http://localhost/players/creator-only', { headers: cookieHeader })
          )
        ).status
      ).toBe(200);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('auth controller signs playerId cookie on all login endpoints including OAuth callback', () => {
    const authSource = readFileSync(join(import.meta.dir, '../../modules/auth/index.ts'), 'utf8');
    expect(authSource).not.toContain('value: player.id');
    const signedMatches = authSource.match(/value:\s*signPlayerSession\(player\.id\)/g) ?? [];
    expect(signedMatches.length).toBeGreaterThanOrEqual(3);

    const token = signPlayerSession(SAMPLE_PLAYER_ID);
    expect(verifyPlayerSession(token)).toBe(SAMPLE_PLAYER_ID);
  });
});
