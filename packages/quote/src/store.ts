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

/** Counts in this process: lost on restart, not shared between servers. */
export function memoryStore(): QuoteStore {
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
      const total = (counts.get(key)?.total ?? 0) + units;
      if (total === 0) counts.delete(key);
      else counts.set(key, { total, expiresAt });
      nextExpiry = Math.min(nextExpiry, expiresAt);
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
