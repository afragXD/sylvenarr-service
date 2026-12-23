import { describe, expect, test } from 'bun:test';

import { heroSeeds } from '../../../prisma/seed-data/heroes';
import { withSeed } from '../combat/test/seededRandom';
import type { DraftHeroRef, DraftPick } from '../draft/types';
import { chooseCounterDraftPick, predictEnemyArchetypes } from './counter-draft';
import { getHeroTacticalProfile } from './hero-profiles';

const ALL_HEROES: ReadonlyArray<DraftHeroRef> = heroSeeds.map((h) => ({
  code: h.code,
  displayName: h.displayName,
  size: h.size,
  isPlayable: h.isPlayable,
}));

const makePick = (
  playerId: string,
  heroClassCode: string,
  pickOrder: number,
  row: 0 | 1 = 0,
  source: 'draft' | 'preset' = 'draft'
): DraftPick => {
  const hero = ALL_HEROES.find((h) => h.code === heroClassCode)!;
  return {
    id: `pick-${pickOrder}`,
    playerId,
    heroClassCode,
    displayName: hero.displayName,
    size: hero.size,
    row,
    pickOrder,
    source,
  };
};

describe('chooseCounterDraftPick', () => {
  test('против нежити (Archlich + GhostWarrior) выбирает анти-нежить / огонь, а не DEATH/Mermaid', () => {
    const picks: DraftPick[] = [
      makePick('human', 'Archlich', 1, 1),
      makePick('human', 'GhostWarrior', 2, 0),
    ];
    const antiUndeadCodes = new Set([
      'Paladin',
      'Angel',
      'Abbess',
      'Pyro',
      'Inquisitor',
      'Patriarch',
    ]);
    const badIntoUndead = new Set(['Archlich', 'Mermaid', 'Antipaladin']);

    let antiHits = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const choice = withSeed(seed * 31, () =>
        chooseCounterDraftPick({
          picks,
          botPlayerId: 'bot',
          enemyPlayerId: 'human',
          heroes: ALL_HEROES,
          difficulty: 'master',
          limits: { initialTeamSize: 4, maxRowSize: 3, heroDupes: 'allow' },
        })
      );
      expect(choice).not.toBeNull();
      expect(badIntoUndead.has(choice!.hero.code)).toBe(false);
      if (antiUndeadCodes.has(choice!.hero.code)) {
        antiHits += 1;
      }
    }
    expect(antiHits).toBeGreaterThanOrEqual(10);
  });

  test('против GoldGolem (REFLECTION) избегает чистых магов и выбирает физический/бронебойный ответ', () => {
    const picks: DraftPick[] = [makePick('human', 'GoldGolem', 1, 0)];
    const pureMages = new Set(['Pyro', 'Archlich', 'Demiurge', 'Witch', 'Specter']);

    for (let seed = 1; seed <= 10; seed += 1) {
      const choice = withSeed(seed * 17, () =>
        chooseCounterDraftPick({
          picks,
          botPlayerId: 'bot',
          enemyPlayerId: 'human',
          heroes: ALL_HEROES,
          difficulty: 'master',
          limits: { initialTeamSize: 3, maxRowSize: 3, heroDupes: 'allow' },
        })
      );
      expect(choice).not.toBeNull();
      expect(pureMages.has(choice!.hero.code)).toBe(false);
    }
  });

  test('гарантирует фронтовика на последнем слоте, если в отряде бота одни заднерядники', () => {
    const picks: DraftPick[] = [
      makePick('human', 'Knight', 1, 0),
      makePick('bot', 'Abbess', 2, 1),
      makePick('human', 'Pyro', 3, 1),
      makePick('bot', 'Detective', 4, 1),
      makePick('human', 'Oracle', 5, 1),
    ];

    const choice = withSeed(42, () =>
      chooseCounterDraftPick({
        picks,
        botPlayerId: 'bot',
        enemyPlayerId: 'human',
        heroes: ALL_HEROES,
        difficulty: 'master',
        limits: { initialTeamSize: 3, maxRowSize: 3, heroDupes: 'uniqueTeam' },
      })
    );
    expect(choice).not.toBeNull();
    expect(getHeroTacticalProfile(choice!.hero.code).traits).toContain('frontliner');
    expect(choice!.row).toBe(0);
  });

  test('строго соблюдает bannedHeroCodes, uniqueMatch и остаток размера отряда (не берёт гиганта в 1 слот)', () => {
    const picks: DraftPick[] = [
      makePick('human', 'Paladin', 1, 0),
      makePick('bot', 'Angel', 2, 1),
      makePick('human', 'Pyro', 3, 1),
      makePick('bot', 'Detective', 4, 1),
    ];
    const banned = ['Inquisitor', 'Knight', 'GoldGolem', 'OrcKing'];

    const choice = withSeed(99, () =>
      chooseCounterDraftPick({
        picks,
        botPlayerId: 'bot',
        enemyPlayerId: 'human',
        heroes: ALL_HEROES,
        difficulty: 'master',
        limits: {
          initialTeamSize: 3,
          maxRowSize: 3,
          heroDupes: 'uniqueMatch',
          bannedHeroCodes: banned,
        },
      })
    );
    expect(choice).not.toBeNull();
    expect(choice!.hero.size).toBe(1);
    expect(banned).not.toContain(choice!.hero.code);
    expect(['Paladin', 'Angel', 'Pyro', 'Detective']).not.toContain(choice!.hero.code);
  });

  test('при скрытом пресете соперника собирает валидный сбалансированный отряд без подглядывания', () => {
    const presetPicks: DraftPick[] = [
      makePick('human', 'Archlich', 1, 1, 'preset'),
      makePick('human', 'Dracolich', 2, 0, 'preset'),
    ];
    const choiceA = withSeed(7, () =>
      chooseCounterDraftPick({
        picks: presetPicks,
        botPlayerId: 'bot',
        enemyPlayerId: 'human',
        heroes: ALL_HEROES,
        difficulty: 'master',
        limits: { initialTeamSize: 3, maxRowSize: 3, heroDupes: 'uniqueTeam' },
      })
    );
    const otherPresetPicks: DraftPick[] = [
      makePick('human', 'GoldGolem', 1, 0, 'preset'),
      makePick('human', 'Paladin', 2, 0, 'preset'),
      makePick('human', 'Abbess', 3, 1, 'preset'),
    ];
    const choiceB = withSeed(7, () =>
      chooseCounterDraftPick({
        picks: otherPresetPicks,
        botPlayerId: 'bot',
        enemyPlayerId: 'human',
        heroes: ALL_HEROES,
        difficulty: 'master',
        limits: { initialTeamSize: 3, maxRowSize: 3, heroDupes: 'uniqueTeam' },
      })
    );
    expect(choiceA).not.toBeNull();
    expect(choiceB).not.toBeNull();
    // Один и тот же seed → одинаковый выбор, потому что скрытые пресеты не подглядываются.
    expect(choiceA!.hero.code).toBe(choiceB!.hero.code);
  });

  test('в слепом 4v4 драфте (скрытый пресет) собирает разнообразные отряды и не спамит Титана', () => {
    const presetPicks: DraftPick[] = [
      makePick('human', 'Pyro', 1, 0, 'preset'),
      makePick('human', 'Pyro', 2, 0, 'preset'),
      makePick('human', 'Pyro', 3, 1, 'preset'),
      makePick('human', 'Pyro', 4, 1, 'preset'),
    ];
    const heroCounts = new Map<string, number>();

    for (let seed = 1; seed <= 20; seed += 1) {
      const picks = [...presetPicks];
      let order = picks.length + 1;
      const botTeam: DraftHeroRef[] = [];
      withSeed(seed * 97, () => {
        while (true) {
          const choice = chooseCounterDraftPick({
            picks,
            botPlayerId: 'bot',
            enemyPlayerId: 'human',
            heroes: ALL_HEROES,
            difficulty: 'master',
            limits: { initialTeamSize: 4, maxRowSize: 3, heroDupes: 'allow' },
          });
          if (!choice) {
            break;
          }
          botTeam.push(choice.hero);
          picks.push({
            id: `bot-${seed}-${order}`,
            playerId: 'bot',
            heroClassCode: choice.hero.code,
            displayName: choice.hero.displayName,
            size: choice.hero.size,
            row: choice.row,
            pickOrder: order,
            source: 'draft',
          });
          order += 1;
        }
      });
      // Никогда не берёт двух гигантов в 4v4.
      const giants = botTeam.filter((h) => h.size >= 2).length;
      expect(giants).toBeLessThanOrEqual(1);
      for (const h of botTeam) {
        heroCounts.set(h.code, (heroCounts.get(h.code) ?? 0) + 1);
      }
    }

    // Широкое разнообразие героев и отсутствие спама Титана.
    expect(heroCounts.size).toBeGreaterThanOrEqual(12);
    expect(heroCounts.get('Titan') ?? 0).toBeLessThanOrEqual(6);
  });

  test('в открытом 4v4 контрпик-драфте не стакает двух гигантов и три дубля одного класса', () => {
    const enemyPicks: DraftPick[] = [
      makePick('human', 'Herbalist', 1, 1),
      makePick('human', 'Marauder', 2, 1),
      makePick('human', 'Marauder', 3, 1),
      makePick('human', 'Inquisitor', 4, 0),
    ];
    const picks = [...enemyPicks];
    const botCodes: string[] = [];
    let giantCount = 0;

    withSeed(123, () => {
      let order = picks.length + 1;
      while (true) {
        const choice = chooseCounterDraftPick({
          picks,
          botPlayerId: 'bot',
          enemyPlayerId: 'human',
          heroes: ALL_HEROES,
          difficulty: 'master',
          limits: { initialTeamSize: 4, maxRowSize: 3, heroDupes: 'allow' },
        });
        if (!choice) {
          break;
        }
        botCodes.push(choice.hero.code);
        if (choice.hero.size >= 2) {
          giantCount += 1;
        }
        picks.push({
          id: `b-${order}`,
          playerId: 'bot',
          heroClassCode: choice.hero.code,
          displayName: choice.hero.displayName,
          size: choice.hero.size,
          row: choice.row,
          pickOrder: order,
          source: 'draft',
        });
        order += 1;
      }
    });

    expect(giantCount).toBeLessThanOrEqual(1);
    const maxSame = Math.max(...botCodes.map((code) => botCodes.filter((c) => c === code).length));
    expect(maxSame).toBeLessThanOrEqual(2);
    expect(botCodes.some((code) => getHeroTacticalProfile(code).roles.includes('healer'))).toBe(
      true
    );
  });

  test('предиктивный контрпик: по ранним пикам соперника распознаёт вероятный архетип билда', () => {
    expect(predictEnemyArchetypes(['Herbalist'])[0]?.id).toBe('phys_hypercarry');
    expect(predictEnemyArchetypes(['GoldGolem'])[0]?.id).toBe('magic_burst');
    expect(predictEnemyArchetypes(['Archlich'])[0]?.id).toBe('undead_attrition');
    expect(predictEnemyArchetypes(['Demiurge'])[0]?.id).toBe('clone_carry');
    expect(predictEnemyArchetypes(['OrcKing'])[0]?.id).toBe('summon_swarm');
    expect(predictEnemyArchetypes([])).toEqual([]);
  });

  test('против раннего GoldGolem (1/4) предвосхищает маг-билд, но всё равно не берёт чистых магов под REFLECTION', () => {
    const picks: DraftPick[] = [makePick('human', 'GoldGolem', 1, 0)];
    const pureMages = new Set(['Pyro', 'Archlich', 'Demiurge', 'Witch', 'Specter']);
    const smartAntiGolemMagic = new Set([
      'Inquisitor',
      'DemonLord',
      'Detective',
      'Marauder',
      'Assassin',
      'Knight',
      'OrcKing',
      'GoldGolem',
    ]);

    let smartHits = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const choice = withSeed(seed * 29, () =>
        chooseCounterDraftPick({
          picks,
          botPlayerId: 'bot',
          enemyPlayerId: 'human',
          heroes: ALL_HEROES,
          difficulty: 'master',
          limits: { initialTeamSize: 4, maxRowSize: 3, heroDupes: 'allow' },
        })
      );
      expect(choice).not.toBeNull();
      expect(pureMages.has(choice!.hero.code)).toBe(false);
      if (smartAntiGolemMagic.has(choice!.hero.code)) {
        smartHits += 1;
      }
    }
    expect(smartHits).toBeGreaterThanOrEqual(9);
  });

  test('против 4× Пиромана не дублирует Золотого голема и собирает урон с основным хилером', () => {
    const picks: DraftPick[] = [
      makePick('human', 'Pyro', 1, 0),
      makePick('human', 'Pyro', 2, 0),
      makePick('human', 'Pyro', 3, 1),
      makePick('human', 'Pyro', 4, 1),
    ];
    const botCodes: string[] = [];

    withSeed(77, () => {
      let order = 5;
      while (true) {
        const choice = chooseCounterDraftPick({
          picks,
          botPlayerId: 'bot',
          enemyPlayerId: 'human',
          heroes: ALL_HEROES,
          difficulty: 'master',
          limits: { initialTeamSize: 4, maxRowSize: 3, heroDupes: 'allow' },
        });
        if (!choice) {
          break;
        }
        botCodes.push(choice.hero.code);
        picks.push({
          id: `b-${order}`,
          playerId: 'bot',
          heroClassCode: choice.hero.code,
          displayName: choice.hero.displayName,
          size: choice.hero.size,
          row: choice.row,
          pickOrder: order,
          source: 'draft',
        });
        order += 1;
      }
    });

    const golemCount = botCodes.filter((c) => c === 'GoldGolem').length;
    expect(golemCount).toBeLessThanOrEqual(1);
    expect(botCodes.some((c) => c === 'Abbess' || c === 'Patriarch' || c === 'Angel')).toBe(true);
  });
});
