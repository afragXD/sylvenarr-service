import type { DamageSource } from '../combat/damageSources';

export type HeroTacticalRole =
  | 'tank'
  | 'meleeDps'
  | 'rangedDps'
  | 'mage'
  | 'healer'
  | 'support'
  | 'control'
  | 'summoner'
  | 'assassin';

export type HeroTrait =
  | 'frontliner'
  | 'highArmor'
  | 'highDodge'
  | 'stealth'
  | 'heavyHeal'
  | 'antiHeal'
  | 'summons'
  | 'aoe'
  | 'magicReflect'
  | 'mindControl'
  | 'enslave'
  | 'dispel'
  | 'antiUnholy'
  | 'antiCaster'
  | 'highAccuracy'
  | 'armorPierce'
  | 'backlineReach'
  | 'heavyMagic'
  | 'economyScaler';

export type HeroTacticalProfile = {
  readonly code: string;
  readonly preferredRow: 0 | 1;
  readonly primaryRole: HeroTacticalRole;
  readonly roles: ReadonlyArray<HeroTacticalRole>;
  readonly damageKind: 'physical' | 'magic' | 'hybrid' | 'support';
  readonly offenseSources: ReadonlyArray<DamageSource>;
  readonly traits: ReadonlyArray<HeroTrait>;
  /** Классы, против которых этот герой особенно силён. */
  readonly strongAgainst: ReadonlyArray<string>;
  /** Классы, против которых этот герой уязвим / неэффективен. */
  readonly weakAgainst: ReadonlyArray<string>;
  /** Базовая сила в мете (7.5..8.6), используется как мягкий тай-брейкер. */
  readonly baseTier: number;
};

