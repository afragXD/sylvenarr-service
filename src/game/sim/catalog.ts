import { heroSeeds } from '../../../prisma/seed-data/heroes';
import { globalSquadPresetSeeds } from '../../../prisma/seed-data/squad-presets';
import { HEALTH_BONUS, MAX_ROUNDS, MAX_ROW_SIZE, MAX_TEAM_SIZE } from '../combat/settings';
import type { BattleRules, DraftPickSeed, HeroClassStats } from '../combat/types';
import type { BalancePatch, RosterMode, SquadSpec, TeamSlotSpec } from './types';

/** Дефолтные правила боя для симулятора. */
export const DEFAULT_SIM_RULES: BattleRules = {
  maxTeamSize: MAX_TEAM_SIZE,
  maxRowSize: MAX_ROW_SIZE,
  maxRounds: MAX_ROUNDS,
  healthBonus: HEALTH_BONUS,
  startingLevel: 1,
  fairEnabled: false,
  fairFrequency: 5,
  shopSize: 8,
  goldBonus: 1,
};

/** Классы, которым логичнее стоять в заднем ряду, если ряд не указан явно. */
const BACK_ROW_PREFERRED = new Set([
  'Abbess',
  'Archlich',
  'Witch',
  'Specter',
  'Oracle',
  'Herbalist',
  'Demiurge',
  'BeerElemental',
  'Mermaid',
  'Patriarch',
  'Pyro',
  'Angel',
  'Incub',
  'GoblinTrapper',
  'GoblinShaman',
]);

/**
 * Конвертирует запись `heroSeeds` в `HeroClassStats`.
 */
function seedToStats(seed: (typeof heroSeeds)[number]): HeroClassStats {
  return {
    code: seed.code,
    displayName: seed.displayName,
    health: seed.health,
    damage: seed.damage,
    armor: seed.armor,
    initiative: seed.initiative,
    dodge: seed.dodge,
    luck: seed.luck,
    accuracy: seed.accuracy,
    power: seed.power,
    mana: seed.mana,
    maxMana: seed.maxMana,
    gold: seed.gold,
    size: seed.size,
    morale: seed.morale,
  };
}

/**
 * Загружает полный каталог героев (34 класса) и применяет опциональные оверрайды патча.
 */
export function loadHeroCatalog(patch?: BalancePatch): Map<string, HeroClassStats> {
  const map = new Map<string, HeroClassStats>();
  for (const seed of heroSeeds) {
    map.set(seed.code, seedToStats(seed));
  }
  if (patch?.heroes) {
    for (const [code, override] of Object.entries(patch.heroes)) {
      const base = map.get(code);
      if (!base) {
        throw new Error(`Неизвестный код героя в патче: ${code}`);
      }
      map.set(code, { ...base, ...override, code: base.code });
    }
  }
  return map;
}

/**
 * Возвращает отсортированный список кодов всех 27 играбельных героев.
 */
export function listPlayableHeroCodes(): string[] {
  return heroSeeds
    .filter((seed) => seed.isPlayable)
    .map((seed) => seed.code)
    .sort();
}

/**
 * Встроенные пресеты отрядов из `prisma/seed-data/squad-presets.ts`.
 */
export function loadBuiltInSquads(): SquadSpec[] {
  return globalSquadPresetSeeds.map((preset) => ({
    id: preset.catalogCode,
    label: preset.name,
    teamSize: preset.teamSize,
    slots: preset.slots.map((slot) => ({
      heroClassCode: slot.heroClassCode,
      row: slot.row,
    })),
  }));
}

/**
 * Возвращает рекомендуемый ряд (0 = передний, 1 = задний) для героя.
 */
export function preferredRowForClass(heroClassCode: string): 0 | 1 {
  return BACK_ROW_PREFERRED.has(heroClassCode) ? 1 : 0;
}

/**
 * Собирает `BattleRules` из дефолтов, конфига боя и оверрайдов патча.
 */
export function resolveBattleRules(
  overrides?: Partial<BattleRules>,
  patch?: BalancePatch
): BattleRules {
  return {
    ...DEFAULT_SIM_RULES,
    ...overrides,
    ...(patch?.rules ?? {}),
  };
}

/**
 * Размещает слоты одной команды по рядам с учётом лимита `maxRowSize`.
 */
