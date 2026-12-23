import { resistsForClass } from '../combat/defaultResists';
import { isDemonClass, isUndeadClass, isUnholyClass, resistsEnslave } from '../combat/races';
import { type DraftLimits, pickRandomValid, teamSize, validatePick } from '../draft/rules';
import { ROW_BACK, ROW_FRONT } from '../draft/settings';
import type { DraftHeroRef, DraftPick } from '../draft/types';
import type { BotPolicyName } from '../sim/types';
import { getHeroTacticalProfile, type HeroTacticalProfile } from './hero-profiles';

export type CounterDraftInput = {
  readonly picks: ReadonlyArray<DraftPick>;
  readonly botPlayerId: string;
  readonly enemyPlayerId: string;
  readonly heroes: ReadonlyArray<DraftHeroRef>;
  readonly difficulty: BotPolicyName;
  readonly limits: DraftLimits;
  readonly fairEnabled?: boolean;
};

export type CounterDraftChoice = {
  readonly hero: DraftHeroRef;
  readonly row: 0 | 1;
};

type ScoredDraftCandidate = {
  readonly hero: DraftHeroRef;
  readonly row: 0 | 1;
  readonly score: number;
};

const WEIGHT_EXPLICIT_STRONG = 18;
const WEIGHT_EXPLICIT_WEAK = -15;
const WEIGHT_ENEMY_COUNTERS_US = -12;

/**
 * Синергичные пары героев в одном отряде бота (симметрично поощряются на драфте).
 */
const SYNERGY_PAIRS: ReadonlyArray<readonly [string, string, number]> = [
  // Травница (бафф физического урона) + мощные физ-керри
  ['Herbalist', 'Assassin', 10],
  ['Herbalist', 'Marauder', 10],
  ['Herbalist', 'Titan', 11],
  ['Herbalist', 'DemonLord', 10],
  ['Herbalist', 'Knight', 9],
  ['Herbalist', 'Antipaladin', 9],
  ['Herbalist', 'OrcKing', 9],
  ['Herbalist', 'Detective', 8],
  // Оракул (доп. ход + макс ХП + мана) + ключевые гиперкерри/маги
  ['Oracle', 'DemonLord', 10],
  ['Oracle', 'Pyro', 9],
  ['Oracle', 'Archlich', 9],
  ['Oracle', 'Demiurge', 9],
  ['Oracle', 'Dracolich', 9],
  ['Oracle', 'Antipaladin', 8],
  // Белый маг (клоны сильных союзников)
  ['Demiurge', 'DemonLord', 10],
  ['Demiurge', 'Dracolich', 10],
  ['Demiurge', 'Pyro', 8],
  ['Demiurge', 'Assassin', 8],
  ['Demiurge', 'Titan', 8],
  // Золотой голем (Резонанс силы +power отряду) + маги
  ['GoldGolem', 'Pyro', 9],
  ['GoldGolem', 'Archlich', 9],
  ['GoldGolem', 'Incub', 9],
  ['GoldGolem', 'Demiurge', 8],
  ['GoldGolem', 'Witch', 8],
  // Патриарх (Святилище + воскрешение) + керри/гиганты
  ['Patriarch', 'DemonLord', 9],
  ['Patriarch', 'Witch', 8],
  ['Patriarch', 'Pyro', 8],
  ['Patriarch', 'Archlich', 8],
  ['Patriarch', 'Assassin', 8],
  ['Patriarch', 'Marauder', 7],
  ['Patriarch', 'Incub', 7],
  // Аббатиса / Паладин / Демон / Ангел — сильные мета-связки
  ['Abbess', 'Pyro', 8],
  ['Abbess', 'Witch', 7],
  ['Abbess', 'Paladin', 7],
  ['Abbess', 'Knight', 7],
  ['Angel', 'Paladin', 7],
  ['Angel', 'Antipaladin', 7],
  ['Angel', 'Marauder', 7],
  ['Paladin', 'Pyro', 8],
  ['Paladin', 'Witch', 7],
  ['DemonLord', 'Witch', 9],
  ['DemonLord', 'Pyro', 8],
  ['Mermaid', 'Paladin', 7],
  ['Mermaid', 'Antipaladin', 7],
  ['Mermaid', 'Assassin', 7],
  // Нежить / воскрешение / призывы
  ['Archlich', 'Dracolich', 9],
  ['Archlich', 'GhostWarrior', 8],
  ['Archlich', 'EvilTree', 7],
  ['Incub', 'OrcKing', 8],
  ['Incub', 'DemonLord', 7],
  ['Incub', 'Pyro', 7],
  ['Knight', 'Marauder', 7],
  ['Antipaladin', 'Assassin', 7],
];

