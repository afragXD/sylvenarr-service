import { describe, expect, test } from 'bun:test';

import { getHeroTacticalProfile } from '../bot/hero-profiles';
import { evaluateBattleState } from '../sim/bot-eval';
import { buildDraftPicks, loadHeroCatalog, resolveBattleRules } from '../sim/catalog';
import { clearBuffs, delEffect, grantEffect, hasEffect } from './effects';
import { applyAction, createBattleState } from './engine';
import { levelUpUnit } from './level';
import { maybePunishLowMorale, maybeRewardHighMorale } from './morale';
import { setWard } from './resists';
import { withSeed } from './test/seededRandom';
import type { BattleState, BattleUnit } from './types';

function makeState(
  hostCodes: ReadonlyArray<string>,
  guestCodes: ReadonlyArray<string>
): { state: BattleState; hostUnits: BattleUnit[]; guestUnits: BattleUnit[] } {
  const catalog = loadHeroCatalog();
  const rules = resolveBattleRules();
  const picks = buildDraftPicks({
    hostPlayerId: 'h',
    guestPlayerId: 'g',
    host: hostCodes.map((code, i) => ({ heroClassCode: code, row: i < 2 ? 0 : 1 })),
    guest: guestCodes.map((code, i) => ({ heroClassCode: code, row: i < 2 ? 0 : 1 })),
    catalog,
  });
  const state = createBattleState({
    matchId: 'wave1-test',
    hostPlayerId: 'h',
    guestPlayerId: 'g',
    picks,
    heroes: catalog,
    rules,
  });
  return {
    state,
    hostUnits: state.units.filter((u) => u.team === 0),
    guestUnits: state.units.filter((u) => u.team === 1),
  };
}