function buildTeamPicks(
  slots: ReadonlyArray<TeamSlotSpec>,
  playerId: string,
  prefix: string,
  catalog: ReadonlyMap<string, HeroClassStats>,
  maxRowSize: number
): DraftPickSeed[] {
  const rowCounts: [number, number] = [0, 0];
  const picks: DraftPickSeed[] = [];

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    const stats = catalog.get(slot.heroClassCode);
    if (!stats) {
      throw new Error(`Неизвестный класс героя: ${slot.heroClassCode}`);
    }
    const desired: 0 | 1 = slot.row ?? preferredRowForClass(slot.heroClassCode);
    const other: 0 | 1 = desired === 0 ? 1 : 0;
    const row: 0 | 1 = rowCounts[desired] < maxRowSize ? desired : other;
    rowCounts[row] += 1;
    picks.push({
      id: `${prefix}_${i + 1}`,
      playerId,
      heroClassCode: slot.heroClassCode,
      row,
      pickOrder: i + 1,
    });
  }

  return picks;
}

/**
 * Строит `DraftPickSeed[]` для обеих команд.
 */
export function buildDraftPicks(input: {
  readonly hostPlayerId: string;
  readonly guestPlayerId: string;
  readonly host: ReadonlyArray<TeamSlotSpec>;
  readonly guest: ReadonlyArray<TeamSlotSpec>;
  readonly catalog: ReadonlyMap<string, HeroClassStats>;
  readonly maxRowSize?: number;
}): DraftPickSeed[] {
  const maxRow = input.maxRowSize ?? MAX_ROW_SIZE;
  return [
    ...buildTeamPicks(input.host, input.hostPlayerId, 'h', input.catalog, maxRow),
    ...buildTeamPicks(input.guest, input.guestPlayerId, 'g', input.catalog, maxRow),
  ];
}

/**
 * Парсит строковое описание отряда, например `"Knight:0,Abbess:1,Witch"` или `"2xKnight,Abbess"`.
 */
export function parseTeamSpec(raw: string): TeamSlotSpec[] {
  const result: TeamSlotSpec[] = [];
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  for (const part of parts) {
    const countMatch = /^(\d+)x(.+)$/i.exec(part);
    const count = countMatch ? Math.max(1, Number(countMatch[1])) : 1;
    const token = countMatch ? countMatch[2]! : part;
    const [codeRaw, rowRaw] = token.split(':');
    const heroClassCode = codeRaw!.trim();
    const row: 0 | 1 | undefined = rowRaw === '0' ? 0 : rowRaw === '1' ? 1 : undefined;
    for (let i = 0; i < count; i += 1) {
      result.push(row !== undefined ? { heroClassCode, row } : { heroClassCode });
    }
  }
  return result;
}

/**
 * Генерирует валидный случайный отряд заданного бюджета `teamSize` (учитывает `size = 2` у гигантов).
 */
export function generateRandomTeam(input: {
  readonly teamSize: number;
  readonly pool: ReadonlyArray<string>;
  readonly catalog: ReadonlyMap<string, HeroClassStats>;
  readonly rosterMode: RosterMode;
  readonly rng: () => number;
}): TeamSlotSpec[] {
  const { teamSize, pool, catalog, rng } = input;
  let effectiveMode: Exclude<RosterMode, 'mixed'> =
    input.rosterMode === 'mixed'
      ? (['unique', 'dupes', 'mono'] as const)[Math.floor(rng() * 3)]!
      : input.rosterMode;

  if (effectiveMode === 'mono') {
    const fitting = pool.filter((code) => {
      const size = catalog.get(code)?.size ?? 1;
      return teamSize % size === 0;
    });
    if (fitting.length > 0) {
      const code = fitting[Math.floor(rng() * fitting.length)]!;
      const size = catalog.get(code)?.size ?? 1;
      const count = Math.max(1, Math.floor(teamSize / size));
      return Array.from({ length: count }, () => ({
        heroClassCode: code,
        row: preferredRowForClass(code),
      }));
    }
    effectiveMode = 'dupes';
  }

  const chosen: TeamSlotSpec[] = [];
  const used = new Set<string>();
  let remaining = teamSize;
  let guard = 0;

  while (remaining > 0 && guard < 100) {
    guard += 1;
    const candidates = pool.filter((code) => {
      const size = catalog.get(code)?.size ?? 1;
      if (size > remaining) {
        return false;
      }
      if (effectiveMode === 'unique' && used.has(code)) {
        return false;
      }
      return true;
    });
    if (candidates.length === 0) {
      break;
    }
    const code = candidates[Math.floor(rng() * candidates.length)]!;
    const size = catalog.get(code)?.size ?? 1;
    chosen.push({ heroClassCode: code, row: preferredRowForClass(code) });
    used.add(code);
    remaining -= size;
  }

  return chosen;
}
