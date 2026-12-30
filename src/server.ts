import { resolve, sep } from 'node:path';
import { cors } from '@elysiajs/cors';
import { swagger } from '@elysiajs/swagger';
import { Elysia } from 'elysia';
import { config } from './config';
import { appController } from './modules/app';
import { authController } from './modules/auth';
import { creatorMatchesController } from './modules/creator-matches';
import { heroesController } from './modules/heroes';
import { itemsController } from './modules/items';
import { matchesController } from './modules/matches';
import { matchesWsController } from './modules/matches/ws';
import { newsController } from './modules/news';
import { playersController } from './modules/players';
import { presetsController } from './modules/presets';
import { ratingController } from './modules/rating';
import { tournamentsController } from './modules/tournaments';
import { tournamentsWsController } from './modules/tournaments/ws';
import { isDev } from './utils/isDev';

const baseApp = new Elysia({
  aot: !isDev,
  precompile: !isDev,
  strictPath: true,
  serve: {
    maxRequestBodySize: 1024 * 1024 * 256, // 256MB
    idleTimeout: 75,
    hostname: '0.0.0.0',
  },
  cookie: {
    sameSite: isDev ? 'lax' : 'none',
    secure: !isDev,
    httpOnly: true,
    path: '/',
  },
});

if (isDev) {
  baseApp.use(swagger());
}

export const app = baseApp
  .use(
    cors({
      origin: [config.FRONTEND_URL, config.LOCAL_FRONTEND_URL, config.LOCAL_FRONTEND_URL2],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-API-Key'],
      credentials: true,
    })
  )
  .get('/static/*', async ({ params, set }) => {
    if (!isDev) {
      set.status = 404;
      return 'Not Found';
    }
    const relPath = params['*'];
    const publicRoot = resolve(config.STATIC_ROOT, 'public');
    const targetPath = resolve(publicRoot, relPath);
    if (!targetPath.startsWith(`${publicRoot}${sep}`)) {
      set.status = 403;
      return 'Forbidden';
    }
    const file = Bun.file(targetPath);
    if (!(await file.exists())) {
      set.status = 404;
      return 'Not Found';
    }
    return file;
  })
  .use(appController)
  .use(authController)
  .use(heroesController)
  .use(itemsController)
  .use(playersController)
  .use(matchesController)
  .use(matchesWsController)
  .use(ratingController)
  .use(newsController)
  .use(presetsController)
  .use(creatorMatchesController)
  .use(tournamentsController)
  .use(tournamentsWsController);