describe('Wave 1 engine bugfixes', () => {
  test('STONEFLESH + BERSERK: истечение STONEFLESH во время BERSERK не уводит броню в минус', () => {
    const { state, hostUnits } = makeState(['Paladin'], ['Knight']);
    const paladin = hostUnits[0]!;
    const baseArmor = paladin.armor; // 15

    grantEffect(paladin, 'STONEFLESH', 2, 41);
    expect(paladin.armor).toBe(baseArmor + 41);

    grantEffect(paladin, 'BERSERK', 2, paladin.armor);
    expect(paladin.armor).toBe(0);

    // STONEFLESH спадает, пока BERSERK ещё активен — броня должна остаться 0, а не −41!
    delEffect(paladin, 'STONEFLESH', state);
    expect(paladin.armor).toBe(0);

    // После спада BERSERK возвращается ровно базовая броня.
    delEffect(paladin, 'BERSERK', state);
    expect(paladin.armor).toBe(baseArmor);
  });

  test('STONEFLESH + BERSERK: clearBuffs и обратный порядок наложения точно восстанавливают броню', () => {
    const { state, hostUnits } = makeState(['Paladin', 'Knight'], ['OrcKing']);
    const paladin = hostUnits[0]!;
    const knight = hostUnits[1]!;
    const paladinBase = paladin.armor;
    const knightBase = knight.armor;

    // 1) clearBuffs на STONEFLESH + BERSERK
    grantEffect(paladin, 'STONEFLESH', 2, 41);
    grantEffect(paladin, 'BERSERK', 1, paladin.armor);
    clearBuffs(paladin, state);
    expect(paladin.armor).toBe(paladinBase);

    // 2) Сначала BERSERK, затем STONEFLESH/PETRIFIED/ROW_FORTIFY поверх
    grantEffect(knight, 'BERSERK', 2, knight.armor);
    expect(knight.armor).toBe(0);
    grantEffect(knight, 'STONEFLESH', 2, 40);
    grantEffect(knight, 'ROW_FORTIFY', 2, 6);
    expect(knight.armor).toBe(46);

    delEffect(knight, 'STONEFLESH', state);
    expect(knight.armor).toBe(6);
    delEffect(knight, 'ROW_FORTIFY', state);
    expect(knight.armor).toBe(0);
    delEffect(knight, 'BERSERK', state);
    expect(knight.armor).toBe(knightBase);
  });

  test('morale isMageUnit: 5 саппортов (BeerElemental, Angel, Mermaid, Oracle, EvilTree) получают ABSOLUTEPOWER', () => {
    withSeed(20261223, () => {
      const supportCodes = ['BeerElemental', 'Angel', 'Mermaid', 'Oracle', 'EvilTree'] as const;

      for (const code of supportCodes) {
        const { state, hostUnits } = makeState([code], ['Knight']);
        const unit = hostUnits[0]!;

        // Высокая мораль → ABSOLUTEPOWER (+25% СМ), не STRENGTH.
        unit.morale = 100;
        const powerBefore = unit.power;
        for (let i = 0; i < 40 && !hasEffect(unit, 'ABSOLUTEPOWER'); i += 1) {
          maybeRewardHighMorale(state, unit);
        }
        expect(hasEffect(unit, 'ABSOLUTEPOWER')).toBe(true);
        expect(hasEffect(unit, 'STRENGTH')).toBe(false);
        expect(unit.power).toBeGreaterThan(powerBefore);

        // Низкая мораль → ABSOLUTEPOWER (−20% СМ), не STRENGTH.
        delEffect(unit, 'ABSOLUTEPOWER', state);
        unit.morale = -70;
        let punished = false;
        for (let i = 0; i < 40 && !punished; i += 1) {
          maybePunishLowMorale(state, unit);
          if (hasEffect(unit, 'ABSOLUTEPOWER')) {
            punished = true;
          }
        }
        expect(punished).toBe(true);
        expect(hasEffect(unit, 'STRENGTH')).toBe(false);
      }

      // Физические бойцы (вкл. Herbalist с Пращой) по-прежнему получают STRENGTH.
      for (const code of ['Knight', 'Paladin', 'Herbalist'] as const) {
        const { state, hostUnits } = makeState([code], ['OrcKing']);
        const unit = hostUnits[0]!;
        unit.morale = 100;
        for (let i = 0; i < 40 && !hasEffect(unit, 'STRENGTH'); i += 1) {
          maybeRewardHighMorale(state, unit);
        }
        expect(hasEffect(unit, 'STRENGTH')).toBe(true);
        expect(hasEffect(unit, 'ABSOLUTEPOWER')).toBe(false);
      }
    });
  });

  test('Werewolf levelUp сохраняет активные сдвиги HASTE и SLOW без перманентного дрейфа инициативы', () => {
    const { state, hostUnits } = makeState(['Werewolf'], ['Knight']);
    const wolf = hostUnits[0]!;
    wolf.health = wolf.maxHp;

    grantEffect(wolf, 'HASTE', 2, 20);
    levelUpUnit(wolf, 1, state);
    // HASTE (+20) не должен потеряться во время левелапа.
    expect(wolf.initiative).toBe(48);

    // После спада HASTE инициатива возвращается к честной базе 28, а не к 8!
    delEffect(wolf, 'HASTE', state);
    expect(wolf.initiative).toBe(28);

    // Аналогично для SLOW (−15): после роста maxHp (чуть выше ярость -> 29) сдвиг −15 сохраняется и точно откатывается.
    grantEffect(wolf, 'SLOW', 2, 15);
    const slowApplied = wolf.effects.find((e) => e.id === 'SLOW')?.applied ?? -15;
    levelUpUnit(wolf, 1, state);
    const initWhileSlowed = wolf.initiative;
    delEffect(wolf, 'SLOW', state);
    expect(wolf.initiative).toBe(initWhileSlowed - slowApplied);
    // И без SLOW база остаётся в разумном диапазоне ярости (28..30), без дрейфа +15.
    expect(wolf.initiative).toBeGreaterThanOrEqual(28);
    expect(wolf.initiative).toBeLessThanOrEqual(32);
  });

  test('actionHistory фиксирует unitClass и targetClass ДО мутации трансформаций', () => {
    const { state, hostUnits, guestUnits } = makeState(['Marauder', 'Witch'], ['Paladin']);
    const marauder = hostUnits[0]!;
    const witch = hostUnits[1]!;
    const paladin = guestUnits[0]!;

    // 1) Marauder S4 -> Werewolf: в истории должен остаться Marauder.
    marauder.ultaCharges = 1;
    state.activeUnitId = marauder.id;
    state.turnPlayerId = 'h';
    const r1 = applyAction(state, {
      playerId: 'h',
      unitId: marauder.id,
      action: 'ability',
      slot: 4,
    });
    expect(r1.ok).toBe(true);
    expect(marauder.heroClassCode).toBe('Werewolf');
    expect(state.actionHistory?.at(-1)?.unitClass).toBe('Marauder');

    // 2) Werewolf S3 -> Marauder: в истории должен остаться Werewolf.
    state.activeUnitId = marauder.id;
    state.turnPlayerId = 'h';
    state.doneIds = state.doneIds.filter((id) => id !== marauder.id);
    const r2 = applyAction(state, {
      playerId: 'h',
      unitId: marauder.id,
      action: 'ability',
      slot: 3,
    });
    expect(r2.ok).toBe(true);
    expect(marauder.heroClassCode).toBe('Marauder');
    expect(state.actionHistory?.at(-1)?.unitClass).toBe('Werewolf');

    // 3) Witch S5 (Превращение) по Paladin: targetClass должен остаться Paladin, даже если цель стала Imp.
    witch.mana = 12;
    paladin.resists.POLYMORPH = { value: 0 };
    paladin.resists.MIND = { value: 0 };
    state.activeUnitId = witch.id;
    state.turnPlayerId = 'h';
    const r3 = applyAction(state, {
      playerId: 'h',
      unitId: witch.id,
      action: 'ability',
      slot: 5,
      targetId: paladin.id,
    });
    expect(r3.ok).toBe(true);
    expect(state.actionHistory?.at(-1)?.unitClass).toBe('Witch');
    expect(state.actionHistory?.at(-1)?.targetClass).toBe('Paladin');
  });
});

