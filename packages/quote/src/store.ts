/** Where counts are kept. */
export interface QuoteStore {
  /**
   * Adds `units` to a count, atomically, and returns the new total.
   *
   * @param units Negative when a claim is released.
   * @param expiresAt When the count can be deleted, in ms; never if absent.
   */
  add(key: string, units: number, expiresAt?: number): Promise<number>;
}

export interface MemoryStoreOptions {
  maxKeys?: number;
}

/** Counts in this process: lost on restart, not shared between servers. */
export function memoryStore({
  maxKeys = 100_000,
}: MemoryStoreOptions = {}): QuoteStore {
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) {
    throw new RangeError(`maxKeys must be a positive integer, got ${maxKeys}`);
  }
  const counts = new Map<string, { total: number; expiresAt: number }>();
  let nextExpiry = Number.POSITIVE_INFINITY;

  const dropExpired = () => {
    if (Date.now() < nextExpiry) return;
    nextExpiry = Number.POSITIVE_INFINITY;
    for (const [key, { expiresAt }] of counts) {
      if (expiresAt <= Date.now()) counts.delete(key);
      else nextExpiry = Math.min(nextExpiry, expiresAt);
    }
  };

  return {
    async add(key, units, expiresAt = Number.POSITIVE_INFINITY) {
      dropExpired();
      const total = Math.max(0, (counts.get(key)?.total ?? 0) + units);
      counts.delete(key);
      if (total === 0) return total;
      counts.set(key, { total, expiresAt });
      nextExpiry = Math.min(nextExpiry, expiresAt);
      if (counts.size > maxKeys) {
        counts.delete(counts.keys().next().value as string);
      }
      return total;
    },
  };
}

/** A connected `ioredis` or `redis` client. */
export type RedisClient =
  | {
      incrby(key: string, by: number): Promise<number>;
      pexpireat(key: string, ms: number): Promise<unknown>;
    }
  | {
      incrBy(key: string, by: number): Promise<number>;
      pExpireAt(key: string, ms: number): Promise<unknown>;
    };

/** Counts in Redis or Valkey, shared between servers. */
export function redisStore(
  client: RedisClient,
  prefix = "4mica:quote:",
): QuoteStore {
  const increase = (key: string, by: number) =>
    "incrBy" in client ? client.incrBy(key, by) : client.incrby(key, by);
  const expire = (key: string, at: number) =>
    "pExpireAt" in client
      ? client.pExpireAt(key, at)
      : client.pexpireat(key, at);

  return {
    async add(name, units, expiresAt) {
      const key = prefix + name;
      const total = await increase(key, units);
      try {
        if (expiresAt) await expire(key, expiresAt);
      } catch (error) {
        await increase(key, -units).catch(() => {});
        throw error;
      }
      return total;
    },
  };
}