/**
 * Мета-архетипы для слепого первого пика (когда соперник загрузил скрытый пресет
 * или бот ходит первым). Обеспечивают разнообразие и силу отрядов без подглядывания.
 */
const BLIND_ARCHETYPE_POOLS: ReadonlyArray<{
  readonly weight: number;
  readonly anchors: ReadonlyArray<string>;
}> = [
  // 1. Святая сталь + AoE (сильнейший универсальный баланс)
  {
    weight: 20,
    anchors: ['Paladin', 'Abbess', 'Pyro', 'Knight'],
  },
  // 2. Демон-гиперкерри + проклятия/огонь
  {
    weight: 16,
    anchors: ['DemonLord', 'Patriarch', 'Pyro', 'Witch'],
  },
  // 3. Нежить и истощение (иммунитет к морали и порабощению)
  {
    weight: 16,
    anchors: ['Archlich', 'Dracolich', 'EvilTree', 'Patriarch'],
  },
  // 4. Огонь и контроль
  {
    weight: 14,
    anchors: ['Pyro', 'Incub', 'Paladin', 'Abbess'],
  },
  // 5. Анти-мета проклятия и бурст (Ведьма + Ассасин/Антипаладин)
  {
    weight: 14,
    anchors: ['Witch', 'Assassin', 'Antipaladin', 'Patriarch'],
  },
  // 6. Сирена-темп (порабощение + мощное ядро)
  {
    weight: 12,
    anchors: ['Mermaid', 'Paladin', 'Pyro', 'Antipaladin'],
  },
  // 7. Дальний бой / брузеры (редко Титан)
  {
    weight: 8,
    anchors: ['Marauder', 'Knight', 'Witch', 'Abbess', 'Titan'],
  },
];

export type EnemyArchetypeId =
  | 'phys_hypercarry'
  | 'magic_burst'
  | 'undead_attrition'
  | 'clone_carry'
  | 'summon_swarm'
  | 'sustain_turtle';

export type PredictedEnemyArchetype = {
  readonly id: EnemyArchetypeId;
  /** Уверенность 0..1 на основе уже открытых пиков соперника. */
  readonly confidence: number;
};

type EnemyArchetypeSpec = {
  readonly id: EnemyArchetypeId;
  /** Сигнальные герои соперника и вес их вклада в распознавание билда. */
  readonly signals: Readonly<Record<string, number>>;
  /** Вероятные будущие герои, которых соперник доберёт в этот билд (для расчёта превентивной контры). */
  readonly expectedFollowups: ReadonlyArray<string>;
  /** Прямые герои-контры к данному архетипу (бонус на упреждение). */
  readonly proactiveCounters: ReadonlyArray<string>;
  /** Герои, которые плохо зайдут, если соперник достроит этот архетип (штраф). */
  readonly proactiveAvoid: ReadonlyArray<string>;
};

/**
 * Карта мета-архетипов соперника: по 1–2 ранним пикам бот предсказывает,
 * какой билд строит игрок, и готовит контрпик на упреждение.
 */
