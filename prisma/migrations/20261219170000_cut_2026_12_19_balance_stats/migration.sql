-- CUT-2026-12-19: второй баланс-патч по результатам симуляции (4 004+ боёв, fair: OFF).
-- Ослабление имб: Inquisitor, Demiurge, OrcKing, Witch, Pyro, Titan.
-- Усиление слабых: Archlich, Herbalist, BeerElemental, Abbess, Mermaid, Oracle.

UPDATE "HeroClass" SET "health" = 185, "damage" = 23, "power" = 24 WHERE "code" = 'Inquisitor';
UPDATE "HeroClass" SET "health" = 175, "power" = 21 WHERE "code" = 'Demiurge';
UPDATE "HeroClass" SET "health" = 235, "damage" = 27 WHERE "code" = 'OrcKing';
UPDATE "HeroClass" SET "damage" = 25, "initiative" = 42 WHERE "code" = 'Witch';
UPDATE "HeroClass" SET "power" = 20 WHERE "code" = 'Pyro';
UPDATE "HeroClass" SET "health" = 355, "damage" = 40 WHERE "code" = 'Titan';

UPDATE "HeroClass" SET "health" = 225, "power" = 35, "accuracy" = 93 WHERE "code" = 'Archlich';
UPDATE "HeroClass" SET "health" = 195, "damage" = 24, "mana" = 6, "maxMana" = 6 WHERE "code" = 'Herbalist';
UPDATE "HeroClass" SET "health" = 205, "power" = 27, "armor" = 5 WHERE "code" = 'BeerElemental';
UPDATE "HeroClass" SET "health" = 215, "power" = 34, "armor" = 5, "initiative" = 36 WHERE "code" = 'Abbess';
UPDATE "HeroClass" SET "health" = 195, "power" = 35, "armor" = 5 WHERE "code" = 'Mermaid';
UPDATE "HeroClass" SET "health" = 200, "initiative" = 22 WHERE "code" = 'Oracle';
