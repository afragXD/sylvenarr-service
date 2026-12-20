-- Битвы с ботами: флаги системных ботов, сложность на матче и учёт лимита ПТС в RatingEntry.

ALTER TABLE "Player"
  ADD COLUMN IF NOT EXISTS "isBot" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "botKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Player_botKey_key" ON "Player"("botKey");

ALTER TABLE "Match"
  ADD COLUMN IF NOT EXISTS "botDifficulty" TEXT;

CREATE INDEX IF NOT EXISTS "Match_botDifficulty_idx" ON "Match"("botDifficulty");

ALTER TABLE "RatingEntry"
  ADD COLUMN IF NOT EXISTS "isBotMatch" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "RatingEntry_playerId_isBotMatch_createdAt_idx"
  ON "RatingEntry"("playerId", "isBotMatch", "createdAt");

-- Системные аккаунты ботов (прод применяет migrate deploy без seed).
INSERT INTO "Player" ("id", "displayName", "pts", "role", "isBot", "botKey", "createdAt", "updatedAt")
VALUES
  ('00000000-0000-4000-8000-00000000b001', 'Автоматон-разведчик', 1500, 'player', true, 'bot_random', NOW(), NOW()),
  ('00000000-0000-4000-8000-00000000b002', 'Стратег Сильвенарра', 1500, 'player', true, 'bot_tactical', NOW(), NOW()),
  ('00000000-0000-4000-8000-00000000b003', 'Архонт Арены', 1500, 'player', true, 'bot_master', NOW(), NOW())
ON CONFLICT ("botKey") DO NOTHING;
