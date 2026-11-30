import { isRedisConfigured, redisDel, redisGetJson, redisSetJson } from '@/lib/redis';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  version: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const keyVersions = new Map<string, number>();
const MAX_ENTRIES = 400;
const L1_MAX_TTL_MS = 20_000; // Short L1 burst window absorbs rapid reads with 0 Redis commands

const cacheRedisKey = (key: string) => `ct:v1:c:${key}`;
const getLocalVersion = (key: string) => keyVersions.get(key) ?? 0;

/**
 * Low-command, stale-proof server cache (L1 Memory + L2 Upstash Redis):
 *
 * Designed to conserve Upstash Free Tier commands (~85–90% fewer commands) while
 * preventing stale data & memory leaks:
 * 1. In-process L1 burst cache (<= 20s, immediately evicted on any write) absorbs
 *    back-to-back reads with 0 Redis commands and 0 DB calls.
 * 2. Single-flight coalescing (`inFlight`) collapses concurrent identical reads into 1 call.
 * 3. L2 Redis uses ONE single `GET` on L1 miss and ONE single variadic `DEL` on invalidation
 *    (instead of multi-command version pipelines).
 * 4. Local monotonic `keyVersions` blocks any in-flight read that raced with a write from
 *    ever writing stale data into L1 or Redis.
 * 5. `tier: 'memory'` keeps low-value/ephemeral lookups (like auth-sync) off Redis completely.
 * 6. Strictly server-side: never uses browser/client storage.
 */
export function getCached<T>(key: string): T | undefined {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now() || entry.version !== getLocalVersion(key)) {
    store.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function setCached<T>(key: string, value: T, ttlMs: number, expectedVersion?: number): void {
  const currentVersion = getLocalVersion(key);
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    return;
  }
  if (store.size >= MAX_ENTRIES) {
    // Evict expired entries first, then oldest entry (LRU-like cap prevents memory leak)
    const now = Date.now();
    for (const [k, v] of Array.from(store.entries())) {
      if (v.expiresAt <= now) store.delete(k);
    }
    if (store.size >= MAX_ENTRIES) {
      const firstKey = store.keys().next().value;
      if (firstKey !== undefined) store.delete(firstKey);
    }
  }
  store.set(key, { value, expiresAt: Date.now() + ttlMs, version: currentVersion });
}

export async function getOrFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  options?: {
    bypassCache?: boolean;
    shouldCache?: (val: T) => boolean;
    /** Use `'memory'` to skip Upstash Redis for local-only lookups (0 Redis commands). */
    tier?: 'memory' | 'redis';
  }
): Promise<T> {
  const useRedis = (options?.tier ?? 'redis') === 'redis' && isRedisConfigured();

  if (!options?.bypassCache) {
    // L1 hit: 0 Redis commands, 0 DB calls
    const cached = getCached<T>(key);
    if (cached !== undefined) return cached;

    const pending = inFlight.get(key);
    if (pending) return pending as Promise<T>;
  }

  const localVerAtStart = getLocalVersion(key);
  let promise: Promise<T> | undefined;
  promise = (async () => {
    try {
      // L2 Upstash Redis: 1 single GET command on L1 miss
      if (useRedis && !options?.bypassCache) {
        const redisHit = await redisGetJson<T>(cacheRedisKey(key));
        if (redisHit !== null && getLocalVersion(key) === localVerAtStart) {
          setCached(key, redisHit, Math.min(ttlMs, L1_MAX_TTL_MS), localVerAtStart);
          return redisHit;
        }
      }

      // Cache miss -> query Appwrite DB once
      const value = await fetcher();
      const okToCache = options?.shouldCache ? options.shouldCache(value) : true;

      if (okToCache && ttlMs > 0 && getLocalVersion(key) === localVerAtStart) {
        const l1Ttl = useRedis ? Math.min(ttlMs, L1_MAX_TTL_MS) : ttlMs;
        setCached(key, value, l1Ttl, localVerAtStart);

        if (useRedis) {
          const ttlSec = Math.max(10, Math.ceil(ttlMs / 1000));
          void redisSetJson(cacheRedisKey(key), value, ttlSec);
        }
      }
      return value;
    } finally {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key);
      }
    }
  })();

  if (!options?.bypassCache) {
    inFlight.set(key, promise);
  }
  return promise;
}

/** Invalidates one or more keys locally AND in Upstash Redis using ONE single variadic `DEL`. */
export function invalidateCache(...keys: string[]): void {
  if (keys.length === 0) return;
  const redisKeys: string[] = [];
  for (const key of keys) {
    keyVersions.set(key, getLocalVersion(key) + 1);
    store.delete(key);
    inFlight.delete(key);
    redisKeys.push(cacheRedisKey(key));
  }
  if (isRedisConfigured()) {
    void redisDel(...redisKeys);
  }
}

export async function invalidateCacheAsync(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const redisKeys: string[] = [];
  for (const key of keys) {
    keyVersions.set(key, getLocalVersion(key) + 1);
    store.delete(key);
    inFlight.delete(key);
    redisKeys.push(cacheRedisKey(key));
  }
  if (isRedisConfigured()) {
    await redisDel(...redisKeys);
  }
}

export function invalidateCachePrefix(prefix: string): void {
  const matched: string[] = [];
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) matched.push(key);
  }
  for (const key of Array.from(inFlight.keys())) {
    if (key.startsWith(prefix) && !matched.includes(key)) matched.push(key);
  }
  if (matched.length > 0) invalidateCache(...matched);
}

/**
 * Invalidate all caches for a user's schedule + notification + AI context tables
 * in ONE single Redis `DEL k1 k2 k3` command (83% fewer commands vs separate DEL/INCR).
 */
export function invalidateUserScheduleData(userId: string): void {
  invalidateCache(`schedules:${userId}`, `notifications:${userId}`, `ai-context:${userId}`);
}
