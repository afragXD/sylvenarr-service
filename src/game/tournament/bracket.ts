/**
 * Чистый доменный слой генерации и расчёта турнирной сетки (Single Elimination).
 * Без импортов HTTP/Prisma.
 */

export type SeedingMode = 'pts_desc' | 'random' | 'manual';

export type BracketParticipantInput = {
  readonly playerId: string;
  readonly pts: number;
  readonly manualSeed?: number | null;
  readonly registeredAtMs: number;
};

export type GeneratedRound = {
  readonly roundNumber: number;
  readonly name: string;
  readonly isThirdPlace: boolean;
  readonly bestOf: number;
};

export type GeneratedMatchStatus = 'pending' | 'ready_check' | 'bye';

export type GeneratedMatch = {
  /** Временный ключ узла для связывания nextMatchKey / loserNextMatchKey. */
  readonly key: string;
  readonly roundNumber: number;
  readonly slotIndex: number;
  readonly isThirdPlace: boolean;
  readonly bestOf: number;
  readonly status: GeneratedMatchStatus;
  readonly player1Id: string | null;
  readonly player2Id: string | null;
  readonly winnerId: string | null;
  readonly nextMatchKey: string | null;
  readonly nextMatchSlot: 1 | 2 | null;
  readonly loserNextMatchKey: string | null;
  readonly loserNextMatchSlot: 1 | 2 | null;
};

export type GeneratedSeedAssignment = {
  readonly playerId: string;
  readonly seed: number;
};

export type GeneratedBracket = {
  readonly bracketSize: number;
  readonly totalMainRounds: number;
  readonly seeds: readonly GeneratedSeedAssignment[];
  readonly rounds: readonly GeneratedRound[];
  readonly matches: readonly GeneratedMatch[];
};

/**
 * Ближайшая степень двойки >= count (минимум 2).
 */
export function nextPowerOfTwo(count: number): number {
  let size = 2;
  while (size < count) {
    size *= 2;
  }
  return size;
}

/**
 * Классический порядок посевов для сетки размера 2^k.
 * Например, для 8: [1, 8, 4, 5, 2, 7, 3, 6] — 1 и 2 в разных половинах сетки.
 */
export function buildStandardSeedOrder(bracketSize: number): number[] {
  if (bracketSize <= 2) {
    return [1, 2];
  }
  let order = [1, 2];
  while (order.length < bracketSize) {
    const nextSize = order.length * 2;
    const expanded: number[] = [];
    for (const seed of order) {
      expanded.push(seed, nextSize + 1 - seed);
    }
    order = expanded;
  }
  return order;
}

/**
 * Человекочитаемое название раунда олимпийской сетки.
 */
export function getRoundTitle(
  roundNumber: number,
  totalMainRounds: number,
  isThirdPlace = false
): string {
  if (isThirdPlace) {
    return 'Матч за 3-е место';
  }
  const roundsLeft = totalMainRounds - roundNumber;
  if (roundsLeft === 0) {
    return 'Финал';
  }
  if (roundsLeft === 1) {
    return 'Полуфинал';
  }
  if (roundsLeft === 2) {
    return 'Четвертьфинал';
  }
  const stageFraction = 2 ** roundsLeft;
  return `1/${stageFraction} финала`;
}

/**
 * Упорядочивает участников и присваивает номера посевов 1..N.
 */
export function assignSeeds(
  participants: ReadonlyArray<BracketParticipantInput>,
  seedingMode: SeedingMode,
  rng: () => number = Math.random
): GeneratedSeedAssignment[] {
  const list = [...participants];

  if (seedingMode === 'random') {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = list[i];
      const swap = list[j];
      if (tmp && swap) {
        list[i] = swap;
        list[j] = tmp;
      }
    }
  } else if (seedingMode === 'manual') {
    list.sort((a, b) => {
      const seedA = a.manualSeed ?? Number.MAX_SAFE_INTEGER;
      const seedB = b.manualSeed ?? Number.MAX_SAFE_INTEGER;
      if (seedA !== seedB) {
        return seedA - seedB;
      }
      if (b.pts !== a.pts) {
        return b.pts - a.pts;
      }
      return a.registeredAtMs - b.registeredAtMs;
    });
  } else {
    list.sort((a, b) => {
      if (b.pts !== a.pts) {
        return b.pts - a.pts;
      }
      return a.registeredAtMs - b.registeredAtMs;
    });
  }

  return list.map((participant, index) => ({
    playerId: participant.playerId,
    seed: index + 1,
  }));
}

