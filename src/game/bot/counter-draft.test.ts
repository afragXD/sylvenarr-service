import { describe, expect, test } from 'bun:test';

import { heroSeeds } from '../../../prisma/seed-data/heroes';
import { withSeed } from '../combat/test/seededRandom';
import type { DraftHeroRef, DraftPick } from '../draft/types';
import { chooseCounterDraftPick } from './counter-draft';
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
});
