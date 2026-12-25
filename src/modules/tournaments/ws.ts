import { Elysia, t } from 'elysia';

import { isStaffRole } from '../../shared/auth/roles';
import { prisma } from '../../shared/db';
import { parseWsJsonFrame, resolveWsPlayerId } from '../../shared/ws/ws-utils';
import { PlayersService } from '../players/service';
import { subscribeTournament } from './hub';

type TournamentSocketSession = {
  closed?: boolean;
  unsub?: () => void;
};

/**
 * WebSocket для живого обновления турнирной сетки: /tournaments/ws/:id
 */
export const tournamentsWsController = new Elysia({ prefix: '/tournaments' }).ws('/ws/:id', {
  params: t.Object({ id: t.String() }),
  open(ws) {
    const tournamentId = ws.data.params.id;
    const playerId = resolveWsPlayerId(ws.data.request);
    const session = ws.data as TournamentSocketSession;
    session.closed = false;

    void (async () => {
      try {
        const tournament = await prisma.tournament.findUnique({
          where: { id: tournamentId },
          select: { id: true, status: true },
        });
        if (session.closed) {
          return;
        }
        if (!tournament) {
          ws.send(JSON.stringify({ type: 'error', message: 'Турнир не найден' }));
          ws.close();
          return;
        }

        if (tournament.status === 'draft') {
          const viewer = playerId ? await PlayersService.findAuthenticatedById(playerId) : null;
          if (session.closed) {
            return;
          }
          if (!viewer || !isStaffRole(viewer.role)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Нет доступа к черновику турнира' }));
            ws.close();
            return;
          }
        }

        const unsub = subscribeTournament(tournament.id, (payload) => {
          if (!session.closed) {
            ws.send(JSON.stringify(payload));
          }
        });
        if (session.closed) {
          unsub();
          return;
        }
        session.unsub = unsub;
        ws.send(JSON.stringify({ type: 'tournament:connected', tournamentId: tournament.id }));
      } catch {
        if (!session.closed) {
          ws.send(JSON.stringify({ type: 'error', message: 'Внутренняя ошибка соединения' }));
          ws.close();
        }
      }
    })();
  },
  close(ws) {
    const session = ws.data as TournamentSocketSession;
    session.closed = true;
    const unsub = session.unsub;
    session.unsub = undefined;
    unsub?.();
  },
  message(ws, raw) {
    const msg = parseWsJsonFrame(raw);
    if (msg?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  },
});
