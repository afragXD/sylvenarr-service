-- CUT-2026-12-18: Баланс базовых статов по итогам прогонов симулятора (3v3 и 4v4).
-- Без re-seed: те же значения синхронизированы в prisma/seed-data/heroes.ts.

UPDATE "HeroClass"
SET
  "health" = 375,
  "damage" = 43,
  "accuracy" = 95,
  "power" = 28
WHERE "code" = 'Titan';

UPDATE "HeroClass"
SET
  "health" = 230,
  "power" = 23
WHERE "code" = 'Pyro';

UPDATE "HeroClass"
SET
  "health" = 185,
  "damage" = 28,
  "power" = 24
WHERE "code" = 'Witch';

UPDATE "HeroClass"
SET
  "health" = 205,
  "damage" = 26
WHERE "code" = 'Inquisitor';

UPDATE "HeroClass"
SET
  "health" = 185,
  "power" = 25
WHERE "code" = 'EvilTree';
