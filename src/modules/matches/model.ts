import { t } from 'elysia';

export namespace MatchesModel {
  export const matchStatus = t.Union([
    t.Literal('waiting'),
    t.Literal('ready'),
    t.Literal('drafting'),
    t.Literal('drafted'),
    t.Literal('fighting'),
    t.Literal('finished'),
    t.Literal('cancelled'),
  ]);
  export type matchStatus = typeof matchStatus.static;

  export const botDifficulty = t.Union([
    t.Literal('random'),
    t.Literal('tactical'),
    t.Literal('master'),
  ]);
  export type botDifficulty = typeof botDifficulty.static;

  export const matchBotMeta = t.Object({
    difficulty: botDifficulty,
    label: t.String(),
  });
  export type matchBotMeta = typeof matchBotMeta.static;

  export const playerBrief = t.Object({
    id: t.String(),
    displayName: t.String(),
    avatarUrl: t.Nullable(t.String()),
    isBot: t.Optional(t.Boolean()),
  });
  export type playerBrief = typeof playerBrief.static;

  export const draftPick = t.Object({
    id: t.String(),
    playerId: t.String(),
    heroClassCode: t.String(),
    displayName: t.String(),
    size: t.Number(),
    row: t.Number(),
    pickOrder: t.Number(),
    source: t.Union([t.Literal('draft'), t.Literal('preset')]),
  });
  export type draftPick = typeof draftPick.static;

  export const draftEntry = t.Union([t.Literal('empty'), t.Literal('draft'), t.Literal('preset')]);
  export type draftEntry = typeof draftEntry.static;

  export const draftState = t.Object({
    turnPlayerId: t.Nullable(t.String()),
    hostPicks: t.Array(draftPick),
    guestPicks: t.Array(draftPick),
    hostSize: t.Number(),
    guestSize: t.Number(),
    initialTeamSize: t.Number(),
    hostEntry: draftEntry,
    guestEntry: draftEntry,
    hostPresetName: t.Optional(t.Nullable(t.String())),
    guestPresetName: t.Optional(t.Nullable(t.String())),
  });
  export type draftState = typeof draftState.static;

  export const matchRules = t.Object({
    initialTeamSize: t.Number(),
    maxTeamSize: t.Number(),
    maxRowSize: t.Number(),
    maxRounds: t.Number(),
    healthBonus: t.Number(),
    startingLevel: t.Number(),
    fairEnabled: t.Boolean(),
    fairFrequency: t.Number(),
    shopSize: t.Number(),
    goldBonus: t.Number(),
    heroDupes: t.Union([t.Literal('allow'), t.Literal('uniqueTeam'), t.Literal('uniqueMatch')]),
    rated: t.Boolean(),
    presetsAllowed: t.Boolean(),
    allowDrawOffer: t.Boolean(),
    spectatorsAllowed: t.Boolean(),
    bannedHeroCodes: t.Array(t.String()),
  });
  export type matchRules = typeof matchRules.static;

  export const createBody = t.Object({
    rules: t.Optional(t.Partial(matchRules)),
  });
  export type createBody = typeof createBody.static;

  export const createBotBody = t.Object({
    difficulty: botDifficulty,
    rules: t.Optional(t.Partial(matchRules)),
  });
  export type createBotBody = typeof createBotBody.static;

  export const battleEffect = t.Object({
    id: t.String(),
    rounds: t.Number(),
    power: t.Number(),
  });
  export type battleEffect = typeof battleEffect.static;

  export const resistBrief = t.Object({
    source: t.String(),
    label: t.String(),
    value: t.Number(),
    wardCharges: t.Nullable(t.Number()),
    immune: t.Boolean(),
  });
  export type resistBrief = typeof resistBrief.static;

  export const battleUnit = t.Object({
    id: t.String(),
    playerId: t.String(),
    team: t.Union([t.Literal(0), t.Literal(1)]),
    enslavedOriginTeam: t.Optional(t.Nullable(t.Union([t.Literal(0), t.Literal(1)]))),
    heroClassCode: t.String(),
    displayName: t.String(),
    row: t.Number(),
    column: t.Number(),
    health: t.Number(),
    maxHp: t.Number(),
    alive: t.Boolean(),
    defending: t.Boolean(),
    effects: t.Array(battleEffect),
    isSummon: t.Boolean(),
    horseIsDead: t.Boolean(),
    mana: t.Number(),
    maxMana: t.Number(),
    damage: t.Number(),
    armor: t.Number(),
    initiative: t.Number(),
    dodge: t.Number(),
    luck: t.Number(),
    accuracy: t.Number(),
    power: t.Number(),
    critBank: t.Number(),
    dodgeBank: t.Optional(t.Number()),
    armorPenetration: t.Optional(t.Number()),
    healRate: t.Optional(t.Number()),
    cumRage: t.Optional(t.Number()),
    gun: t.Optional(t.Number()),
    darts: t.Optional(t.Number()),
    authority: t.Optional(t.Number()),
    ultaCharges: t.Number(),
    lvl: t.Number(),
    morale: t.Number(),
    resists: t.Array(resistBrief),
    perks: t.Array(t.String()),
    merchant: t.Number(),
    weaponReach: t.Number(),
  });
  export type battleUnit = typeof battleUnit.static;