const ENEMY_ARCHETYPES: ReadonlyArray<EnemyArchetypeSpec> = [
  {
    id: 'phys_hypercarry',
    signals: {
      Herbalist: 0.78,
      Assassin: 0.55,
      Marauder: 0.55,
      Antipaladin: 0.45,
      Detective: 0.4,
      Titan: 0.5,
      Knight: 0.4,
    },
    expectedFollowups: ['Titan', 'Assassin', 'Marauder', 'DemonLord', 'Antipaladin', 'Patriarch'],
    proactiveCounters: ['DemonLord', 'Witch', 'Paladin', 'Pyro', 'Knight', 'EvilTree'],
    proactiveAvoid: ['Oracle', 'BeerElemental', 'Demiurge'],
  },
  {
    id: 'magic_burst',
    signals: {
      GoldGolem: 0.68,
      Pyro: 0.62,
      Incub: 0.58,
      Demiurge: 0.5,
      Witch: 0.48,
      Oracle: 0.35,
    },
    expectedFollowups: ['Pyro', 'Incub', 'Demiurge', 'Witch', 'Archlich', 'Oracle'],
    proactiveCounters: ['DemonLord', 'GoldGolem', 'Paladin', 'Abbess', 'Patriarch', 'Pyro'],
    proactiveAvoid: ['EvilTree', 'OrcKing', 'GhostWarrior'],
  },
  {
    id: 'undead_attrition',
    signals: {
      Archlich: 0.78,
      Dracolich: 0.72,
      GhostWarrior: 0.58,
      Specter: 0.48,
      EvilTree: 0.42,
    },
    expectedFollowups: ['Archlich', 'Dracolich', 'GhostWarrior', 'Demiurge', 'Witch'],
    proactiveCounters: ['Paladin', 'Pyro', 'Abbess', 'Patriarch', 'EvilTree', 'DemonLord'],
    proactiveAvoid: ['Mermaid', 'Antipaladin', 'Oracle'],
  },
  {
    id: 'clone_carry',
    signals: {
      Demiurge: 0.72,
      Oracle: 0.58,
      DemonLord: 0.42,
      Dracolich: 0.42,
      Titan: 0.38,
    },
    expectedFollowups: ['DemonLord', 'Dracolich', 'Demiurge', 'Oracle', 'Pyro'],
    proactiveCounters: ['Witch', 'Paladin', 'Pyro', 'DemonLord', 'Archlich', 'Abbess'],
    proactiveAvoid: ['BeerElemental', 'Specter', 'Oracle'],
  },
  {
    id: 'summon_swarm',
    signals: {
      OrcKing: 0.72,
      Archlich: 0.55,
      Incub: 0.48,
      Demiurge: 0.42,
    },
    expectedFollowups: ['OrcKing', 'Incub', 'Archlich', 'Demiurge', 'DemonLord'],
    proactiveCounters: ['Pyro', 'DemonLord', 'Dracolich', 'Incub', 'Knight', 'Paladin'],
    proactiveAvoid: ['Specter', 'GhostWarrior', 'Oracle'],
  },
  {
    id: 'sustain_turtle',
    signals: {
      Patriarch: 0.66,
      Abbess: 0.6,
      Angel: 0.6,
      Oracle: 0.52,
      Mermaid: 0.55,
    },
    expectedFollowups: ['Patriarch', 'Herbalist', 'Titan', 'Paladin', 'DemonLord', 'Mermaid'],
    proactiveCounters: ['Witch', 'EvilTree', 'Archlich', 'Pyro', 'DemonLord', 'Assassin'],
    proactiveAvoid: ['BeerElemental', 'Oracle'],
  },
];

/**
 * Распознаёт вероятные архетипы билда соперника по его уже открытым пикам.
 * Возвращает архетипы с уверенностью >= 0.35, отсортированные по убыванию.
 */
export function predictEnemyArchetypes(
  visibleEnemyCodes: ReadonlyArray<string>
): PredictedEnemyArchetype[] {
  if (visibleEnemyCodes.length === 0) {
    return [];
  }
  const results: PredictedEnemyArchetype[] = [];
  for (const spec of ENEMY_ARCHETYPES) {
    let raw = 0;
    for (const code of visibleEnemyCodes) {
      raw += spec.signals[code] ?? 0;
    }
    const confidence = Math.min(1, raw);
    if (confidence >= 0.35) {
      results.push({ id: spec.id, confidence });
    }
  }
  results.sort((a, b) => b.confidence - a.confidence);
  return results.slice(0, 2);
}

/**
 * Оценивает превентивную контру к ожидаемому будущему билду соперника.
 * Работает только пока у соперника остались незанятые слоты (в завершённом драфте и при скрытом пресете = 0).
 */
function scorePredictiveCounters(input: {
  readonly candidate: HeroTacticalProfile;
  readonly visibleEnemyCodes: ReadonlyArray<string>;
  readonly predicted: ReadonlyArray<PredictedEnemyArchetype>;
  readonly enemyRemainingRatio: number;
}): number {
  const { candidate, visibleEnemyCodes, predicted, enemyRemainingRatio } = input;
  if (predicted.length === 0 || enemyRemainingRatio <= 0) {
    return 0;
  }

  const alreadyVisible = new Set(visibleEnemyCodes);
  let total = 0;

  for (const pred of predicted) {
    const spec = ENEMY_ARCHETYPES.find((item) => item.id === pred.id);
    if (!spec) {
      continue;
    }
    let archScore = 0;

    // 1. Прямая превентивная контра / избегание под архетип.
    if (spec.proactiveCounters.includes(candidate.code)) {
      archScore += 9;
    }
    if (spec.proactiveAvoid.includes(candidate.code)) {
      archScore -= 8;
    }

    // 2. Усреднённый прогноз матчапа против ещё НЕ пикнутых вероятных напарников врага.
    const unseenFollowups = spec.expectedFollowups.filter((code) => !alreadyVisible.has(code));
    if (unseenFollowups.length > 0) {
      let followupSum = 0;
      for (const expectedEnemy of unseenFollowups) {
        followupSum += scoreMatchupPair(candidate, expectedEnemy);
      }
      archScore += (followupSum / unseenFollowups.length) * 0.45;
    }

    total += archScore * pred.confidence;
  }

  // Масштабируем по доле ещё не выбранных слотов врага и держим в безопасном капе,
  // чтобы прогноз дополнял, а не перебивал уже открытые угрозы.
  const scaled = total * enemyRemainingRatio;
  return Math.max(-12, Math.min(14, scaled));
}

