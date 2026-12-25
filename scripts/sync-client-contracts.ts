/**
 * Синхронизирует общие игровые контракты из `sylvenarr-service` в `sylvenarr-client`:
 * - дефолты и лимиты `MatchRules` (`matchRulesLimits.data.ts`)
 * - каталог перков и привязку категорий предметов (`perkNames.ts`)
 * - стартовые перки классов (`classStartingPerks.ts`)
 * - базовые сопротивления и варды классов (`heroBaseResists.data.ts`)
 *
 * Клиент и сервер остаются автономными репозиториями для независимой Docker-сборки в Dokploy.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { PILOT_CLASS_CODES } from '../src/game/combat/abilities/registry';
import type { DamageSource } from '../src/game/combat/damageSources';
import { DEFAULT_RESISTS } from '../src/game/combat/defaultResists';
import { expectedClassPerks } from '../src/game/economy/class-setup';
import { DEFAULT_MATCH_RULES, MATCH_RULES_LIMITS } from '../src/game/matchRules';
import { PERK_CATALOG } from '../src/game/perks/catalog';

const SERVICE_ROOT = resolve(import.meta.dir, '..');
const CLIENT_SRC = resolve(SERVICE_ROOT, '../sylvenarr-client/src');

if (!existsSync(CLIENT_SRC)) {
  console.error(`Не найден каталог клиента: ${CLIENT_SRC}`);
  process.exit(1);
}

const HEADER =
  '// Автоматически синхронизировано скриптом `bun run sync-contracts` из sylvenarr-service.\n';

const DAMAGE_SOURCE_LABELS: Record<DamageSource, string> = {
  DEFAULT: 'Чистый урон',
  WEAPON: 'Оружие',
  ARROWS: 'Снаряды',
  MIND: 'Разум',
  DEATH: 'Смерть',
  FIRE: 'Огонь',
  AIR: 'Воздух',
  EARTH: 'Земля',
  WATER: 'Вода',
  HOLY: 'Сакральный',
  STUN: 'Оглушение',
  DESTROYARMOR: 'Разрушение брони',
  POLYMORPH: 'Превращение',
  IMITATION: 'Копирование',
  MOVEMENT: 'Перемещение',
  FINALSTRIKE: 'Смертельный удар',
  LOWERINGLEVEL: 'Понижение уровня',
};

function esc(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function generatePerkNamesTs(): string {
  const nameLines = PERK_CATALOG.map((perk) => `\t${perk.id}: '${esc(perk.name)}',`).join('\n');
  const categoryLines = PERK_CATALOG.filter(
    (perk): perk is typeof perk & { category: number } =>
      perk.kind === 'item' && typeof perk.category === 'number'
  )
    .sort((a, b) => a.category - b.category)
    .map((perk) => `\t${perk.category}: '${perk.id}',`)
    .join('\n');

  return `${HEADER}/** Русские имена перков по id (зеркало service PERK_CATALOG). */
export const PERK_NAME: Record<string, string> = {
${nameLines}
};

/** Код категории предмета (1–9) → ID перка категории (зеркало service PERK_CATALOG). */
export const ITEM_PERK_ID_BY_CATEGORY: Record<number, string> = {
${categoryLines}
};

export function perkName(id: string): string {
\treturn PERK_NAME[id] ?? 'Неизвестный перк';
}
`;
}

function generateClassStartingPerksTs(): string {
  const entries: string[] = [];
  for (const code of PILOT_CLASS_CODES) {
    const perks = expectedClassPerks(code);
    if (perks.length === 1 && perks[0] === 'MISC') {
      continue;
    }
    const formatted = perks.map((id) => `'${esc(id)}'`).join(', ');
    entries.push(`\t${code}: [${formatted}],`);
  }

  return `${HEADER}/** Стартовые перки класса при включённой ярмарке (зеркало service class-setup). */
const BASE = ['MISC'] as const;

const CLASS_STARTING_PERKS: Record<string, readonly string[]> = {
${entries.join('\n')}
};

/** Стартовые перки героя в матче с ярмаркой; иначе базовый MISC. */
export function classStartingPerks(heroClassCode: string): readonly string[] {
\treturn CLASS_STARTING_PERKS[heroClassCode] ?? [...BASE];
}
`;
}

function generateHeroBaseResistsDataTs(): string {
  const blocks: string[] = [];
  for (const [heroCode, resistMap] of Object.entries(DEFAULT_RESISTS)) {
    const entries = Object.entries(resistMap);
    if (entries.length === 0) {
      continue;
    }
    const items = entries.map(([source, spec]) => {
      const label = DAMAGE_SOURCE_LABELS[source as DamageSource] ?? source;
      const value = spec?.value ?? 0;
      const wardCharges = spec?.wardCharges && spec.wardCharges > 0 ? spec.wardCharges : 'null';
      const immune = Boolean(spec?.immune);
      return `\t\t{\n\t\t\tsource: '${source}',\n\t\t\tlabel: '${esc(label)}',\n\t\t\tvalue: ${value},\n\t\t\twardCharges: ${wardCharges},\n\t\t\timmune: ${immune},\n\t\t},`;
    });
    blocks.push(`\t${heroCode}: [\n${items.join('\n')}\n\t],`);
  }

  return `${HEADER}import type { BaseResistEntry } from './heroBaseResists';