  export const inventoryStack = t.Object({
    code: t.Number(),
    name: t.String(),
    description: t.String(),
    quantity: t.Number(),
    category: t.Number(),
    tier: t.Number(),
    target: t.Union([
      t.Literal('self'),
      t.Literal('ally'),
      t.Literal('allySummon'),
      t.Literal('enemy'),
      t.Literal('enemySummon'),
      t.Literal('sellOnly'),
    ]),
  });
  export type inventoryStack = typeof inventoryStack.static;

  export const battleTeamEconomy = t.Object({
    gold: t.Number(),
    inventory: t.Array(inventoryStack),
  });
  export type battleTeamEconomy = typeof battleTeamEconomy.static;

  export const turnOrderEntry = t.Object({
    unitId: t.String(),
    displayName: t.String(),
    heroClassCode: t.String(),
    team: t.Union([t.Literal(0), t.Literal(1)]),
    alive: t.Boolean(),
    isActive: t.Boolean(),
    phase: t.Union([
      t.Literal('acted'),
      t.Literal('active'),
      t.Literal('waiting'),
      t.Literal('delayed'),
      t.Literal('dead'),
    ]),
    lvl: t.Number(),
  });
  export type turnOrderEntry = typeof turnOrderEntry.static;

  export const attackKind = t.Union([t.Literal('melee'), t.Literal('ranged'), t.Literal('magic')]);

  export const abilityInfo = t.Object({
    slot: t.Union([t.Literal(1), t.Literal(2), t.Literal(3), t.Literal(4), t.Literal(5)]),
    label: t.String(),
    needsTarget: t.Boolean(),
    disabledReason: t.Nullable(t.String()),
    legalTargetIds: t.Array(t.String()),
    attackKind: t.Optional(t.Nullable(attackKind)),
    previewDamageMult: t.Optional(t.Number()),
    previewArmorIgnore: t.Optional(t.Number()),
    previewSource: t.Optional(t.String()),
    previewAccuracyPenalty: t.Optional(t.Number()),
    previewHealMin: t.Optional(t.Number()),
    previewHealMax: t.Optional(t.Number()),
    hint: t.Optional(t.Nullable(t.String())),
  });
  export type abilityInfo = typeof abilityInfo.static;

  export const pendingPrompt = t.Object({
    unitId: t.String(),
    kind: t.String(),
    slot: t.Nullable(
      t.Union([t.Literal(1), t.Literal(2), t.Literal(3), t.Literal(4), t.Literal(5)])
    ),
    options: t.Array(
      t.Object({
        id: t.String(),
        label: t.String(),
        description: t.Optional(t.String()),
      })
    ),
    source: t.Union([t.Literal('ability'), t.Literal('item')]),
    itemCode: t.Nullable(t.Number()),
  });
  export type pendingPrompt = typeof pendingPrompt.static;

  export const battleSfxEvent = t.Object({
    seq: t.Number(),
    unitId: t.String(),
    heroClassCode: t.String(),
    kind: t.Union([t.Literal('ability'), t.Literal('death')]),
    slot: t.Optional(
      t.Union([t.Literal(1), t.Literal(2), t.Literal(3), t.Literal(4), t.Literal(5)])
    ),
  });
  export type battleSfxEvent = typeof battleSfxEvent.static;

