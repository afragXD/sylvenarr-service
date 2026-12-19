import type { BattleSummary } from './engine';

export const MAX_SPECTATORS_PER_MATCH = 200;
const SPECTATOR_COUNT_THROTTLE_MS = 1200;

export type BattleSubscriberRole = 'participant' | 'spectator';

/** Мета итога в кадре battle:ended — чтобы клиент не ждал отдельный GET. */
export type BattleEndedMeta = {
  readonly durationSeconds: number | null;
  readonly ratings: ReadonlyArray<{
    readonly playerId: string;
    readonly ptsBefore: number;
    readonly ptsAfter: number;
    readonly ptsDelta: number;
  }>;
};

export type BattleHubPayload =
  | {
      readonly type: 'battle:state' | 'battle:ended';
      readonly battle: BattleSummary;
      readonly resultMeta?: BattleEndedMeta;
    }
  | {
      readonly type: 'battle:spectators';
      readonly count: number;
    }
  | {
      readonly type: 'match:draft-updated';
    };

type Listener = (payload: BattleHubPayload) => void;

type RoomSubscriber = {
  readonly role: BattleSubscriberRole;
  readonly listener: Listener;
};

type RoomEntry = {
  readonly subscribers: Set<RoomSubscriber>;
  spectatorNotifyTimer: ReturnType<typeof setTimeout> | null;
};

const rooms = new Map<string, RoomEntry>();

function countSpectators(entry: RoomEntry): number {
  let count = 0;
  for (const sub of entry.subscribers) {
    if (sub.role === 'spectator') {
      count += 1;
    }
  }
  return count;
}

function broadcastToRoom(entry: RoomEntry, payload: BattleHubPayload): void {
  for (const sub of entry.subscribers) {
    try {
      sub.listener(payload);
    } catch {
      /* ignore broken sockets */
    }
  }
}

function scheduleSpectatorCountBroadcast(matchId: string): void {
  const entry = rooms.get(matchId);
  if (!entry || entry.spectatorNotifyTimer) {
    return;
  }
  entry.spectatorNotifyTimer = setTimeout(() => {
    const current = rooms.get(matchId);
    if (!current) {
      return;
    }
    current.spectatorNotifyTimer = null;
    broadcastToRoom(current, {
      type: 'battle:spectators',
      count: countSpectators(current),
    });
  }, SPECTATOR_COUNT_THROTTLE_MS);
}

/**
 * Текущее число подключённых зрителей матча.
 */
export function getSpectatorCount(matchId: string): number {
  const entry = rooms.get(matchId);
  return entry ? countSpectators(entry) : 0;
}

/**
 * Счётчики зрителей для набора матчей.
 */
export function getSpectatorCounts(matchIds: ReadonlyArray<string>): Map<string, number> {
  const result = new Map<string, number>();
  for (const matchId of matchIds) {
    result.set(matchId, getSpectatorCount(matchId));
  }
  return result;
}

/**
 * In-process fan-out для WebSocket комнат матча (участники + зрители).
 * Возвращает null, если превышен лимит зрителей на матч.
 */
export function subscribeBattle(
  matchId: string,
  listener: Listener,
  role: BattleSubscriberRole = 'participant'
): (() => void) | null {
  let entry = rooms.get(matchId);
  if (!entry) {
    entry = { subscribers: new Set(), spectatorNotifyTimer: null };
    rooms.set(matchId, entry);
  }
  if (role === 'spectator' && countSpectators(entry) >= MAX_SPECTATORS_PER_MATCH) {
    return null;
  }

  const subscriber: RoomSubscriber = { role, listener };
  entry.subscribers.add(subscriber);

  if (role === 'spectator') {
    scheduleSpectatorCountBroadcast(matchId);
  }

  return () => {
    const current = rooms.get(matchId);
    if (!current) {
      return;
    }
    current.subscribers.delete(subscriber);
    if (current.subscribers.size === 0) {
      if (current.spectatorNotifyTimer) {
        clearTimeout(current.spectatorNotifyTimer);
        current.spectatorNotifyTimer = null;
      }
      rooms.delete(matchId);
      return;
    }
    if (role === 'spectator') {
      scheduleSpectatorCountBroadcast(matchId);
    }
  };
}

/**
 * Рассылает снимок боя подписчикам комнаты.
 * Зрителям отдаётся spectatorBattle (если передан) для защиты от подсказок.
 */
export function publishBattle(
  matchId: string,
  type: 'battle:state' | 'battle:ended',
  battle: BattleSummary,
  resultMeta?: BattleEndedMeta,
  spectatorBattle?: BattleSummary
): void {
  const entry = rooms.get(matchId);
  if (!entry) {
    return;
  }
  const participantPayload: BattleHubPayload = resultMeta
    ? { type, battle, resultMeta }
    : { type, battle };
  const spectatorPayload: BattleHubPayload = spectatorBattle
    ? resultMeta
      ? { type, battle: spectatorBattle, resultMeta }
      : { type, battle: spectatorBattle }
    : participantPayload;

  for (const sub of entry.subscribers) {
    try {
      sub.listener(sub.role === 'spectator' ? spectatorPayload : participantPayload);
    } catch {
      /* ignore broken sockets */
    }
  }
}

/**
 * Уведомляет подписчиков комнаты об обновлении драфта (пик, пресет, перестановка).
 */
export function publishDraftUpdated(matchId: string): void {
  const entry = rooms.get(matchId);
  if (!entry) {
    return;
  }
  broadcastToRoom(entry, { type: 'match:draft-updated' });
}