export const BASE_RESISTS_DATA: Record<string, BaseResistEntry[]> = {
${blocks.join('\n')}
};
`;
}

function generateMatchRulesLimitsDataTs(): string {
  const r = DEFAULT_MATCH_RULES;
  const lim = MATCH_RULES_LIMITS;
  const healthMinPct = Math.round(lim.healthBonus.min * 100);
  const healthMaxPct = Math.round(lim.healthBonus.max * 100);
  const healthStepPct = Math.round(lim.healthBonus.step * 100);

  return `${HEADER}export type HeroDupesMode = 'allow' | 'uniqueTeam' | 'uniqueMatch';

export type MatchRules = {
\tinitialTeamSize: number;
\tmaxTeamSize: number;
\tmaxRowSize: number;
\tmaxRounds: number;
\t/** Множитель стартового HP (0.5 = 50%). */
\thealthBonus: number;
\t/** Стартовый уровень юнитов в бою (1–30). */
\tstartingLevel: number;
\tfairEnabled: boolean;
\tfairFrequency: number;
\tshopSize: number;
\tgoldBonus: number;
\t/** Дубли классов в draft (не касается саммонов/эволюций). */
\theroDupes: HeroDupesMode;
\t/** false = товарищеский матч без изменения ПТС. */
\trated: boolean;
\t/** Разрешены ли сохранённые пресеты отряда на драфте. */
\tpresetsAllowed: boolean;
\t/** Разрешено ли предложение ничьей по соглашению в бою. */
\tallowDrawOffer: boolean;
\t/** Разрешено ли наблюдение за боем в реальном времени. */
\tspectatorsAllowed: boolean;
\t/** Коды запрещённых классов героев. */
\tbannedHeroCodes: string[];
};

export const DEFAULT_MATCH_RULES: MatchRules = {
\tinitialTeamSize: ${r.initialTeamSize},
\tmaxTeamSize: ${r.maxTeamSize},
\tmaxRowSize: ${r.maxRowSize},
\tmaxRounds: ${r.maxRounds},
\thealthBonus: ${r.healthBonus},
\tstartingLevel: ${r.startingLevel},
\tfairEnabled: ${r.fairEnabled},
\tfairFrequency: ${r.fairFrequency},
\tshopSize: ${r.shopSize},
\tgoldBonus: ${r.goldBonus},
\theroDupes: '${r.heroDupes}',
\trated: ${r.rated},
\tpresetsAllowed: ${r.presetsAllowed},
\tallowDrawOffer: ${r.allowDrawOffer},
\tspectatorsAllowed: ${r.spectatorsAllowed},
\tbannedHeroCodes: [],
};

export const MATCH_RULES_LIMITS = {
\tinitialTeamSize: { min: ${lim.initialTeamSize.min}, max: ${lim.initialTeamSize.max} },
\tmaxTeamSize: { min: ${lim.maxTeamSize.min}, max: ${lim.maxTeamSize.max} },
\tmaxRowSize: { min: ${lim.maxRowSize.min}, max: ${lim.maxRowSize.max} },
\tmaxRounds: { min: ${lim.maxRounds.min}, max: ${lim.maxRounds.max}, step: 5 },
\thealthPercent: { min: ${healthMinPct}, max: ${healthMaxPct}, step: ${healthStepPct} },
\tstartingLevel: { min: ${lim.startingLevel.min}, max: ${lim.startingLevel.max}, step: 1 },
\tfairFrequency: { min: ${lim.fairFrequency.min}, max: ${lim.fairFrequency.max} },
\tshopSize: { min: ${lim.shopSize.min}, max: ${lim.shopSize.max} },
\tgoldBonus: { min: ${lim.goldBonus.min}, max: ${lim.goldBonus.max}, step: ${lim.goldBonus.step} },
} as const;
`;
}

const targets: ReadonlyArray<{ path: string; content: string }> = [
  {
    path: join(CLIENT_SRC, 'entities/item/model/perkNames.ts'),
    content: generatePerkNamesTs(),
  },
  {
    path: join(CLIENT_SRC, 'entities/item/model/classStartingPerks.ts'),
    content: generateClassStartingPerksTs(),
  },
  {
    path: join(CLIENT_SRC, 'entities/hero/model/heroBaseResists.data.ts'),
    content: generateHeroBaseResistsDataTs(),
  },
  {
    path: join(CLIENT_SRC, 'entities/match/model/matchRulesLimits.data.ts'),
    content: generateMatchRulesLimitsDataTs(),
  },
];

for (const target of targets) {
  writeFileSync(target.path, target.content, 'utf8');
  console.log(`✓ synced ${target.path}`);
}
