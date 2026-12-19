import { t } from 'elysia';
import { MatchesModel } from '../matches/model';

export namespace TournamentsModel {
  export const visibility = t.Union([t.Literal('open'), t.Literal('closed')]);
  export type visibility = typeof visibility.static;

  export const format = t.Union([t.Literal('single_elimination')]);
  export type format = typeof format.static;

  export const tournamentStatus = t.Union([
    t.Literal('draft'),
    t.Literal('registration'),
    t.Literal('running'),
    t.Literal('finished'),
    t.Literal('cancelled'),
  ]);
  export type tournamentStatus = typeof tournamentStatus.static;

  export const seedingMode = t.Union([
    t.Literal('pts_desc'),
    t.Literal('random'),
    t.Literal('manual'),
  ]);
  export type seedingMode = typeof seedingMode.static;

  export const participantStatus = t.Union([
    t.Literal('registered'),
    t.Literal('eliminated'),
    t.Literal('withdrawn'),
    t.Literal('disqualified'),
  ]);
  export type participantStatus = typeof participantStatus.static;

  export const inviteStatus = t.Union([
    t.Literal('pending'),
    t.Literal('accepted'),
    t.Literal('declined'),
    t.Literal('revoked'),
  ]);
  export type inviteStatus = typeof inviteStatus.static;

  export const bracketMatchStatus = t.Union([
    t.Literal('pending'),
    t.Literal('scheduled'),
    t.Literal('ready_check'),
    t.Literal('in_progress'),
    t.Literal('finished'),
    t.Literal('bye'),
    t.Literal('cancelled'),
  ]);
  export type bracketMatchStatus = typeof bracketMatchStatus.static;

  export const gameOutcome = t.Union([
    t.Literal('player1_win'),
    t.Literal('player2_win'),
    t.Literal('draw'),
    t.Literal('walkover_p1'),
    t.Literal('walkover_p2'),
  ]);
  export type gameOutcome = typeof gameOutcome.static;

  export const playerBrief = t.Object({
    id: t.String(),
    displayName: t.String(),
    avatarUrl: t.Nullable(t.String()),
    pts: t.Number(),
  });
  export type playerBrief = typeof playerBrief.static;

  export const participantItem = t.Object({
    id: t.String(),
    player: playerBrief,
    seed: t.Nullable(t.Number()),
    status: participantStatus,
    finalPlacement: t.Nullable(t.Number()),
    registeredAt: t.String(),
  });
  export type participantItem = typeof participantItem.static;

  export const inviteItem = t.Object({
    id: t.String(),
    player: playerBrief,
    invitedBy: MatchesModel.playerBrief,
    status: inviteStatus,
    message: t.Nullable(t.String()),
    respondedAt: t.Nullable(t.String()),
    createdAt: t.String(),
  });
  export type inviteItem = typeof inviteItem.static;

  export const myInviteItem = t.Object({
    id: t.String(),
    status: inviteStatus,
    message: t.Nullable(t.String()),
    createdAt: t.String(),
    invitedBy: MatchesModel.playerBrief,
    tournament: t.Object({
      id: t.String(),
      slug: t.String(),
      title: t.String(),
      status: tournamentStatus,
      visibility,
      startsAt: t.String(),
      maxParticipants: t.Number(),
      participantsCount: t.Number(),
    }),
  });
  export type myInviteItem = typeof myInviteItem.static;

  export const matchGameItem = t.Object({
    id: t.String(),
    gameNumber: t.Number(),
    matchId: t.Nullable(t.String()),
    winnerPlayerId: t.Nullable(t.String()),
    outcome: t.Nullable(gameOutcome),
    createdAt: t.String(),
    finishedAt: t.Nullable(t.String()),
  });
  export type matchGameItem = typeof matchGameItem.static;

  export const roundItem = t.Object({
    id: t.String(),
    roundNumber: t.Number(),
    name: t.String(),
    isThirdPlace: t.Boolean(),
    bestOf: t.Number(),
    scheduledAt: t.Nullable(t.String()),
  });
  export type roundItem = typeof roundItem.static;

