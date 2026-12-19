import type { DamageSource } from './damageSources';
import { DAMAGE_SOURCE_LABELS, formatLogDamage, sourceFromAttackStyle } from './damageSources';
import {
  applyVampWeaponHeal,
  breakLoveLinks,
  delEffect,
  destroyArmor,
  grantEffect,
  hasEffect,
  setFettersTransferHandler,
  tryStun,
} from './effects';
import { isDemonClass, isUndeadClass, isUnhumanClass } from './races';
import { applyResistMultiplier } from './resists';
import { pushSfx } from './sfx';
import type { BattleState, BattleUnit } from './types';

export const randInt = (min: number, max: number): number =>
  min + Math.floor(Math.random() * (max - min + 1));

function unitHasPerkLocal(unit: BattleUnit, perkId: string): boolean {
  return (unit.perks ?? []).includes(perkId);
}

function perkDamageMult(
  state: BattleState | undefined,
  attacker: BattleUnit,
  defender: BattleUnit,
  kind: AttackKind
): number {
  let mult = 1;
  if (state && unitHasPerkLocal(attacker, 'CORPSE_BONUS')) {
    mult *= 1 + 0.15 * state.units.filter((u) => !u.alive).length;
  }
  if (kind === 'melee') {
    if (
      unitHasPerkLocal(attacker, 'DARK_CREATURES_SLAYER') &&
      (isUndeadClass(defender.heroClassCode) || isDemonClass(defender.heroClassCode))
    ) {
      mult *= 1.2;
    }
    if (unitHasPerkLocal(attacker, 'NONHUMAN_SLAYER') && isUnhumanClass(defender.heroClassCode)) {
      mult *= 1.2;
    }
  }
  return mult;
}

/** Защита от рекурсии CONTR ↔ CONTR. */
let counterDepth = 0;

/**
 * Тип атаки (порт MeleePattern / ArcherPattern / MagicPattern):
 * задаёт формулу урона; чары оружия, контрудар и огненный щит — только melee.
 */
export type AttackKind = 'melee' | 'ranged' | 'magic';

export type DealDamageOpts = {
  readonly kind: AttackKind;
  readonly damageMult?: number;
  readonly armorIgnore?: number;
  /** Источник урона; по умолчанию из типа атаки. */
  readonly source?: DamageSource;
  /** Без контрудара цели (ignoreContr в боте). */
  readonly noCounter?: boolean;
  /** Пропуск проверки попадания (тесты / гарантированный удар). */
  readonly forceHit?: boolean;
  /**
   * Модификатор промаха как в боте `evade(other, mod)`:
   * шанс промаха = dodge + mod + 95 − accuracy (+ accuracyPenalty).
   * По умолчанию 1.
   */
  readonly evadeCoef?: number;
  /** Добавка к шансу промаха в пунктах (серии ударов). */
  readonly accuracyPenalty?: number;
  /** Не запускать Отражение боли (рефлексия / перенос Оков). */
  readonly noPainReflect?: boolean;
  /** Добавка к шансу крита в процентных пунктах (Азарт добивания). */
  readonly critChanceBonus?: number;
};

export type DealDamageResult = {
  damage: number;
  missed: boolean;
  blocked: boolean;
  crit: boolean;
  critFail: boolean;
  source: DamageSource;
};

let lastDeal: DealDamageResult = {
  damage: 0,
  missed: false,
  blocked: false,
  crit: false,
  critFail: false,
  source: 'WEAPON',
};

/** Метаданные последнего вызова dealDamage (промах / вард / крит). */
export function lastDealDamageResult(): DealDamageResult {
  return lastDeal;
}

/** `(N)⟦SRC⟧` по источнику последнего dealDamage (для логов способностей). */
export function formatLastLogDamage(amount: number): string {
  return formatLogDamage(amount, lastDeal.source);
}

type EvadeResult = { missed: boolean; fromDodgeBank: boolean };

type LuckResult =
  | { kind: 'normal' }
  | { kind: 'crit'; fromBank: boolean; mult: number }
  | { kind: 'fail' };