const PRIMARY_HEALERS = new Set(['Abbess', 'Patriarch', 'Angel']);
const UTILITY_TANKS = new Set([
  'GoldGolem',
  'Inquisitor',
  'EvilTree',
  'GhostWarrior',
  'Herbalist',
  'BeerElemental',
  'Oracle',
]);
const GIANT_CODES = new Set(['DemonLord', 'Dracolich', 'Titan']);

function isPrimaryHealer(code: string): boolean {
  return PRIMARY_HEALERS.has(code);
}

function isRealDamageDealer(profile: HeroTacticalProfile): boolean {
  if (UTILITY_TANKS.has(profile.code)) {
    return false;
  }
  if (
    profile.primaryRole === 'mage' ||
    profile.primaryRole === 'rangedDps' ||
    profile.primaryRole === 'assassin' ||
    profile.primaryRole === 'meleeDps'
  ) {
    return true;
  }
  return (
    profile.code === 'DemonLord' ||
    profile.code === 'Dracolich' ||
    profile.code === 'Titan' ||
    profile.code === 'Paladin' ||
    profile.code === 'Witch'
  );
}

function synergyBonus(candidateCode: string, botPicks: ReadonlyArray<DraftPick>): number {
  let total = 0;
  const allyCodes = new Set(botPicks.map((p) => p.heroClassCode));
  for (const [a, b, bonus] of SYNERGY_PAIRS) {
    if (candidateCode === a && allyCodes.has(b)) {
      total += bonus;
    } else if (candidateCode === b && allyCodes.has(a)) {
      total += bonus;
    }
  }
  return Math.min(18, total);
}

/**
 * Оценивает, насколько хорошо `candidate` контрит одного видимого врага `enemyCode`.
 */
function scoreMatchupPair(candidate: HeroTacticalProfile, enemyCode: string): number {
  const enemy = getHeroTacticalProfile(enemyCode);
  let score = 0;

  // 1. Явные сильные/слабые матчапы.
  if (candidate.strongAgainst.includes(enemyCode)) {
    score += WEIGHT_EXPLICIT_STRONG;
  }
  if (candidate.weakAgainst.includes(enemyCode)) {
    score += WEIGHT_EXPLICIT_WEAK;
  }
  if (enemy.strongAgainst.includes(candidate.code)) {
    score += WEIGHT_ENEMY_COUNTERS_US;
  }

  // 2. Анализ стихийных/статусных резистов врага против наших источников урона (с капом).
  const enemyResists = resistsForClass(enemyCode);
  let offenseResistScore = 0;
  for (const src of candidate.offenseSources) {
    const entry = enemyResists[src];
    if (!entry) {
      continue;
    }
    if (entry.immune) {
      offenseResistScore -= 14;
      continue;
    }
    if (entry.value < 0) {
      offenseResistScore += Math.abs(entry.value) * 0.45;
    } else if (entry.value >= 50) {
      offenseResistScore -= entry.value * 0.22;
    } else if (entry.value >= 25) {
      offenseResistScore -= entry.value * 0.12;
    }
    if (entry.wardCharges && entry.wardCharges > 0) {
      offenseResistScore -= 4;
    }
  }
  score += Math.max(-18, Math.min(14, offenseResistScore));

  // 3. Обратная проверка: наши стартовые резисты против источников урона врага (с капом,
  // чтобы герои с 4–5 мелкими резистами вроде Титана не выигрывали каждый матчап пассивно).
  const ownResists = resistsForClass(candidate.code);
  let defenseResistScore = 0;
  for (const src of enemy.offenseSources) {
    const entry = ownResists[src];
    if (!entry) {
      continue;
    }
    if (entry.immune) {
      defenseResistScore += 10;
      continue;
    }
    if (entry.value >= 25) {
      defenseResistScore += entry.value * 0.14;
    } else if (entry.value < 0) {
      defenseResistScore -= Math.abs(entry.value) * 0.3;
    }
    if (entry.wardCharges && entry.wardCharges > 0) {
      defenseResistScore += 2.5;
    }
  }
  score += Math.max(-14, Math.min(10, defenseResistScore));

  // 4. Расовые и механик-контры.
  if (candidate.traits.includes('antiUnholy') && isUnholyClass(enemyCode)) {
    score += isUndeadClass(enemyCode) ? 14 : isDemonClass(enemyCode) ? 10 : 8;
  }
  // Песнь сирены не работает по нежити/механизмам И по гигантам (size=2) до 10 уровня.
  const candidateResistsEnslave = resistsEnslave(candidate.code) || GIANT_CODES.has(candidate.code);
  const enemyResistsEnslave = resistsEnslave(enemyCode) || GIANT_CODES.has(enemyCode);
  if (candidate.traits.includes('enslave') && enemyResistsEnslave) {
    score -= 16;
  }
  if (enemy.traits.includes('enslave')) {
    if (candidateResistsEnslave) {
      score += 16;
    } else if (candidate.code === 'Angel' || candidate.code === 'Inquisitor') {
      score -= 8;
    }
  }
  // Иммунитет к просадке морали (нежить / Золотой голем) силён против Инкуба.
  if (enemyCode === 'Incub' && (isUndeadClass(candidate.code) || candidate.code === 'GoldGolem')) {
    score += 10;
  }
  // Анти-гигант: Ведьмочка (Превращение в беса + Деградация) и Злое дерево (анти-реген Драколича/Титана).
  if (GIANT_CODES.has(enemyCode)) {
    if (candidate.code === 'Witch' && enemyCode !== 'Dracolich') {
      score += 12;
    }
    if (candidate.code === 'EvilTree' && (enemyCode === 'Dracolich' || enemyCode === 'Titan')) {
      score += 10;
    }
  }
  if (enemy.traits.includes('magicReflect')) {
    if (candidate.damageKind === 'magic' || candidate.traits.includes('heavyMagic')) {
      score -= 16;
    } else if (candidate.damageKind === 'physical') {
      score += 10;
    }
  }
  if (enemy.traits.includes('highArmor')) {
    if (candidate.traits.includes('armorPierce') || candidate.damageKind === 'magic') {
      score += 8;
    }
  }
  if (enemy.traits.includes('highDodge') || enemy.traits.includes('stealth')) {
    if (
      candidate.traits.includes('highAccuracy') ||
      candidate.traits.includes('aoe') ||
      candidate.damageKind === 'magic'
    ) {
      score += 8;
    }
  }
  if (enemy.traits.includes('heavyHeal')) {
    if (candidate.traits.includes('antiHeal')) {
      score += 13;
    }
    if (candidate.traits.includes('backlineReach')) {
      score += 5;
    }
  }
  if (enemy.traits.includes('summons') && candidate.traits.includes('aoe')) {
    score += 10;
  }
  if (enemy.traits.includes('heavyMagic') && candidate.traits.includes('antiCaster')) {
    score += 11;
  }
  if (enemy.traits.includes('mindControl') && candidate.traits.includes('dispel')) {
    score += 7;
  }

  return score;
}