function matchKey(roundNumber: number, slotIndex: number): string {
  return `r${roundNumber}-s${slotIndex}`;
}

/**
 * Генерирует сетку Single Elimination с автоматическими BYE и опциональным матчем за 3-е место.
 */
export function generateSingleEliminationBracket(input: {
  readonly participants: ReadonlyArray<BracketParticipantInput>;
  readonly seedingMode: SeedingMode;
  readonly bestOf: number;
  readonly finalBestOf: number;
  readonly hasThirdPlaceMatch: boolean;
  readonly rng?: () => number;
}): GeneratedBracket {
  if (input.participants.length < 2) {
    throw new Error('Для формирования сетки нужно минимум 2 участника');
  }

  const bracketSize = nextPowerOfTwo(input.participants.length);
  const totalMainRounds = Math.round(Math.log2(bracketSize));
  const includeThirdPlace = input.hasThirdPlaceMatch && bracketSize >= 4;
  const seeds = assignSeeds(input.participants, input.seedingMode, input.rng);

  const playerBySeed = new Map<number, string>(seeds.map((item) => [item.seed, item.playerId]));
  const seedOrder = buildStandardSeedOrder(bracketSize);

  const rounds: GeneratedRound[] = [];
  for (let roundNumber = 1; roundNumber <= totalMainRounds; roundNumber += 1) {
    const isFinal = roundNumber === totalMainRounds;
    rounds.push({
      roundNumber,
      name: getRoundTitle(roundNumber, totalMainRounds, false),
      isThirdPlace: false,
      bestOf: isFinal ? input.finalBestOf : input.bestOf,
    });
  }

  const thirdPlaceRoundNumber = totalMainRounds + 1;
  const thirdPlaceKey = includeThirdPlace ? matchKey(thirdPlaceRoundNumber, 0) : null;
  if (includeThirdPlace) {
    rounds.push({
      roundNumber: thirdPlaceRoundNumber,
      name: getRoundTitle(thirdPlaceRoundNumber, totalMainRounds, true),
      isThirdPlace: true,
      bestOf: input.bestOf,
    });
  }

  type MutableMatch = {
    key: string;
    roundNumber: number;
    slotIndex: number;
    isThirdPlace: boolean;
    bestOf: number;
    status: GeneratedMatchStatus;
    player1Id: string | null;
    player2Id: string | null;
    winnerId: string | null;
    nextMatchKey: string | null;
    nextMatchSlot: 1 | 2 | null;
    loserNextMatchKey: string | null;
    loserNextMatchSlot: 1 | 2 | null;
  };

  const matchMap = new Map<string, MutableMatch>();
  const orderedMatches: MutableMatch[] = [];

  for (let roundNumber = 1; roundNumber <= totalMainRounds; roundNumber += 1) {
    const slotsInRound = bracketSize / 2 ** roundNumber;
    const isFinal = roundNumber === totalMainRounds;
    const isSemiFinal = roundNumber === totalMainRounds - 1;
    const roundBestOf = isFinal ? input.finalBestOf : input.bestOf;

    for (let slotIndex = 0; slotIndex < slotsInRound; slotIndex += 1) {
      const key = matchKey(roundNumber, slotIndex);
      const nextMatchKey = isFinal ? null : matchKey(roundNumber + 1, Math.floor(slotIndex / 2));
      const nextMatchSlot: 1 | 2 | null = isFinal ? null : slotIndex % 2 === 0 ? 1 : 2;
      const loserNextMatchKey = isSemiFinal && thirdPlaceKey ? thirdPlaceKey : null;
      const loserNextMatchSlot: 1 | 2 | null =
        isSemiFinal && thirdPlaceKey ? (slotIndex === 0 ? 1 : 2) : null;

      let player1Id: string | null = null;
      let player2Id: string | null = null;

      if (roundNumber === 1) {
        const seed1 = seedOrder[slotIndex * 2];
        const seed2 = seedOrder[slotIndex * 2 + 1];
        player1Id = seed1 ? (playerBySeed.get(seed1) ?? null) : null;
        player2Id = seed2 ? (playerBySeed.get(seed2) ?? null) : null;
      }

      const node: MutableMatch = {
        key,
        roundNumber,
        slotIndex,
        isThirdPlace: false,
        bestOf: roundBestOf,
        status: 'pending',
        player1Id,
        player2Id,
        winnerId: null,
        nextMatchKey,
        nextMatchSlot,
        loserNextMatchKey,
        loserNextMatchSlot,
      };
      matchMap.set(key, node);
      orderedMatches.push(node);
    }
  }

  if (includeThirdPlace && thirdPlaceKey) {
    const thirdPlaceNode: MutableMatch = {
      key: thirdPlaceKey,
      roundNumber: thirdPlaceRoundNumber,
      slotIndex: 0,
      isThirdPlace: true,
      bestOf: input.bestOf,
      status: 'pending',
      player1Id: null,
      player2Id: null,
      winnerId: null,
      nextMatchKey: null,
      nextMatchSlot: null,
      loserNextMatchKey: null,
      loserNextMatchSlot: null,
    };
    matchMap.set(thirdPlaceKey, thirdPlaceNode);
    orderedMatches.push(thirdPlaceNode);
  }

  // Проходим первый раунд: пары с двумя игроками → ready_check, пары с одним игроком → bye + автопроход.
  for (const node of orderedMatches) {
    if (node.roundNumber !== 1) {
      continue;
    }
    if (node.player1Id && node.player2Id) {
      node.status = 'ready_check';
      continue;
    }
    const soloPlayer = node.player1Id ?? node.player2Id;
    if (!soloPlayer) {
      continue;
    }
    node.status = 'bye';
    node.winnerId = soloPlayer;
    if (node.nextMatchKey && node.nextMatchSlot) {
      const next = matchMap.get(node.nextMatchKey);
      if (next) {
        if (node.nextMatchSlot === 1) {
          next.player1Id = soloPlayer;
        } else {
          next.player2Id = soloPlayer;
        }
      }
    }
  }

  // Если в раунде 2 оба слота уже заполнены за счёт BYE, сразу открываем ready_check.
  for (const node of orderedMatches) {
    if (node.roundNumber > 1 && node.player1Id && node.player2Id && node.status === 'pending') {
      node.status = 'ready_check';
    }
  }

  return {
    bracketSize,
    totalMainRounds,
    seeds,
    rounds,
    matches: orderedMatches,
  };
}

