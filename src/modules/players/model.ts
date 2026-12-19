import { t } from 'elysia';

import { MatchesModel } from '../matches/model';

export namespace PlayersModel {
  export const playerRole = t.Union([
    t.Literal('player'),
    t.Literal('admin'),
    t.Literal('creator'),
  ]);
  export type playerRole = typeof playerRole.static;

  export const player = t.Object({
    id: t.String(),
    displayName: t.String(),
    email: t.Nullable(t.String()),
    avatarUrl: t.Nullable(t.String()),
    role: playerRole,
    providers: t.Array(t.String()),
    createdAt: t.String(),
  });
  export type player = typeof player.static;

  export const updateProfileBody = t.Object({
    displayName: t.String({ minLength: 2, maxLength: 32 }),
  });
  export type updateProfileBody = typeof updateProfileBody.static;

  export const matchHistoryItem = MatchesModel.matchHistoryItem;
  export type matchHistoryItem = MatchesModel.matchHistoryItem;

  export const matchHistoryDetail = MatchesModel.matchHistoryDetail;
  export type matchHistoryDetail = MatchesModel.matchHistoryDetail;

  export const favoriteHero = t.Object({
    code: t.String(),
    displayName: t.String(),
    pickCount: t.Number(),
  });
  export type favoriteHero = typeof favoriteHero.static;

  export const favoriteHeroesQuery = t.Object({
    limit: t.Optional(t.String()),
  });
  export type favoriteHeroesQuery = typeof favoriteHeroesQuery.static;

  export const searchPlayersQuery = t.Object({
    q: t.Optional(t.String()),
    limit: t.Optional(t.String()),
  });
  export type searchPlayersQuery = typeof searchPlayersQuery.static;

  export const playerSearchItem = t.Object({
    id: t.String(),
    displayName: t.String(),
    avatarUrl: t.Nullable(t.String()),
    pts: t.Number(),
  });
  export type playerSearchItem = typeof playerSearchItem.static;

  export const errorResponse = t.Object({
    message: t.String(),
  });
  export type errorResponse = typeof errorResponse.static;
}
