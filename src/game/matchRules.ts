import { HEALTH_BONUS, MAX_ROUNDS, MAX_ROW_SIZE, MAX_TEAM_SIZE } from './combat/settings';
import { INITIAL_TEAM_SIZE } from './draft/settings';

export type HeroDupesMode = 'allow' | 'uniqueTeam' | 'uniqueMatch';

const HERO_DUPES_MODES: ReadonlySet<string> = new Set(['allow', 'uniqueTeam', 'uniqueMatch']);

/** Полный снимок правил матча (legacy settings.py + резерв ярмарки). */
export type MatchRules = {
  readonly initialTeamSize: number;
  readonly maxTeamSize: number;
  readonly maxRowSize: number;
  readonly maxRounds: number;
  /** Множитель стартового HP (0.5 = 50%). */
  readonly healthBonus: number;
  /** Стартовый уровень юнитов в бою (1–30). */
  readonly startingLevel: number;
  readonly fairEnabled: boolean;
  readonly fairFrequency: number;
  readonly shopSize: number;
  readonly goldBonus: number;
  /** Дубли классов в draft (не касается саммонов/эволюций). */
  readonly heroDupes: HeroDupesMode;
  /** false = товарищеский матч без изменения ПТС. */
  readonly rated: boolean;
  /** Разрешено ли применение готовых пресетов отряда на драфте. */
  readonly presetsAllowed: boolean;
  /** Разрешено ли предложение ничьей по соглашению во время боя. */
  readonly allowDrawOffer: boolean;
  /** Разрешено ли наблюдение за боем другим игрокам и гостям. */
  readonly spectatorsAllowed: boolean;
  /** Коды классов героев, запрещённых для выбора на драфте. */
  readonly bannedHeroCodes: string[];
};

export const DEFAULT_MATCH_RULES: MatchRules = {
  initialTeamSize: INITIAL_TEAM_SIZE,
  maxTeamSize: MAX_TEAM_SIZE,
  maxRowSize: MAX_ROW_SIZE,
  maxRounds: MAX_ROUNDS,
  healthBonus: HEALTH_BONUS,
  startingLevel: 1,
  fairEnabled: false,
  fairFrequency: 5,
  shopSize: 8,
  goldBonus: 1,
  heroDupes: 'allow',
  rated: true,
  presetsAllowed: true,
  allowDrawOffer: true,
  spectatorsAllowed: true,
  bannedHeroCodes: [],
};

const MAX_BANNED_HERO_CODES = 20;

export const MATCH_RULES_LIMITS = {
  initialTeamSize: { min: 1, max: 6 },
  maxTeamSize: { min: 2, max: 8 },
  maxRowSize: { min: 1, max: 4 },
  maxRounds: { min: 5, max: 40 },
  healthBonus: { min: 0.25, max: 1, step: 0.05 },
  startingLevel: { min: 1, max: 30 },
  fairFrequency: { min: 3, max: 10 },
  shopSize: { min: 4, max: 12 },
  goldBonus: { min: 0.5, max: 2, step: 0.25 },
} as const;

export type ParseMatchRulesResult =
  | { ok: true; rules: MatchRules }
  | { ok: false; message: string };

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampFloat(value: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, value));
  const steps = Math.round((clamped - min) / step);
  return Math.round((min + steps * step) * 1000) / 1000;
}

function parseHeroDupes(value: unknown): HeroDupesMode {
  return typeof value === 'string' && HERO_DUPES_MODES.has(value)
    ? (value as HeroDupesMode)
    : DEFAULT_MATCH_RULES.heroDupes;
}

function parseBannedHeroCodes(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      continue;
    }
    unique.add(trimmed);
    if (unique.size >= MAX_BANNED_HERO_CODES) {
      break;
    }
  }
  return [...unique];
}

/**
 * Нормализует partial/legacy JSON в полный MatchRules.
 * Cross-field ошибки — fail; отдельные поля clamp в диапазон.
 */