export type SeriesUpdateResult = {
  readonly player1Score: number;
  readonly player2Score: number;
  readonly outcome: 'player1_win' | 'player2_win' | 'draw';
  readonly seriesFinished: boolean;
  readonly winnerId: string | null;
  readonly loserId: string | null;
  readonly needsReplay: boolean;
};

/**
 * Рассчитывает итог завершённой партии в серии Bo1 / Bo3 / Bo5.
 * При ничьей (winnerPlayerId = null) счёт не меняется и требуется переигровка.
 */
export function computeSeriesUpdate(input: {
  readonly bestOf: number;
  readonly player1Id: string;
  readonly player2Id: string;
  readonly player1Score: number;
  readonly player2Score: number;
  readonly gameWinnerId: string | null;
}): SeriesUpdateResult {
  const winsNeeded = Math.ceil(Math.max(1, input.bestOf) / 2);

  if (!input.gameWinnerId) {
    return {
      player1Score: input.player1Score,
      player2Score: input.player2Score,
      outcome: 'draw',
      seriesFinished: false,
      winnerId: null,
      loserId: null,
      needsReplay: true,
    };
  }

  const isPlayer1Win = input.gameWinnerId === input.player1Id;
  const player1Score = isPlayer1Win ? input.player1Score + 1 : input.player1Score;
  const player2Score = isPlayer1Win ? input.player2Score : input.player2Score + 1;
  const outcome = isPlayer1Win ? 'player1_win' : 'player2_win';

  if (player1Score >= winsNeeded) {
    return {
      player1Score,
      player2Score,
      outcome,
      seriesFinished: true,
      winnerId: input.player1Id,
      loserId: input.player2Id,
      needsReplay: false,
    };
  }

  if (player2Score >= winsNeeded) {
    return {
      player1Score,
      player2Score,
      outcome,
      seriesFinished: true,
      winnerId: input.player2Id,
      loserId: input.player1Id,
      needsReplay: false,
    };
  }

  return {
    player1Score,
    player2Score,
    outcome,
    seriesFinished: false,
    winnerId: null,
    loserId: null,
    needsReplay: false,
  };
}

/**
 * Чередование хоста (первый пик драфта) между партиями серии Bo3/Bo5.
 */
export function resolveGameHostGuest(input: {
  readonly gameNumber: number;
  readonly player1Id: string;
  readonly player2Id: string;
}): { readonly hostId: string; readonly guestId: string } {
  if (input.gameNumber % 2 === 1) {
    return { hostId: input.player1Id, guestId: input.player2Id };
  }
  return { hostId: input.player2Id, guestId: input.player1Id };
}
