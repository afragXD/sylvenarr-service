import { readCookieFromHeader, verifyPlayerSession } from '../auth/session-token';
import { PLAYER_COOKIE_NAME } from '../constants/session';

/**
 * Безопасно разбирает входящий JSON-кадр WebSocket в объект с полем `type`.
 */
export function parseWsJsonFrame(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  }
  if (typeof raw === 'object' && raw !== null && 'type' in raw) {
    return raw as Record<string, unknown>;
  }
  return null;
}

/**
 * Извлекает и верифицирует HMAC-подписанный `playerId` из HTTP-запроса рукопожатия WebSocket.
 */
export function resolveWsPlayerId(request: Request): string | null {
  const rawCookie = readCookieFromHeader(request.headers.get('cookie'), PLAYER_COOKIE_NAME);
  return verifyPlayerSession(rawCookie);
}
