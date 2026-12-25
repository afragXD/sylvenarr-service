import { Elysia, t } from 'elysia';

import {
  type BattleSubscriberRole,
  getBattleStore,
  getSpectatorCount,
  subscribeBattle,
  toBattleSummary,
  toSpectatorBattleSummary,
} from '../../game/combat';
import { resolveMatchRules } from '../../game/matchRules';
import { prisma } from '../../shared/db';
import { parseWsJsonFrame, resolveWsPlayerId } from '../../shared/ws/ws-utils';
import { scheduleBotIfNeeded } from './bot-runner';
import { MatchesService } from './service';

const BATTLE_ACTIONS = new Set([
  'attack',
  'defend',
  'wait',
  'skill',
  'ability',
  'move',
  'item',
  'perk_pick',
  'perk_skip',
  'fair_buy',
  'fair_sell',
  'fair_sell_all',
  'fair_stop',
]);
const ABILITY_SLOTS = new Set([1, 2, 3, 4, 5]);
const SPECTATABLE_STATUSES = new Set(['drafting', 'drafted', 'fighting', 'finished']);

type SocketSession = {
  params: { readonly id: string };
  request: Request;
  playerId?: string | null;
  matchId?: string;
  role?: BattleSubscriberRole;
  ready?: boolean;
  closed?: boolean;
  unsub?: () => void;
};

type MatchSocketLike = {
  readonly data: SocketSession;
  send: (payload: string) => unknown;
  close: () => unknown;
};

export type MatchWsLookupRow = {
  readonly hostId: string;
  readonly guestId: string | null;
  readonly status: string;
  readonly rules: unknown;
  readonly botDifficulty: string | null;
};

export type MatchWsDeps = {
  readonly findMatch?: (matchId: string) => Promise<MatchWsLookupRow | null>;
  readonly getBattleState?: (
    matchId: string
  ) => ReturnType<ReturnType<typeof getBattleStore>['get']>;
};

const defaultFindMatch = (matchId: string): Promise<MatchWsLookupRow | null> =>
  prisma.match.findUnique({
    where: { id: matchId },
    select: { hostId: true, guestId: true, status: true, rules: true, botDifficulty: true },
  });

const defaultGetBattleState = (matchId: string) => getBattleStore().get(matchId);

/**
 * Инициализация подключения к WebSocket комнаты боя с защитой от гонки `open` / `close`.
 */
export function handleMatchWsOpen(ws: MatchSocketLike, deps: MatchWsDeps = {}): void {
  const matchId = ws.data.params.id;
  const playerId = resolveWsPlayerId(ws.data.request);
  const session = ws.data;
  session.matchId = matchId;
  session.playerId = playerId;
  session.closed = false;
  const findMatch = deps.findMatch ?? defaultFindMatch;
  const loadBattleState = deps.getBattleState ?? defaultGetBattleState;

  void (async () => {
    try {
      const match = await findMatch(matchId);
      if (session.closed) {
        return;
      }
      if (!match) {
        ws.send(JSON.stringify({ type: 'error', message: 'Матч не найден' }));
        ws.close();
        return;
      }

      const isParticipant = Boolean(
        playerId && (match.hostId === playerId || match.guestId === playerId)
      );
      let role: BattleSubscriberRole = 'participant';

      if (!isParticipant) {
        const rules = resolveMatchRules(match.rules);
        if (!rules.spectatorsAllowed || !SPECTATABLE_STATUSES.has(match.status)) {
          ws.send(JSON.stringify({ type: 'error', message: 'Наблюдение за этим боем недоступно' }));
          ws.close();
          return;
        }
        role = 'spectator';
      }

      const unsub = subscribeBattle(
        matchId,
        (payload) => {
          if (!session.closed) {
            ws.send(JSON.stringify(payload));
          }
        },
        role
      );
      if (!unsub) {
        ws.send(
          JSON.stringify({ type: 'error', message: 'Достигнут лимит зрителей для этого боя' })
        );
        ws.close();
        return;
      }
      if (session.closed) {
        unsub();
        return;
      }

      session.role = role;
      session.unsub = unsub;
      session.ready = true;

      ws.send(
        JSON.stringify({
          type: 'battle:spectators',
          count: getSpectatorCount(matchId),
        })
      );

      const state = await loadBattleState(matchId);
      if (session.closed) {
        return;
      }
      if (state) {
        ws.send(
          JSON.stringify({
            type: state.outcome === 'ongoing' ? 'battle:state' : 'battle:ended',
            battle: role === 'spectator' ? toSpectatorBattleSummary(state) : toBattleSummary(state),
          })
        );
      }
      if (
        role === 'participant' &&
        match.botDifficulty &&
        (match.status === 'drafting' || match.status === 'fighting')
      ) {
        void scheduleBotIfNeeded(matchId);
      }
    } catch {
      if (!session.closed) {
        ws.send(JSON.stringify({ type: 'error', message: 'Внутренняя ошибка соединения' }));
        ws.close();
      }
    }
  })();
}

