import { Elysia, t } from 'elysia';

import { isStaffRole } from '../../shared/auth/roles';
import { PLAYER_COOKIE_NAME } from '../../shared/constants/session';
import { playerSessionPlugin } from '../../shared/plugins/player-session';
import { saveStaticImage } from '../../shared/static-upload';
import { PlayersService } from '../players/service';
import { TournamentsModel } from './model';
import { TournamentsService } from './service';

async function resolveOptionalViewer(
  cookieValue: unknown
): Promise<{ readonly playerId: string | null; readonly isStaff: boolean }> {
  if (typeof cookieValue !== 'string' || cookieValue.length === 0) {
    return { playerId: null, isStaff: false };
  }
  const player = await PlayersService.findAuthenticatedById(cookieValue);
  if (!player) {
    return { playerId: null, isStaff: false };
  }
  return { playerId: player.id, isStaff: isStaffRole(player.role) };
}

export const tournamentsController = new Elysia({ prefix: '/tournaments', tags: ['Tournaments'] })
  .use(playerSessionPlugin)
  .get(
    '',
    async ({ cookie, query }) => {
      const viewer = await resolveOptionalViewer(cookie[PLAYER_COOKIE_NAME]?.value);
      const includeDrafts = query.includeDrafts === 'true' || query.includeDrafts === '1';
      return await TournamentsService.listTournaments({
        status: query.status,
        visibility: query.visibility,
        includeDrafts,
        viewer,
      });
    },
    {
      query: TournamentsModel.listQuery,
      response: {
        200: t.Array(TournamentsModel.tournamentSummary),
      },
      detail: {
        summary: 'Список турниров (черновики только для admin/creator)',
      },
    }
  )
  .get(
    '/my/invites',
    async ({ player }) => {
      return await TournamentsService.listMyInvites(player.id);
    },
    {
      requireAuth: true,
      response: {
        200: t.Array(TournamentsModel.myInviteItem),
        401: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Входящие приглашения текущего игрока в закрытые турниры',
      },
    }
  )
  .post(
    '/join-by-code',
    async ({ player, body, status }) => {
      const result = await TournamentsService.joinByInviteCode(
        body.inviteCode,
        player.id,
        isStaffRole(player.role)
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAuth: true,
      body: TournamentsModel.joinByCodeBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Вступить в закрытый турнир по инвайт-коду',
      },
    }
  )
  .post(
    '/invites/:inviteId/respond',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.respondToInvite({
        inviteId: params.inviteId,
        playerId: player.id,
        isStaff: isStaffRole(player.role),
        action: body.action,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAuth: true,
      params: TournamentsModel.inviteIdParams,
      body: TournamentsModel.respondInviteBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Принять или отклонить персональное приглашение в закрытый турнир',
      },
    }
  )
  .post(
    '',
    async ({ player, body, status }) => {
      const result = await TournamentsService.createTournament(player.id, body);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      body: TournamentsModel.createBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Создать турнир (только admin/creator)',
      },
    }
  )
  .get(
    '/:slugOrId',
    async ({ cookie, params, status }) => {
      const viewer = await resolveOptionalViewer(cookie[PLAYER_COOKIE_NAME]?.value);
      const result = await TournamentsService.getBySlugOrId(params.slugOrId, viewer);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      params: TournamentsModel.slugOrIdParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Полная карточка турнира, участники, сетка и расписание',
      },
    }
  )
  .patch(
    '/:id',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.updateTournament(params.id, player.id, body);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: TournamentsModel.updateBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Обновить настройки турнира (admin/creator)',
      },
    }
  )
  .post(
    '/:id/cover',
    async ({ player, params, body, status }) => {
      const saved = await saveStaticImage(body.file, {
        subdir: 'images/tournaments',
        urlPrefix: '/static/images/tournaments',
        maxBytes: 4 * 1024 * 1024,
      });
      if (!saved.ok) {
        return status(400, { message: saved.message });
      }
      const result = await TournamentsService.updateCoverUrl(params.id, player.id, saved.url);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: t.Object({
        file: t.File({ type: 'image', maxSize: '4m' }),
      }),
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Загрузить обложку турнира (admin/creator)',
      },
    }
  )
  .post(
    '/:id/status',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.changeStatus(params.id, player.id, body.status);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: TournamentsModel.statusBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Изменить статус турнира (draft / registration / cancelled)',
      },
    }
  )
  .delete(
    '/:id',
    async ({ params, status }) => {
      const result = await TournamentsService.deleteTournament(params.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return { ok: true };
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      response: {
        200: t.Object({ ok: t.Boolean() }),
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Удалить черновик или отменённый турнир',
      },
    }
  )
  .post(
    '/:id/invite-code/regenerate',
    async ({ player, params, status }) => {
      const result = await TournamentsService.regenerateInviteCode(params.id, player.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Перегенерировать инвайт-код закрытого турнира',
      },
    }
  )
  .post(
    '/:id/register',
    async ({ player, params, status }) => {
      const result = await TournamentsService.registerForOpenTournament(
        params.id,
        player.id,
        isStaffRole(player.role)
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAuth: true,
      params: TournamentsModel.idParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Записаться на открытый турнир',
      },
    }
  )
  .delete(
    '/:id/register',
    async ({ player, params, status }) => {
      const result = await TournamentsService.withdrawRegistration(
        params.id,
        player.id,
        isStaffRole(player.role)
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAuth: true,
      params: TournamentsModel.idParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Отменить участие до старта сетки',
      },
    }
  )
  .post(
    '/:id/invites',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.sendInvites({
        tournamentId: params.id,
        invitedById: player.id,
        playerIds: body.playerIds,
        message: body.message,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: TournamentsModel.invitePlayersBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Отправить персональные приглашения игрокам',
      },
    }
  )
  .delete(
    '/:id/invites/:inviteId',
    async ({ player, params, status }) => {
      const result = await TournamentsService.revokeInvite(params.id, params.inviteId, player.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.tournamentInviteParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Отозвать приглашение игрока',
      },
    }
  )
  .post(
    '/:id/participants',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.addParticipantManually(
        params.id,
        body.playerId,
        player.id
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: TournamentsModel.addParticipantBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Добавить участника вручную (admin/creator)',
      },
    }
  )
  .delete(
    '/:id/participants/:playerId',
    async ({ player, params, status }) => {
      const result = await TournamentsService.removeParticipant(
        params.id,
        params.playerId,
        player.id
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.participantParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Удалить участника до старта сетки',
      },
    }
  )
  .patch(
    '/:id/seeds',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.updateSeeds(params.id, body.seeds, player.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      body: TournamentsModel.updateSeedsBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Обновить ручной посев участников',
      },
    }
  )
  .post(
    '/:id/start',
    async ({ player, params, status }) => {
      const result = await TournamentsService.startTournament(params.id, player.id);
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.idParams,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Сформировать турнирную сетку и начать турнир',
      },
    }
  )
  .patch(
    '/:id/rounds/:roundId',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.updateRound(
        params.id,
        params.roundId,
        player.id,
        body
      );
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.roundParams,
      body: TournamentsModel.updateRoundBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Изменить время проведения или серию (bestOf) раунда',
      },
    }
  )
  .post(
    '/:id/matches/:tournamentMatchId/ready',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.toggleMatchReady({
        tournamentId: params.id,
        tournamentMatchId: params.tournamentMatchId,
        playerId: player.id,
        isStaff: isStaffRole(player.role),
        ready: body?.ready,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return {
        tournament: result.tournament,
        launchedMatchId: result.launchedMatchId,
      };
    },
    {
      requireAuth: true,
      params: TournamentsModel.matchParams,
      body: t.Optional(TournamentsModel.readyBody),
      response: {
        200: TournamentsModel.readyResponse,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Подтвердить готовность к бою (при готовности обоих запускается матч)',
      },
    }
  )
  .patch(
    '/:id/matches/:tournamentMatchId',
    async ({ player, params, body, status }) => {
      const result = await TournamentsService.updateMatchByAdmin({
        tournamentId: params.id,
        tournamentMatchId: params.tournamentMatchId,
        actorId: player.id,
        body,
      });
      if (!result.ok) {
        return status(result.status, { message: result.message });
      }
      return result.tournament;
    },
    {
      requireAdmin: true,
      params: TournamentsModel.matchParams,
      body: TournamentsModel.updateMatchBody,
      response: {
        200: TournamentsModel.tournamentDetail,
        400: TournamentsModel.errorResponse,
        401: TournamentsModel.errorResponse,
        403: TournamentsModel.errorResponse,
        404: TournamentsModel.errorResponse,
      },
      detail: {
        summary: 'Судейство и расписание пары (перенос, запуск, сброс, тех. победа)',
      },
    }
  );
