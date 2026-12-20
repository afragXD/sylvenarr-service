import { Elysia, t } from 'elysia';
import { playerSessionPlugin } from '../../shared/plugins/player-session';
import { MatchesModel } from './model';
import { MatchesService } from './service';

export const matchesController = new Elysia({ prefix: '/matches', tags: ['Matches'] })
  .use(playerSessionPlugin)
  .post(
    '',
    async ({ body, player, status }) => {
      const result = await MatchesService.createMatch(player.id, body?.rules);
      if (!result.ok) {
        return status(400, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      body: t.Optional(MatchesModel.createBody),
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Создать лобби',
      },
    }
  )
  .post(
    '/bot',
    async ({ body, player, status }) => {
      const result = await MatchesService.createBotMatch(player.id, {
        difficulty: body.difficulty,
        rules: body.rules,
      });
      if (!result.ok) {
        return status(400, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      body: MatchesModel.createBotBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Создать бой против ИИ-бота',
      },
    }
  )
  .post(
    '/join',
    async ({ body, player, status }) => {
      const result = await MatchesService.joinMatch({
        inviteCode: body.inviteCode,
        guestId: player.id,
      });
      if (!result.ok) {
        return status(400, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      body: MatchesModel.joinBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Присоединиться к лобби по коду',
      },
    }
  )
  .get(
    '/live',
    async ({ query }) => {
      const onlyTournament = query.onlyTournament === 'true' || query.onlyTournament === '1';
      const limit = query.limit ? Number(query.limit) : undefined;
      return await MatchesService.listLiveMatches({
        onlyTournament,
        limit: limit && Number.isFinite(limit) ? limit : undefined,
      });
    },
    {
      query: MatchesModel.liveMatchesQuery,
      response: {
        200: t.Array(MatchesModel.liveMatchItem),
      },
      detail: {
        summary: 'Активные публичные бои для просмотра в реальном времени',
      },
    }
  )
  .get(
    '/:id/spectate',
    async ({ params, status }) => {
      const result = await MatchesService.findForSpectator(params.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Получить состояние матча в режиме зрителя (доступно гостям)',
      },
    }
  )
  .get(
    '/:id',
    async ({ params, player, status }) => {
      const match = await MatchesService.findById(params.id, player.id);
      if (!match) {
        return status(404, { message: 'Матч не найден' });
      }
      return match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        401: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Получить матч по id (включая draft state)',
      },
    }
  )
  .post(
    '/:id/draft/preset',
    async ({ params, body, player, status }) => {
      const result = await MatchesService.draftPreset({
        matchId: params.id,
        playerId: player.id,
        presetId: body.presetId,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      body: MatchesModel.presetBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Применить пресет отряда в draft',
      },
    }
  )
  .post(
    '/:id/draft/pick',
    async ({ params, body, player, status }) => {
      const result = await MatchesService.draftPick({
        matchId: params.id,
        playerId: player.id,
        heroCode: body.heroCode,
        row: body.row,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      body: MatchesModel.pickBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Выбрать героя в draft',
      },
    }
  )
  .post(
    '/:id/draft/random',
    async ({ params, body, player, status }) => {
      const result = await MatchesService.draftRandom({
        matchId: params.id,
        playerId: player.id,
        preferredRow: body?.row,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      body: t.Optional(MatchesModel.randomBody),
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Случайный герой в draft',
      },
    }
  )
  .patch(
    '/:id/draft/picks/:pickId',
    async ({ params, body, player, status }) => {
      const result = await MatchesService.moveDraftPick({
        matchId: params.id,
        pickId: params.pickId,
        playerId: player.id,
        row: body.row,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.pickIdParams,
      body: MatchesModel.movePickBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Перенести своего героя на другой ряд',
      },
    }
  )
  .post(
    '/:id/cancel',
    async ({ params, player, status }) => {
      const result = await MatchesService.cancelMatch({
        matchId: params.id,
        playerId: player.id,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Отменить матч (хост, waiting/drafting)',
      },
    }
  )
  .post(
    '/:id/battle/surrender',
    async ({ params, player, status }) => {
      const result = await MatchesService.surrenderMatch({
        matchId: params.id,
        playerId: player.id,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Сдаться в бою',
      },
    }
  )
  .post(
    '/:id/battle/draw/offer',
    async ({ params, player, status }) => {
      const result = await MatchesService.offerDraw({
        matchId: params.id,
        playerId: player.id,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Предложить ничью',
      },
    }
  )
  .post(
    '/:id/battle/draw/accept',
    async ({ params, player, status }) => {
      const result = await MatchesService.acceptDraw({
        matchId: params.id,
        playerId: player.id,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Принять ничью',
      },
    }
  )
  .post(
    '/:id/battle/draw/decline',
    async ({ params, player, status }) => {
      const result = await MatchesService.declineDraw({
        matchId: params.id,
        playerId: player.id,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Отклонить ничью',
      },
    }
  )
  .post(
    '/:id/battle/action',
    async ({ params, body, player, status }) => {
      const result = await MatchesService.battleAction({
        matchId: params.id,
        playerId: player.id,
        unitId: body.unitId,
        action: body.action,
        targetId: body.targetId,
        slot: body.slot,
        choice: body.choice,
        itemCode: body.itemCode,
        perkId: body.perkId,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.match;
    },
    {
      requireAuth: true,
      params: MatchesModel.idParams,
      body: MatchesModel.battleActionBody,
      response: {
        200: MatchesModel.match,
        400: MatchesModel.errorResponse,
        401: MatchesModel.errorResponse,
        403: MatchesModel.errorResponse,
        404: MatchesModel.errorResponse,
      },
      detail: {
        summary: 'Действие юнита в бою',
      },
    }
  );