type RawDamageResult = {
  raw: number;
  crit: boolean;
  /** Крит получен из банка — заряд списывается только если урон не заблокирован. */
  critFromBank: boolean;
  /**
   * Критический провал удачи (порт `luck()` при crit < 0): удар по цели отменяется.
   * Обычный промах по точности сюда не входит.
   */
  luckFail: boolean;
  fromDodgeBank: boolean;
};

/** Порт Chance(value): randint(1,100) <= value (отрицательный шанс = никогда). */
export function rollChance(percent: number): boolean {
  return randInt(1, 100) <= percent;
}

/**
 * Порт evade(): dodge_bank, иначе Chance(dodge + mod + 95 − acc).
 * Без искусственного капа 20–95 — при точности 100 и нулевом уклонении промаха нет.
 */
function tryEvade(
  attacker: BattleUnit,
  defender: BattleUnit,
  opts: {
    readonly forceHit?: boolean;
    readonly evadeCoef?: number;
    readonly accuracyPenalty?: number;
  }
): EvadeResult {
  if (opts.forceHit) {
    return { missed: false, fromDodgeBank: false };
  }
  if ((defender.dodgeBank ?? 0) > 0) {
    defender.dodgeBank -= 1;
    return { missed: true, fromDodgeBank: true };
  }
  const evadeMod = opts.evadeCoef ?? 1;
  const missChance =
    defender.dodge + evadeMod + 95 - attacker.accuracy + (opts.accuracyPenalty ?? 0);
  return { missed: rollChance(missChance), fromDodgeBank: false };
}

/**
 * Множитель крита как в боте:
 * max(1, 2 + (acc/100 − 1)×1.4) — без crit_mf / crit_resist (их в юните пока нет).
 */
export function critMultiplier(attacker: BattleUnit): number {
  return Math.max(1, 2 + (attacker.accuracy / 100 - 1) * 1.4);
}

/** Порт luck(): банк / положительная удача / отрицательная удача. */
function rollLuck(attacker: BattleUnit, critChanceBonus = 0): LuckResult {
  if (attacker.luck >= 0) {
    const mult = critMultiplier(attacker);
    if ((attacker.critBank ?? 0) > 0) {
      return { kind: 'crit', fromBank: true, mult };
    }
    const chance = attacker.luck + critChanceBonus;
    if (chance > 0 && rollChance(chance)) {
      attacker.morale += 5;
      return { kind: 'crit', fromBank: false, mult };
    }
    return { kind: 'normal' };
  }
  if (rollChance(Math.abs(attacker.luck))) {
    return { kind: 'fail' };
  }
  return { kind: 'normal' };
}

/** Урон наказания при крит-провале (phys_damage / magicDamage в боте). */
function luckFailPunishmentDamage(attacker: BattleUnit, victim: BattleUnit): number {
  if (attacker.power > attacker.damage) {
    return Math.max(1, Math.round(attacker.power + randInt(-5, 5)));
  }
  return Math.max(1, Math.round(attacker.damage - victim.armor + randInt(0, 3)));
}

/**
 * Порт наказаний luck() при crit < 0: −5 морали + rand(0..2):
 * ничего / удар по себе / удар по случайному союзнику.
 */
function applyLuckFailPunishments(state: BattleState | undefined, attacker: BattleUnit): void {
  attacker.morale -= 5;
  if (!state) {
    return;
  }
  let report = `${attacker.displayName}: критический провал! Потеряно 5 единиц боевого духа.`;
  const punishment = randInt(0, 2);
  if (punishment === 1) {
    const dealt = luckFailPunishmentDamage(attacker, attacker);
    attacker.health -= dealt;
    report += ` Более того, удар приходится на себя (${dealt} ОЗ).`;
    markDeadIfNeeded(state, attacker);
  } else if (punishment === 2) {
    const allies = state.units.filter(
      (unit) => unit.alive && unit.team === attacker.team && unit.id !== attacker.id
    );
    const victim = allies[randInt(0, allies.length - 1)];
    if (victim) {
      const dealt = luckFailPunishmentDamage(attacker, victim);
      victim.health -= dealt;
      report += ` Более того, вместо противника удар достаётся ${victim.displayName} (${dealt} ОЗ).`;
      markDeadIfNeeded(state, victim);
    }
  }
  state.log.push(report);
}