const PROFILES: ReadonlyArray<HeroTacticalProfile> = [
  {
    code: 'Assassin',
    preferredRow: 0,
    primaryRole: 'assassin',
    roles: ['assassin', 'meleeDps'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'ARROWS', 'DEATH', 'FINALSTRIKE'],
    traits: ['highDodge', 'stealth', 'antiHeal', 'armorPierce', 'backlineReach'],
    strongAgainst: ['Abbess', 'Oracle', 'Herbalist', 'Patriarch', 'Demiurge', 'Archlich', 'Witch'],
    weakAgainst: ['Detective', 'Pyro', 'Inquisitor', 'Incub', 'Dracolich'],
    baseTier: 8.3,
  },
  {
    code: 'Paladin',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'HOLY', 'FIRE', 'LOWERINGLEVEL'],
    traits: ['frontliner', 'highArmor', 'antiUnholy'],
    strongAgainst: [
      'Archlich',
      'GhostWarrior',
      'Dracolich',
      'Specter',
      'DemonLord',
      'Antipaladin',
      'Incub',
      'Marauder',
    ],
    weakAgainst: ['Witch', 'Pyro', 'Demiurge', 'Detective'],
    baseTier: 8.5,
  },
  {
    code: 'Inquisitor',
    preferredRow: 0,
    primaryRole: 'control',
    roles: ['control', 'meleeDps', 'tank'],
    damageKind: 'hybrid',
    offenseSources: ['WEAPON', 'AIR', 'EARTH', 'STUN'],
    traits: ['frontliner', 'antiCaster', 'armorPierce', 'backlineReach'],
    strongAgainst: ['Witch', 'Incub', 'Archlich', 'Demiurge', 'Oracle', 'Specter'],
    weakAgainst: ['DemonLord', 'GoldGolem', 'OrcKing', 'Marauder', 'Mermaid'],
    baseTier: 7.9,
  },
  {
    code: 'Detective',
    preferredRow: 1,
    primaryRole: 'rangedDps',
    roles: ['rangedDps', 'assassin', 'control'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'DEATH'],
    traits: ['highAccuracy', 'armorPierce', 'stealth', 'backlineReach', 'economyScaler'],
    strongAgainst: ['Assassin', 'Marauder', 'Specter', 'GoldGolem', 'Knight', 'Paladin', 'Titan'],
    weakAgainst: ['Dracolich', 'DemonLord', 'Pyro'],
    baseTier: 8.0,
  },
  {
    code: 'DemonLord',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps'],
    damageKind: 'hybrid',
    offenseSources: ['WEAPON', 'FIRE'],
    traits: ['frontliner', 'highArmor', 'aoe', 'armorPierce'],
    strongAgainst: [
      'Pyro',
      'Incub',
      'Inquisitor',
      'OrcKing',
      'Marauder',
      'Mermaid',
      'Dracolich',
      'BeerElemental',
    ],
    weakAgainst: ['Paladin', 'Witch', 'Abbess', 'Patriarch'],
    baseTier: 8.5,
  },
  {
    code: 'Abbess',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'magic',
    offenseSources: ['HOLY', 'LOWERINGLEVEL'],
    traits: ['heavyHeal', 'dispel', 'antiUnholy', 'economyScaler'],
    strongAgainst: ['Archlich', 'GhostWarrior', 'Dracolich', 'DemonLord', 'Witch', 'Incub', 'Pyro'],
    weakAgainst: ['Assassin', 'Antipaladin', 'Detective'],
    baseTier: 8.5,
  },
  {
    code: 'OrcKing',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank', 'summoner'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'ARROWS'],
    traits: ['frontliner', 'summons', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Inquisitor', 'Demiurge', 'Oracle', 'Abbess'],
    weakAgainst: ['Pyro', 'Dracolich', 'Mermaid', 'Witch', 'DemonLord'],
    baseTier: 7.8,
  },
  {
    code: 'Marauder',
    preferredRow: 1,
    primaryRole: 'rangedDps',
    roles: ['rangedDps', 'meleeDps'],
    damageKind: 'hybrid',
    offenseSources: ['ARROWS', 'WEAPON', 'FIRE'],
    traits: ['aoe', 'armorPierce', 'backlineReach', 'antiCaster'],
    strongAgainst: ['GoldGolem', 'Titan', 'Paladin', 'Abbess', 'Patriarch', 'Witch', 'Oracle'],
    weakAgainst: ['Detective', 'Pyro', 'Dracolich', 'DemonLord', 'Paladin', 'Antipaladin'],
    baseTier: 8.3,
  },
  {
    code: 'Werewolf',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'control', 'tank'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'WATER'],
    traits: ['frontliner', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Titan', 'Paladin', 'Abbess', 'Patriarch', 'Witch', 'Oracle'],
    weakAgainst: ['Pyro', 'Dracolich', 'DemonLord', 'Inquisitor'],
    baseTier: 8.4,
  },
  {
    code: 'Archlich',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage', 'summoner'],
    damageKind: 'magic',
    offenseSources: ['DEATH'],
    traits: ['summons', 'heavyMagic', 'aoe', 'backlineReach'],
    strongAgainst: ['Paladin', 'Knight', 'Titan', 'Herbalist', 'Patriarch', 'Mermaid', 'Incub'],
    weakAgainst: ['Pyro', 'Abbess', 'Paladin', 'Witch', 'Assassin'],
    baseTier: 8.5,
  },
  {
    code: 'Witch',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'mage'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'MIND', 'POLYMORPH', 'ARROWS', 'LOWERINGLEVEL'],
    traits: ['heavyMagic', 'mindControl', 'backlineReach'],
    strongAgainst: [
      'Titan',
      'DemonLord',
      'Paladin',
      'Abbess',
      'Patriarch',
      'Herbalist',
      'OrcKing',
      'EvilTree',
      'Knight',
    ],
    weakAgainst: ['Pyro', 'Inquisitor', 'Angel', 'GoldGolem'],
    baseTier: 8.5,
  },
  {
    code: 'GhostWarrior',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'DEATH'],
    traits: ['frontliner', 'highArmor'],
    strongAgainst: ['Knight', 'OrcKing', 'Mermaid', 'Assassin'],
    weakAgainst: ['Paladin', 'Angel', 'Abbess', 'Pyro'],
    baseTier: 7.6,
  },
  {
    code: 'Specter',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'mage'],
    damageKind: 'magic',
    offenseSources: ['MIND', 'DEATH'],
    traits: ['highDodge', 'heavyMagic', 'backlineReach'],
    strongAgainst: ['Detective', 'Knight', 'OrcKing', 'Mermaid'],
    weakAgainst: ['Pyro', 'Inquisitor', 'Angel', 'Paladin', 'GoldGolem'],
    baseTier: 7.6,
  },
  {
    code: 'Oracle',
    preferredRow: 1,
    primaryRole: 'support',
    roles: ['support', 'healer'],
    damageKind: 'support',
    offenseSources: ['AIR'],
    traits: ['heavyHeal', 'economyScaler'],
    strongAgainst: ['Pyro', 'Witch', 'Incub'],
    weakAgainst: ['Inquisitor', 'Detective', 'Antipaladin', 'Marauder', 'Assassin'],
    baseTier: 7.8,
  },
  {
    code: 'Herbalist',
    preferredRow: 1,
    primaryRole: 'support',
    roles: ['support'],
    damageKind: 'physical',
    offenseSources: ['ARROWS'],
    traits: ['dispel', 'armorPierce', 'backlineReach', 'economyScaler'],
    strongAgainst: ['Witch', 'Archlich', 'Inquisitor', 'GoldGolem', 'Titan'],
    weakAgainst: ['Assassin', 'Pyro', 'Antipaladin', 'DemonLord'],
    baseTier: 8.1,
  },
  {
    code: 'Demiurge',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage', 'summoner', 'support'],
    damageKind: 'magic',
    offenseSources: ['AIR', 'WATER', 'IMITATION'],
    traits: ['heavyMagic', 'summons', 'mindControl', 'backlineReach', 'economyScaler'],
    strongAgainst: ['Assassin', 'Paladin', 'Knight', 'Titan', 'DemonLord'],
    weakAgainst: ['GoldGolem', 'Inquisitor', 'Detective', 'Incub', 'Marauder'],
    baseTier: 8.1,
  },
  {
    code: 'GoldGolem',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'support'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'STUN'],
    traits: ['frontliner', 'highArmor', 'magicReflect', 'antiCaster', 'economyScaler'],
    strongAgainst: ['Pyro', 'Demiurge', 'Witch', 'Specter', 'Incub', 'Mermaid'],
    weakAgainst: ['Detective', 'OrcKing', 'Marauder', 'Knight', 'Titan'],
    baseTier: 7.9,
  },
  {
    code: 'BeerElemental',
    preferredRow: 1,
    primaryRole: 'support',
    roles: ['support', 'control'],
    damageKind: 'magic',
    offenseSources: ['WATER'],
    traits: ['highDodge', 'aoe'],
    strongAgainst: ['Pyro', 'OrcKing', 'Archlich', 'Witch'],
    weakAgainst: ['Inquisitor', 'Detective', 'Assassin'],
    baseTier: 7.6,
  },
  {
    code: 'Knight',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank'],
    damageKind: 'physical',
    offenseSources: ['WEAPON'],
    traits: ['frontliner', 'highArmor', 'aoe', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Assassin', 'DemonLord', 'Paladin', 'Marauder', 'Herbalist'],
    weakAgainst: ['Witch', 'Demiurge', 'GhostWarrior', 'EvilTree'],
    baseTier: 8.3,
  },
  {
    code: 'Mermaid',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'healer', 'support'],
    damageKind: 'support',
    offenseSources: ['MIND'],
    traits: ['heavyHeal', 'enslave', 'mindControl', 'backlineReach'],
    // Песнь сирены не работает по гигантам (size=2) до 10 уровня — не контрпик Титану/Демону/Драколичу!
    strongAgainst: ['OrcKing', 'Knight', 'Paladin', 'Witch', 'Angel', 'Marauder', 'Inquisitor'],
    weakAgainst: [
      'Archlich',
      'Dracolich',
      'GhostWarrior',
      'GoldGolem',
      'DemonLord',
      'Titan',
      'Pyro',
    ],
    baseTier: 8.3,
  },
  {
    code: 'Patriarch',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'magic',
    offenseSources: ['HOLY'],
    traits: ['heavyHeal', 'antiUnholy'],
    strongAgainst: ['Archlich', 'Dracolich', 'GhostWarrior', 'DemonLord', 'Pyro', 'Assassin'],
    weakAgainst: ['Witch', 'Antipaladin', 'Inquisitor'],
    baseTier: 8.4,
  },
  {
    code: 'Pyro',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage'],
    damageKind: 'magic',
    offenseSources: ['FIRE'],
    traits: ['heavyMagic', 'aoe', 'backlineReach'],
    strongAgainst: [
      'Archlich',
      'Dracolich',
      'GhostWarrior',
      'Specter',
      'Witch',
      'EvilTree',
      'OrcKing',
      'Assassin',
      'Mermaid',
      'Marauder',
    ],
    weakAgainst: ['DemonLord', 'GoldGolem', 'Patriarch', 'Inquisitor'],
    baseTier: 8.5,
  },
  {
    code: 'EvilTree',
    preferredRow: 0,
    primaryRole: 'support',
    roles: ['tank', 'support', 'control'],
    damageKind: 'magic',
    offenseSources: ['EARTH'],
    traits: ['frontliner', 'highArmor', 'antiHeal'],
    strongAgainst: ['Abbess', 'Patriarch', 'Angel', 'Oracle', 'Knight', 'Dracolich', 'Titan'],
    weakAgainst: ['Pyro', 'Witch', 'Archlich', 'Demiurge'],
    baseTier: 8.1,
  },
  {
    code: 'Dracolich',
    preferredRow: 0,
    primaryRole: 'mage',
    roles: ['tank', 'mage'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'WEAPON'],
    traits: ['frontliner', 'highArmor', 'aoe', 'heavyMagic', 'backlineReach'],
    strongAgainst: ['Assassin', 'OrcKing', 'Mermaid', 'Detective', 'Incub'],
    weakAgainst: ['Paladin', 'Pyro', 'Abbess', 'Patriarch', 'EvilTree', 'DemonLord'],
    baseTier: 8.2,
  },
  {
    code: 'Antipaladin',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'ARROWS', 'DEATH'],
    traits: ['frontliner', 'highArmor', 'armorPierce'],
    strongAgainst: ['Abbess', 'Patriarch', 'Herbalist', 'Oracle', 'Angel', 'Marauder'],
    weakAgainst: ['Paladin', 'Archlich', 'Dracolich', 'Pyro'],
    baseTier: 8.3,
  },
  {
    code: 'Angel',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'support',
    offenseSources: ['HOLY', 'AIR'],
    traits: ['heavyHeal', 'dispel', 'antiUnholy'],
    strongAgainst: ['Archlich', 'Dracolich', 'GhostWarrior', 'DemonLord', 'Witch', 'Incub'],
    weakAgainst: ['Antipaladin', 'Detective', 'Assassin', 'Mermaid', 'Marauder'],
    baseTier: 8.2,
  },
  {
    code: 'Titan',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'rangedDps'],
    damageKind: 'hybrid',
    offenseSources: ['ARROWS', 'EARTH', 'WEAPON', 'DESTROYARMOR', 'LOWERINGLEVEL'],
    traits: ['frontliner', 'highArmor', 'aoe', 'backlineReach'],
    strongAgainst: ['Assassin', 'GoldGolem', 'OrcKing', 'Knight', 'Mermaid'],
    weakAgainst: ['Witch', 'EvilTree', 'Archlich', 'Marauder', 'DemonLord', 'Detective'],
    baseTier: 7.9,
  },
  {
    code: 'Incub',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage', 'control'],
    damageKind: 'magic',
    offenseSources: ['MIND', 'FIRE'],
    traits: ['mindControl', 'heavyMagic', 'aoe', 'backlineReach'],
    strongAgainst: ['Assassin', 'Demiurge', 'Patriarch', 'Oracle', 'Herbalist', 'Abbess'],
    weakAgainst: ['Inquisitor', 'DemonLord', 'Angel', 'Paladin', 'GoldGolem'],
    baseTier: 8.3,
  },
];

const PROFILE_MAP = new Map<string, HeroTacticalProfile>(
  PROFILES.map((profile) => [profile.code, profile])
);

const FALLBACK_PROFILE: HeroTacticalProfile = {
  code: 'Unknown',
  preferredRow: 0,
  primaryRole: 'meleeDps',
  roles: ['meleeDps'],
  damageKind: 'physical',
  offenseSources: ['WEAPON'],
  traits: ['frontliner'],
  strongAgainst: [],
  weakAgainst: [],
  baseTier: 6,
};

/**
 * Возвращает тактический профиль класса героя для драфта и боевого ИИ.
 */
export function getHeroTacticalProfile(code: string): HeroTacticalProfile {
  return PROFILE_MAP.get(code) ?? { ...FALLBACK_PROFILE, code };
}

/**
 * Проверяет наличие тактического тега у класса героя.
 */
export function heroHasTrait(code: string, trait: HeroTrait): boolean {
  return getHeroTacticalProfile(code).traits.includes(trait);
}

/**
 * Проверяет наличие роли у класса героя.
 */
export function heroHasRole(code: string, role: HeroTacticalRole): boolean {
  return getHeroTacticalProfile(code).roles.includes(role);
}
