/**
 * Zero-dependency локальный stdio MCP-сервер для симулятора боёв Sylvenarr.
 * Работает полностью в RAM поверх `src/game/sim/` без БД, аккаунтов и рейтингов.
 *
 * Запуск: bun scripts/sim-mcp.ts
 * Опционально: SIM_MCP_TRANSCRIPT_DIR=<dir> — сохранять читаемые Markdown-протоколы интерактивных боёв.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { AbilitySlot, BattleAction } from '../src/game/combat/types';
import {
  type BalancePatch,
  type BotPolicyName,
  type FairMode,
  formatAbDiffMarkdown,
  formatFuzzMarkdown,
  formatMatchSeriesMarkdown,
  formatTournamentMarkdown,
  listPlayableHeroCodes,
  loadHeroCatalog,
  parseTeamSpec,
  type RosterMode,
  runAbPatchComparison,
  runBattle,
  runFuzzSuite,
  runTournament,
  SimSessionManager,
  type SimUnitPatch,
  type SquadSpec,
  type TournamentOptions,
} from '../src/game/sim';

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const sessionManager = new SimSessionManager();
const transcriptDir = process.env.SIM_MCP_TRANSCRIPT_DIR?.trim() || null;

function appendTranscript(sessionId: string, block: string): void {
  if (!transcriptDir) {
    return;
  }
  try {
    mkdirSync(transcriptDir, { recursive: true });
    appendFileSync(join(transcriptDir, `${sessionId}.md`), `${block}\n\n`, 'utf8');
  } catch (err) {
    process.stderr.write(`[sim-mcp] transcript write error: ${String(err)}\n`);
  }
}

const TOOLS: ReadonlyArray<ToolDef> = [
  {
    name: 'sim_list_heroes',
    description:
      'Список героев Sylvenarr и их базовых статов (опционально с учётом патч-оверрайда).',
    inputSchema: {
      type: 'object',
      properties: {
        includeSummons: { type: 'boolean', description: 'Включить саммонов (по умолчанию false)' },
        patch: { type: 'object', description: 'Опциональный BalancePatch' },
      },
    },
  },
  {
    name: 'sim_create_battle',
    description:
      'Создать in-memory сессию боя для пошаговой интерактивной игры без БД и аккаунтов.',
    inputSchema: {
      type: 'object',
      required: ['host', 'guest'],
      properties: {
        host: {
          type: 'string',
          description: 'Отряд хоста, например "Knight:0,Abbess:1" или "2xKnight,Witch"',
        },
        guest: {
          type: 'string',
          description: 'Отряд гостя, например "DemonLord:0,Pyro:1"',
        },
        seed: { type: 'number', description: 'Seed PRNG (по умолчанию 2026)' },
        fairEnabled: { type: 'boolean', description: 'Включить ярмарку, перки и предметы' },
        startingLevel: { type: 'number', description: 'Стартовый уровень (1..30)' },
        patch: { type: 'object', description: 'Опциональный BalancePatch' },
      },
    },
  },
  {
    name: 'sim_get_state',
    description:
      'Получить текущее состояние сессии боя, доступные способности, цели, перки, ярмарку и pendingPrompt.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'sim_apply_action',
    description:
      'Выполнить один ход в интерактивной сессии боя (attack/ability/defend/wait/move/item/perk_pick/fair_buy/fair_stop).',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'action'],
      properties: {
        sessionId: { type: 'string' },
        action: { type: 'string' },
        playerId: { type: 'string', description: 'Если опущен — берётся turnPlayerId' },
        unitId: { type: 'string', description: 'Если опущен — берётся activeUnitId' },
        slot: { type: 'number', description: 'Слот способности 1..5' },
        targetId: { type: 'string' },
        choice: { type: 'string', description: 'Ответ на pendingPrompt' },
        itemCode: { type: 'number' },
        perkId: { type: 'string' },
      },
    },
  },
  {
    name: 'sim_auto_step',
    description:
      'Прокрутить N шагов в сессии ботом (tactical или random), опционально до хода указанного игрока.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        steps: { type: 'number', description: 'Сколько шагов прокрутить (по умолчанию 20)' },
        policy: { type: 'string', enum: ['master', 'tactical', 'random'] },
        stopOnPlayerId: {
          type: 'string',
          description: 'Остановиться, когда ход перейдёт к этому playerId (sim_host / sim_guest)',
        },
      },
    },
  },
  {
    name: 'sim_patch_unit',
    description:
      'Изменить статы юнита на лету в текущей сессии (HP, урон, броня, мана, уровень и т.д.).',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'unitId', 'patch'],
      properties: {
        sessionId: { type: 'string' },
        unitId: { type: 'string' },
        patch: { type: 'object' },
      },
    },
  },
  {
    name: 'sim_run_match',
    description: 'Прогнать серию из N боёв между двумя отрядами (в режиме fair: off / on / both).',
    inputSchema: {
      type: 'object',
      required: ['host', 'guest'],
      properties: {
        host: { type: 'string' },
        guest: { type: 'string' },
        runs: { type: 'number', description: 'Число боёв (по умолчанию 10)' },
        seed: { type: 'number' },
        policy: { type: 'string', enum: ['master', 'tactical', 'random'] },
        fairMode: { type: 'string', enum: ['off', 'on', 'both'] },
        startingLevel: { type: 'number' },
        patch: { type: 'object' },
      },
    },
  },
  {
    name: 'sim_run_tournament',
    description:
      'Запустить баланс-турнир (1v1, 2v2, 3v3, 4v4, 8v8 или squads) с поддержкой unique/dupes/mono/mixed и fair off/on/both.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['1v1', '2v2', '3v3', '4v4', '8v8', 'squads'] },
        runs: { type: 'number' },
        seed: { type: 'number' },
        policy: { type: 'string', enum: ['master', 'tactical', 'random'] },
        fairMode: { type: 'string', enum: ['off', 'on', 'both'] },
        rosterMode: { type: 'string', enum: ['unique', 'dupes', 'mono', 'mixed'] },
        startingLevel: { type: 'number' },
        heroes: { type: 'array', items: { type: 'string' } },
        squads: { type: 'array', items: { type: 'object' } },
        patch: { type: 'object' },
      },
    },
  },
  {
    name: 'sim_compare_patch',
    description: 'A/B сравнение базовых статов против баланс-патча на идентичных сидах.',
    inputSchema: {
      type: 'object',
      required: ['patch'],
      properties: {
        patch: { type: 'object' },
        mode: { type: 'string', enum: ['1v1', '2v2', '3v3', '4v4', '8v8', 'squads'] },
        runs: { type: 'number' },
        seed: { type: 'number' },
        policy: { type: 'string', enum: ['master', 'tactical', 'random'] },
        fairEnabled: { type: 'boolean' },
        rosterMode: { type: 'string', enum: ['unique', 'dupes', 'mono', 'mixed'] },
        heroes: { type: 'array', items: { type: 'string' } },
        squads: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    name: 'sim_fuzz',
    description:
      'Запустить фаззинг движка на N боёв для поиска крашей, софтлоков и нарушений инвариантов.',
    inputSchema: {
      type: 'object',
      properties: {
        runs: { type: 'number', description: 'Количество боёв (по умолчанию 50)' },
        seed: { type: 'number' },
        fairMode: { type: 'string', enum: ['off', 'on', 'both'] },
        patch: { type: 'object' },
      },
    },
  },
  {
    name: 'sim_export_test',
    description: 'Сгенерировать готовый bun test файл для воспроизведения текущей сессии боя.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        title: { type: 'string' },
      },
    },
  },
];

function handleToolCall(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'sim_list_heroes': {
      const includeSummons = Boolean(args.includeSummons);
      const patch = args.patch as BalancePatch | undefined;
      const catalog = loadHeroCatalog(patch);
      const playable = new Set(listPlayableHeroCodes());
      const heroes = [...catalog.values()]
        .filter((h) => includeSummons || playable.has(h.code))
        .sort((a, b) => a.code.localeCompare(b.code));
      return JSON.stringify(heroes, null, 2);
    }

    case 'sim_create_battle': {
      const hostRaw = String(args.host ?? '');
      const guestRaw = String(args.guest ?? '');
      const seed = Number(args.seed ?? 2026);
      const created = sessionManager.createSession({
        host: parseTeamSpec(hostRaw),
        guest: parseTeamSpec(guestRaw),
        seed,
        patch: args.patch as BalancePatch | undefined,
        rules: {
          fairEnabled: Boolean(args.fairEnabled),
          startingLevel: Math.max(1, Number(args.startingLevel ?? 1)),
        },
      });
      appendTranscript(
        created.sessionId,
        `# Сессия ${created.sessionId} (seed=${seed})\n- Host: \`${hostRaw}\`\n- Guest: \`${guestRaw}\``
      );
      return JSON.stringify(created, null, 2);
    }

    case 'sim_get_state': {
      const sessionId = String(args.sessionId);
      return JSON.stringify(sessionManager.getState(sessionId), null, 2);
    }

    case 'sim_apply_action': {
      const sessionId = String(args.sessionId);
      const current = sessionManager.getState(sessionId).summary;
      const res = sessionManager.applyStep(sessionId, {
        playerId: String(args.playerId ?? current.turnPlayerId ?? 'sim_host'),
        unitId: String(args.unitId ?? current.activeUnitId ?? ''),
        action: String(args.action) as BattleAction,
        slot: args.slot != null ? (Number(args.slot) as AbilitySlot) : undefined,
        targetId: args.targetId != null ? String(args.targetId) : undefined,
        choice: args.choice != null ? String(args.choice) : undefined,
        itemCode: args.itemCode != null ? Number(args.itemCode) : undefined,
        perkId: args.perkId != null ? String(args.perkId) : undefined,
      });
      appendTranscript(
        sessionId,
        `### Шаг ${res.stepCount}: \`${String(args.action)}\`\n${res.newLogs.map((l) => `- ${l}`).join('\n')}`
      );
      return JSON.stringify(res, null, 2);
    }

    case 'sim_auto_step': {
      const sessionId = String(args.sessionId);
      const res = sessionManager.autoStep(sessionId, {
        steps: args.steps != null ? Number(args.steps) : 20,
        policy: (args.policy as BotPolicyName | undefined) ?? 'tactical',
        stopOnPlayerId: args.stopOnPlayerId != null ? String(args.stopOnPlayerId) : undefined,
      });
      appendTranscript(
        sessionId,
        `### Авто-прокрутка (${res.executed} шагов)\n${res.newLogs.map((l) => `- ${l}`).join('\n')}`
      );
      return JSON.stringify(res, null, 2);
    }

    case 'sim_patch_unit': {
      const sessionId = String(args.sessionId);
      const unitId = String(args.unitId);
      const patch = (args.patch ?? {}) as SimUnitPatch;
      const res = sessionManager.patchUnit(sessionId, unitId, patch);
      appendTranscript(
        sessionId,
        `### Патч юнита \`${unitId}\`\n\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``
      );
      return JSON.stringify(res, null, 2);
    }

    case 'sim_run_match': {
      const hostRaw = String(args.host ?? '');
      const guestRaw = String(args.guest ?? '');
      const host = parseTeamSpec(hostRaw);
      const guest = parseTeamSpec(guestRaw);
      const runs = Math.max(1, Number(args.runs ?? 10));
      const seed = Number(args.seed ?? 2026);
      const policy = (args.policy as BotPolicyName | undefined) ?? 'tactical';
      const fairMode = (args.fairMode as FairMode | undefined) ?? 'off';
      const startingLevel = Math.max(1, Number(args.startingLevel ?? 1));
      const patch = args.patch as BalancePatch | undefined;

      const modes = fairMode === 'both' ? [false, true] : [fairMode === 'on'];
      const sections: string[] = [];
      for (const fairEnabled of modes) {
        const results = Array.from({ length: runs }, (_, i) =>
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
        sections.push(
          formatMatchSeriesMarkdown({
            hostLabel: hostRaw,
            guestLabel: guestRaw,
            fairEnabled,
            results,
          })
        );
      }
      return sections.join('\n\n');
    }

    case 'sim_run_tournament': {
      const report = runTournament({
        mode: (args.mode as TournamentOptions['mode'] | undefined) ?? '1v1',
        runs: args.runs != null ? Number(args.runs) : undefined,
        seed: args.seed != null ? Number(args.seed) : 2026,
        policy: (args.policy as BotPolicyName | undefined) ?? 'tactical',
        fairMode: (args.fairMode as FairMode | undefined) ?? 'off',
        rosterMode: (args.rosterMode as RosterMode | undefined) ?? 'mixed',
        heroes: args.heroes as string[] | undefined,
        squads: args.squads as SquadSpec[] | undefined,
        patch: args.patch as BalancePatch | undefined,
        rules:
          args.startingLevel != null
            ? { startingLevel: Math.max(1, Number(args.startingLevel)) }
            : undefined,
      });
      return formatTournamentMarkdown(report);
    }

    case 'sim_compare_patch': {
      const report = runAbPatchComparison({
        patch: (args.patch ?? {}) as BalancePatch,
        mode: (args.mode as TournamentOptions['mode'] | undefined) ?? '1v1',
        runs: args.runs != null ? Number(args.runs) : undefined,
        seed: args.seed != null ? Number(args.seed) : 2026,
        policy: (args.policy as BotPolicyName | undefined) ?? 'tactical',
        fairEnabled: Boolean(args.fairEnabled),
        rosterMode: (args.rosterMode as RosterMode | undefined) ?? 'mixed',
        heroes: args.heroes as string[] | undefined,
        squads: args.squads as SquadSpec[] | undefined,
      });
      return formatAbDiffMarkdown(report);
    }

    case 'sim_fuzz': {
      const report = runFuzzSuite({
        runs: args.runs != null ? Number(args.runs) : 50,
        seed: args.seed != null ? Number(args.seed) : 202601,
        fairMode: (args.fairMode as FairMode | undefined) ?? 'both',
        patch: args.patch as BalancePatch | undefined,
      });
      return formatFuzzMarkdown(report);
    }

    case 'sim_export_test': {
      const sessionId = String(args.sessionId);
      const title = args.title != null ? String(args.title) : undefined;
      return sessionManager.exportTest(sessionId, title);
    }

    default:
      throw new Error(`Неизвестный инструмент: ${name}`);
  }
}

function sendResponse(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
}

function handleMessage(raw: string): void {
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(raw) as JsonRpcRequest;
  } catch {
    sendResponse({
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }

  // Уведомления (без id) не требуют ответа.
  if (req.id === undefined) {
    return;
  }

  try {
    switch (req.method) {
      case 'initialize':
        sendResponse({
          id: req.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'sylvenarr-sim', version: '1.0.0' },
          },
        });
        return;

      case 'ping':
        sendResponse({ id: req.id, result: {} });
        return;

      case 'tools/list':
        sendResponse({ id: req.id, result: { tools: TOOLS } });
        return;

      case 'tools/call': {
        const params = req.params ?? {};
        const toolName = String(params.name ?? '');
        const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
        const text = handleToolCall(toolName, toolArgs);
        sendResponse({
          id: req.id,
          result: {
            content: [{ type: 'text', text }],
          },
        });
        return;
      }

      default:
        sendResponse({
          id: req.id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendResponse({
      id: req.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: `Ошибка: ${message}` }],
      },
    });
  }
}

// Читаем stdin построчно (поддерживаем newline-delimited JSON-RPC 2.0).
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf('\n');
  while (idx !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line.length > 0 && line.startsWith('{')) {
      handleMessage(line);
    }
    idx = buffer.indexOf('\n');
  }
});
