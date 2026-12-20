import type { BotPolicyName } from '../../game/sim/types';
import { prisma } from '../../shared/db';

export type BotDifficulty = BotPolicyName;

export type BotProfile = {
  readonly difficulty: BotDifficulty;
  readonly botKey: string;
  readonly displayName: string;
  readonly label: string;
};

export const BOT_PROFILES: Readonly<Record<BotDifficulty, BotProfile>> = {
  random: {
    difficulty: 'random',
    botKey: 'bot_random',
    displayName: 'Автоматон-разведчик',
    label: 'Новичок',
  },
  tactical: {
    difficulty: 'tactical',
    botKey: 'bot_tactical',
    displayName: 'Стратег Сильвенарра',
    label: 'Тактик',
  },
  master: {
    difficulty: 'master',
    botKey: 'bot_master',
    displayName: 'Архонт Арены',
    label: 'Мастер',
  },
};

const BOT_DIFFICULTIES: ReadonlySet<string> = new Set(['random', 'tactical', 'master']);

const cachedBotIds = new Map<BotDifficulty, string>();

/**
 * Проверяет, является ли строка валидной сложностью бота.
 */
export function isBotDifficulty(value: unknown): value is BotDifficulty {
  return typeof value === 'string' && BOT_DIFFICULTIES.has(value);
}

/**
 * Преобразует `Match.botDifficulty` в DTO-метаданные бота.
 */
export function mapBotMeta(
  difficulty: string | null | undefined
): { readonly difficulty: BotDifficulty; readonly label: string } | null {
  if (!isBotDifficulty(difficulty)) {
    return null;
  }
  const profile = BOT_PROFILES[difficulty];
  return {
    difficulty: profile.difficulty,
    label: profile.label,
  };
}

/**
 * Возвращает id системного Player-аккаунта для указанной сложности (кэш + ленивый upsert).
 */
export async function ensureBotPlayer(difficulty: BotDifficulty): Promise<string> {
  const cached = cachedBotIds.get(difficulty);
  if (cached) {
    return cached;
  }
  const profile = BOT_PROFILES[difficulty];
  const existing = await prisma.player.findUnique({
    where: { botKey: profile.botKey },
    select: { id: true },
  });
  if (existing) {
    cachedBotIds.set(difficulty, existing.id);
    return existing.id;
  }
  const created = await prisma.player.upsert({
    where: { botKey: profile.botKey },
    create: {
      displayName: profile.displayName,
      isBot: true,
      botKey: profile.botKey,
      pts: 1500,
    },
    update: {
      isBot: true,
    },
    select: { id: true },
  });
  cachedBotIds.set(difficulty, created.id);
  return created.id;
}

/**
 * Сбрасывает in-memory кэш id ботов (для тестов).
 */
export function clearBotPlayerCache(): void {
  cachedBotIds.clear();
}
