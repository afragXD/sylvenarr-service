import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createBattleState } from '../combat/engine';
import { mulberry32 } from '../combat/test/seededRandom';
import {
  buildDraftPicks,
  checkBattleInvariants,
  formatAbDiffMarkdown,
  formatFuzzMarkdown,
  formatTournamentMarkdown,
  generateRandomTeam,
  listPlayableHeroCodes,
  loadHeroCatalog,
  parseTeamSpec,
  runAbPatchComparison,
  runBattle,
  runFuzzSuite,
  runTournament,
  SimSessionManager,
  type SquadSpec,
} from './index';

describe('sim catalog & team generation', () => {
  test('загружает всех 27 играбельных героев и применяет патч-оверрайд', () => {
    const playable = listPlayableHeroCodes();
    expect(playable.length).toBe(27);

    const base = loadHeroCatalog();
    const patched = loadHeroCatalog({
      name: 'test-patch',
      heroes: { Knight: { health: 999, damage: 77 } },
    });
    expect(patched.get('Knight')?.health).toBe(999);
    expect(patched.get('Knight')?.damage).toBe(77);
    expect(base.get('Knight')?.health).not.toBe(999);
  });

  test('parseTeamSpec поддерживает множители и ряды', () => {
    const parsed = parseTeamSpec('2xKnight:0,Abbess:1,Witch');
    expect(parsed).toEqual([
      { heroClassCode: 'Knight', row: 0 },
      { heroClassCode: 'Knight', row: 0 },
      { heroClassCode: 'Abbess', row: 1 },
      { heroClassCode: 'Witch' },
    ]);
  });

  test('generateRandomTeam поддерживает unique, dupes и mono с учётом size=2', () => {
    const catalog = loadHeroCatalog();
    const pool = listPlayableHeroCodes();

    const uniqueTeam = generateRandomTeam({
      teamSize: 4,
      pool,
      catalog,
      rosterMode: 'unique',
      rng: mulberry32(101),
    });
    const uniqueCodes = uniqueTeam.map((s) => s.heroClassCode);
    expect(new Set(uniqueCodes).size).toBe(uniqueCodes.length);
    const uniqueBudget = uniqueTeam.reduce(
      (sum, s) => sum + (catalog.get(s.heroClassCode)?.size ?? 1),
      0
    );
    expect(uniqueBudget).toBe(4);

    const monoTeam = generateRandomTeam({
      teamSize: 4,
      pool,
      catalog,
      rosterMode: 'mono',
      rng: mulberry32(202),
    });
    expect(new Set(monoTeam.map((s) => s.heroClassCode)).size).toBe(1);
    const monoBudget = monoTeam.reduce(
      (sum, s) => sum + (catalog.get(s.heroClassCode)?.size ?? 1),
      0
    );
    expect(monoBudget).toBe(4);
  });
});

describe('sim runner & invariants', () => {
  test('runBattle полностью детерминирован по seed (fair: false)', () => {
    const cfg = {
      host: parseTeamSpec('Knight,Abbess'),
      guest: parseTeamSpec('Paladin,Witch'),
      seed: 202611,
      hostPolicy: 'tactical' as const,
      guestPolicy: 'tactical' as const,
      recordReplay: true,
    };
    const a = runBattle(cfg);
    const b = runBattle(cfg);

    expect(a.outcome).toBe(b.outcome);
    expect(a.rounds).toBe(b.rounds);
    expect(a.steps).toBe(b.steps);
    expect(a.logTail).toEqual(b.logTail);
    expect(a.outcome).not.toBe('ongoing');
  });

  test('runBattle корректно проходит фазы perks и fair при fairEnabled: true', () => {
    const res = runBattle({
      host: parseTeamSpec('Knight,Abbess'),
      guest: parseTeamSpec('Inquisitor,Pyro'),
      seed: 777,
      rules: { fairEnabled: true, fairFrequency: 2, startingLevel: 5 },
    });
    expect(res.fairEnabled).toBe(true);
    expect(res.outcome).not.toBe('ongoing');
    expect(res.steps).toBeGreaterThan(0);
  });

  test('checkBattleInvariants ловит NaN, health > maxHp и пустой pendingPrompt', () => {
    const catalog = loadHeroCatalog();
    const picks = buildDraftPicks({
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      host: [{ heroClassCode: 'Knight' }],
      guest: [{ heroClassCode: 'Paladin' }],
      catalog,
    });
    const state = createBattleState({
      matchId: 'inv-test',
      hostPlayerId: 'h',
      guestPlayerId: 'g',
      picks,
      heroes: catalog,
    });

    const u0 = state.units[0]!;
    u0.damage = Number.NaN;
    u0.health = u0.maxHp + 50;
    state.pendingPrompt = {
      unitId: u0.id,
      kind: 'broken',
      options: [],
      context: {},
    };

    const violations = checkBattleInvariants(state, 1);
    const codes = new Set(violations.map((v) => v.code));
    expect(codes.has('NON_FINITE_STAT')).toBe(true);
    expect(codes.has('HP_OUT_OF_BOUNDS')).toBe(true);
    expect(codes.has('EMPTY_PENDING_PROMPT')).toBe(true);
  });
});

