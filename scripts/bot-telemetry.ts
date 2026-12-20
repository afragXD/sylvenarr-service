/**
 * Аналитика завершённых боёв против ботов для баланса и улучшения ИИ.
 *
 * Usage:
 *   bun scripts/bot-telemetry.ts
 *   bun scripts/bot-telemetry.ts --difficulty master --days 30 --limit 500
 *   bun scripts/bot-telemetry.ts --match <matchId>
 */
import type { BattleActionRecord, DraftPickSnap, MatchResultSnapshot } from '../src/game/combat';
import { resolveMatchRules } from '../src/game/matchRules';
import { prisma } from '../src/shared/db';

type ParsedArgs = {
  readonly difficulty: 'master' | 'tactical' | 'random' | 'all';
  readonly days: number;
  readonly limit: number;
  readonly matchId: string | null;
};

function parseArgs(argv: ReadonlyArray<string>): ParsedArgs {
  let difficulty: ParsedArgs['difficulty'] = 'master';
  let days = 30;
  let limit = 500;
  let matchId: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--difficulty' && next) {
      if (next === 'master' || next === 'tactical' || next === 'random' || next === 'all') {
        difficulty = next;
      }
      i += 1;
    } else if (arg === '--days' && next) {
      const n = Number(next);
      if (Number.isFinite(n) && n > 0) {
        days = Math.floor(n);
      }
      i += 1;
    } else if (arg === '--limit' && next) {
      const n = Number(next);
      if (Number.isFinite(n) && n > 0) {
        limit = Math.floor(n);
      }
      i += 1;
    } else if (arg === '--match' && next) {
      matchId = next.trim();
      i += 1;
    }
  }

  return { difficulty, days, limit, matchId };
}

function asSnapshot(value: unknown): MatchResultSnapshot | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const snap = value as Partial<MatchResultSnapshot>;
  if (!snap.host || !snap.guest || !Array.isArray(snap.log)) {
    return null;
  }
  return snap as MatchResultSnapshot;
}

function formatAction(rec: BattleActionRecord): string {
  const side = rec.team === 0 ? 'ИГРОК' : 'БОТ  ';
  const unit = rec.unitClass ? `${rec.unitClass}(${rec.unitId})` : rec.unitId;
  const parts: string[] = [
    `#${String(rec.seq).padStart(3, ' ')} R${rec.stage} [${rec.phase}] ${side} ${unit}: ${rec.action}`,
  ];
  if (rec.slot !== undefined) {
    parts.push(`slot=${rec.slot}`);
  }
  if (rec.targetId) {
    parts.push(`-> ${rec.targetClass ? `${rec.targetClass}(${rec.targetId})` : rec.targetId}`);
  }
  if (rec.choice) {
    parts.push(`choice=${rec.choice}`);
  }
  if (rec.itemCode !== undefined) {
    parts.push(`item=${rec.itemCode}`);
  }
  if (rec.perkId) {
    parts.push(`perk=${rec.perkId}`);
  }
  return parts.join(' ');
}

function formatDraftPick(pick: DraftPickSnap): string {
  const side = pick.team === 0 ? 'ИГРОК' : 'БОТ  ';
  const row = pick.row === 0 ? 'П' : 'З';
  const src = pick.source === 'preset' ? ' [пресет]' : '';
  return `  ${pick.pickOrder}. ${side}: ${pick.heroClassCode} (${row})${src}`;
}

async function printSingleMatch(matchId: string): Promise<void> {
  const row = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      host: { select: { displayName: true } },
      guest: { select: { displayName: true } },
    },
  });
  if (!row) {
    console.error(`Матч не найден: ${matchId}`);
    return;
  }
  const snap = asSnapshot(row.resultSnapshot);
  const rules = resolveMatchRules(row.rules);
  console.log(`\n=== Разбор матча ${row.id} ===`);
  console.log(
    `Игрок: ${row.host.displayName} vs ${row.guest?.displayName ?? '—'} (bot=${row.botDifficulty ?? 'PvP'})`
  );
  console.log(
    `Статус: ${row.status} | Исход: ${snap?.outcome ?? '—'} (${snap?.endedBy ?? 'legacy'}) | Раундов: ${snap?.stage ?? '—'}`
  );
  console.log(
    `Правила: ${rules.initialTeamSize}v${rules.initialTeamSize}, startLvl=${rules.startingLevel}, fair=${rules.fairEnabled}, rated=${rules.rated}`
  );

  if (snap?.draftOrder && snap.draftOrder.length > 0) {
    console.log('\n--- Порядок драфта ---');
    for (const pick of snap.draftOrder) {
      console.log(formatDraftPick(pick));
    }
  } else {
    console.log('\n--- Порядок драфта: нет данных (матч до добавления телеметрии) ---');
  }

  if (snap?.actions && snap.actions.length > 0) {
    console.log(`\n--- Пошаговые действия (${snap.actions.length}) ---`);
    for (const action of snap.actions) {
      console.log(formatAction(action));
    }
  } else {
    console.log('\n--- Пошаговые действия: нет данных (матч до добавления телеметрии) ---');
  }

  if (snap && snap.log.length > 0) {
    console.log('\n--- Хвост лога ---');
    for (const line of snap.log) {
      console.log(`  ${line}`);
    }
  }
}

type HeroCounterStat = {
  games: number;
  humanWins: number;
  botWins: number;
  draws: number;
};

