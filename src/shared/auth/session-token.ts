import { createHmac, timingSafeEqual } from 'node:crypto';

/** Срок жизни сессионной cookie игрока: 365 дней. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const TOKEN_VERSION = 'v1';
const DEV_FALLBACK_SECRET = 'sylvenarr-dev-session-secret-local-only';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SignSessionOptions = {
  readonly nowSec?: number;
  readonly secret?: string;
};

export type VerifySessionOptions = {
  readonly nowSec?: number;
  readonly maxAgeSec?: number;
  readonly secret?: string;
};

/**
 * Возвращает секрет для HMAC-подписи сессий:
 * приоритетно `SESSION_SECRET`, иначе `API_KEY` (бесшовный фолбэк для прода в Dokploy).
 */
export function resolveSessionSecret(explicitSecret?: string): string {
  const candidate =
    explicitSecret?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.API_KEY?.trim() ||
    '';
  if (candidate.length > 0) {
    return candidate;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('В production необходимо задать SESSION_SECRET (или API_KEY)');
  }
  return DEV_FALLBACK_SECRET;
}

function computeSignature(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/**
 * Формирует подписанный токен сессии `v1.<playerId>.<issuedAtSec>.<hmac>`.
 */
export function signPlayerSession(playerId: string, options: SignSessionOptions = {}): string {
  const normalizedId = playerId.trim();
  if (!UUID_RE.test(normalizedId)) {
    throw new Error('Некорректный UUID игрока для подписи сессии');
  }
  const issuedAt = Math.floor(options.nowSec ?? Date.now() / 1000);
  const secret = resolveSessionSecret(options.secret);
  const payload = `${TOKEN_VERSION}.${normalizedId}.${issuedAt}`;
  const signature = computeSignature(payload, secret);
  return `${payload}.${signature}`;
}

/**
 * Проверяет HMAC-SHA256 подпись, формат UUID и срок действия сессионной cookie.
 * Сырые неподписанные UUID всегда отклоняются.
 */
export function verifyPlayerSession(
  rawToken: unknown,
  options: VerifySessionOptions = {}
): string | null {
  if (typeof rawToken !== 'string' || rawToken.length === 0 || rawToken.length > 256) {
    return null;
  }
  const parts = rawToken.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const [version, playerId, issuedAtRaw, providedSignature] = parts;
  if (
    version !== TOKEN_VERSION ||
    !playerId ||
    !UUID_RE.test(playerId) ||
    !issuedAtRaw ||
    !/^\d{1,12}$/.test(issuedAtRaw) ||
    !providedSignature
  ) {
    return null;
  }

  const issuedAt = Number(issuedAtRaw);
  const nowSec = Math.floor(options.nowSec ?? Date.now() / 1000);
  const maxAgeSec = options.maxAgeSec ?? SESSION_MAX_AGE_SECONDS;
  if (!Number.isSafeInteger(issuedAt) || issuedAt > nowSec + 300 || nowSec - issuedAt > maxAgeSec) {
    return null;
  }

  const secret = resolveSessionSecret(options.secret);
  const expectedSignature = computeSignature(`${version}.${playerId}.${issuedAtRaw}`, secret);
  const providedBytes = Buffer.from(providedSignature, 'utf8');
  const expectedBytes = Buffer.from(expectedSignature, 'utf8');
  if (providedBytes.length !== expectedBytes.length) {
    return null;
  }
  if (!timingSafeEqual(providedBytes, expectedBytes)) {
    return null;
  }
  return playerId;
}

/**
 * Извлекает и декодирует значение именованной cookie из HTTP-заголовка `Cookie`.
 */
export function readCookieFromHeader(
  cookieHeader: string | null | undefined,
  name: string
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex);
    if (key !== name) {
      continue;
    }
    const rawValue = trimmed.slice(eqIndex + 1);
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}
