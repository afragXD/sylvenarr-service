import { join } from 'node:path';

import env from 'env-var';

const nodeEnv = env
  .get('NODE_ENV')
  .default('development')
  .asEnum(['production', 'test', 'development']);

const apiKey = env.get('API_KEY').default('').asString();
const sessionSecret = env.get('SESSION_SECRET').default('').asString() || apiKey;

if (nodeEnv === 'production' && sessionSecret.trim().length < 16) {
  throw new Error('В production должен быть задан SESSION_SECRET (или API_KEY длиной >= 16)');
}

export const config = {
  NODE_ENV: nodeEnv,

  PORT: env.get('PORT').default(4000).asPortNumber(),
  API_URL: env
    .get('API_URL')
    .default(`https://${env.get('PUBLIC_DOMAIN').asString()}`)
    .asString(),
  DATABASE_URL: env.get('DATABASE_URL').required().asString(),
  /** Опционально до фазы 3 (realtime бой). */
  REDIS_URL: env.get('REDIS_URL').asString(),
  API_KEY: apiKey,
  SESSION_SECRET: sessionSecret || 'sylvenarr-dev-session-secret-local-only',
  FRONTEND_URL: env.get('FRONTEND_URL').required().asString(),
  LOCAL_FRONTEND_URL: env.get('LOCAL_FRONTEND_URL').default('http://localhost:4001').asString(),
  LOCAL_FRONTEND_URL2: env.get('LOCAL_FRONTEND_URL2').default('https://localhost:4001').asString(),

  YANDEX_CLIENT_ID: env.get('YANDEX_CLIENT_ID').asString(),
  YANDEX_CLIENT_SECRET: env.get('YANDEX_CLIENT_SECRET').asString(),
  YANDEX_REDIRECT_URI: env.get('YANDEX_REDIRECT_URI').asString(),

  AUTH_SUCCESS_REDIRECT: env.get('AUTH_SUCCESS_REDIRECT').asString(),
  AUTH_ERROR_REDIRECT: env.get('AUTH_ERROR_REDIRECT').asString(),

  /**
   * Корень общего volume со статикой (Angie + service).
   * Прод: `/app/static`. Локально: `./static` от cwd сервиса.
   */
  STATIC_ROOT: env
    .get('STATIC_ROOT')
    .default(nodeEnv === 'production' ? '/app/static' : join(process.cwd(), 'static'))
    .asString(),
};