/**
 * Оценивает вклад героя в композицию и синергию собственного отряда бота.
 */
function scoreOwnComposition(input: {
  readonly candidate: HeroTacticalProfile;
  readonly heroSize: number;
  readonly botPicks: ReadonlyArray<DraftPick>;
  readonly initialTeamSize: number;
  readonly remainingSize: number;
  readonly fairEnabled: boolean;
}): number {
  const { candidate, heroSize, botPicks, initialTeamSize, remainingSize, fairEnabled } = input;
  const botProfiles = botPicks.map((pick) => getHeroTacticalProfile(pick.heroClassCode));

  const frontSlots = botPicks.reduce(
    (sum, pick) =>
      sum +
      (getHeroTacticalProfile(pick.heroClassCode).traits.includes('frontliner') ? pick.size : 0),
    0
  );
  const giantCount = botPicks.filter((pick) => pick.size >= 2).length;
  const primaryHealerCount = botProfiles.filter((p) => isPrimaryHealer(p.code)).length;
  const healerScore = botProfiles.reduce(
    (sum, p) => sum + (isPrimaryHealer(p.code) ? 1 : p.roles.includes('healer') ? 0.5 : 0),
    0
  );
  const supportOnlyCount = botProfiles.filter(
    (p) => p.primaryRole === 'healer' || p.primaryRole === 'support'
  ).length;
  const utilityTankCount = botProfiles.filter((p) => UTILITY_TANKS.has(p.code)).length;
  const dpsCount = botProfiles.filter((p) => isRealDamageDealer(p)).length;
  const rangedOrMageCount = botProfiles.filter(
    (p) =>
      p.preferredRow === ROW_BACK &&
      isRealDamageDealer(p) &&
      (p.primaryRole === 'mage' ||
        p.primaryRole === 'rangedDps' ||
        p.traits.includes('backlineReach'))
  ).length;
  const physicalCount = botProfiles.filter(
    (p) => p.damageKind === 'physical' || p.damageKind === 'hybrid'
  ).length;
  const magicCount = botProfiles.filter(
    (p) => p.damageKind === 'magic' || p.damageKind === 'hybrid'
  ).length;
  const sameClassCount = botPicks.filter((p) => p.heroClassCode === candidate.code).length;

  let score = 0;

  const isFront = candidate.traits.includes('frontliner');
  const isPrimaryHeal = isPrimaryHealer(candidate.code);
  const isAnyHealer = candidate.roles.includes('healer');
  const isSupportPrimary =
    candidate.primaryRole === 'healer' || candidate.primaryRole === 'support';
  const isUtilityTank = UTILITY_TANKS.has(candidate.code);
  const isDps = isRealDamageDealer(candidate);
  const isRangedOrMage =
    candidate.preferredRow === ROW_BACK &&
    isDps &&
    (candidate.primaryRole === 'mage' ||
      candidate.primaryRole === 'rangedDps' ||
      candidate.traits.includes('backlineReach'));
  const slotsLeftAfter = remainingSize - heroSize;

  // Жёстко пресекаем спам одинаковых классов (особенно танков/хилеров/саппортов вроде 2× GoldGolem).
  if (sameClassCount === 1) {
    score -= isUtilityTank || isSupportPrimary ? 46 : 26;
  } else if (sameClassCount >= 2) {
    score -= 56 * sameClassCount;
  }

  // Не стакаем 2 пассивных танка/утилити-саппорта (например GoldGolem + Inquisitor), чтобы не остаться без урона.
  if (isUtilityTank && utilityTankCount >= 1 && initialTeamSize <= 4) {
    score -= 18;
  }
  // Оракул — не самостоятельный хилер; в 4v4 без гиперкерри он проседает по темпу.
  if (candidate.code === 'Oracle' && initialTeamSize >= 3 && dpsCount === 0) {
    score -= 16;
  }
  // Демиург силён только когда в команде уже есть (или будет) сильная цель для клонирования.
  if (candidate.code === 'Demiurge' && dpsCount === 0 && slotsLeftAfter <= 1) {
    score -= 12;
  }

  // Гиганты (size = 2) отнимают целый ход за раунд (3 юнита вместо 4 в 4v4).
  // Никогда не стакаем 2 гигантов в 4v4/5v5, и не даём гиганту съесть последние 2 слота без хилера.
  if (heroSize >= 2) {
    if (giantCount >= 1 && initialTeamSize <= 5) {
      score -= 48;
    } else if (initialTeamSize >= 3 && primaryHealerCount === 0 && slotsLeftAfter === 0) {
      score -= 26;
    } else if (initialTeamSize === 3) {
      score -= 12;
    } else if (initialTeamSize >= 4) {
      score -= 10;
    }
  }

  // Критично иметь хотя бы одного фронтовика в отряде от 2 слотов.
  // Экстренный бонус +28 даём на последнем оставшемся слоте (remainingSize === 1),
  // чтобы гигант (size=2) не получал лишние +14 при remainingSize === 2 относительно Паладина/Рыцаря.
  if (initialTeamSize >= 2 && frontSlots === 0) {
    if (isFront) {
      score += remainingSize <= 1 ? 28 : 14;
    } else if (slotsLeftAfter === 0) {
      score -= 24;
    }
  } else if (initialTeamSize >= 4 && frontSlots === 1 && isFront && heroSize === 1) {
    score += 5;
  } else if (frontSlots >= 2 && isFront && initialTeamSize <= 4) {
    score -= 10;
  }

  // Гарантируем реальное боевое давление (минимум 2 реальных DPS в 4v4!),
  // чтобы не выходили пассивные составы «танк + Инквизитор + хил».
  // Проверяем по `remainingSize` (до пика), чтобы гиганты (size=2) не триггерили бонус на ход раньше 1-слотовых.
  if (initialTeamSize >= 3) {
    if (dpsCount === 0 && remainingSize <= 2) {
      score += isDps ? 22 : -20;
    } else if (initialTeamSize >= 4 && dpsCount < 2 && remainingSize <= 2) {
      score += isDps ? 18 : -16;
    }
    if (rangedOrMageCount === 0 && botPicks.length >= 1 && isRangedOrMage && heroSize === 1) {
      score += 8;
    }
  }

  // В отряде от 3 слотов критичен НАСТОЯЩИЙ основной хилер (Аббатиса / Патриарх / Ангел),
  // а не один только Оракул или Русалка.
  if (initialTeamSize >= 3) {
    if (primaryHealerCount === 0) {
      if (isPrimaryHeal) {
        score += remainingSize <= 1 ? 32 : 16;
      } else if (isAnyHealer && healerScore === 0) {
        // Русалка/Оракул как вторичный саппорт допустимы рано, но не закрывают слот основного хила.
        score += remainingSize <= 1 ? 6 : 4;
      } else if (slotsLeftAfter === 0 && healerScore < 1) {
        score -= 24;
      }
    } else if (isPrimaryHeal) {
      score -= 20;
    } else if (isAnyHealer && initialTeamSize <= 4 && candidate.code !== 'Mermaid') {
      score -= 16;
    }
    if (isSupportPrimary && supportOnlyCount >= 1 && initialTeamSize <= 4) {
      score -= 14;
    }
  } else if (initialTeamSize === 1 && isSupportPrimary && candidate.damageKind === 'support') {
    score -= 28;
  }

  // Разнообразие типов урона (физика + магия): гибрид получает бонус ТОЛЬКО когда чего-то не хватает.
  if (botProfiles.length >= 1) {
    if (candidate.damageKind === 'magic' && magicCount === 0 && physicalCount > 0) {
      score += 8;
    } else if (candidate.damageKind === 'physical' && physicalCount === 0 && magicCount > 0) {
      score += 8;
    } else if (candidate.damageKind === 'hybrid' && (magicCount === 0 || physicalCount === 0)) {
      score += 4;
    }
  }

  // При включённой Ярмарке ценим классы со скейлингом экономики/перков.
  if (fairEnabled && candidate.traits.includes('economyScaler')) {
    score += 7;
  }

  // Синергии отряда (Травница + физ-керри, Голем + маги, Оракул/Демиург + гиперкерри и т.п.).
  score += synergyBonus(candidate.code, botPicks);

  if (isPrimaryHeal && frontSlots >= 1) {
    score += 4;
  }
  if (isFront && primaryHealerCount >= 1 && frontSlots === 0) {
    score += 5;
  }

  return score;
}