  export const bracketMatchItem = t.Object({
    id: t.String(),
    roundId: t.String(),
    roundNumber: t.Number(),
    slotIndex: t.Number(),
    isThirdPlace: t.Boolean(),
    status: bracketMatchStatus,
    bestOf: t.Number(),
    player1: t.Nullable(playerBrief),
    player2: t.Nullable(playerBrief),
    player1Score: t.Number(),
    player2Score: t.Number(),
    winnerId: t.Nullable(t.String()),
    player1Ready: t.Boolean(),
    player2Ready: t.Boolean(),
    scheduledAt: t.Nullable(t.String()),
    effectiveScheduledAt: t.Nullable(t.String()),
    nextMatchId: t.Nullable(t.String()),
    nextMatchSlot: t.Nullable(t.Number()),
    loserNextMatchId: t.Nullable(t.String()),
    loserNextMatchSlot: t.Nullable(t.Number()),
    walkoverNote: t.Nullable(t.String()),
    activeMatchId: t.Nullable(t.String()),
    spectatorCount: t.Number(),
    games: t.Array(matchGameItem),
  });
  export type bracketMatchItem = typeof bracketMatchItem.static;

  export const tournamentSummary = t.Object({
    id: t.String(),
    slug: t.String(),
    title: t.String(),
    description: t.String(),
    coverUrl: t.Nullable(t.String()),
    visibility,
    format,
    status: tournamentStatus,
    seedingMode,
    maxParticipants: t.Number(),
    participantsCount: t.Number(),
    bestOf: t.Number(),
    finalBestOf: t.Number(),
    hasThirdPlaceMatch: t.Boolean(),
    minPts: t.Nullable(t.Number()),
    maxPts: t.Nullable(t.Number()),
    registrationStartsAt: t.Nullable(t.String()),
    registrationEndsAt: t.Nullable(t.String()),
    startsAt: t.String(),
    endsAt: t.Nullable(t.String()),
    checkInWindowMinutes: t.Number(),
    rules: MatchesModel.matchRules,
    createdBy: MatchesModel.playerBrief,
    winner: t.Nullable(playerBrief),
    isRegistered: t.Boolean(),
    myInviteStatus: t.Nullable(inviteStatus),
    createdAt: t.String(),
  });
  export type tournamentSummary = typeof tournamentSummary.static;

  export const tournamentDetail = t.Composite([
    tournamentSummary,
    t.Object({
      /** Отдаётся только admin/creator. */
      inviteCode: t.Nullable(t.String()),
      myInviteId: t.Nullable(t.String()),
      participants: t.Array(participantItem),
      /** Отдаётся только admin/creator. */
      invites: t.Array(inviteItem),
      rounds: t.Array(roundItem),
      matches: t.Array(bracketMatchItem),
    }),
  ]);
  export type tournamentDetail = typeof tournamentDetail.static;

  export const listQuery = t.Object({
    status: t.Optional(tournamentStatus),
    visibility: t.Optional(visibility),
    includeDrafts: t.Optional(t.String()),
  });
  export type listQuery = typeof listQuery.static;

  export const createBody = t.Object({
    title: t.String({ minLength: 3, maxLength: 120 }),
    description: t.Optional(t.String({ maxLength: 8000 })),
    visibility: t.Optional(visibility),
    format: t.Optional(format),
    status: t.Optional(t.Union([t.Literal('draft'), t.Literal('registration')])),
    seedingMode: t.Optional(seedingMode),
    maxParticipants: t.Optional(t.Number({ minimum: 2, maximum: 64 })),
    bestOf: t.Optional(t.Union([t.Literal(1), t.Literal(3), t.Literal(5)])),
    finalBestOf: t.Optional(t.Union([t.Literal(1), t.Literal(3), t.Literal(5)])),
    hasThirdPlaceMatch: t.Optional(t.Boolean()),
    minPts: t.Optional(t.Nullable(t.Number({ minimum: 0, maximum: 10000 }))),
    maxPts: t.Optional(t.Nullable(t.Number({ minimum: 0, maximum: 10000 }))),
    registrationStartsAt: t.Optional(t.Nullable(t.String())),
    registrationEndsAt: t.Optional(t.Nullable(t.String())),
    startsAt: t.String(),
    endsAt: t.Optional(t.Nullable(t.String())),
    checkInWindowMinutes: t.Optional(t.Number({ minimum: 5, maximum: 180 })),
    rules: t.Optional(t.Partial(MatchesModel.matchRules)),
  });
  export type createBody = typeof createBody.static;