  export const battleState = t.Object({
    stage: t.Number(),
    activeUnitId: t.Nullable(t.String()),
    turnPlayerId: t.Nullable(t.String()),
    outcome: t.Union([
      t.Literal('ongoing'),
      t.Literal('host_win'),
      t.Literal('guest_win'),
      t.Literal('draw'),
    ]),
    winnerPlayerId: t.Nullable(t.String()),
    drawOfferByPlayerId: t.Nullable(t.String()),
    log: t.Array(t.String()),
    sfxEvents: t.Array(battleSfxEvent),
    turnOrder: t.Array(turnOrderEntry),
    legalTargetIds: t.Array(t.String()),
    attackKind: t.Nullable(attackKind),
    skillLabel: t.Nullable(t.String()),
    legalSkillTargetIds: t.Array(t.String()),
    abilities: t.Array(abilityInfo),
    pendingPrompt: t.Nullable(pendingPrompt),
    economyEnabled: t.Boolean(),
    phase: t.Union([t.Literal('combat'), t.Literal('perks'), t.Literal('fair')]),
    perkOffers: t.Nullable(
      t.Array(
        t.Object({
          unitId: t.String(),
          playerId: t.String(),
          done: t.Boolean(),
          options: t.Array(
            t.Object({
              id: t.String(),
              name: t.String(),
              description: t.String(),
              kind: t.Union([t.Literal('item'), t.Literal('other')]),
              learned: t.Boolean(),
            })
          ),
        })
      )
    ),
    fair: t.Nullable(
      t.Object({
        index: t.Number(),
        turnTeam: t.Union([t.Literal(0), t.Literal(1)]),
        stopped: t.Tuple([t.Boolean(), t.Boolean()]),
        traderIds: t.Tuple([t.String(), t.String()]),
        shop: t.Array(
          t.Object({
            code: t.Number(),
            name: t.String(),
            description: t.String(),
            category: t.Number(),
            tier: t.Number(),
            cost: t.Number(),
            buyPrice: t.Number(),
          })
        ),
        sellByTeam: t.Tuple([
          t.Array(
            t.Object({
              code: t.Number(),
              name: t.String(),
              description: t.Optional(t.String()),
              category: t.Optional(t.Number()),
              tier: t.Optional(t.Number()),
              quantity: t.Optional(t.Number()),
              sellPrice: t.Number(),
            })
          ),
          t.Array(
            t.Object({
              code: t.Number(),
              name: t.String(),
              description: t.Optional(t.String()),
              category: t.Optional(t.Number()),
              tier: t.Optional(t.Number()),
              quantity: t.Optional(t.Number()),
              sellPrice: t.Number(),
            })
          ),
        ]),
      })
    ),
    units: t.Array(battleUnit),
    teams: t.Optional(t.Tuple([battleTeamEconomy, battleTeamEconomy])),
  });
  export type battleState = typeof battleState.static;

  /** ПТС зрителя по этому матчу; null — матч без рейтинга или запись отсутствует. */
  export const matchMyRating = t.Object({
    ptsBefore: t.Number(),
    ptsAfter: t.Number(),
    ptsDelta: t.Number(),
  });
  export type matchMyRating = typeof matchMyRating.static;

  /** Контекст турнирного матча (null для обычных боёв). */
  export const matchTournamentContext = t.Object({
    tournamentId: t.String(),
    tournamentSlug: t.String(),
    tournamentTitle: t.String(),
    tournamentMatchId: t.String(),
    roundName: t.String(),
    gameNumber: t.Number(),
    bestOf: t.Number(),
  });
  export type matchTournamentContext = typeof matchTournamentContext.static;

  export const match = t.Object({
    id: t.String(),
    status: matchStatus,
    inviteCode: t.String(),
    host: playerBrief,
    guest: t.Nullable(playerBrief),
    createdAt: t.String(),
    finishedAt: t.Nullable(t.String()),
    winnerPlayerId: t.Nullable(t.String()),
    /** Длительность боя в секундах (fighting → finished). */
    durationSeconds: t.Nullable(t.Number()),
    /** Рейтинг текущего игрока по матчу; null = «матч без рейтинга». */
    myRating: t.Nullable(matchMyRating),
    /** Текущее число зрителей в комнате. */
    spectatorCount: t.Optional(t.Number()),
    /** Роль просматривающего: участник или зритель. */
    viewerRole: t.Optional(t.Union([t.Literal('participant'), t.Literal('spectator')])),
    /** Привязка к турниру (если это турнирная партия). */
    tournamentContext: t.Optional(t.Nullable(matchTournamentContext)),
    /** Параметры ИИ-соперника (null для PvP). */
    bot: t.Optional(t.Nullable(matchBotMeta)),
    rules: matchRules,
    draft: draftState,
    battle: t.Nullable(battleState),
  });
  export type match = typeof match.static;

  export const liveMatchItem = t.Object({
    id: t.String(),
    status: t.Union([t.Literal('drafting'), t.Literal('fighting')]),
    host: playerBrief,
    guest: t.Nullable(playerBrief),
    stage: t.Nullable(t.Number()),
    spectatorCount: t.Number(),
    rules: matchRules,
    fightingStartedAt: t.Nullable(t.String()),
    createdAt: t.String(),
    tournamentContext: t.Nullable(matchTournamentContext),
  });
  export type liveMatchItem = typeof liveMatchItem.static;