/**
 * Жизнь на нитке: +1 % урона за 1 % потерянного ОЗ, кап +75 % (CUT AC-7).
 * Работает в melee / ranged / magic.
 */
export function lifeThreadDamageMult(attacker: BattleUnit): number {
  if (!hasEffect(attacker, 'LIFE_THREAD') || attacker.maxHp <= 0) {
    return 1;
  }
  const missing = Math.max(0, 1 - attacker.health / attacker.maxHp);
  return 1 + Math.min(0.75, missing);
}

/**
 * Перенос урона по Оковам взаимного терпения (источник Жизнь, без резистов,
 * без Отражения боли и без рекурсивных цепочек) — CUT AC-7 Р-6.
 */
export function transferFettersDamage(
  state: BattleState,
  receiver: BattleUnit,
  amount: number
): void {
  if (amount <= 0 || !receiver.fettersTargetId) {
    return;
  }
  const linked = state.units.find((unit) => unit.id === receiver.fettersTargetId && unit.alive);
  if (!linked || !hasEffect(linked, 'LIFE_FETTERS')) {
    receiver.fettersTargetId = null;
    return;
  }
  linked.health -= amount;
  state.log.push(
    `Оковы: ${linked.displayName} получает ${formatLogDamage(amount, 'DEFAULT')} (связь с ${receiver.displayName}).`
  );
  markDeadIfNeeded(state, linked);
}

setFettersTransferHandler(transferFettersDamage);

function computeBaseRaw(
  attacker: BattleUnit,
  defender: BattleUnit,
  opts: {
    readonly kind: AttackKind;
    readonly damageMult?: number;
    readonly armorIgnore?: number;
  },
  state?: BattleState
): number {
  // Пробитие юнита (врождённое у DemonLord/Titan + перк ARMORPENETRATOR при включённой экономике).
  const unitPenetration = Math.max(0, attacker.armorPenetration ?? 0);
  const armorIgnore = Math.min(1, Math.max(0, (opts.armorIgnore ?? 0) + unitPenetration));
  let damageMult = (opts.damageMult ?? 1) * lifeThreadDamageMult(attacker);
  if (state) {
    damageMult *= perkDamageMult(state, attacker, defender, opts.kind);
  }
  // Защита — через +50 резистов (EFF.DEFEND), не через ×1.5 брони.
  const armor = defender.armor * (1 - armorIgnore);
  let raw: number;
  const style = opts.kind;
  if (style === 'magic') {
    raw = Math.max(1, Math.round(attacker.power * 0.8 + randInt(-3, 3) - armor * 0.15));
  } else if (style === 'ranged') {
    raw = Math.max(1, Math.round(attacker.damage - armor * 0.5 + randInt(0, 2)));
  } else {
    raw = Math.max(1, Math.round(attacker.damage - armor + randInt(0, 2)));
  }
  return Math.max(1, Math.round(raw * damageMult));
}

export type DamageEstimate = {
  hitChance: number;
  critChance: number;
  critFailChance: number;
  minDamage: number;
  maxDamage: number;
  blocked: boolean;
  blockReason: string | null;
};

/**
 * CUT AC-13: оценка min–max урона и шанса попадания без RNG (для тултипа и тестов).
 * Без крита; с бронёй, ignore/armorPenetration, mult/LIFE_THREAD/перками и резистами/вардом цели.
 */
