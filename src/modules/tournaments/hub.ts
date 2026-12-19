export type TournamentHubPayload = {
  readonly type: 'tournament:updated';
  readonly tournamentId: string;
  readonly launchedMatchId?: string | null;
};

type Listener = (payload: TournamentHubPayload) => void;

const rooms = new Map<string, Set<Listener>>();

/**
 * Подписка на live-обновления сетки и расписания турнира.
 */
export function subscribeTournament(tournamentId: string, listener: Listener): () => void {
  let set = rooms.get(tournamentId);
  if (!set) {
    set = new Set();
    rooms.set(tournamentId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      rooms.delete(tournamentId);
    }
  };
}

/**
 * Рассылает подписчикам уведомление об изменении состояния турнира.
 */
export function publishTournamentUpdated(
  tournamentId: string,
  launchedMatchId?: string | null
): void {
  const set = rooms.get(tournamentId);
  if (!set) {
    return;
  }
  const payload: TournamentHubPayload = {
    type: 'tournament:updated',
    tournamentId,
    ...(launchedMatchId !== undefined ? { launchedMatchId } : {}),
  };
  for (const listener of set) {
    try {
      listener(payload);
    } catch {
      /* ignore broken sockets */
    }
  }
}