/**
 * Закрытие WebSocket комнаты боя с отменой подписки и блокировкой отложенных `await`.
 */
export function handleMatchWsClose(ws: MatchSocketLike): void {
  const session = ws.data;
  session.closed = true;
  session.ready = false;
  const unsub = session.unsub;
  session.unsub = undefined;
  unsub?.();
}

/**
 * WebSocket комнаты боя: /matches/ws/:id
 * Участники шлют action / surrender / draw-*; зрители — только ping (read-only).
 * Сервер пушит battle:state / battle:ended / battle:spectators / match:draft-updated.
 */
export const matchesWsController = new Elysia({ prefix: '/matches' }).ws('/ws/:id', {
  params: t.Object({ id: t.String() }),
  open(ws) {
    handleMatchWsOpen(ws as unknown as MatchSocketLike);
  },
  close(ws) {
    handleMatchWsClose(ws as unknown as MatchSocketLike);
  },
  message(ws, raw) {
    const session = ws.data as SocketSession;
    if (session.closed) {
      return;
    }
    const message = parseWsJsonFrame(raw);
    if (!message) {
      ws.send(JSON.stringify({ type: 'error', message: 'Некорректный кадр' }));
      return;
    }
    if (message.type === 'ping' || message.type === 'join') {
      if (message.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
      return;
    }
    if (!session.ready || !session.matchId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Соединение ещё не готово' }));
      return;
    }
    if (session.role !== 'participant' || !session.playerId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Режим зрителя: действия недоступны' }));
      return;
    }
    void handleBattleMessage(ws, session.matchId, session.playerId, message);
  },
});

async function handleBattleMessage(
  ws: { send: (data: string) => unknown },
  matchId: string,
  playerId: string,
  message: Record<string, unknown>
): Promise<void> {
  const fail = (text: string) => {
    ws.send(JSON.stringify({ type: 'error', message: text }));
  };

  if (message.type === 'action') {
    const action = message.action;
    if (
      typeof message.unitId !== 'string' ||
      typeof action !== 'string' ||
      !BATTLE_ACTIONS.has(action)
    ) {
      fail('Некорректное действие');
      return;
    }
    const slot = message.slot;
    if (slot !== undefined && (typeof slot !== 'number' || !ABILITY_SLOTS.has(slot))) {
      fail('Некорректный слот способности');
      return;
    }
    const result = await MatchesService.battleAction({
      matchId,
      playerId,
      unitId: message.unitId,
      action: action as
        | 'attack'
        | 'defend'
        | 'wait'
        | 'skill'
        | 'ability'
        | 'move'
        | 'item'
        | 'perk_pick'
        | 'perk_skip'
        | 'fair_buy'
        | 'fair_sell'
        | 'fair_sell_all'
        | 'fair_stop',
      targetId: typeof message.targetId === 'string' ? message.targetId : undefined,
      slot: typeof slot === 'number' ? (slot as 1 | 2 | 3 | 4 | 5) : undefined,
      choice: typeof message.choice === 'string' ? message.choice : undefined,
      itemCode: typeof message.itemCode === 'number' ? message.itemCode : undefined,
      perkId: typeof message.perkId === 'string' ? message.perkId : undefined,
    });
    if (!result.ok) {
      fail(result.message);
    }
    return;
  }

  if (message.type === 'surrender') {
    const result = await MatchesService.surrenderMatch({ matchId, playerId });
    if (!result.ok) {
      fail(result.message);
    }
    return;
  }

  if (
    message.type === 'draw-offer' ||
    message.type === 'draw-accept' ||
    message.type === 'draw-decline'
  ) {
    const call =
      message.type === 'draw-offer'
        ? MatchesService.offerDraw
        : message.type === 'draw-accept'
          ? MatchesService.acceptDraw
          : MatchesService.declineDraw;
    const result = await call({ matchId, playerId });
    if (!result.ok) {
      fail(result.message);
    }
    return;
  }

  fail('Неизвестный кадр');
}
