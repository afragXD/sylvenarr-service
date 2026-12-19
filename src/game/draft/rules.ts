import type { HeroDupesMode } from '../matchRules';
import { INITIAL_TEAM_SIZE, MAX_ROW_SIZE, ROW_BACK, ROW_FRONT } from './settings';
import type { DraftHeroRef, DraftPick } from './types';

export type DraftLimits = {
  readonly initialTeamSize: number;
  readonly maxRowSize: number;
  readonly heroDupes: HeroDupesMode;
  readonly bannedHeroCodes?: readonly string[];
};

const DEFAULT_LIMITS: DraftLimits = {
  initialTeamSize: INITIAL_TEAM_SIZE,
  maxRowSize: MAX_ROW_SIZE,
  heroDupes: 'allow',
  bannedHeroCodes: [],
};

function limitsOrDefault(limits?: DraftLimits): DraftLimits {
  return limits ?? DEFAULT_LIMITS;
}

/**
 * Сумма size пиков игрока.
 */
export function teamSize(picks: ReadonlyArray<DraftPick>, playerId: string): number {
  return picks
    .filter((pick) => pick.playerId === playerId)
    .reduce((sum, pick) => sum + pick.size, 0);
}

/**
 * Может ли игрок выбрать ещё героя.
 */
export function canPickMore(
  picks: ReadonlyArray<DraftPick>,
  playerId: string,
  limits?: DraftLimits
): boolean {
  const { initialTeamSize } = limitsOrDefault(limits);
  return teamSize(picks, playerId) < initialTeamSize;
}

/**
 * Чей ход (legacy creationOfLeaders): хост → гость → … пока у кого-то есть квота.
 */
export function resolveTurnPlayerId(
  picks: ReadonlyArray<DraftPick>,
  hostId: string,
  guestId: string,
  limits?: DraftLimits
): string | null {
  const hostCan = canPickMore(picks, hostId, limits);
  const guestCan = canPickMore(picks, guestId, limits);
  if (!hostCan && !guestCan) {
    return null;
  }
  if (!hostCan) {
    return guestId;
  }
  if (!guestCan) {
    return hostId;
  }
  if (picks.length === 0) {
    return hostId;
  }
  const last = [...picks].sort((a, b) => a.pickOrder - b.pickOrder).at(-1);
  return last?.playerId === hostId ? guestId : hostId;
}

/**
 * Обе команды набрали квоту.
 */
export function isDraftComplete(
  picks: ReadonlyArray<DraftPick>,
  hostId: string,
  guestId: string,
  limits?: DraftLimits
): boolean {
  return !canPickMore(picks, hostId, limits) && !canPickMore(picks, guestId, limits);
}

export type PickValidation = { ok: true } | { ok: false; message: string };

/**
 * Валидация пика: квота size, место в ряду, дубли классов.
 */
export function validatePick(input: {
  readonly picks: ReadonlyArray<DraftPick>;
  readonly playerId: string;
  readonly hero: DraftHeroRef;
  readonly row: number;
  readonly limits?: DraftLimits;
}): PickValidation {
  const { initialTeamSize, maxRowSize, heroDupes, bannedHeroCodes } = limitsOrDefault(input.limits);
  if (!input.hero.isPlayable) {
    return { ok: false, message: 'Этот класс нельзя выбрать в draft' };
  }
  if (bannedHeroCodes?.includes(input.hero.code)) {
    return { ok: false, message: 'Этот герой запрещён правилами матча' };
  }
  if (input.row !== ROW_FRONT && input.row !== ROW_BACK) {
    return { ok: false, message: 'Некорректный ряд' };
  }
  const currentSize = teamSize(input.picks, input.playerId);
  if (currentSize + input.hero.size > initialTeamSize) {
    return { ok: false, message: 'У вас нет места в отряде для данного героя' };
  }
  const rowCount = input.picks.filter(
    (pick) => pick.playerId === input.playerId && pick.row === input.row
  ).length;
  if (rowCount + 1 > maxRowSize) {
    return { ok: false, message: 'На этом ряду нет места' };
  }
  if (heroDupes === 'uniqueTeam') {
    const ownHas = input.picks.some(
      (pick) => pick.playerId === input.playerId && pick.heroClassCode === input.hero.code
    );
    if (ownHas) {
      return { ok: false, message: 'Этот класс уже есть в вашем отряде' };
    }
  }
  if (heroDupes === 'uniqueMatch') {
    const matchHas = input.picks.some((pick) => pick.heroClassCode === input.hero.code);
    if (matchHas) {
      return { ok: false, message: 'Этот класс уже выбран в матче' };
    }
  }
  return { ok: true };
}

/**
 * Перенос уже взятого юнита на другой ряд (size уже в квоте).
 */
export function validateMovePick(input: {
  readonly picks: ReadonlyArray<DraftPick>;
  readonly pickId: string;
  readonly playerId: string;
  readonly row: number;
  readonly limits?: DraftLimits;
}): PickValidation {
  const { maxRowSize } = limitsOrDefault(input.limits);
  if (input.row !== ROW_FRONT && input.row !== ROW_BACK) {
    return { ok: false, message: 'Некорректный ряд' };
  }
  const pick = input.picks.find((item) => item.id === input.pickId);
  if (!pick || pick.playerId !== input.playerId) {
    return { ok: false, message: 'Пик не найден' };
  }
  if (pick.row === input.row) {
    return { ok: true };
  }
  const rowCount = input.picks.filter(
    (item) => item.playerId === input.playerId && item.row === input.row && item.id !== input.pickId
  ).length;
  if (rowCount + 1 > maxRowSize) {
    return { ok: false, message: 'На этом ряду нет места' };
  }
  return { ok: true };
}

/**
 * Случайный валидный герой и ряд (сначала front, иначе back).
 */
export function pickRandomValid(input: {
  readonly picks: ReadonlyArray<DraftPick>;
  readonly playerId: string;
  readonly heroes: ReadonlyArray<DraftHeroRef>;
  readonly preferredRow?: number;
  readonly limits?: DraftLimits;
}): { hero: DraftHeroRef; row: number } | null {
  const banned = new Set(input.limits?.bannedHeroCodes ?? []);
  const playable = input.heroes.filter((hero) => hero.isPlayable && !banned.has(hero.code));
  const shuffled = [...playable].sort(() => Math.random() - 0.5);
  const rows =
    input.preferredRow === ROW_BACK || input.preferredRow === ROW_FRONT
      ? [input.preferredRow, input.preferredRow === ROW_FRONT ? ROW_BACK : ROW_FRONT]
      : [ROW_FRONT, ROW_BACK];

  for (const hero of shuffled) {
    for (const row of rows) {
      const check = validatePick({
        picks: input.picks,
        playerId: input.playerId,
        hero,
        row,
        limits: input.limits,
      });
      if (check.ok) {
        return { hero, row };
      }
    }
  }
  return null;
}
