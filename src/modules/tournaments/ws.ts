import { Elysia, t } from 'elysia';

import { isStaffRole } from '../../shared/auth/roles';
import { PLAYER_COOKIE_NAME } from '../../shared/constants/session';
import { prisma } from '../../shared/db';
import { PlayersService } from '../players/service';
import { subscribeTournament } from './hub';

type TournamentSocketSession = {
  unsub?: () => void;
};

/**
 * WebSocket для живого обновления турнирной сетки: /tournaments/ws/:id
 */
export const tournamentsWsController = new Elysia({ prefix: '/tournaments' }).ws('/ws/:id', {
  params: t.Object({ id: t.String() }),
  open(ws) {
    const tournamentId = ws.data.params.id;
    const cookieHeader = ws.data.request.headers.get('cookie') ?? '';
    const playerId = readCookie(cookieHeader, PLAYER_COOKIE_NAME);
    const session = ws.data as TournamentSocketSession;

    void (async () => {
      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
        select: { id: true, status: true },
      });
      if (!tournament) {
        ws.send(JSON.stringify({ type: 'error', message: 'Турнир не найден' }));
        ws.close();
        return;
      }

      if (tournament.status === 'draft') {
        const viewer = playerId ? await PlayersService.findAuthenticatedById(playerId) : null;
        if (!viewer || !isStaffRole(viewer.role)) {
          ws.send(JSON.stringify({ type: 'error', message: 'Нет доступа к черновику турнира' }));
          ws.close();
          return;
        }
      }

      session.unsub = subscribeTournament(tournament.id, (payload) => {
        ws.send(JSON.stringify(payload));
      });
      ws.send(JSON.stringify({ type: 'tournament:connected', tournamentId: tournament.id }));
    })();
  },
  close(ws) {
    const session = ws.data as TournamentSocketSession;
    session.unsub?.();
  },
  message(ws, raw) {
    const msg = parseMessage(raw);
    if (msg?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  },
});

function parseMessage(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
}

function readCookie(header: string, name: string): string | null {
  const parts = header.split(';');
  for (const part of parts) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}