describe('sim tournament, A/B & fuzz', () => {
  test('runTournament работает в режиме fair: both и для squads', () => {
    const report = runTournament({
      mode: '1v1',
      heroes: ['Knight', 'Paladin', 'Witch'],
      runs: 1,
      seed: 100,
      fairMode: 'both',
    });
    expect(report.off?.totalGames).toBe(6);
    expect(report.on?.totalGames).toBe(6);
    const md = formatTournamentMarkdown(report);
    expect(md).toContain('Влияние ярмарки');

    const squads: SquadSpec[] = [
      {
        id: 'sq1',
        label: 'Рыцари',
        teamSize: 2,
        slots: [{ heroClassCode: 'Knight' }, { heroClassCode: 'Abbess' }],
      },
      {
        id: 'sq2',
        label: 'Маги',
        teamSize: 2,
        slots: [{ heroClassCode: 'Witch' }, { heroClassCode: 'Pyro' }],
      },
    ];
    const sqReport = runTournament({
      mode: 'squads',
      squads,
      runs: 1,
      seed: 200,
      fairMode: 'off',
    });
    expect(sqReport.off?.squads?.length).toBe(2);
    expect(sqReport.off?.totalGames).toBe(2);
  });

  test('runAbPatchComparison показывает рост винрейта после явного баффа героя', () => {
    const diff = runAbPatchComparison({
      patch: {
        name: 'super-abbess',
        heroes: { Abbess: { health: 900, power: 150, damage: 120, armor: 40 } },
      },
      mode: '1v1',
      heroes: ['Abbess', 'Knight', 'Paladin'],
      runs: 2,
      seed: 555,
    });
    const abbess = diff.deltas.find((d) => d.code === 'Abbess');
    expect(abbess).toBeDefined();
    expect(abbess!.patchWinRate).toBeGreaterThanOrEqual(abbess!.baseWinRate);
    expect(formatAbDiffMarkdown(diff)).toContain('super-abbess');
  });

  test('runFuzzSuite прогоняет серию хаотичных боёв и формирует отчёт', () => {
    const fuzz = runFuzzSuite({ runs: 10, seed: 4242, fairMode: 'both' });
    expect(fuzz.runs).toBe(10);
    expect(formatFuzzMarkdown(fuzz)).toContain('Отчёт фаззинга');
  });
});

describe('SimSessionManager & MCP stdio server', () => {
  test('интерактивная сессия: create → patchUnit → applyStep → autoStep → restore → exportTest', () => {
    const manager = new SimSessionManager();
    const created = manager.createSession({
      host: parseTeamSpec('Knight'),
      guest: parseTeamSpec('Paladin'),
      seed: 9001,
    });
    expect(created.summary.outcome).toBe('ongoing');

    const activeId = created.summary.activeUnitId!;
    const patched = manager.patchUnit(created.sessionId, activeId, { damage: 55 });
    const patchedUnit = patched.summary.units.find((u) => u.id === activeId);
    expect(patchedUnit?.damage).toBe(55);

    const stepRes = manager.applyStep(created.sessionId, {
      playerId: created.summary.turnPlayerId!,
      unitId: activeId,
      action: 'defend',
    });
    expect(stepRes.ok).toBe(true);
    expect(stepRes.stepCount).toBe(1);

    const autoRes = manager.autoStep(created.sessionId, { steps: 5 });
    expect(autoRes.executed).toBeGreaterThan(0);

    const serialized = manager.serializeSession(created.sessionId);
    const manager2 = new SimSessionManager();
    const restoredId = manager2.restoreSession(serialized);
    expect(manager2.getState(restoredId).stepCount).toBe(
      manager.getState(created.sessionId).stepCount
    );

    const testCode = manager.exportTest(created.sessionId, 'my-session');
    expect(testCode).toContain('withSeed(9001');
    expect(testCode).toContain("describe('my-session'");
  });

  test('stdio MCP-сервер (scripts/sim-mcp.ts) отвечает на initialize, tools/list и tools/call', async () => {
    const serviceRoot = join(import.meta.dir, '../../..');
    const proc = Bun.spawn(['bun', 'scripts/sim-mcp.ts'], {
      cwd: serviceRoot,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'sim_create_battle',
          arguments: { host: 'Knight', guest: 'Witch', seed: 123 },
        },
      },
    ];

    for (const req of requests) {
      proc.stdin.write(`${JSON.stringify(req)}\n`);
    }
    proc.stdin.end();

    const stdoutText = await new Response(proc.stdout).text();
    await proc.exited;

    const lines = stdoutText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>);

    expect(lines.length).toBe(3);
    expect((lines[0]?.result as Record<string, unknown>)?.serverInfo).toEqual({
      name: 'sylvenarr-sim',
      version: '1.0.0',
    });
    const tools = ((lines[1]?.result as Record<string, unknown>)?.tools as unknown[]) ?? [];
    expect(tools.length).toBe(11);

    const callContent = (lines[2]?.result as { content: Array<{ text: string }> }).content[0]!.text;
    const parsedBattle = JSON.parse(callContent) as {
      sessionId: string;
      summary: { units: unknown[] };
    };
    expect(parsedBattle.sessionId).toContain('sess_1_123');
    expect(parsedBattle.summary.units.length).toBe(2);
  });
});