export function estimateDamageRange(
  attacker: BattleUnit,
  defender: BattleUnit,
  opts: {
    readonly kind: AttackKind;
    readonly damageMult?: number;
    readonly armorIgnore?: number;
    readonly source?: DamageSource;
    readonly accuracyPenalty?: number;
    readonly forceHit?: boolean;
    readonly evadeCoef?: number;
    readonly critChanceBonus?: number;
  },
  state?: BattleState
): DamageEstimate {
  const evadeMod = opts.evadeCoef ?? 1;
  const missChance = opts.forceHit
    ? 0
    : (defender.dodgeBank ?? 0) > 0
      ? 100
      : defender.dodge + evadeMod + 95 - attacker.accuracy + (opts.accuracyPenalty ?? 0);
  const hitChance = Math.max(0, Math.min(100, 100 - missChance));

  let critChance = 0;
  let critFailChance = 0;
  if (attacker.luck >= 0) {
    critChance =
      (attacker.critBank ?? 0) > 0
        ? 100
        : Math.max(0, Math.min(100, Math.round(attacker.luck + (opts.critChanceBonus ?? 0))));
  } else {
    critFailChance = Math.max(0, Math.min(100, Math.round(Math.abs(attacker.luck))));
  }

  const unitPenetration = Math.max(0, attacker.armorPenetration ?? 0);
  const armorIgnore = Math.min(1, Math.max(0, (opts.armorIgnore ?? 0) + unitPenetration));
  const damageMult =
    (opts.damageMult ?? 1) *
    lifeThreadDamageMult(attacker) *
    perkDamageMult(state, attacker, defender, opts.kind);
  const armor = defender.armor * (1 - armorIgnore);
  let minBase: number;
  let maxBase: number;
  if (opts.kind === 'magic') {
    minBase = Math.max(1, Math.round(attacker.power * 0.8 - 3 - armor * 0.15));
    maxBase = Math.max(1, Math.round(attacker.power * 0.8 + 3 - armor * 0.15));
  } else if (opts.kind === 'ranged') {
    minBase = Math.max(1, Math.round(attacker.damage - armor * 0.5));
    maxBase = Math.max(1, Math.round(attacker.damage - armor * 0.5 + 2));
  } else {
    minBase = Math.max(1, Math.round(attacker.damage - armor));
    maxBase = Math.max(1, Math.round(attacker.damage - armor + 2));
  }
  const minRaw = Math.max(1, Math.round(minBase * damageMult));
  const maxRaw = Math.max(1, Math.round(maxBase * damageMult));

  const source = opts.source ?? sourceFromAttackStyle(opts.kind);
  // Peek без списания варда (в отличие от applyResistMultiplier).
  const entry = defender.resists[source];
  if (entry?.immune) {
    return {
      hitChance: Math.round(hitChance),
      critChance,
      critFailChance,
      minDamage: 0,
      maxDamage: 0,
      blocked: true,
      blockReason: 'иммунитет',
    };
  }
  if ((entry?.wardCharges ?? 0) > 0) {
    return {
      hitChance: Math.round(hitChance),
      critChance,
      critFailChance,
      minDamage: 0,
      maxDamage: 0,
      blocked: true,
      blockReason: `вард ×${entry?.wardCharges}`,
    };
  }
  const value = entry?.value ?? 0;
  const multiplier = value > 0 ? Math.max(0, 1 - value / 100) : 1 + Math.abs(value) / 100;
  return {
    hitChance: Math.round(hitChance),
    critChance,
    critFailChance,
    minDamage: Math.max(0, Math.round(minRaw * multiplier)),
    maxDamage: Math.max(0, Math.round(maxRaw * multiplier)),
    blocked: false,
    blockReason: null,
  };
}

