import { Elysia } from 'elysia';

import { PlayersService } from '../../modules/players/service';
import { isCreatorRole, isStaffRole } from '../auth/roles';
import { verifyPlayerSession } from '../auth/session-token';
import { PLAYER_COOKIE_NAME } from '../constants/session';

type CookieBag = Record<string, { readonly value?: unknown } | undefined>;

async function resolveAuthenticatedPlayer(cookie: CookieBag) {
  const rawValue: unknown = cookie[PLAYER_COOKIE_NAME]?.value;
  const playerId = verifyPlayerSession(rawValue);
  if (!playerId) {
    return null;
  }
  return await PlayersService.findAuthenticatedById(playerId);
}

/**
 * Макросы optionalAuth / requireAuth / requireAdmin / requireCreator:
 * подписанная HMAC-cookie `playerId` → Player.
 */
export const playerSessionPlugin = new Elysia({ name: 'player-session' }).macro({
  optionalAuth: {
    async resolve({ cookie }) {
      const viewer = await resolveAuthenticatedPlayer(cookie);
      return { viewer };
    },
  },
  requireAuth: {
    async resolve({ cookie, status }) {
      const rawValue: unknown = cookie[PLAYER_COOKIE_NAME]?.value;
      if (typeof rawValue !== 'string' || rawValue.length === 0) {
        return status(401, { message: 'Требуется авторизация' });
      }
      const player = await resolveAuthenticatedPlayer(cookie);
      if (!player) {
        return status(401, { message: 'Сессия недействительна. Войдите снова' });
      }
      return { player };
    },
  },
  requireAdmin: {
    async resolve({ cookie, status }) {
      const rawValue: unknown = cookie[PLAYER_COOKIE_NAME]?.value;
      if (typeof rawValue !== 'string' || rawValue.length === 0) {
        return status(401, { message: 'Требуется авторизация' });
      }
      const player = await resolveAuthenticatedPlayer(cookie);
      if (!player) {
        return status(401, { message: 'Сессия недействительна. Войдите снова' });
      }
      if (!isStaffRole(player.role)) {
        return status(403, { message: 'Недостаточно прав' });
      }
      return { player };
    },
  },
  requireCreator: {
    async resolve({ cookie, status }) {
      const rawValue: unknown = cookie[PLAYER_COOKIE_NAME]?.value;
      if (typeof rawValue !== 'string' || rawValue.length === 0) {
        return status(401, { message: 'Требуется авторизация' });
      }
      const player = await resolveAuthenticatedPlayer(cookie);
      if (!player) {
        return status(401, { message: 'Сессия недействительна. Войдите снова' });
      }
      if (!isCreatorRole(player.role)) {
        return status(403, { message: 'Недостаточно прав' });
      }
      return { player };
    },
  },
});
