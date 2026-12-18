import type {
  AbDiffReport,
  BattleRunResult,
  FuzzReport,
  TournamentReport,
  TournamentSingleReport,
} from './types';

function formatSingleTournamentMd(report: TournamentSingleReport): string {
  const lines: string[] = [];
  const fairLabel = report.fairEnabled ? 'С ярмаркой (fair: ON)' : 'Без ярмарки (fair: OFF)';
  lines.push(
    `## Турнир \`${report.mode}\` — ${fairLabel}`,
    `Игр: **${report.totalGames}** | Ничьих: ${report.draws} | Ср. раундов: ${report.avgRounds} | Аномалий: ${report.anomaliesCount} | Политика: \`${report.policy}\` | Составы: \`${report.rosterMode}\` | Время: ${report.elapsedMs} мс`,
    ''
  );

  if (report.squads && report.squads.length > 0) {
    lines.push('### Рейтинг отрядов', '');
    lines.push('| Отряд | Игр | W-L-D | WR% |');
    lines.push('|-------|-----|-------|-----|');
    for (const sq of report.squads) {
      lines.push(
        `| ${sq.label} (\`${sq.id}\`) | ${sq.games} | ${sq.wins}-${sq.losses}-${sq.draws} | **${sq.winRate}%** |`
      );
    }
    lines.push('');
  }

  lines.push('### Рейтинг героев', '');
  lines.push('| Герой | Тир | WR% | 95% CI | W-L-D | Ср. урон | Ср. хил | Выжив.% | Раунды |');
  lines.push('|-------|-----|-----|--------|-------|----------|---------|---------|--------|');
  for (const h of report.heroes) {
    lines.push(
      `| ${h.displayName} (\`${h.code}\`) | **${h.tier}** | **${h.winRate}%** | ${h.ciLow}–${h.ciHigh}% | ${h.wins}-${h.losses}-${h.draws} | ${h.avgDamage} | ${h.avgHeal} | ${h.survivalRate}% | ${h.avgRounds} |`
    );
  }

  const op = report.heroes.filter((h) => h.tier === 'OP');
  const up = report.heroes.filter((h) => h.tier === 'UP');
  lines.push('');
  if (op.length > 0) {
    lines.push(
      `**Потенциальные имбы (WR ≥ 60%):** ${op.map((h) => `${h.displayName} (${h.winRate}%)`).join(', ')}`
    );
  }
  if (up.length > 0) {
    lines.push(
      `**Потенциально слабые (WR < 40%):** ${up.map((h) => `${h.displayName} (${h.winRate}%)`).join(', ')}`
    );
  }

  if (report.hardestMatchups.length > 0) {
    lines.push('', '### Самые односторонние матчапы (≥80% или ≤20%)', '');
    lines.push('| Герой | Противник | Игр | WR% |');
    lines.push('|-------|-----------|-----|-----|');
    for (const edge of report.hardestMatchups.slice(0, 12)) {
      lines.push(`| ${edge.heroCode} | ${edge.opponentCode} | ${edge.games} | ${edge.winRate}% |`);
    }
  }

  return lines.join('\n');
}

/**
 * Форматирует отчёт турнира (включая сравнительную таблицу `fair: off` vs `fair: on`).
 */