function computeRawDamage(
  attacker: BattleUnit,
  defender: BattleUnit,
  opts: {
    readonly kind: AttackKind;
    readonly damageMult?: number;
    readonly armorIgnore?: number;
    readonly forceHit?: boolean;
    readonly evadeCoef?: number;
    readonly accuracyPenalty?: number;
    readonly critChanceBonus?: number;
  },
  state?: BattleState
): RawDamageResult {
  const evade = tryEvade(attacker, defender, opts);
  if (evade.missed) {
    return {
      raw: 0,
      crit: false,
      critFromBank: false,
      luckFail: false,
      fromDodgeBank: evade.fromDodgeBank,
    };
  }
  const luck = rollLuck(attacker, opts.critChanceBonus ?? 0);
  if (luck.kind === 'fail') {
    applyLuckFailPunishments(state, attacker);
    return {
      raw: 0,
      crit: false,
      critFromBank: false,
      luckFail: true,
      fromDodgeBank: false,
    };
  }
  let raw = computeBaseRaw(attacker, defender, opts, state);
  const crit = luck.kind === 'crit';
  const critFromBank = luck.kind === 'crit' && luck.fromBank;
  if (crit) {
    raw = Math.round(raw * luck.mult);
  }
  return { raw, crit, critFromBank, luckFail: false, fromDodgeBank: false };
}

/**
 * Наносит урон с учётом стиля атаки, брони, удачи и сопротивлений.
 * При VAMPWEAPON на атакующем восстанавливает ОЗ.
 * При CONTR на защитнике — один контрудар ближнего боя.
 */