  export const liveMatchesQuery = t.Object({
    onlyTournament: t.Optional(t.String()),
    limit: t.Optional(t.String()),
  });
  export type liveMatchesQuery = typeof liveMatchesQuery.static;

  export const joinBody = t.Object({
    inviteCode: t.String({ minLength: 4, maxLength: 16 }),
  });
  export type joinBody = typeof joinBody.static;

  export const idParams = t.Object({
    id: t.String(),
  });
  export type idParams = typeof idParams.static;

  export const pickBody = t.Object({
    heroCode: t.String({ minLength: 1, maxLength: 64 }),
    row: t.Number({ minimum: 0, maximum: 1 }),
  });
  export type pickBody = typeof pickBody.static;

  export const presetBody = t.Object({
    presetId: t.String({ minLength: 1 }),
  });
  export type presetBody = typeof presetBody.static;

  export const randomBody = t.Object({
    row: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  });
  export type randomBody = typeof randomBody.static;

  export const pickIdParams = t.Object({
    id: t.String(),
    pickId: t.String(),
  });
  export type pickIdParams = typeof pickIdParams.static;

  export const movePickBody = t.Object({
    row: t.Number({ minimum: 0, maximum: 1 }),
  });
  export type movePickBody = typeof movePickBody.static;

  export const battleActionBody = t.Object({
    unitId: t.String(),
    action: t.Union([
      t.Literal('attack'),
      t.Literal('defend'),
      t.Literal('wait'),
      t.Literal('skill'),
      t.Literal('ability'),
      t.Literal('move'),
      t.Literal('item'),
      t.Literal('perk_pick'),
      t.Literal('perk_skip'),
      t.Literal('fair_buy'),
      t.Literal('fair_sell'),
      t.Literal('fair_sell_all'),
      t.Literal('fair_stop'),
    ]),
    targetId: t.Optional(t.String()),
    slot: t.Optional(
      t.Union([t.Literal(1), t.Literal(2), t.Literal(3), t.Literal(4), t.Literal(5)])
    ),
    choice: t.Optional(t.String()),
    itemCode: t.Optional(t.Number()),
    perkId: t.Optional(t.String()),
  });
  export type battleActionBody = typeof battleActionBody.static;

  export const matchHistoryItem = t.Object({
    id: t.String(),
    result: t.Union([t.Literal('win'), t.Literal('loss'), t.Literal('draw')]),
    opponentName: t.String(),
    opponentAvatarUrl: t.Nullable(t.String()),
    finishedAt: t.String(),
    durationSeconds: t.Nullable(t.Number()),
    isBotMatch: t.Optional(t.Boolean()),
    botDifficulty: t.Optional(t.Nullable(botDifficulty)),
  });
  export type matchHistoryItem = typeof matchHistoryItem.static;

  export const matchHistoryUnit = t.Object({
    pickId: t.String(),
    heroClassCode: t.String(),
    displayName: t.String(),
    row: t.Number(),
    column: t.Number(),
    maxHp: t.Number(),
    health: t.Number(),
    alive: t.Boolean(),
    damage: t.Number(),
    armor: t.Number(),
    initiative: t.Number(),
    lvl: t.Optional(t.Number()),
  });
  export type matchHistoryUnit = typeof matchHistoryUnit.static;

  export const matchHistoryTeam = t.Object({
    playerId: t.String(),
    displayName: t.String(),
    avatarUrl: t.Nullable(t.String()),
    units: t.Array(matchHistoryUnit),
  });
  export type matchHistoryTeam = typeof matchHistoryTeam.static;

  export const matchHistoryDetail = t.Object({
    id: t.String(),
    result: t.Union([t.Literal('win'), t.Literal('loss'), t.Literal('draw')]),
    opponentName: t.String(),
    opponentAvatarUrl: t.Nullable(t.String()),
    finishedAt: t.String(),
    durationSeconds: t.Nullable(t.Number()),
    isBotMatch: t.Optional(t.Boolean()),
    botDifficulty: t.Optional(t.Nullable(botDifficulty)),
    stage: t.Nullable(t.Number()),
    outcome: t.Nullable(
      t.Union([t.Literal('host_win'), t.Literal('guest_win'), t.Literal('draw')])
    ),
    hasSnapshot: t.Boolean(),
    log: t.Array(t.String()),
    host: matchHistoryTeam,
    guest: matchHistoryTeam,
  });
  export type matchHistoryDetail = typeof matchHistoryDetail.static;

  export const errorResponse = t.Object({
    message: t.String(),
  });
  export type errorResponse = typeof errorResponse.static;
}
