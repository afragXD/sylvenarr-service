/**
 * Headless CLI-симулятор боёв и баланс-аудита Sylvenarr.
 * Работает полностью в RAM поверх чистого боевого движка без аккаунтов, рейтингов и записи в БД.
 *
 * Примеры:
 *   bun run sim heroes
 *   bun run sim match --host "2xKnight,Abbess" --guest "DemonLord,Witch" --runs 10 --fair both
 *   bun run sim tournament --mode 1v1 --runs 2 --fair both --seed 2026
 *   bun run sim tournament --mode 4v4 --roster mixed --runs 40 --fair both
 *   bun run sim export-squads --source all --limit 40 --out ./squads.json
 *   bun run sim ab --mode 1v1 --patch ./patch.json --runs 2 --seed 2026
 *   bun run sim fuzz --runs 100 --fair both --seed 202601
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import type { AbilitySlot, BattleAction } from '../src/game/combat/types';
import {
  type BalancePatch,
  type BotPolicyName,
  type FairMode,
  formatAbDiffMarkdown,
  formatFuzzMarkdown,
  formatMatchSeriesMarkdown,
  formatTournamentMarkdown,
  generateRegressionTestCode,
  listPlayableHeroCodes,
  loadHeroCatalog,
  parseTeamSpec,
  type RosterMode,
  runAbPatchComparison,
  runBattle,
  runFuzzSuite,
  runTournament,
  SimSessionManager,
  type SquadSpec,
  type TournamentOptions,
} from '../src/game/sim';

function parseFairMode(raw: string | undefined, defaultMode: FairMode = 'off'): FairMode {
  if (!raw) {
    return defaultMode;
  }
  if (raw === 'off' || raw === 'on' || raw === 'both') {
    return raw;
  }
  if (raw === 'true') {
    return 'on';
  }
  if (raw === 'false') {
    return 'off';
  }
  throw new Error(`Неизвестный --fair: ${raw} (ожидается off | on | both)`);
}

function parseRosterMode(raw: string | undefined): RosterMode {
  if (!raw) {
    return 'mixed';
  }
  if (raw === 'unique' || raw === 'dupes' || raw === 'mono' || raw === 'mixed') {
    return raw;
  }
  throw new Error(`Неизвестный --roster: ${raw} (ожидается unique | dupes | mono | mixed)`);
}

function parsePolicy(raw: string | undefined): BotPolicyName {
  if (!raw) {
    return 'tactical';
  }
  if (raw === 'random' || raw === 'tactical' || raw === 'master') {
    return raw;
  }
  throw new Error(`Неизвестная --policy: ${raw} (ожидается master | tactical | random)`);
}

function loadJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

function emitOutput(content: string, outPath?: string): void {
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${content}\n`, 'utf8');
    console.error(`Сохранено в ${outPath}`);
    return;
  }
  console.log(content);
}

function printHelp(): void {
  console.log(`Sylvenarr Battle Simulator CLI

Команды:
  heroes         Список героев и базовых статов
  match          Серия боёв между двумя отрядами (--host, --guest)
  tournament     Баланс-турнир (--mode 1v1|2v2|3v3|4v4|8v8|squads)
  ab             A/B сравнение патча (--patch <file.json>)
  fuzz           Фаззинг движка и поиск нарушений инвариантов
  export-squads  Read-only выгрузка отрядов реальных игроков из БД в JSON
  step           Пошаговая сессия в файле (--file <session.json>)

Общие флаги:
  --fair off|on|both        Режим ярмарки и перков
  --roster unique|dupes|mono|mixed  Режим генерации отрядов
  --policy master|tactical|random  Политика ботов
  --runs <N>                Число прогонов / пар
  --seed <N>                Начальный seed PRNG
  --level <N>               Стартовый уровень (1..30)
  --patch <file.json>       JSON-оверрайд статов/правил
  --squads <file.json>      JSON-файл с отрядами для --mode squads
  --format md|json          Формат вывода (по умолчанию md)
  --out <file>              Сохранить вывод в файл`);
}

async function cmdExportSquads(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      source: { type: 'string', default: 'all' },
      limit: { type: 'string', default: '50' },
      out: { type: 'string' },
    },
  });

  const source = values.source ?? 'all';
  const limit = Math.max(1, Number(values.limit ?? 50));

  // Динамический импорт Prisma только для read-only выгрузки.
  const { prisma } = await import('../src/shared/db');
  const squads: SquadSpec[] = [];
  const seenSignatures = new Set<string>();

  const pushUnique = (spec: SquadSpec) => {
    const sig = spec.slots
      .map((s) => `${s.heroClassCode}:${s.row ?? 0}`)
      .sort()
      .join(',');
    if (spec.slots.length === 0 || seenSignatures.has(sig)) {
      return;
    }
    seenSignatures.add(sig);
    squads.push(spec);
  };

  try {
    if (source === 'presets' || source === 'all') {
      const presets = await prisma.squadPreset.findMany({
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { slots: { orderBy: { slotOrder: 'asc' } } },
      });
      for (let i = 0; i < presets.length; i += 1) {
        const p = presets[i]!;
        pushUnique({
          id: `preset_${i + 1}`,
          label: p.catalogCode ? `[global] ${p.name}` : `[player-preset] ${p.name}`,
          teamSize: p.teamSize,
          slots: p.slots.map((s) => ({
            heroClassCode: s.heroClassCode,
            row: s.row === 1 ? 1 : 0,
          })),
        });
      }
    }

    if (source === 'matches' || source === 'all') {
      const matches = await prisma.match.findMany({
        where: { status: 'finished' },
        take: limit,
        orderBy: { finishedAt: 'desc' },
        select: {
          id: true,
          hostId: true,
          guestId: true,
          rules: true,
          picks: {
            orderBy: { pickOrder: 'asc' },
            select: { playerId: true, heroClassCode: true, row: true },
          },
        },
      });
      const catalog = loadHeroCatalog();
      let idx = 0;
      for (const m of matches) {
        const fairEnabled =
          typeof m.rules === 'object' &&
          m.rules !== null &&
          Boolean((m.rules as Record<string, unknown>).fairEnabled);
        for (const pid of [m.hostId, m.guestId]) {
          if (!pid) {
            continue;
          }
          const picks = m.picks.filter((p) => p.playerId === pid);
          if (picks.length === 0) {
            continue;
          }
          idx += 1;
          const teamSize = picks.reduce(
            (sum, p) => sum + (catalog.get(p.heroClassCode)?.size ?? 1),
            0
          );
          const summary = picks.map((p) => p.heroClassCode).join('+');
          pushUnique({
            id: `match_squad_${idx}`,
            label: `[match] ${summary}`,
            teamSize,
            fairEnabled,
            slots: picks.map((p) => ({
              heroClassCode: p.heroClassCode,
              row: p.row === 1 ? 1 : 0,
            })),
          });
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  emitOutput(JSON.stringify(squads, null, 2), values.out);
}

function cmdHeroes(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      all: { type: 'boolean', default: false },
      patch: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
    },
  });

  const patch = values.patch ? loadJsonFile<BalancePatch>(values.patch) : undefined;
  const catalog = loadHeroCatalog(patch);
  const playable = new Set(listPlayableHeroCodes());
  const list = [...catalog.values()]
    .filter((h) => values.all || playable.has(h.code))
    .sort((a, b) => a.code.localeCompare(b.code));

  if (values.format === 'json') {
    emitOutput(JSON.stringify(list, null, 2), values.out);
    return;
  }

  const lines = [
    `| Код | Имя | HP | DMG | ARM | INI | PWR | MANA | ACC | DDG | LCK | SIZE |`,
    `|-----|-----|----|-----|-----|-----|-----|------|-----|-----|-----|------|`,
    ...list.map(
      (h) =>
        `| \`${h.code}\` | ${h.displayName} | ${h.health} | ${h.damage} | ${h.armor} | ${h.initiative} | ${h.power} | ${h.mana}/${h.maxMana ?? h.mana} | ${h.accuracy} | ${h.dodge} | ${h.luck} | ${h.size} |`
    ),
  ];
  emitOutput(lines.join('\n'), values.out);
}

function cmdMatch(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: 'string' },
      guest: { type: 'string' },
      runs: { type: 'string', default: '10' },
      seed: { type: 'string', default: '2026' },
      policy: { type: 'string', default: 'tactical' },
      fair: { type: 'string', default: 'off' },
      level: { type: 'string', default: '1' },
      patch: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
    },
  });

  if (!values.host || !values.guest) {
    throw new Error('Для match обязательны флаги --host и --guest');
  }

  const host = parseTeamSpec(values.host);
  const guest = parseTeamSpec(values.guest);
  const runs = Math.max(1, Number(values.runs ?? 10));
  const seed = Number(values.seed ?? 2026);
  const policy = parsePolicy(values.policy);
  const fairMode = parseFairMode(values.fair, 'off');
  const startingLevel = Math.max(1, Number(values.level ?? 1));
  const patch = values.patch ? loadJsonFile<BalancePatch>(values.patch) : undefined;

  const modes: boolean[] = fairMode === 'both' ? [false, true] : [fairMode === 'on'];

  const blocks: string[] = [];
  const jsonPayload: Record<string, unknown> = {};

  for (const fairEnabled of modes) {
    const results = [];
    for (let i = 0; i < runs; i += 1) {
      results.push(
        runBattle({
          host,
          guest,
          seed: seed + i,
          hostPolicy: policy,
          guestPolicy: policy,
          patch,
          rules: { fairEnabled, startingLevel },
        })
      );
    }
    jsonPayload[fairEnabled ? 'on' : 'off'] = results;
    blocks.push(
      formatMatchSeriesMarkdown({
        hostLabel: values.host,
        guestLabel: values.guest,
        fairEnabled,
        results,
      })
    );
  }

  emitOutput(
    values.format === 'json' ? JSON.stringify(jsonPayload, null, 2) : blocks.join('\n\n'),
    values.out
  );
}

function cmdTournament(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      mode: { type: 'string', default: '1v1' },
      runs: { type: 'string' },
      seed: { type: 'string', default: '2026' },
      policy: { type: 'string', default: 'tactical' },
      fair: { type: 'string', default: 'off' },
      roster: { type: 'string', default: 'mixed' },
      level: { type: 'string', default: '1' },
      heroes: { type: 'string' },
      squads: { type: 'string' },
      patch: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
    },
  });

  const mode = values.mode as TournamentOptions['mode'];
  const patch = values.patch ? loadJsonFile<BalancePatch>(values.patch) : undefined;
  const squads = values.squads ? loadJsonFile<SquadSpec[]>(values.squads) : undefined;
  const heroes = values.heroes
    ? values.heroes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const report = runTournament({
    mode,
    runs: values.runs ? Number(values.runs) : undefined,
    seed: Number(values.seed ?? 2026),
    policy: parsePolicy(values.policy),
    fairMode: parseFairMode(values.fair, 'off'),
    rosterMode: parseRosterMode(values.roster),
    heroes,
    squads,
    patch,
    rules: { startingLevel: Math.max(1, Number(values.level ?? 1)) },
  });

  emitOutput(
    values.format === 'json' ? JSON.stringify(report, null, 2) : formatTournamentMarkdown(report),
    values.out
  );
}

function cmdAb(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      patch: { type: 'string' },
      mode: { type: 'string', default: '1v1' },
      runs: { type: 'string' },
      seed: { type: 'string', default: '2026' },
      policy: { type: 'string', default: 'tactical' },
      fair: { type: 'string', default: 'off' },
      roster: { type: 'string', default: 'mixed' },
      level: { type: 'string', default: '1' },
      heroes: { type: 'string' },
      squads: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
    },
  });

  if (!values.patch) {
    throw new Error('Для ab обязателен флаг --patch <file.json>');
  }

  const patch = loadJsonFile<BalancePatch>(values.patch);
  const squads = values.squads ? loadJsonFile<SquadSpec[]>(values.squads) : undefined;
  const heroes = values.heroes
    ? values.heroes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const fairMode = parseFairMode(values.fair, 'off');

  const report = runAbPatchComparison({
    patch,
    mode: values.mode as TournamentOptions['mode'],
    runs: values.runs ? Number(values.runs) : undefined,
    seed: Number(values.seed ?? 2026),
    policy: parsePolicy(values.policy),
    fairEnabled: fairMode === 'on',
    rosterMode: parseRosterMode(values.roster),
    heroes,
    squads,
    rules: { startingLevel: Math.max(1, Number(values.level ?? 1)) },
  });

  emitOutput(
    values.format === 'json' ? JSON.stringify(report, null, 2) : formatAbDiffMarkdown(report),
    values.out
  );
}

function cmdFuzz(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      runs: { type: 'string', default: '100' },
      seed: { type: 'string', default: '202601' },
      fair: { type: 'string', default: 'both' },
      patch: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
      'export-repro': { type: 'string' },
    },
  });

  const patch = values.patch ? loadJsonFile<BalancePatch>(values.patch) : undefined;
  const report = runFuzzSuite({
    runs: Number(values.runs ?? 100),
    seed: Number(values.seed ?? 202601),
    fairMode: parseFairMode(values.fair, 'both'),
    patch,
  });

  if (values['export-repro'] && report.findings.length > 0) {
    mkdirSync(values['export-repro'], { recursive: true });
    for (let i = 0; i < report.findings.length; i += 1) {
      const f = report.findings[i]!;
      const code = generateRegressionTestCode(
        f.sampleConfig,
        f.sampleReplay,
        `fuzz-${f.code.toLowerCase()}-${f.sampleSeed}`
      );
      const file = join(values['export-repro'], `repro-${i + 1}-${f.sampleSeed}.test.ts`);
      writeFileSync(file, code, 'utf8');
      console.error(`Регрессионный тест сохранён: ${file}`);
    }
  }

  emitOutput(
    values.format === 'json' ? JSON.stringify(report, null, 2) : formatFuzzMarkdown(report),
    values.out
  );
}

function cmdStep(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: 'string' },
      init: { type: 'boolean', default: false },
      host: { type: 'string' },
      guest: { type: 'string' },
      seed: { type: 'string', default: '2026' },
      fair: { type: 'boolean', default: false },
      level: { type: 'string', default: '1' },
      state: { type: 'boolean', default: false },
      action: { type: 'string' },
      unit: { type: 'string' },
      player: { type: 'string' },
      slot: { type: 'string' },
      target: { type: 'string' },
      choice: { type: 'string' },
      item: { type: 'string' },
      perk: { type: 'string' },
      auto: { type: 'string' },
      policy: { type: 'string', default: 'tactical' },
      'export-test': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });

  if (!values.file) {
    throw new Error('Для step обязателен флаг --file <session.json>');
  }

  const manager = new SimSessionManager();

  if (values.init) {
    if (!values.host || !values.guest) {
      throw new Error('Для step --init обязательны --host и --guest');
    }
    const created = manager.createSession({
      host: parseTeamSpec(values.host),
      guest: parseTeamSpec(values.guest),
      seed: Number(values.seed ?? 2026),
      rules: {
        fairEnabled: Boolean(values.fair),
        startingLevel: Math.max(1, Number(values.level ?? 1)),
      },
    });
    mkdirSync(dirname(values.file), { recursive: true });
    writeFileSync(values.file, manager.serializeSession(created.sessionId), 'utf8');
    emitOutput(JSON.stringify(created, null, 2), values.out);
    return;
  }

  const sessionId = manager.restoreSession(readFileSync(values.file, 'utf8'));

  if (values['export-test']) {
    emitOutput(manager.exportTest(sessionId), values.out);
    return;
  }

  if (values.auto) {
    const res = manager.autoStep(sessionId, {
      steps: Number(values.auto),
      policy: parsePolicy(values.policy),
    });
    writeFileSync(values.file, manager.serializeSession(sessionId), 'utf8');
    emitOutput(JSON.stringify(res, null, 2), values.out);
    return;
  }

  if (values.action) {
    const current = manager.getState(sessionId).summary;
    const unitId = values.unit ?? current.activeUnitId ?? '';
    const playerId = values.player ?? current.turnPlayerId ?? 'sim_host';
    const res = manager.applyStep(sessionId, {
      playerId,
      unitId,
      action: values.action as BattleAction,
      slot: values.slot ? (Number(values.slot) as AbilitySlot) : undefined,
      targetId: values.target,
      choice: values.choice,
      itemCode: values.item ? Number(values.item) : undefined,
      perkId: values.perk,
    });
    writeFileSync(values.file, manager.serializeSession(sessionId), 'utf8');
    emitOutput(JSON.stringify(res, null, 2), values.out);
    return;
  }

  emitOutput(JSON.stringify(manager.getState(sessionId), null, 2), values.out);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  switch (command) {
    case 'heroes':
      cmdHeroes(rest);
      break;
    case 'match':
      cmdMatch(rest);
      break;
    case 'tournament':
      cmdTournament(rest);
      break;
    case 'ab':
      cmdAb(rest);
      break;
    case 'fuzz':
      cmdFuzz(rest);
      break;
    case 'export-squads':
      await cmdExportSquads(rest);
      break;
    case 'step':
      cmdStep(rest);
      break;
    default:
      throw new Error(`Неизвестная команда: ${command}. Запусти с --help для справки.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