  export const updateBody = t.Partial(createBody);
  export type updateBody = typeof updateBody.static;

  export const statusBody = t.Object({
    status: t.Union([t.Literal('draft'), t.Literal('registration'), t.Literal('cancelled')]),
  });
  export type statusBody = typeof statusBody.static;

  export const invitePlayersBody = t.Object({
    playerIds: t.Array(t.String(), { minItems: 1, maxItems: 64 }),
    message: t.Optional(t.Nullable(t.String({ maxLength: 300 }))),
  });
  export type invitePlayersBody = typeof invitePlayersBody.static;

  export const respondInviteBody = t.Object({
    action: t.Union([t.Literal('accept'), t.Literal('decline')]),
  });
  export type respondInviteBody = typeof respondInviteBody.static;

  export const joinByCodeBody = t.Object({
    inviteCode: t.String({ minLength: 4, maxLength: 24 }),
  });
  export type joinByCodeBody = typeof joinByCodeBody.static;

  export const addParticipantBody = t.Object({
    playerId: t.String(),
  });
  export type addParticipantBody = typeof addParticipantBody.static;

  export const updateSeedsBody = t.Object({
    seeds: t.Array(
      t.Object({
        playerId: t.String(),
        seed: t.Number({ minimum: 1, maximum: 64 }),
      })
    ),
  });
  export type updateSeedsBody = typeof updateSeedsBody.static;

  export const updateRoundBody = t.Object({
    scheduledAt: t.Optional(t.Nullable(t.String())),
    bestOf: t.Optional(t.Union([t.Literal(1), t.Literal(3), t.Literal(5)])),
  });
  export type updateRoundBody = typeof updateRoundBody.static;

  export const updateMatchBody = t.Object({
    scheduledAt: t.Optional(t.Nullable(t.String())),
    forceStart: t.Optional(t.Boolean()),
    resetActiveGame: t.Optional(t.Boolean()),
    walkoverWinnerId: t.Optional(t.String()),
    walkoverNote: t.Optional(t.Nullable(t.String({ maxLength: 300 }))),
  });
  export type updateMatchBody = typeof updateMatchBody.static;

  export const readyBody = t.Object({
    ready: t.Optional(t.Boolean()),
  });
  export type readyBody = typeof readyBody.static;

  export const readyResponse = t.Object({
    tournament: tournamentDetail,
    launchedMatchId: t.Nullable(t.String()),
  });
  export type readyResponse = typeof readyResponse.static;

  export const idParams = t.Object({
    id: t.String(),
  });
  export type idParams = typeof idParams.static;

  export const slugOrIdParams = t.Object({
    slugOrId: t.String(),
  });
  export type slugOrIdParams = typeof slugOrIdParams.static;

  export const inviteIdParams = t.Object({
    inviteId: t.String(),
  });
  export type inviteIdParams = typeof inviteIdParams.static;

  export const tournamentInviteParams = t.Object({
    id: t.String(),
    inviteId: t.String(),
  });
  export type tournamentInviteParams = typeof tournamentInviteParams.static;

  export const participantParams = t.Object({
    id: t.String(),
    playerId: t.String(),
  });
  export type participantParams = typeof participantParams.static;

  export const roundParams = t.Object({
    id: t.String(),
    roundId: t.String(),
  });
  export type roundParams = typeof roundParams.static;

  export const matchParams = t.Object({
    id: t.String(),
    tournamentMatchId: t.String(),
  });
  export type matchParams = typeof matchParams.static;

  export const errorResponse = t.Object({
    message: t.String(),
  });
  export type errorResponse = typeof errorResponse.static;
}
