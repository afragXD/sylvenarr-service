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

  // 2. Анализ стихийных/статусных резистов врага против наших источников урона.
  const enemyResists = resistsForClass(enemyCode);
  for (const src of candidate.offenseSources) {
    const entry = enemyResists[src];
    if (!entry) {
      continue;
    }
    if (entry.immune) {
      score -= 14;
      continue;
    }
    if (entry.value < 0) {
      // Уязвимость врага (например, FIRE -20 или HOLY -35 у нежити).
      score += Math.abs(entry.value) * 0.45;
    } else if (entry.value >= 50) {
      score -= entry.value * 0.22;
    } else if (entry.value >= 25) {
      score -= entry.value * 0.12;
    }
    if (entry.wardCharges && entry.wardCharges > 0) {
      score -= 4;
    }
  }

  // 3. Обратная проверка: наши стартовые резисты и раса против источников урона врага.
  const ownResists = resistsForClass(candidate.code);
  for (const src of enemy.offenseSources) {
    const entry = ownResists[src];
    if (!entry) {
      continue;
    }
    if (entry.immune) {
      score += 11;
      continue;
    }
    if (entry.value >= 25) {
      score += entry.value * 0.16;
    } else if (entry.value < 0) {
      score -= Math.abs(entry.value) * 0.3;
    }
    if (entry.wardCharges && entry.wardCharges > 0) {
      score += 3;
    }
  }

  // 4. Расовые и механик-контры.
  if (candidate.traits.includes('antiUnholy') && isUnholyClass(enemyCode)) {
    score += isUndeadClass(enemyCode) ? 14 : isDemonClass(enemyCode) ? 10 : 8;
  }
  if (candidate.traits.includes('enslave') && resistsEnslave(enemyCode)) {
    score -= 14;
  }
  if (enemy.traits.includes('enslave') && resistsEnslave(candidate.code)) {
    score += 10;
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
      score += 9;
    }
  }
  if (enemy.traits.includes('heavyHeal')) {
    if (candidate.traits.includes('antiHeal')) {
      score += 13;
    }
    if (candidate.traits.includes('backlineReach')) {
      score += 6;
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

  const frontCount = botProfiles.filter((p) => p.traits.includes('frontliner')).length;
  const healerCount = botProfiles.filter((p) => p.roles.includes('healer')).length;
  const supportOnlyCount = botProfiles.filter(
    (p) => p.primaryRole === 'healer' || p.primaryRole === 'support'
  ).length;
  const physicalCount = botProfiles.filter(
    (p) => p.damageKind === 'physical' || p.damageKind === 'hybrid'
  ).length;
  const magicCount = botProfiles.filter(
    (p) => p.damageKind === 'magic' || p.damageKind === 'hybrid'
  ).length;
  const sameClassCount = botPicks.filter((p) => p.heroClassCode === candidate.code).length;

  let score = 0;

  // Избегаем дублирования одинаковых классов, если правила допускают дубли (разнообразнее и устойчивее к контрпикам).
  if (sameClassCount > 0) {
    score -= 14 * sameClassCount;
  }

  const isFront = candidate.traits.includes('frontliner');
  const isHealer = candidate.roles.includes('healer');
  const isSupportPrimary =
    candidate.primaryRole === 'healer' || candidate.primaryRole === 'support';
  const slotsLeftAfter = remainingSize - heroSize;

  // Критично иметь хотя бы одного фронтовика в отряде от 2 слотов.
  if (initialTeamSize >= 2 && frontCount === 0) {
    if (isFront) {
      score += slotsLeftAfter === 0 ? 28 : 16;
    } else if (slotsLeftAfter === 0) {
      score -= 22;
    }
  } else if (initialTeamSize >= 4 && frontCount < 2 && isFront) {
    score += 7;
  } else if (frontCount >= 2 && isFront && initialTeamSize <= 4) {
    score -= 5;
  }

  // Первый хилер/саппорт в отряде >= 3 очень полезен, второй — обычно лишний.
  if (initialTeamSize >= 3) {
    if (isHealer && healerCount === 0) {
      score += 11;
    } else if (isHealer && healerCount >= 1) {
      score -= 14;
    }
    if (isSupportPrimary && supportOnlyCount >= 1 && initialTeamSize <= 4) {
      score -= 10;
    }
  } else if (initialTeamSize === 1 && isSupportPrimary && candidate.damageKind === 'support') {
    // В 1v1 чистый саппорт без урона слаб.
    score -= 25;
  }

  // Разнообразие типов урона (физика + магия), чтобы враг не закрылся одним резистом/бронёй.
  if (botProfiles.length >= 1) {
    if (candidate.damageKind === 'magic' && magicCount === 0 && physicalCount > 0) {
      score += 8;
    }
    if (candidate.damageKind === 'physical' && physicalCount === 0 && magicCount > 0) {
      score += 8;
    }
    if (candidate.damageKind === 'hybrid') {
      score += 4;
    }
  }

  // При включённой Ярмарке ценим классы со скейлингом экономики/перков.
  if (fairEnabled && candidate.traits.includes('economyScaler')) {
    score += 7;
  }

  // Синергии: танки + хилеры, а также не оставлять "мёртвый" остаток под гиганта.
  if (isHealer && frontCount >= 1) {
    score += 6;
  }
  if (isFront && healerCount >= 1) {
    score += 5;
  }
  if (heroSize === 2 && initialTeamSize === 3 && botPicks.length === 0) {
    // В 3-слотовом отряде гигант (2) + саппорт/керри (1) — рабочая, но чуть рискованная связка.
    score += 2;
  }

  return score;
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
 * - `tactical` (Тактик): контрпик видимых врагов + баланс композиции (выбор из топ-4).
 * - `master` (Мастер): максимальный контрпик + баланс композиции + синергии (выбор из топ-2).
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

  const counterWeight = difficulty === 'master' ? 1.25 : 0.95;
  const compWeight = difficulty === 'master' ? 1.15 : 0.9;
  const tierWeight = visibleEnemyCodes.length === 0 ? 3.0 : difficulty === 'master' ? 1.4 : 1.1;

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

    const compScore = scoreOwnComposition({
      candidate: profile,
      heroSize: hero.size,
      botPicks,
      initialTeamSize: limits.initialTeamSize,
      remainingSize,
      fairEnabled,
    });

    // Небольшой штраф, если пришлось ставить героя не в его родной ряд.
    const rowPenalty = row === profile.preferredRow ? 0 : -6;
    const totalScore =
      counterScore * counterWeight +
      compScore * compWeight +
      profile.baseTier * tierWeight +
      rowPenalty;

    candidates.push({ hero, row, score: totalScore });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => b.score - a.score);

  const chosen =
    difficulty === 'master'
      ? pickWeightedTop(candidates, 2, 3.5)
      : pickWeightedTop(candidates, 4, 9);

  return { hero: chosen.hero, row: chosen.row };
}