/**
 * Выбирает случайный архетип для слепого первого пика бота (разнообразие против скрытых пресетов).
 */
function pickBlindArchetypeAnchors(): ReadonlySet<string> {
  const totalWeight = BLIND_ARCHETYPE_POOLS.reduce((sum, p) => sum + p.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const pool of BLIND_ARCHETYPE_POOLS) {
    roll -= pool.weight;
    if (roll <= 0) {
      return new Set(pool.anchors);
    }
  }
  return new Set(BLIND_ARCHETYPE_POOLS[0]!.anchors);
}

/**
 * Подбирает оптимальный валидный ряд для героя с учётом предпочтения и заполненности рядов.
 */
function resolveBestRow(input: {
  readonly hero: DraftHeroRef;
  readonly preferredRow: 0 | 1;
  readonly picks: ReadonlyArray<DraftPick>;
  readonly botPlayerId: string;
  readonly limits: DraftLimits;
}): 0 | 1 | null {
  const order: ReadonlyArray<0 | 1> =
    input.preferredRow === ROW_FRONT ? [ROW_FRONT, ROW_BACK] : [ROW_BACK, ROW_FRONT];
  for (const row of order) {
    const check = validatePick({
      picks: input.picks,
      playerId: input.botPlayerId,
      hero: input.hero,
      row,
      limits: input.limits,
    });
    if (check.ok) {
      return row;
    }
  }
  return null;
}