export function parseMatchRules(input: unknown): ParseMatchRulesResult {
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};

  const initialTeamSize = clampInt(
    asNumber(raw.initialTeamSize, DEFAULT_MATCH_RULES.initialTeamSize),
    MATCH_RULES_LIMITS.initialTeamSize.min,
    MATCH_RULES_LIMITS.initialTeamSize.max
  );
  const maxTeamSize = clampInt(
    asNumber(raw.maxTeamSize, DEFAULT_MATCH_RULES.maxTeamSize),
    MATCH_RULES_LIMITS.maxTeamSize.min,
    MATCH_RULES_LIMITS.maxTeamSize.max
  );
  const maxRowSize = clampInt(
    asNumber(raw.maxRowSize, DEFAULT_MATCH_RULES.maxRowSize),
    MATCH_RULES_LIMITS.maxRowSize.min,
    MATCH_RULES_LIMITS.maxRowSize.max
  );
  const maxRounds = clampInt(
    asNumber(raw.maxRounds, DEFAULT_MATCH_RULES.maxRounds),
    MATCH_RULES_LIMITS.maxRounds.min,
    MATCH_RULES_LIMITS.maxRounds.max
  );
  const healthBonus = clampFloat(
    asNumber(raw.healthBonus, DEFAULT_MATCH_RULES.healthBonus),
    MATCH_RULES_LIMITS.healthBonus.min,
    MATCH_RULES_LIMITS.healthBonus.max,
    MATCH_RULES_LIMITS.healthBonus.step
  );
  const startingLevel = clampInt(
    asNumber(raw.startingLevel, DEFAULT_MATCH_RULES.startingLevel),
    MATCH_RULES_LIMITS.startingLevel.min,
    MATCH_RULES_LIMITS.startingLevel.max
  );
  const fairEnabled =
    typeof raw.fairEnabled === 'boolean' ? raw.fairEnabled : DEFAULT_MATCH_RULES.fairEnabled;
  const fairFrequency = clampInt(
    asNumber(raw.fairFrequency, DEFAULT_MATCH_RULES.fairFrequency),
    MATCH_RULES_LIMITS.fairFrequency.min,
    MATCH_RULES_LIMITS.fairFrequency.max
  );
  const shopSize = clampInt(
    asNumber(raw.shopSize, DEFAULT_MATCH_RULES.shopSize),
    MATCH_RULES_LIMITS.shopSize.min,
    MATCH_RULES_LIMITS.shopSize.max
  );
  const goldBonus = clampFloat(
    asNumber(raw.goldBonus, DEFAULT_MATCH_RULES.goldBonus),
    MATCH_RULES_LIMITS.goldBonus.min,
    MATCH_RULES_LIMITS.goldBonus.max,
    MATCH_RULES_LIMITS.goldBonus.step
  );
  const heroDupes = parseHeroDupes(raw.heroDupes);
  const rated = typeof raw.rated === 'boolean' ? raw.rated : DEFAULT_MATCH_RULES.rated;
  const presetsAllowed =
    typeof raw.presetsAllowed === 'boolean'
      ? raw.presetsAllowed
      : DEFAULT_MATCH_RULES.presetsAllowed;
  const allowDrawOffer =
    typeof raw.allowDrawOffer === 'boolean'
      ? raw.allowDrawOffer
      : DEFAULT_MATCH_RULES.allowDrawOffer;
  const spectatorsAllowed =
    typeof raw.spectatorsAllowed === 'boolean'
      ? raw.spectatorsAllowed
      : DEFAULT_MATCH_RULES.spectatorsAllowed;
  const bannedHeroCodes = parseBannedHeroCodes(raw.bannedHeroCodes);

  if (initialTeamSize > maxTeamSize) {
    return {
      ok: false,
      message: 'Стартовый размер отряда не может быть больше максимума команды',
    };
  }
  if (initialTeamSize > maxRowSize * 2) {
    return {
      ok: false,
      message: 'Стартовый размер отряда не помещается в два ряда',
    };
  }

  return {
    ok: true,
    rules: {
      initialTeamSize,
      maxTeamSize,
      maxRowSize,
      maxRounds,
      healthBonus,
      startingLevel,
      fairEnabled,
      fairFrequency,
      shopSize,
      goldBonus,
      heroDupes,
      rated,
      presetsAllowed,
      allowDrawOffer,
      spectatorsAllowed,
      bannedHeroCodes,
    },
  };
}

/** Всегда возвращает валидные rules (defaults при ошибке). */
export function resolveMatchRules(input: unknown): MatchRules {
  const parsed = parseMatchRules(input);
  return parsed.ok ? parsed.rules : DEFAULT_MATCH_RULES;
}
