import { config } from './config';
import {
  startAbandonedMatchesCleanupSchedule,
  stopAbandonedMatchesCleanupSchedule,
} from './modules/matches/cleanup-schedule';
import { app } from './server';
import { prisma } from './shared/db/index';

if (process.argv.includes('--healthcheck')) {
  try {
    const res = await fetch(`http://127.0.0.1:${config.PORT}/healthcheck`, {
      signal: AbortSignal.timeout(3000),
    });
    process.exit(res.ok ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

const signals = ['SIGINT', 'SIGTERM'];

for (const signal of signals) {
  process.on(signal, async () => {
    console.log(`Received ${signal}. Initiating graceful shutdown...`);
    stopAbandonedMatchesCleanupSchedule();
    await app.stop();
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('uncaughtException', (error) => {
  console.error(error);
});

process.on('unhandledRejection', (error) => {
  console.error(error);
});

await prisma.$connect();
console.log('🗄️ Database was connected!');

startAbandonedMatchesCleanupSchedule();

app.listen(config.PORT, () =>
  console.log(`🦊 Server started at ${app.server?.url.origin} and mode ${config.NODE_ENV}`)
);
