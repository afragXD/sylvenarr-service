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
  /** Базовая сила в мете (0..10), используется как слабый тай-брейкер и при слепом драфте. */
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
    baseTier: 8,
  },
  {
    code: 'Paladin',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps'],
    damageKind: 'physical',
    offenseSources: ['HOLY', 'WEAPON'],
    traits: ['frontliner', 'highArmor', 'antiUnholy', 'aoe'],
    strongAgainst: [
      'Archlich',
      'GhostWarrior',
      'Dracolich',
      'Specter',
      'DemonLord',
      'Antipaladin',
      'Incub',
    ],
    weakAgainst: ['Witch', 'Pyro', 'Demiurge', 'Detective'],
    baseTier: 9,
  },
  {
    code: 'Inquisitor',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'control', 'tank'],
    damageKind: 'hybrid',
    offenseSources: ['FIRE', 'HOLY', 'WEAPON', 'STUN'],
    traits: ['frontliner', 'antiCaster', 'antiUnholy', 'antiHeal'],
    strongAgainst: ['Witch', 'Incub', 'Archlich', 'Demiurge', 'Oracle', 'Specter', 'Mermaid'],
    weakAgainst: ['DemonLord', 'GoldGolem', 'Titan', 'OrcKing'],
    baseTier: 8.5,
  },
  {
    code: 'Detective',
    preferredRow: 1,
    primaryRole: 'rangedDps',
    roles: ['rangedDps', 'control'],
    damageKind: 'physical',
    offenseSources: ['ARROWS', 'WEAPON', 'DESTROYARMOR', 'STUN'],
    traits: ['highAccuracy', 'armorPierce', 'backlineReach', 'economyScaler'],
    strongAgainst: ['Assassin', 'Marauder', 'Specter', 'GoldGolem', 'Knight', 'Paladin', 'Mermaid'],
    weakAgainst: ['Dracolich', 'Titan', 'DemonLord'],
    baseTier: 8.5,
  },
  {
    code: 'DemonLord',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps', 'summoner'],
    damageKind: 'hybrid',
    offenseSources: ['FIRE', 'WEAPON', 'MIND'],
    traits: ['frontliner', 'highArmor', 'summons', 'aoe'],
    strongAgainst: ['Pyro', 'Incub', 'Witch', 'Inquisitor', 'OrcKing'],
    weakAgainst: ['Paladin', 'Angel', 'Abbess', 'Patriarch'],
    baseTier: 8.5,
  },
  {
    code: 'Abbess',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'magic',
    offenseSources: ['HOLY', 'AIR'],
    traits: ['heavyHeal', 'dispel', 'antiUnholy', 'economyScaler'],
    strongAgainst: ['Archlich', 'GhostWarrior', 'Dracolich', 'DemonLord', 'Witch', 'Incub'],
    weakAgainst: ['Assassin', 'Antipaladin', 'Detective'],
    baseTier: 9,
  },
  {
    code: 'OrcKing',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank', 'summoner'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'STUN'],
    traits: ['frontliner', 'summons', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Inquisitor', 'Demiurge', 'Oracle'],
    weakAgainst: ['Pyro', 'Dracolich', 'Mermaid', 'Witch'],
    baseTier: 8,
  },
  {
    code: 'Marauder',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'assassin'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'DESTROYARMOR'],
    traits: ['frontliner', 'highDodge', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Paladin', 'Abbess', 'Patriarch', 'Witch'],
    weakAgainst: ['Detective', 'Pyro', 'Titan', 'Inquisitor'],
    baseTier: 7.5,
  },
  {
    code: 'Archlich',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage', 'summoner'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'LOWERINGLEVEL'],
    traits: ['summons', 'heavyMagic', 'antiHeal', 'backlineReach'],
    strongAgainst: ['Paladin', 'Knight', 'EvilTree', 'Herbalist', 'Patriarch', 'Mermaid'],
    weakAgainst: ['Pyro', 'Angel', 'Abbess', 'Inquisitor', 'GoldGolem'],
    baseTier: 8.5,
  },
  {
    code: 'Witch',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'mage'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'MIND', 'POLYMORPH', 'ARROWS'],
    traits: ['heavyMagic', 'antiHeal', 'mindControl', 'backlineReach'],
    strongAgainst: [
      'Abbess',
      'Patriarch',
      'Herbalist',
      'Assassin',
      'OrcKing',
      'EvilTree',
      'Knight',
    ],
    weakAgainst: ['Pyro', 'Inquisitor', 'Angel', 'GoldGolem', 'DemonLord'],
    baseTier: 8.5,
  },
  {
    code: 'GhostWarrior',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'meleeDps'],
    damageKind: 'hybrid',
    offenseSources: ['DEATH', 'WEAPON', 'MIND'],
    traits: ['frontliner', 'highArmor'],
    strongAgainst: ['Knight', 'OrcKing', 'Marauder', 'Mermaid', 'Assassin'],
    weakAgainst: ['Paladin', 'Angel', 'Abbess', 'Pyro'],
    baseTier: 7.5,
  },
  {
    code: 'Specter',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'mage'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'MIND', 'AIR'],
    traits: ['highDodge', 'heavyMagic', 'backlineReach'],
    strongAgainst: ['Detective', 'Knight', 'OrcKing', 'Mermaid'],
    weakAgainst: ['Pyro', 'Inquisitor', 'Angel', 'Paladin', 'GoldGolem'],
    baseTier: 7.5,
  },
  {
    code: 'Oracle',
    preferredRow: 1,
    primaryRole: 'support',
    roles: ['support', 'healer', 'control'],
    damageKind: 'support',
    offenseSources: ['AIR', 'MIND'],
    traits: ['heavyHeal', 'dispel', 'economyScaler'],
    strongAgainst: ['Pyro', 'Witch', 'Assassin', 'Incub'],
    weakAgainst: ['Inquisitor', 'Detective', 'Antipaladin'],
    baseTier: 8,
  },
  {
    code: 'Herbalist',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'magic',
    offenseSources: ['EARTH', 'WATER'],
    traits: ['heavyHeal', 'dispel', 'economyScaler'],
    strongAgainst: ['OrcKing', 'Titan', 'Inquisitor', 'Assassin', 'Witch'],
    weakAgainst: ['Antipaladin', 'Archlich', 'Pyro'],
    baseTier: 8,
  },
  {
    code: 'Demiurge',
    preferredRow: 1,
    primaryRole: 'mage',
    roles: ['mage', 'summoner', 'support'],
    damageKind: 'magic',
    offenseSources: ['AIR', 'WATER', 'EARTH'],
    traits: ['heavyMagic', 'summons', 'backlineReach', 'economyScaler'],
    strongAgainst: ['Assassin', 'Paladin', 'Knight', 'EvilTree', 'Marauder'],
    weakAgainst: ['GoldGolem', 'Inquisitor', 'Detective', 'Incub'],
    baseTier: 8.5,
  },
  {
    code: 'GoldGolem',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'EARTH', 'STUN'],
    traits: ['frontliner', 'highArmor', 'magicReflect', 'economyScaler'],
    strongAgainst: ['Pyro', 'Demiurge', 'Archlich', 'Witch', 'Specter', 'Mermaid'],
    weakAgainst: ['Detective', 'OrcKing', 'Marauder', 'Knight', 'Titan'],
    baseTier: 8.5,
  },
  {
    code: 'BeerElemental',
    preferredRow: 1,
    primaryRole: 'support',
    roles: ['support', 'control'],
    damageKind: 'magic',
    offenseSources: ['WATER', 'MIND'],
    traits: ['aoe', 'dispel'],
    strongAgainst: ['Pyro', 'OrcKing', 'Archlich', 'Witch'],
    weakAgainst: ['Inquisitor', 'Detective', 'Assassin'],
    baseTier: 7.5,
  },
  {
    code: 'Knight',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank'],
    damageKind: 'physical',
    offenseSources: ['WEAPON', 'MOVEMENT'],
    traits: ['frontliner', 'highArmor', 'aoe', 'armorPierce'],
    strongAgainst: ['GoldGolem', 'Assassin', 'DemonLord', 'Paladin'],
    weakAgainst: ['Witch', 'Demiurge', 'GhostWarrior', 'EvilTree'],
    baseTier: 8,
  },
  {
    code: 'Mermaid',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'support'],
    damageKind: 'magic',
    offenseSources: ['WATER', 'MIND'],
    traits: ['enslave', 'mindControl', 'backlineReach'],
    strongAgainst: ['Titan', 'OrcKing', 'Knight', 'Paladin', 'Witch'],
    weakAgainst: ['Archlich', 'Dracolich', 'GhostWarrior', 'GoldGolem', 'Inquisitor', 'Angel'],
    baseTier: 8,
  },
  {
    code: 'Patriarch',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support'],
    damageKind: 'magic',
    offenseSources: ['HOLY'],
    traits: ['heavyHeal', 'dispel', 'antiUnholy'],
    strongAgainst: ['Archlich', 'Dracolich', 'GhostWarrior', 'DemonLord', 'Pyro'],
    weakAgainst: ['Witch', 'Assassin', 'Antipaladin', 'Incub'],
    baseTier: 8,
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
    ],
    weakAgainst: ['DemonLord', 'GoldGolem', 'Oracle', 'Inquisitor'],
    baseTier: 8.5,
  },
  {
    code: 'EvilTree',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'control', 'summoner'],
    damageKind: 'physical',
    offenseSources: ['EARTH', 'WEAPON', 'MOVEMENT'],
    traits: ['frontliner', 'highArmor', 'summons'],
    strongAgainst: ['Knight', 'Marauder', 'Assassin', 'Detective'],
    weakAgainst: ['Pyro', 'Witch', 'Archlich', 'Demiurge'],
    baseTier: 7.5,
  },
  {
    code: 'Dracolich',
    preferredRow: 0,
    primaryRole: 'mage',
    roles: ['tank', 'mage'],
    damageKind: 'magic',
    offenseSources: ['DEATH', 'AIR', 'MIND'],
    traits: ['frontliner', 'highArmor', 'aoe', 'heavyMagic', 'backlineReach'],
    strongAgainst: ['Assassin', 'OrcKing', 'Mermaid', 'Detective', 'EvilTree'],
    weakAgainst: ['Paladin', 'Angel', 'Pyro', 'Abbess', 'Patriarch'],
    baseTier: 8.5,
  },
  {
    code: 'Antipaladin',
    preferredRow: 0,
    primaryRole: 'meleeDps',
    roles: ['meleeDps', 'tank'],
    damageKind: 'hybrid',
    offenseSources: ['WEAPON', 'DEATH'],
    traits: ['frontliner', 'highArmor', 'antiHeal', 'armorPierce'],
    strongAgainst: ['Abbess', 'Patriarch', 'Herbalist', 'Oracle', 'Angel'],
    weakAgainst: ['Paladin', 'Archlich', 'Dracolich', 'Pyro'],
    baseTier: 8,
  },
  {
    code: 'Angel',
    preferredRow: 1,
    primaryRole: 'healer',
    roles: ['healer', 'support', 'meleeDps'],
    damageKind: 'hybrid',
    offenseSources: ['HOLY', 'WEAPON'],
    traits: ['heavyHeal', 'dispel', 'antiUnholy'],
    strongAgainst: [
      'Archlich',
      'Dracolich',
      'GhostWarrior',
      'DemonLord',
      'Witch',
      'Incub',
      'Mermaid',
    ],
    weakAgainst: ['Antipaladin', 'Detective', 'Titan'],
    baseTier: 9.5,
  },
  {
    code: 'Titan',
    preferredRow: 0,
    primaryRole: 'tank',
    roles: ['tank', 'rangedDps'],
    damageKind: 'hybrid',
    offenseSources: ['AIR', 'WEAPON', 'STUN'],
    traits: ['frontliner', 'highArmor', 'highAccuracy', 'aoe', 'backlineReach'],
    strongAgainst: ['Assassin', 'Marauder', 'GoldGolem', 'Inquisitor', 'Angel'],
    weakAgainst: ['Mermaid', 'Witch', 'Archlich'],
    baseTier: 9,
  },
  {
    code: 'Incub',
    preferredRow: 1,
    primaryRole: 'control',
    roles: ['control', 'mage'],
    damageKind: 'magic',
    offenseSources: ['MIND', 'FIRE'],
    traits: ['mindControl', 'heavyMagic', 'backlineReach'],
    strongAgainst: ['Assassin', 'Demiurge', 'Patriarch', 'Oracle', 'Herbalist'],
    weakAgainst: ['Inquisitor', 'DemonLord', 'Angel', 'Paladin', 'Abbess'],
    baseTier: 8,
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