export function dealDamage(
  attacker: BattleUnit,
  defender: BattleUnit,
  opts: DealDamageOpts,
  state?: BattleState
): number {
  const source = opts.source ?? sourceFromAttackStyle(opts.kind);
  const melee = opts.kind === 'melee';
  const result = computeRawDamage(attacker, defender, opts, state);
  if (result.raw <= 0) {
    if (state && !result.luckFail) {
      // luckFail уже пишет журнал в applyLuckFailPunishments.
      if (result.fromDodgeBank) {
        state.log.push(
          `${defender.displayName} мастерски уклоняется от атаки ${attacker.displayName}!`
        );
      } else {
        // Порт evade(): обычный промах тоже пишется в журнал (иначе AoE выглядит как «1 цель»).
        state.log.push(`${attacker.displayName} промахивается по ${defender.displayName}.`);
      }
    }
    lastDeal = {
      damage: 0,
      missed: true,
      blocked: false,
      crit: false,
      critFail: result.luckFail,
      source,
    };
    return 0;
  }

  const resist = applyResistMultiplier(defender, source);
  if (resist.blocked) {
    if (state && resist.blockReason) {
      state.log.push(resist.blockReason);
    }
    lastDeal = {
      damage: 0,
      missed: false,
      blocked: true,
      crit: false,
      critFail: false,
      source,
    };
    return 0;
  }

  // Крит-банк тратится только когда урон реально проходит.
  if (result.critFromBank) {
    attacker.critBank -= 1;
  }
  if (state && result.crit) {
    state.log.push(`${attacker.displayName}: критический удар!`);
  }

  const amount = Math.max(0, Math.round(result.raw * resist.multiplier));
  if (amount <= 0) {
    lastDeal = {
      damage: 0,
      missed: false,
      blocked: false,
      crit: result.crit,
      critFail: false,
      source,
    };
    return 0;
  }

  defender.health -= amount;
  if (state) {
    transferFettersDamage(state, defender, amount);
  }
  // Отражение боли: только melee, 50 % фактически нанесённого; само не отражается (Р-6).
  if (
    state &&
    melee &&
    amount > 0 &&
    !opts.noPainReflect &&
    hasEffect(defender, 'PAIN_REFLECT') &&
    attacker.alive
  ) {
    const reflected = Math.round(amount * 0.5);
    if (reflected > 0) {
      attacker.health -= reflected;
      transferFettersDamage(state, attacker, reflected);
      state.log.push(
        `Отражение боли: ${attacker.displayName} получает ${formatLogDamage(reflected, 'DEFAULT')} обратно.`
      );
      markDeadIfNeeded(state, attacker);
    }
  }
  const vampHealed = melee ? applyVampWeaponHeal(attacker, amount) : 0;
  if (state && vampHealed > 0) {
    state.log.push(`${attacker.displayName} высасывает ${vampHealed} ОЗ.`);
  }

  if (
    melee &&
    amount > 0 &&
    defender.alive &&
    defender.health > 0 &&
    hasEffect(attacker, 'FIREDWEAPON') &&
    randInt(1, 100) <= 55
  ) {
    grantEffect(defender, 'BURNING', 2, 1 + attacker.lvl * 0.04);
    if (state) {
      state.log.push(`${defender.displayName} загорается от огненного оружия.`);
    }
  }

  if (
    melee &&
    amount > 0 &&
    defender.alive &&
    defender.health > 0 &&
    hasEffect(attacker, 'POISONEDWEAPON')
  ) {
    grantEffect(defender, 'POISON', randInt(1, 2), 1.2);
    if (state) {
      state.log.push(`Яд просачивается в кровь ${defender.displayName}!`);
    }
  }

  if (
    melee &&
    amount > 0 &&
    defender.alive &&
    defender.health > 0 &&
    hasEffect(attacker, 'BREAKWEAPON')
  ) {
    const stripped = destroyArmor(defender, 10 + attacker.lvl);
    if (state && stripped > 0) {
      state.log.push(`Руны уничтожают доспех на ${stripped} пунктов.`);
    }
  }

  // Электрическое оружие: доп. урон воздухом (слабее огня) + шанс оглушения.
  if (
    melee &&
    amount > 0 &&
    defender.alive &&
    defender.health > 0 &&
    hasEffect(attacker, 'AIRWEAPON') &&
    counterDepth === 0
  ) {
    counterDepth += 1;
    const air = attacker.effects.find((effect) => effect.id === 'AIRWEAPON');
    const sparkRaw = Math.round(attacker.power / 5 + 4) + Math.floor((air?.casterLvl ?? 0) / 3);
    const sparkResist = applyResistMultiplier(defender, 'AIR');
    if (sparkResist.blocked) {
      if (state && sparkResist.blockReason) {
        state.log.push(sparkResist.blockReason);
      }
    } else {
      const spark = Math.max(0, Math.round(sparkRaw * sparkResist.multiplier));
      if (spark > 0) {
        defender.health -= spark;
        if (state) {
          state.log.push(
            `Электрическое оружие бьёт ${defender.displayName} воздухом ${formatLogDamage(spark, 'AIR')}.`
          );
        }
      }
    }
    const stunChance = Math.min(85, 50 + Math.floor(attacker.power / 5));
    if (state && defender.alive && defender.health > 0 && randInt(1, 100) <= stunChance) {
      if (tryStun(state, defender, 1)) {
        state.log.push(`${defender.displayName} оглушён разрядом оружия.`);
      }
    }
    if (state) {
      markDeadIfNeeded(state, defender);
    } else if (defender.health <= 0) {
      defender.health = 0;
      defender.alive = false;
    }
    counterDepth -= 1;
  }

  // Порт contr_attack: flat урон без уклонения/удачи/брони; оглушённый не отвечает.
  if (
    melee &&
    !opts.noCounter &&
    counterDepth === 0 &&
    defender.alive &&
    defender.health > 0 &&
    hasEffect(defender, 'CONTR') &&
    !hasEffect(defender, 'STUNNED') &&
    attacker.alive
  ) {
    counterDepth += 1;
    const contr = defender.effects.find((effect) => effect.id === 'CONTR');
    if (contr) {
      contr.rounds -= 1;
      if (contr.rounds <= 0) {
        delEffect(defender, 'CONTR', state);
      }
    }
    const counter = Math.max(1, Math.round(defender.damage * 0.75) + defender.lvl);
    attacker.health -= counter;
    if (state) {
      state.log.push(
        `${defender.displayName} отвечает контрударом по ${attacker.displayName} ${formatLogDamage(counter, 'WEAPON')}.`
      );
      markDeadIfNeeded(state, attacker);
    } else if (attacker.health <= 0) {
      attacker.health = 0;
      attacker.alive = false;
    }
    counterDepth -= 1;
  }

  // Огненный щит: обжигает атакующего (можно сработать и по трупу с щитом — как в боте).
  if (
    melee &&
    counterDepth === 0 &&
    amount > 0 &&
    hasEffect(defender, 'FIRESHIELD') &&
    attacker.alive
  ) {
    counterDepth += 1;
    const shield = defender.effects.find((effect) => effect.id === 'FIRESHIELD');
    if (shield) {
      shield.rounds -= 1;
      if (shield.rounds <= 0) {
        delEffect(defender, 'FIRESHIELD', state);
      }
    }
    const armorStrip = destroyArmor(attacker, Math.max(1, defender.lvl));
    const burnRaw = Math.max(1, Math.round(attacker.damage * 0.6 + defender.lvl));
    const burnResist = applyResistMultiplier(attacker, 'FIRE');
    if (burnResist.blocked) {
      if (state && burnResist.blockReason) {
        state.log.push(burnResist.blockReason);
      }
    } else {
      const burn = Math.max(0, Math.round(burnRaw * burnResist.multiplier));
      if (burn > 0) {
        attacker.health -= burn;
        if (state) {
          const armorSuffix = armorStrip > 0 ? ` и ломает броню на ${armorStrip}` : '';
          state.log.push(
            `Огненный щит ${defender.displayName} обжигает ${attacker.displayName} ${formatLogDamage(burn, 'FIRE')}${armorSuffix}.`
          );
          markDeadIfNeeded(state, attacker);
        } else if (attacker.health <= 0) {
          attacker.health = 0;
          attacker.alive = false;
        }
      }
    }
    counterDepth -= 1;
  }

  lastDeal = {
    damage: amount,
    missed: false,
    blocked: false,
    crit: result.crit,
    critFail: false,
    source,
  };
  return amount;
}