export function formatTournamentMarkdown(report: TournamentReport): string {
  const sections: string[] = [];
  if (report.off) {
    sections.push(formatSingleTournamentMd(report.off));
  }
  if (report.on) {
    sections.push(formatSingleTournamentMd(report.on));
  }
  if (report.off && report.on) {
    const onMap = new Map(report.on.heroes.map((h) => [h.code, h]));
    const rows = report.off.heroes
      .map((offHero) => {
        const onHero = onMap.get(offHero.code);
        if (!onHero) {
          return null;
        }
        const delta = Math.round((onHero.winRate - offHero.winRate) * 10) / 10;
        return {
          code: offHero.code,
          displayName: offHero.displayName,
          offWr: offHero.winRate,
          onWr: onHero.winRate,
          delta,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

    const diffLines: string[] = [
      '## Влияние ярмарки (fair: OFF → ON)',
      '',
      '| Герой | Без ярмарки | С ярмаркой | Дельта |',
      '|-------|-------------|------------|--------|',
    ];
    for (const r of rows) {
      const sign = r.delta > 0 ? '+' : '';
      diffLines.push(
        `| ${r.displayName} (\`${r.code}\`) | ${r.offWr}% | ${r.onWr}% | **${sign}${r.delta}%** |`
      );
    }
    sections.push(diffLines.join('\n'));
  }
  return sections.join('\n\n---\n\n');
}

/**
 * Форматирует отчёт A/B сравнения патча в Markdown.
 */
export function formatAbDiffMarkdown(report: AbDiffReport): string {
  const lines: string[] = [
    `# A/B проверка патча \`${report.patchName}\``,
    `Режим: \`${report.mode}\` | fair: ${report.fairEnabled ? 'ON' : 'OFF'} | Игр в каждой ветке: **${report.totalGamesPerArm}** | Время: ${report.elapsedMs} мс`,
    '',
    '| Герой | База WR% | Патч WR% | Дельта | Тир | Ср. раунды |',
    '|-------|----------|----------|--------|-----|------------|',
  ];

  for (const d of report.deltas) {
    const sign = d.deltaWinRate > 0 ? '+' : '';
    const tierChange =
      d.baseTier === d.patchTier ? d.baseTier : `${d.baseTier} → **${d.patchTier}**`;
    lines.push(
      `| ${d.displayName} (\`${d.code}\`) | ${d.baseWinRate}% | ${d.patchWinRate}% | **${sign}${d.deltaWinRate}%** | ${tierChange} | ${d.baseAvgRounds} → ${d.patchAvgRounds} |`
    );
  }
  return lines.join('\n');
}

/**
 * Форматирует отчёт фаззинга в Markdown.
 */
export function formatFuzzMarkdown(report: FuzzReport): string {
  const lines: string[] = [
    `# Отчёт фаззинга движка (N=${report.runs}, fair=${report.fairMode})`,
    `Успешных боёв: **${report.completedGames}** | С нарушениями: **${report.failedGames}** | Всего нарушений: ${report.totalViolations} | Время: ${report.elapsedMs} мс`,
    '',
  ];

  if (report.findings.length === 0) {
    lines.push('Нарушений инвариантов и крашей движка не обнаружено.');
    return lines.join('\n');
  }

  lines.push('| Код | Кол-во | Герой | Пример seed | Сообщение |');
  lines.push('|-----|--------|-------|-------------|-----------|');
  for (const f of report.findings) {
    lines.push(
      `| \`${f.code}\` | ${f.count} | ${f.sampleHeroClassCode ?? '—'} | \`${f.sampleSeed}\` | ${f.sampleMessage} |`
    );
  }
  return lines.join('\n');
}

/**
 * Форматирует краткий отчёт по серии одиночных матчей (`sim match`).
 */
export function formatMatchSeriesMarkdown(input: {
  readonly hostLabel: string;
  readonly guestLabel: string;
  readonly fairEnabled: boolean;
  readonly results: ReadonlyArray<BattleRunResult>;
}): string {
  const total = input.results.length;
  const hostWins = input.results.filter((r) => r.winnerSide === 0).length;
  const guestWins = input.results.filter((r) => r.winnerSide === 1).length;
  const draws = total - hostWins - guestWins;
  const avgRounds =
    total > 0 ? Math.round((input.results.reduce((s, r) => s + r.rounds, 0) / total) * 10) / 10 : 0;
  const violations = input.results.reduce((s, r) => s + r.violations.length, 0);

  return [
    `## Серия матчей (${input.fairEnabled ? 'fair: ON' : 'fair: OFF'})`,
    `- **Host:** ${input.hostLabel}`,
    `- **Guest:** ${input.guestLabel}`,
    `- **Итог (${total} игр):** Host ${hostWins} (${Math.round((hostWins / Math.max(1, total)) * 100)}%) | Guest ${guestWins} (${Math.round((guestWins / Math.max(1, total)) * 100)}%) | Ничьи ${draws}`,
    `- **Средняя длительность:** ${avgRounds} раундов | **Аномалий:** ${violations}`,
  ].join('\n');
}
