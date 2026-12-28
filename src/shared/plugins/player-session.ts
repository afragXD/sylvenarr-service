import { Elysia } from 'elysia';

import { PlayersService } from '../../modules/players/service';
import { isCreatorRole, isStaffRole } from '../auth/roles';
import { readCookieFromHeader, verifyPlayerSession } from '../auth/session-token';
import { PLAYER_COOKIE_NAME } from '../constants/session';

function readRawPlayerToken(request: Request): string | null {
  return readCookieFromHeader(request.headers.get('cookie'), PLAYER_COOKIE_NAME);
}

export type FindAuthenticatedPlayer = (
  playerId: string
) => ReturnType<typeof PlayersService.findAuthenticatedById>;

/**
 * Создаёт плагин макросов optionalAuth / requireAuth / requireAdmin / requireCreator:
 * подписанная HMAC-cookie `playerId` из заголовка `Cookie` → Player.
 * Чтение через `request.headers` не зависит от AOT/Sucrose инференса `ctx.cookie` при `--minify-syntax`.
 */
export function createPlayerSessionPlugin(
  findPlayer: FindAuthenticatedPlayer = (playerId) => PlayersService.findAuthenticatedById(playerId)
) {
  async function resolveAuthenticatedPlayerFromToken(rawToken: string | null) {
    const playerId = verifyPlayerSession(rawToken);
    if (!playerId) {
      return null;
    }
    return await findPlayer(playerId);
  }

  return new Elysia({ name: 'player-session' }).macro({
    optionalAuth: {
      async resolve({ request }) {
        const viewer = await resolveAuthenticatedPlayerFromToken(readRawPlayerToken(request));
        return { viewer };
      },
    },
    requireAuth: {
      async resolve({ request, status }) {
        const rawToken = readRawPlayerToken(request);
        if (!rawToken) {
          return status(401, { message: 'Требуется авторизация' });
        }
        const player = await resolveAuthenticatedPlayerFromToken(rawToken);
        if (!player) {
          return status(401, { message: 'Сессия недействительна. Войдите снова' });
        }
        return { player };
      },
    },
    requireAdmin: {
      async resolve({ request, status }) {
        const rawToken = readRawPlayerToken(request);
        if (!rawToken) {
          return status(401, { message: 'Требуется авторизация' });
        }
        const player = await resolveAuthenticatedPlayerFromToken(rawToken);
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
      async resolve({ request, status }) {
        const rawToken = readRawPlayerToken(request);
        if (!rawToken) {
          return status(401, { message: 'Требуется авторизация' });
        }
        const player = await resolveAuthenticatedPlayerFromToken(rawToken);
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
}

export const playerSessionPlugin = createPlayerSessionPlugin();
