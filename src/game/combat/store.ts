import { RedisClient } from 'bun';

import { config } from '../../config';
import { migrateLegacyTeamGold } from '../economy';
import type { BattleState } from './types';

const BATTLE_TTL_SECONDS = 60 * 60 * 6;

export interface BattleStore {
  get(matchId: string): Promise<BattleState | null>;
  set(state: BattleState): Promise<void>;
  delete(matchId: string): Promise<void>;
}

const memory = new Map<string, string>();

function normalizeBattleState(state: BattleState): BattleState {
  state.delayedPhase = state.delayedPhase ?? false;
  migrateLegacyTeamGold(state);
  return state;
}

class MemoryBattleStore implements BattleStore {
  async get(matchId: string): Promise<BattleState | null> {
    const raw = memory.get(matchId);
    return raw ? normalizeBattleState(JSON.parse(raw) as BattleState) : null;
  }

  async set(state: BattleState): Promise<void> {
    memory.set(state.matchId, JSON.stringify(state));
  }

  async delete(matchId: string): Promise<void> {
    memory.delete(matchId);
  }
}

class RedisBattleStore implements BattleStore {
  private readonly redis: RedisClient;

  constructor(redisUrl: string) {
    this.redis = new RedisClient(redisUrl, { maxRetries: 2 });
  }

  private key(matchId: string): string {
    return `sylvenarr:battle:${matchId}`;
  }

  async get(matchId: string): Promise<BattleState | null> {
    const raw = await this.redis.get(this.key(matchId));
    return raw ? normalizeBattleState(JSON.parse(raw) as BattleState) : null;
  }

  async set(state: BattleState): Promise<void> {
    await this.redis.send('SET', [
      this.key(state.matchId),
      JSON.stringify(state),
      'EX',
      String(BATTLE_TTL_SECONDS),
    ]);
  }

  async delete(matchId: string): Promise<void> {
    await this.redis.del(this.key(matchId));
  }
}

let store: BattleStore | null = null;

/**
 * Store боя: Redis если есть REDIS_URL, иначе память процесса.
 */
export function getBattleStore(): BattleStore {
  if (store) {
    return store;
  }
  if (config.REDIS_URL) {
    store = new RedisBattleStore(config.REDIS_URL);
    return store;
  }
  store = new MemoryBattleStore();
  return store;
}

/** Только для тестов. */
export function resetBattleStoreForTests(): void {
  memory.clear();
  store = new MemoryBattleStore();
}
