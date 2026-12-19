import { describe, expect, test } from 'bun:test';

import {
  type BracketParticipantInput,
  buildStandardSeedOrder,
  computeSeriesUpdate,
  generateSingleEliminationBracket,
  getRoundTitle,
  nextPowerOfTwo,
  resolveGameHostGuest,
} from './bracket';

function makeParticipants(count: number): BracketParticipantInput[] {
  return Array.from({ length: count }, (_, index) => ({
    playerId: `p-${index + 1}`,
    pts: 2000 - index * 50,
    registeredAtMs: 1000 + index,
  }));
}

describe('tournament bracket domain', () => {
  test('nextPowerOfTwo rounds up correctly', () => {
    expect(nextPowerOfTwo(2)).toBe(2);
    expect(nextPowerOfTwo(3)).toBe(4);
    expect(nextPowerOfTwo(5)).toBe(8);
    expect(nextPowerOfTwo(8)).toBe(8);
    expect(nextPowerOfTwo(9)).toBe(16);
  });

  test('buildStandardSeedOrder separates top seeds in opposite halves', () => {
    expect(buildStandardSeedOrder(2)).toEqual([1, 2]);
    expect(buildStandardSeedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(buildStandardSeedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  test('getRoundTitle returns Russian names for rounds and third place', () => {
    expect(getRoundTitle(1, 4)).toBe('1/8 финала');
    expect(getRoundTitle(2, 4)).toBe('Четвертьфинал');
    expect(getRoundTitle(3, 4)).toBe('Полуфинал');
    expect(getRoundTitle(4, 4)).toBe('Финал');
    expect(getRoundTitle(5, 4, true)).toBe('Матч за 3-е место');
  });

  test('generates 8-player bracket with third-place match and finalBestOf', () => {
    const bracket = generateSingleEliminationBracket({
      participants: makeParticipants(8),
      seedingMode: 'pts_desc',
      bestOf: 1,
      finalBestOf: 3,
      hasThirdPlaceMatch: true,
    });

    expect(bracket.bracketSize).toBe(8);
    expect(bracket.totalMainRounds).toBe(3);
    expect(bracket.rounds.map((r) => r.name)).toEqual([
      'Четвертьфинал',
      'Полуфинал',
      'Финал',
      'Матч за 3-е место',
    ]);

    const r1 = bracket.matches.filter((m) => m.roundNumber === 1);
    expect(r1).toHaveLength(4);
    expect(r1.every((m) => m.status === 'ready_check')).toBe(true);
    // 1 vs 8, 4 vs 5, 2 vs 7, 3 vs 6
    expect(r1.map((m) => [m.player1Id, m.player2Id])).toEqual([
      ['p-1', 'p-8'],
      ['p-4', 'p-5'],
      ['p-2', 'p-7'],
      ['p-3', 'p-6'],
    ]);

    const semis = bracket.matches.filter((m) => m.roundNumber === 2);
    expect(semis).toHaveLength(2);
    expect(semis.every((m) => m.loserNextMatchKey === 'r4-s0')).toBe(true);

    const finalMatch = bracket.matches.find((m) => m.roundNumber === 3);
    expect(finalMatch?.bestOf).toBe(3);

    const thirdPlace = bracket.matches.find((m) => m.isThirdPlace);
    expect(thirdPlace?.bestOf).toBe(1);
    expect(thirdPlace?.roundNumber).toBe(4);
  });

  test('generates 5-player bracket with 3 BYEs advancing top seeds to round 2', () => {
    const bracket = generateSingleEliminationBracket({
      participants: makeParticipants(5),
      seedingMode: 'pts_desc',
      bestOf: 1,
      finalBestOf: 3,
      hasThirdPlaceMatch: false,
    });

    expect(bracket.bracketSize).toBe(8);
    const r1 = bracket.matches.filter((m) => m.roundNumber === 1);
    const byes = r1.filter((m) => m.status === 'bye');
    const activeR1 = r1.filter((m) => m.status === 'ready_check');
    expect(byes).toHaveLength(3);
    expect(activeR1).toHaveLength(1);
    // Seed 4 vs 5 play in round 1; seeds 1, 2, 3 get BYEs.
    expect(activeR1[0]?.player1Id).toBe('p-4');
    expect(activeR1[0]?.player2Id).toBe('p-5');

    const r2 = bracket.matches.filter((m) => m.roundNumber === 2);
    // Semi 1 has p-1 waiting for winner of p-4 vs p-5
    expect(r2[0]?.player1Id).toBe('p-1');
    expect(r2[0]?.player2Id).toBeNull();
    expect(r2[0]?.status).toBe('pending');
    // Semi 2 already has p-2 vs p-3 via BYE → ready_check immediately!
    expect(r2[1]?.player1Id).toBe('p-2');
    expect(r2[1]?.player2Id).toBe('p-3');
    expect(r2[1]?.status).toBe('ready_check');
  });

  test('handles 2-player bracket without creating third-place match', () => {
    const bracket = generateSingleEliminationBracket({
      participants: makeParticipants(2),
      seedingMode: 'pts_desc',
      bestOf: 1,
      finalBestOf: 3,
      hasThirdPlaceMatch: true,
    });

    expect(bracket.bracketSize).toBe(2);
    expect(bracket.rounds).toHaveLength(1);
    expect(bracket.matches).toHaveLength(1);
    expect(bracket.matches[0]?.bestOf).toBe(3);
    expect(bracket.matches[0]?.status).toBe('ready_check');
  });

  test('respects manual seeding order', () => {
    const participants: BracketParticipantInput[] = [
      { playerId: 'a', pts: 2000, manualSeed: 3, registeredAtMs: 1 },
      { playerId: 'b', pts: 1500, manualSeed: 1, registeredAtMs: 2 },
      { playerId: 'c', pts: 1600, manualSeed: 2, registeredAtMs: 3 },
      { playerId: 'd', pts: 1700, manualSeed: 4, registeredAtMs: 4 },
    ];
    const bracket = generateSingleEliminationBracket({
      participants,
      seedingMode: 'manual',
      bestOf: 1,
      finalBestOf: 1,
      hasThirdPlaceMatch: false,
    });
    expect(bracket.seeds.map((s) => s.playerId)).toEqual(['b', 'c', 'a', 'd']);
  });

  test('computeSeriesUpdate tracks Bo3 score, winner, and draw replays', () => {
    const g1 = computeSeriesUpdate({
      bestOf: 3,
      player1Id: 'p1',
      player2Id: 'p2',
      player1Score: 0,
      player2Score: 0,
      gameWinnerId: 'p1',
    });
    expect(g1).toEqual({
      player1Score: 1,
      player2Score: 0,
      outcome: 'player1_win',
      seriesFinished: false,
      winnerId: null,
      loserId: null,
      needsReplay: false,
    });

    const draw = computeSeriesUpdate({
      bestOf: 3,
      player1Id: 'p1',
      player2Id: 'p2',
      player1Score: 1,
      player2Score: 0,
      gameWinnerId: null,
    });
    expect(draw.needsReplay).toBe(true);
    expect(draw.seriesFinished).toBe(false);
    expect(draw.player1Score).toBe(1);

    const g2 = computeSeriesUpdate({
      bestOf: 3,
      player1Id: 'p1',
      player2Id: 'p2',
      player1Score: 1,
      player2Score: 0,
      gameWinnerId: 'p1',
    });
    expect(g2.seriesFinished).toBe(true);
    expect(g2.winnerId).toBe('p1');
    expect(g2.loserId).toBe('p2');
  });

  test('resolveGameHostGuest alternates host every game', () => {
    expect(resolveGameHostGuest({ gameNumber: 1, player1Id: 'p1', player2Id: 'p2' })).toEqual({
      hostId: 'p1',
      guestId: 'p2',
    });
    expect(resolveGameHostGuest({ gameNumber: 2, player1Id: 'p1', player2Id: 'p2' })).toEqual({
      hostId: 'p2',
      guestId: 'p1',
    });
    expect(resolveGameHostGuest({ gameNumber: 3, player1Id: 'p1', player2Id: 'p2' })).toEqual({
      hostId: 'p1',
      guestId: 'p2',
    });
  });
});