/**
 * Прямой урон по источнику без броска попадания и брони (порт harmWithSRC).
 * @returns фактически нанесённый урон (0 при варде / иммунитете).
 */
export function harmWithSource(
  state: BattleState,
  target: BattleUnit,
  amount: number,
  source: DamageSource
): number {
  const resist = applyResistMultiplier(target, source);
  if (resist.blocked) {
    if (resist.blockReason) {
      state.log.push(resist.blockReason);
    }
    return 0;
  }
  const dealt = Math.max(0, Math.round(amount * resist.multiplier));
  target.health -= dealt;
  // Отражение боли не для harmWithSource (не атака); Оковы — да.
  transferFettersDamage(state, target, dealt);
  return dealt;
}

/**
 * Спасение на пороге смерти вардом/резистом FINALSTRIKE (порт death() из бота):
 * заряд варда → 1 ОЗ; иначе ролл value% → 1 ОЗ и value −25.
 */
function tryFinalStrikeSave(state: BattleState, unit: BattleUnit): boolean {
  const entry = unit.resists.FINALSTRIKE;
  if (!entry) {
    return false;
  }
  if ((entry.wardCharges ?? 0) > 0) {
    entry.wardCharges = (entry.wardCharges ?? 1) - 1;
    if (entry.wardCharges <= 0) {
      entry.wardCharges = undefined;
    }
    unit.health = 1;
    state.log.push(
      `${unit.displayName} на пороге смерти — вард «${DAMAGE_SOURCE_LABELS.FINALSTRIKE}» спасает (остаётся 1 ОЗ).`
    );
    return true;
  }
  if (entry.value > 0 && randInt(1, 100) <= entry.value) {
    entry.value -= unit.heroClassCode === 'Antipaladin' ? 33 : 25;
    unit.health = 1;
    state.log.push(`${unit.displayName} на пороге смерти, но переживает удар (остаётся 1 ОЗ).`);
    return true;
  }
  return false;
}

export type MarkDeadOpts = {
  /**
   * Самопожертвование (Р-1): мимо FINALSTRIKE, DEATHWARD/вардов и `lives`.
   */
  readonly ignoreSaves?: boolean;
};

/**
 * Смерть с Извержением (CUT AC-10): X = ⌊maxHp×0.25⌋ Огнём своему ряду, X//2 — другому.
 */
