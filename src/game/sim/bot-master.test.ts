import { describe, expect, test } from 'bun:test';

import { grantEffect } from '../combat/effects';
import { createBattleState } from '../combat/engine';
import { chooseBotAction } from './bot';
import { buildDraftPicks, loadHeroCatalog, resolveBattleRules } from './catalog';
import { runBattle } from './runner';
import type { TeamSlotSpec } from './types';

describe('Master Bot AI', () => {
  test('chooseBotAction с botPlayerId в фазе perks не выбирает перк за соперника', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules({ fairEnabled: true });
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [{ heroClassCode: 'Paladin', row: 0 }],
      guest: [{ heroClassCode: 'Knight', row: 0 }],
      catalog,
    });
    const state = createBattleState({
      matchId: 'perk-owner-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const humanUnit = state.units.find((u) => u.playerId === 'human')!;
    const botUnit = state.units.find((u) => u.playerId === 'bot')!;

    state.phase = 'perks';
    state.perkOffers = [
      {
        unitId: humanUnit.id,
        playerId: 'human',
        done: false,
        options: [
          {
            id: 'LOWHP_EXTRATURN',
            name: 'Предсмертный хрип',
            description: '',
            kind: 'other',
            learned: false,
          },
        ],
      },
      {
        unitId: botUnit.id,
        playerId: 'bot',
        done: true,
        options: [],
      },
    ];

    expect(chooseBotAction(state, 'master', { botPlayerId: 'bot' })).toBeNull();
    expect(chooseBotAction(state, 'tactical', { botPlayerId: 'bot' })).toBeNull();

    // Если у бота есть незавершённый оффер — берёт строго свой.
    state.perkOffers[1]!.done = false;
    state.perkOffers[1]!.options = [
      {
        id: 'SUMMON_LEVEL_UP',
        name: 'Благословение демиурга',
        description: '',
        kind: 'other',
        learned: false,
      },
      {
        id: 'ARMORPENETRATOR',
        name: 'Пенетратор латников',
        description: '',
        kind: 'other',
        learned: false,
      },
    ];
    const botPick = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(botPick).not.toBeNull();
    expect(botPick!.playerId).toBe('bot');
    expect(botPick!.action).toBe('perk_pick');
    // Рыцарю нужен пробой брони, а не перк призывателя.
    expect(botPick!.perkId).toBe('ARMORPENETRATOR');
  });

  test('на Ярмарке master сначала продаёт sellOnly-лут перед покупками', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules({ fairEnabled: true });
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [{ heroClassCode: 'Paladin', row: 0 }],
      guest: [{ heroClassCode: 'Detective', row: 1 }],
      catalog,
    });
    const state = createBattleState({
      matchId: 'fair-sell-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const humanUnit = state.units.find((u) => u.playerId === 'human')!;
    const botUnit = state.units.find((u) => u.playerId === 'bot')!;
    state.phase = 'fair';
    state.fair = {
      index: 1,
      shop: [101],
      turnTeam: 1,
      stopped: [false, false],
      traderIds: [humanUnit.id, botUnit.id],
    };
    // 709 — Золотой самородок / sellOnly предмет (проверим через любой sellOnly из каталога).
    const { ITEM_CATALOG } = require('../items/catalog') as typeof import('../items/catalog');
    const sellOnlyItem = ITEM_CATALOG.find((item) => item.sellOnly)!;
    state.teams![1].inventory.push(sellOnlyItem.code);

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    expect(action!.playerId).toBe('bot');
    expect(action!.action).toBe('fair_sell_all');
  });

  test('в бою master избегает лечения союзника под INTERDICT', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [{ heroClassCode: 'Knight', row: 0 }],
      guest: [
        { heroClassCode: 'Paladin', row: 0 },
        { heroClassCode: 'Abbess', row: 1 },
      ],
      catalog,
    });
    const state = createBattleState({
      matchId: 'interdict-heal-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const abbess = state.units.find((u) => u.heroClassCode === 'Abbess')!;
    const paladin = state.units.find((u) => u.heroClassCode === 'Paladin')!;
    paladin.health = 15;
    grantEffect(paladin, 'INTERDICT', 2, 0);

    state.activeUnitId = abbess.id;
    state.turnPlayerId = 'bot';

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    // Слот 1 у Аббатисы — лечение по союзнику; при INTERDICT не должно тратиться впустую на Паладина.
    const wastedHealOnPaladin =
      action!.action === 'ability' && action!.slot === 1 && action!.targetId === paladin.id;
    expect(wastedHealOnPaladin).toBe(false);
  });

  test('Титан в 1-м раунде на полном ОЗ не тратит ход на Исцеляющую волну (слот 4)', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [
        { heroClassCode: 'Pyro', row: 0 },
        { heroClassCode: 'Pyro', row: 0 },
        { heroClassCode: 'Pyro', row: 1 },
        { heroClassCode: 'Pyro', row: 1 },
      ],
      guest: [
        { heroClassCode: 'Titan', row: 0 },
        { heroClassCode: 'Paladin', row: 0 },
        { heroClassCode: 'Abbess', row: 1 },
      ],
      catalog,
    });
    const state = createBattleState({
      matchId: 'titan-r1-fullhp-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const titan = state.units.find((u) => u.heroClassCode === 'Titan')!;
    state.activeUnitId = titan.id;
    state.turnPlayerId = 'bot';

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    expect(action!.action).toBe('ability');
    expect(action!.slot).not.toBe(4);
  });

  test('Ангел не тратит Оковы войны (слот 2) на здорового Титана в R1, но спасает себя при 30% ОЗ', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [
        { heroClassCode: 'DemonLord', row: 0 },
        { heroClassCode: 'Antipaladin', row: 0 },
        { heroClassCode: 'Antipaladin', row: 0 },
      ],
      guest: [
        { heroClassCode: 'Titan', row: 0 },
        { heroClassCode: 'Angel', row: 1 },
        { heroClassCode: 'Antipaladin', row: 0 },
      ],
      catalog,
    });
    const state = createBattleState({
      matchId: 'angel-deathward-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const angel = state.units.find((u) => u.heroClassCode === 'Angel')!;
    const titan = state.units.find((u) => u.heroClassCode === 'Titan')!;
    state.activeUnitId = angel.id;
    state.turnPlayerId = 'bot';

    const r1Full = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(r1Full).not.toBeNull();
    expect(
      r1Full!.action === 'ability' && r1Full!.slot === 2 && r1Full!.targetId === titan.id
    ).toBe(false);

    angel.health = Math.round(angel.maxHp * 0.3);
    const r1Low = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(r1Low).not.toBeNull();
    expect(r1Low!.action).toBe('ability');
    // При 30% ОЗ Ангел спасает себя — Оковами войны (2) или двойным лечением (1).
    expect(r1Low!.targetId).toBe(angel.id);
    expect([1, 2]).toContain(r1Low!.slot ?? -1);
  });

  test('Аббатиса без маны встаёт в защиту, а не бегает туда-сюда через move', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [{ heroClassCode: 'Pyro', row: 1 }],
      guest: [{ heroClassCode: 'Abbess', row: 1 }],
      catalog,
    });
    const state = createBattleState({
      matchId: 'abbess-oom-defend-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const abbess = state.units.find((u) => u.heroClassCode === 'Abbess')!;
    abbess.mana = 0;
    state.activeUnitId = abbess.id;
    state.turnPlayerId = 'bot';

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    expect(action!.action).toBe('defend');
  });

  test('Оракул не тратит Знамение Галлеана (слот 3) на чистого мага/хилера без физического оружия', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [
        { heroClassCode: 'Dracolich', row: 0 },
        { heroClassCode: 'Dracolich', row: 1 },
      ],
      guest: [
        { heroClassCode: 'Oracle', row: 1 },
        { heroClassCode: 'Patriarch', row: 1 },
      ],
      catalog,
    });
    const state = createBattleState({
      matchId: 'oracle-no-enchant-mage-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const oracle = state.units.find((u) => u.heroClassCode === 'Oracle')!;
    const patriarch = state.units.find((u) => u.heroClassCode === 'Patriarch')!;
    state.activeUnitId = oracle.id;
    state.turnPlayerId = 'bot';

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    const wastedEnchant =
      action!.action === 'ability' && action!.slot === 3 && action!.targetId === patriarch.id;
    expect(wastedEnchant).toBe(false);
  });

  test('Русалка не тратит Песнь сирены (слот 3) впустую на гиганта до 10 уровня', () => {
    const catalog = loadHeroCatalog();
    const rules = resolveBattleRules();
    const picks = buildDraftPicks({
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      host: [
        { heroClassCode: 'Titan', row: 0 },
        { heroClassCode: 'Paladin', row: 0 },
      ],
      guest: [
        { heroClassCode: 'Mermaid', row: 1 },
        { heroClassCode: 'Knight', row: 0 },
      ],
      catalog,
    });
    const state = createBattleState({
      matchId: 'mermaid-no-giant-enslave-test',
      hostPlayerId: 'human',
      guestPlayerId: 'bot',
      picks,
      heroes: catalog,
      rules,
    });
    const mermaid = state.units.find((u) => u.heroClassCode === 'Mermaid')!;
    const titan = state.units.find((u) => u.heroClassCode === 'Titan')!;
    state.activeUnitId = mermaid.id;
    state.turnPlayerId = 'bot';

    const action = chooseBotAction(state, 'master', { botPlayerId: 'bot' });
    expect(action).not.toBeNull();
    const wastedSongOnGiant =
      action!.action === 'ability' && action!.slot === 3 && action!.targetId === titan.id;
    expect(wastedSongOnGiant).toBe(false);
  });

  test('бенчмарк силы: master статистически превосходит tactical в зеркальных матчах и укладывается по времени', () => {
    const squads: ReadonlyArray<ReadonlyArray<TeamSlotSpec>> = [
      [
        { heroClassCode: 'Paladin', row: 0 },
        { heroClassCode: 'Detective', row: 1 },
        { heroClassCode: 'Abbess', row: 1 },
      ],
      [
        { heroClassCode: 'Knight', row: 0 },
        { heroClassCode: 'Pyro', row: 1 },
        { heroClassCode: 'Witch', row: 1 },
      ],
      [
        { heroClassCode: 'GoldGolem', row: 0 },
        { heroClassCode: 'Assassin', row: 0 },
        { heroClassCode: 'Oracle', row: 1 },
      ],
      [
        { heroClassCode: 'Inquisitor', row: 0 },
        { heroClassCode: 'Archlich', row: 1 },
        { heroClassCode: 'Herbalist', row: 1 },
      ],
    ];

    let masterWins = 0;
    let tacticalWins = 0;
    let draws = 0;
    const started = performance.now();

    for (let s = 0; s < squads.length; s += 1) {
      const team = squads[s]!;
      for (let g = 0; g < 6; g += 1) {
        // Меняем стороны, чтобы убрать преимущество первого хода.
        const masterIsHost = g % 2 === 0;
        const result = runBattle({
          host: team,
          guest: team,
          seed: 1000 + s * 100 + g * 7,
          hostPolicy: masterIsHost ? 'master' : 'tactical',
          guestPolicy: masterIsHost ? 'tactical' : 'master',
          rules: { fairEnabled: g % 3 === 0 },
        });
        const masterPrefix = masterIsHost ? 'h_' : 'g_';
        const masterViolations = result.violations.filter(
          (v) => v.code !== 'ACTION_REJECTED' || !v.unitId || v.unitId.startsWith(masterPrefix)
        );
        expect(masterViolations.length).toBe(0);
        if (result.outcome === 'draw') {
          draws += 1;
        } else if (
          (masterIsHost && result.outcome === 'host_win') ||
          (!masterIsHost && result.outcome === 'guest_win')
        ) {
          masterWins += 1;
        } else {
          tacticalWins += 1;
        }
      }
    }

    const elapsedMs = performance.now() - started;
    const decisive = masterWins + tacticalWins;
    const winrate = decisive > 0 ? masterWins / decisive : 0;

    console.info(
      `[master benchmark] master=${masterWins}, tactical=${tacticalWins}, draws=${draws}, winrate=${(winrate * 100).toFixed(1)}%, totalMs=${Math.round(elapsedMs)}`
    );

    expect(masterWins).toBeGreaterThan(tacticalWins);
    expect(winrate).toBeGreaterThanOrEqual(0.6);
  }, 30_000);
});