function pickWeightedTop(
  sorted: ReadonlyArray<ScoredDraftCandidate>,
  topK: number,
  temperature: number
): ScoredDraftCandidate {
  const slice = sorted.slice(0, Math.min(topK, sorted.length));
  if (slice.length <= 1) {
    return slice[0]!;
  }
  const maxScore = slice[0]!.score;
  const weights = slice.map((item) => Math.exp((item.score - maxScore) / temperature));
  const total = weights.reduce((acc, w) => acc + w, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < slice.length; i += 1) {
    roll -= weights[i]!;
    if (roll <= 0) {
      return slice[i]!;
    }
  }
  return slice[0]!;
}

/**
 * Выбирает героя и ряд для бота на этапе драфта.
 *
 * - `random` (Новичок): случайный валидный герой с мягким предпочтением родного ряда.
 * - `tactical` (Тактик): контрпик видимых врагов + баланс композиции (выбор из топ-5).
 * - `master` (Мастер): контрпик + баланс композиции + синергии отряда (выбор из топ-3,
 *   а при слепом драфте — выбор сильного разнообразного мета-архетипа).
 *
 * Честность: если соперник загрузил скрытый пресет (`source === 'preset'`), бот не подглядывает
 * в его состав и собирает сильный сбалансированный мета-отряд.
 */