async function printAggregateReport(args: ParsedArgs): Promise<void> {
  const since = new Date(Date.now() - args.days * 24 * 60 * 60 * 1000);
  const rows = await prisma.match.findMany({
    where: {
      status: 'finished',
      botDifficulty: args.difficulty === 'all' ? { not: null } : args.difficulty,
      finishedAt: { gte: since },
    },
    orderBy: { finishedAt: 'desc' },
    take: args.limit,
    select: {
      id: true,
      hostId: true,
      guestId: true,
      winnerPlayerId: true,
      botDifficulty: true,
      rules: true,
      resultSnapshot: true,
      finishedAt: true,
    },
  });

  console.log(
    `\n=== Телеметрия боёв с ботами (difficulty=${args.difficulty}, за ${args.days} дн., матчей: ${rows.length}) ===`
  );
  if (rows.length === 0) {
    console.log('Завершённых матчей за период пока нет.');
    return;
  }

  let botWins = 0;
  let humanWins = 0;
  let draws = 0;
  let surrenders = 0;
  let totalRounds = 0;
  let roundSamples = 0;
  let withReplay = 0;
  let withDraftOrder = 0;

  const humanHeroStats = new Map<string, HeroCounterStat>();
  const botHeroStats = new Map<string, HeroCounterStat>();
  const recentLossesForBot: Array<{
    id: string;
    stage: number;
    humanTeam: string;
    botTeam: string;
  }> = [];

  const bump = (
    map: Map<string, HeroCounterStat>,
    code: string,
    outcome: 'human' | 'bot' | 'draw'
  ): void => {
    const entry = map.get(code) ?? { games: 0, humanWins: 0, botWins: 0, draws: 0 };
    entry.games += 1;
    if (outcome === 'human') {
      entry.humanWins += 1;
    } else if (outcome === 'bot') {
      entry.botWins += 1;
    } else {
      entry.draws += 1;
    }
    map.set(code, entry);
  };

  for (const row of rows) {
    const snap = asSnapshot(row.resultSnapshot);
    const outcome: 'human' | 'bot' | 'draw' =
      row.winnerPlayerId === row.hostId
        ? 'human'
        : row.winnerPlayerId === row.guestId
          ? 'bot'
          : 'draw';

    if (outcome === 'bot') {
      botWins += 1;
    } else if (outcome === 'human') {
      humanWins += 1;
    } else {
      draws += 1;
    }
    if (snap?.endedBy === 'surrender') {
      surrenders += 1;
    }
    if (snap?.stage) {
      totalRounds += snap.stage;
      roundSamples += 1;
    }
    if (snap?.actions && snap.actions.length > 0) {
      withReplay += 1;
    }
    if (snap?.draftOrder && snap.draftOrder.length > 0) {
      withDraftOrder += 1;
    }

    const humanCodes = snap?.draftOrder
      ? snap.draftOrder.filter((p) => p.team === 0).map((p) => p.heroClassCode)
      : (snap?.host.units.map((u) => u.heroClassCode) ?? []);
    const botCodes = snap?.draftOrder
      ? snap.draftOrder.filter((p) => p.team === 1).map((p) => p.heroClassCode)
      : (snap?.guest.units.map((u) => u.heroClassCode) ?? []);

    for (const code of new Set(humanCodes)) {
      bump(humanHeroStats, code, outcome);
    }
    for (const code of new Set(botCodes)) {
      bump(botHeroStats, code, outcome);
    }

    if (outcome === 'human' && recentLossesForBot.length < 10) {
      recentLossesForBot.push({
        id: row.id,
        stage: snap?.stage ?? 0,
        humanTeam: humanCodes.join(', ') || '—',
        botTeam: botCodes.join(', ') || '—',
      });
    }
  }

  const decisive = botWins + humanWins;
  const botWr = decisive > 0 ? ((botWins / decisive) * 100).toFixed(1) : '0.0';
  const avgRounds = roundSamples > 0 ? (totalRounds / roundSamples).toFixed(1) : '—';

  console.log(
    `Побед бота: ${botWins} | Побед игроков: ${humanWins} | Ничьих: ${draws} | Винрейт бота: ${botWr}%`
  );
  console.log(
    `Сдач: ${surrenders} | Среднее раундов: ${avgRounds} | С реплеем: ${withReplay}/${rows.length} | С порядком драфта: ${withDraftOrder}/${rows.length}`
  );

  const topAntiBot = [...humanHeroStats.entries()]
    .filter(([, s]) => s.games >= 2)
    .sort(
      (a, b) => b[1].humanWins / b[1].games - a[1].humanWins / a[1].games || b[1].games - a[1].games
    )
    .slice(0, 10);

  if (topAntiBot.length > 0) {
    console.log('\n--- Герои игроков, чаще всего обыгрывающие бота (от 2 игр) ---');
    for (const [code, s] of topAntiBot) {
      const wr = ((s.humanWins / s.games) * 100).toFixed(0);
      console.log(`  ${code.padEnd(18)} игры=${s.games}  побед игрока=${s.humanWins} (${wr}%)`);
    }
  }

  const topBotPicks = [...botHeroStats.entries()]
    .sort((a, b) => b[1].games - a[1].games)
    .slice(0, 10);

  if (topBotPicks.length > 0) {
    console.log('\n--- Самые частые пики бота и их винрейт ---');
    for (const [code, s] of topBotPicks) {
      const wr = ((s.botWins / s.games) * 100).toFixed(0);
      console.log(`  ${code.padEnd(18)} пиков=${s.games}  побед бота=${s.botWins} (${wr}%)`);
    }
  }

  if (recentLossesForBot.length > 0) {
    console.log('\n--- Последние поражения бота (для разбора через --match <id>) ---');
    for (const item of recentLossesForBot) {
      console.log(
        `  ${item.id}  R${item.stage}  Игрок=[${item.humanTeam}] vs Бот=[${item.botTeam}]`
      );
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.matchId) {
    await printSingleMatch(args.matchId);
  } else {
    await printAggregateReport(args);
  }
  await prisma.$disconnect();
}

await main();