describe('Wave 1 master AI evaluator bugfixes', () => {
  test('Werewolf имеет собственный профиль в hero-profiles.ts и не падает в FALLBACK_PROFILE', () => {
    const profile = getHeroTacticalProfile('Werewolf');
    expect(profile.code).toBe('Werewolf');
    expect(profile.baseTier).toBeGreaterThan(8);
    expect(profile.roles).toContain('control');
    expect(profile.traits).toContain('frontliner');
  });

  test('bot-eval учитывает wardCharges и не считает IMAGINARY_HEALTH дважды', () => {
    const { state, hostUnits } = makeState(['Paladin'], ['Knight']);
    const paladin = hostUnits[0]!;
    const baseScore = evaluateBattleState(state, 0);

    // Вард от WEAPON против физического врага даёт ощутимую ценность.
    setWard(paladin, 'WEAPON', 1);
    const withWardScore = evaluateBattleState(state, 0);
    expect(withWardScore - baseScore).toBeGreaterThanOrEqual(20);

    // Снимаем вард и проверяем IMAGINARY_HEALTH (+50 на полном ХП): не должно быть 2.25× (~112+).
    paladin.resists.WEAPON = { value: paladin.resists.WEAPON?.value ?? 0 };
    const beforeImag = evaluateBattleState(state, 0);
    grantEffect(paladin, 'IMAGINARY_HEALTH', 2, 50);
    const afterImag = evaluateBattleState(state, 0);
    const imagDelta = afterImag - beforeImag;
    expect(imagDelta).toBeGreaterThan(10);
    expect(imagDelta).toBeLessThan(35);
  });

  test('bot-eval: DEATHSENTENCE по безбронной цели = 0, FEAR не равен жёсткому стану, отрицательная удача штрафуется', () => {
    const { state, hostUnits, guestUnits } = makeState(['OrcKing'], ['Witch', 'Archlich']);
    const orc = hostUnits[0]!;
    const witch = guestUnits[0]!; // armor = 0
    const lich = guestUnits[1]!; // undead (иммунен к морали)

    const base = evaluateBattleState(state, 0);

    // DEATHSENTENCE по цели с 0 брони: applied = 0 -> прирост 0.
    grantEffect(witch, 'DEATHSENTENCE', 2, 8);
    expect(evaluateBattleState(state, 0)).toBeCloseTo(base, 5);
    delEffect(witch, 'DEATHSENTENCE', state);

    // FEAR на нежити даёт 0; FEAR на живой цели заметно слабее STUNNED.
    grantEffect(lich, 'FEAR', 2, 3);
    expect(evaluateBattleState(state, 0)).toBeCloseTo(base, 5);
    delEffect(lich, 'FEAR', state);

    grantEffect(witch, 'FEAR', 2, 3);
    const fearDelta = evaluateBattleState(state, 0) - base;
    delEffect(witch, 'FEAR', state);

    grantEffect(witch, 'STUNNED', 1, 0);
    const stunDelta = evaluateBattleState(state, 0) - base;
    delEffect(witch, 'STUNNED', state);
    expect(stunDelta).toBeGreaterThan(fearDelta * 2.5);

    // Потеря удачи в минусе (OrcKing S4) снижает оценку.
    const beforeLuckLoss = evaluateBattleState(state, 0);
    orc.luck -= 5;
    const afterLuckLoss = evaluateBattleState(state, 0);
    expect(afterLuckLoss).toBeLessThan(beforeLuckLoss - 3);
  });

  test('bot-eval достойно оценивает восстановление маны кастерам на низком пуле (Oracle S4)', () => {
    const { state, hostUnits } = makeState(['Oracle', 'Abbess', 'Patriarch'], ['Knight', 'Pyro']);
    const abbess = hostUnits[1]!;
    const patriarch = hostUnits[2]!;
    abbess.mana = 1;
    patriarch.mana = 1;

    const lowManaScore = evaluateBattleState(state, 0);
    abbess.mana = 7;
    patriarch.mana = 7;
    const refilledScore = evaluateBattleState(state, 0);

    expect(refilledScore - lowManaScore).toBeGreaterThan(30);
  });
});