export function chooseCounterDraftPick(input: CounterDraftInput): CounterDraftChoice | null {
  const { picks, botPlayerId, enemyPlayerId, heroes, difficulty, limits } = input;
  const fairEnabled = input.fairEnabled ?? false;

  if (difficulty === 'random') {
    const picked = pickRandomValid({
      picks,
      playerId: botPlayerId,
      heroes,
      limits,
    });
    if (!picked) {
      return null;
    }
    const profile = getHeroTacticalProfile(picked.hero.code);
    const preferred = resolveBestRow({
      hero: picked.hero,
      preferredRow: Math.random() < 0.7 ? profile.preferredRow : (picked.row as 0 | 1),
      picks,
      botPlayerId,
      limits,
    });
    return { hero: picked.hero, row: preferred ?? (picked.row as 0 | 1) };
  }

  const botPicks = picks.filter((pick) => pick.playerId === botPlayerId);
  const rawEnemyPicks = picks.filter((pick) => pick.playerId === enemyPlayerId);
  // Честный режим: не подглядываем в скрытый пресет соперника.
  const enemyUsedHiddenPreset = rawEnemyPicks.some((pick) => pick.source === 'preset');
  const visibleEnemyCodes = enemyUsedHiddenPreset
    ? []
    : rawEnemyPicks.map((pick) => pick.heroClassCode).filter((code) => code.length > 0);

  const usedSize = teamSize(picks, botPlayerId);
  const remainingSize = Math.max(0, limits.initialTeamSize - usedSize);
  const banned = new Set(limits.bannedHeroCodes ?? []);

  const isBlindDraft = visibleEnemyCodes.length === 0;
  const blindAnchors = isBlindDraft && botPicks.length === 0 ? pickBlindArchetypeAnchors() : null;

  // Предиктивное распознавание будущего билда врага работает только при открытом незаконченном драфте.
  const enemyUsedSize = isBlindDraft ? 0 : teamSize(picks, enemyPlayerId);
  const enemyRemainingSize = isBlindDraft ? 0 : Math.max(0, limits.initialTeamSize - enemyUsedSize);
  const enemyRemainingRatio =
    limits.initialTeamSize > 0 ? enemyRemainingSize / limits.initialTeamSize : 0;
  const predictedArchetypes =
    !isBlindDraft && enemyRemainingSize > 0 ? predictEnemyArchetypes(visibleEnemyCodes) : [];
  const predictiveWeight = difficulty === 'master' ? 1.0 : 0.45;

  const counterWeight = difficulty === 'master' ? 1.25 : 0.95;
  const compWeight = difficulty === 'master' ? 1.15 : 0.95;
  const tierWeight = isBlindDraft ? 2.0 : difficulty === 'master' ? 1.2 : 1.0;

  const candidates: ScoredDraftCandidate[] = [];

  for (const hero of heroes) {
    if (!hero.isPlayable || banned.has(hero.code) || hero.size > remainingSize) {
      continue;
    }
    const profile = getHeroTacticalProfile(hero.code);
    const row = resolveBestRow({
      hero,
      preferredRow: profile.preferredRow,
      picks,
      botPlayerId,
      limits,
    });
    if (row === null) {
      continue;
    }

    let counterScore = 0;
    for (const enemyCode of visibleEnemyCodes) {
      counterScore += scoreMatchupPair(profile, enemyCode);
    }
    // Нормализуем по числу врагов, чтобы при 4+ врагах композиция не растворялась полностью.
    if (visibleEnemyCodes.length > 1) {
      counterScore = counterScore / Math.sqrt(visibleEnemyCodes.length);
    }

    const predictiveScore =
      scorePredictiveCounters({
        candidate: profile,
        visibleEnemyCodes,
        predicted: predictedArchetypes,
        enemyRemainingRatio,
      }) * predictiveWeight;

    const compScore = scoreOwnComposition({
      candidate: profile,
      heroSize: hero.size,
      botPicks,
      initialTeamSize: limits.initialTeamSize,
      remainingSize,
      fairEnabled,
    });

    const archetypeBonus = blindAnchors?.has(hero.code)
      ? hero.size >= 2 && hero.code !== 'Titan'
        ? 26
        : 18
      : 0;
    const rowPenalty = row === profile.preferredRow ? 0 : -6;
    const totalScore =
      (counterScore + predictiveScore) * counterWeight +
      compScore * compWeight +
      profile.baseTier * tierWeight +
      archetypeBonus +
      rowPenalty;

    candidates.push({ hero, row, score: totalScore });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => b.score - a.score);

  const chosen = isBlindDraft
    ? difficulty === 'master'
      ? botPicks.length === 0
        ? pickWeightedTop(candidates, 5, 5.0)
        : pickWeightedTop(candidates, 4, 4.2)
      : pickWeightedTop(candidates, 7, 10)
    : difficulty === 'master'
      ? pickWeightedTop(candidates, 2, 2.5)
      : pickWeightedTop(candidates, 5, 9);

  return { hero: chosen.hero, row: chosen.row };
}