function applyEruptionOnDeath(state: BattleState, dead: BattleUnit): void {
  const x = Math.floor(dead.maxHp * 0.25);
  if (x <= 0) {
    return;
  }
  state.log.push(
    `Извержение ${dead.displayName}: ${formatLogDamage(x, 'FIRE')} по ряду, ${formatLogDamage(Math.floor(x / 2), 'FIRE')} по другому.`
  );
  const allies = state.units.filter(
    (unit) => unit.alive && unit.team === dead.team && unit.id !== dead.id
  );
  for (const ally of allies) {
    const amount = ally.row === dead.row ? x : Math.floor(x / 2);
    if (amount <= 0) {
      continue;
    }
    const dealt = harmWithSource(state, ally, amount, 'FIRE');
    if (dealt > 0) {
      state.log.push(
        `${ally.displayName} получает ${formatLogDamage(dealt, 'FIRE')} от извержения.`
      );
      markDeadIfNeeded(state, ally);
    }
  }
}

/**
 * Помечает юнита мёртвым при HP ≤ 0 и кладёт на кладбище (не саммоны).
 * Перед смертью проверяет спасение вардом/резистом FINALSTRIKE.
 * При смерти хозяина уничтожает его саммонов (порт death() из бота).
 */
export function markDeadIfNeeded(state: BattleState, unit: BattleUnit, opts?: MarkDeadOpts): void {
  if (unit.health > 0) {
    return;
  }
  const wasAlive = unit.alive;
  if (!opts?.ignoreSaves) {
    if (wasAlive && tryFinalStrikeSave(state, unit)) {
      return;
    }
    // CUT-2026-11-01c AC-1: доп. жизнь после провала FINALSTRIKE, без штрафа к инициативе.
    if (wasAlive && unit.lives >= 1) {
      unit.lives -= 1;
      unit.maxHp = Math.max(1, Math.floor(unit.maxHp / 2));
      unit.health = unit.maxHp;
      unit.alive = true;
      state.log.push(
        `${unit.displayName} тратит доп. жизнь и продолжает бой с ${unit.health} ОЗ (без штрафа к инициативе).`
      );
      return;
    }
  }
  unit.alive = false;
  unit.health = 0;
  breakLoveLinks(state, unit);
  if (!wasAlive) {
    return;
  }
  state.log.push(`${unit.displayName} погибает.`);
  pushSfx(state, unit, 'death');
  // CUT AC-10: Извержение — огненный взрыв по союзникам при смерти носителя.
  if (hasEffect(unit, 'ERUPTION')) {
    applyEruptionOnDeath(state, unit);
  }
  if (unit.isSummon && unit.summonerId) {
    const master = state.units.find(
      (other) => other.id === unit.summonerId && other.alive && other.heroClassCode === 'OrcKing'
    );
    if (master) {
      if (unit.heroClassCode === 'GoblinTrapper') {
        master.cumRage += 0.05;
        state.log.push(
          `${unit.displayName} погиб. Хан орков оплакивает его, как родного сына. Он поклялся отомстить.`
        );
      } else if (unit.heroClassCode === 'GoblinShaman') {
        master.cumRage += 0.03;
        state.log.push(`${unit.displayName} погиб, и ярость его Хана немного растёт.`);
      }
    }
  }
  if (!unit.isSummon && !state.graveyard.some((entry) => entry.unitId === unit.id)) {
    state.graveyard.push({
      unitId: unit.id,
      team: unit.team,
      heroClassCode: unit.heroClassCode,
      displayName: unit.displayName,
      forbiddenResurrect: unit.forbiddenResurrect,
    });
  }
  if (!unit.isSummon) {
    const summons = state.units.filter(
      (other) => other.alive && other.isSummon && other.summonerId === unit.id && !other.isMercenary
    );
    for (const summon of summons) {
      summon.health = 0;
      state.log.push(`${summon.displayName} исчезает вместе с хозяином ${unit.displayName}.`);
      markDeadIfNeeded(state, summon);
    }
  }
}
