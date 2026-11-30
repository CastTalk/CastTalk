/**
 * Lightweight Upstash Redis REST client tuned for Free-Tier conservation & leak prevention:
 * - Zero external npm dependencies (native fetch + `/pipeline` batching).
 * - Mandatory TTL on every write (no immortal/leaking keys ever).
 * - Automatic 5-minute circuit-breaker cooldown if Upstash returns 429 / quota error,
 *   seamlessly falling back to in-process L1 + Appwrite DB without breaking requests.
 * - Supports `MGET` and variadic `DEL` to pack multi-key operations into 1 single command.
 */

const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const REDIS_TIMEOUT_MS = 2500;
const MAX_TTL_SEC = 6 * 60 * 60; // Hard 6h ceiling prevents unbounded storage growth
const COOLDOWN_MS = 5 * 60_000;

let cooldownUntil = 0;

export const isRedisConfigured = (): boolean =>
  Boolean(REDIS_URL && REDIS_TOKEN) && Date.now() >= cooldownUntil;

type RedisArg = string | number;

function tripCooldown(reason: string) {
  cooldownUntil = Date.now() + COOLDOWN_MS;
  console.warn(`[Upstash Redis] Entering 5m fallback cooldown: ${reason}`);
}

async function redisFetch<T = unknown>(path: string, body: unknown): Promise<T | null> {
  if (!isRedisConfigured()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);

  try {
    const res = await fetch(`${REDIS_URL}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REDIS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: controller.signal,
    });

    if (res.status === 429) {
      tripCooldown('HTTP 429 rate/quota limit');
      return null;
    }
    if (!res.ok) {
      console.warn(`[Upstash Redis] HTTP ${res.status} on ${path}`);
      return null;
    }

    return (await res.json()) as T;
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      console.warn('[Upstash Redis] Request failed:', err?.message || err);
    } else {
      console.warn('[Upstash Redis] Request timed out');
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function redisCommand<T = unknown>(...args: RedisArg[]): Promise<T | null> {
  const data = await redisFetch<{ result?: T; error?: string }>('', args);
  if (!data || data.error) {
    if (data?.error) {
      if (/max daily|limit exceeded|quota|OOM/i.test(data.error)) {
        tripCooldown(data.error);
      } else {
        console.warn('[Upstash Redis] Command error:', data.error);
      }
    }
    return null;
  }
  return (data.result ?? null) as T | null;
}

export async function redisPipeline(commands: RedisArg[][]): Promise<Array<unknown> | null> {
  if (commands.length === 0) return [];
  const data = await redisFetch<Array<{ result?: unknown; error?: string }>>('/pipeline', commands);
  if (!Array.isArray(data)) return null;
  return data.map((item) => {
    if (item?.error && /max daily|limit exceeded|quota|OOM/i.test(item.error)) {
      tripCooldown(item.error);
    }
    return item && !item.error ? (item.result ?? null) : null;
  });
}

export async function redisGetJson<T>(key: string): Promise<T | null> {
  const raw = await redisCommand<string>('GET', key);
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Single-command multi-key read (`MGET k1 k2 ...`) -> 1 Upstash command total. */
export async function redisMGetJson<T = unknown>(...keys: string[]): Promise<Array<T | null>> {
  if (keys.length === 0) return [];
  const raw = await redisCommand<Array<string | null>>('MGET', ...keys);
  if (!Array.isArray(raw)) return keys.map(() => null);
  return raw.map((item) => {
    if (typeof item !== 'string') return null;
    try {
      return JSON.parse(item) as T;
    } catch {
      return null;
    }
  });
}

/** Always sets an explicit `EX` TTL (clamped to MAX_TTL_SEC) so no key can leak storage. */
export async function redisSetJson(key: string, value: unknown, ttlSec: number): Promise<boolean> {
  const safeTtl = Math.min(MAX_TTL_SEC, Math.max(5, Math.ceil(ttlSec || 300)));
  const payload = JSON.stringify(value);
  const res = await redisCommand<string>('SET', key, payload, 'EX', safeTtl);
  return res === 'OK';
}

/** Variadic `DEL k1 k2 ...` -> 1 single Upstash command regardless of key count. */
export async function redisDel(...keys: string[]): Promise<boolean> {
  if (keys.length === 0) return true;
  const res = await redisCommand<number>('DEL', ...keys);
  return res !== null;
}

export async function redisHSetJson(
  hashKey: string,
  field: string,
  value: unknown,
  ttlSec = MAX_TTL_SEC
): Promise<boolean> {
  const safeTtl = Math.min(MAX_TTL_SEC, Math.max(60, Math.ceil(ttlSec)));
  const res = await redisPipeline([
    ['HSET', hashKey, field, JSON.stringify(value)],
    ['EXPIRE', hashKey, safeTtl],
  ]);
  return res !== null;
}

export async function redisHGetAllJson<T>(hashKey: string): Promise<Record<string, T> | null> {
  const raw = await redisCommand<string[] | Record<string, string>>('HGETALL', hashKey);
  if (!raw) return null;

  const out: Record<string, T> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length - 1; i += 2) {
      const k = raw[i];
      const v = raw[i + 1];
      try {
        out[k] = JSON.parse(v) as T;
      } catch {
        // skip malformed entry
      }
    }
    return out;
  }

  for (const [k, v] of Object.entries(raw)) {
    try {
      out[k] = JSON.parse(v) as T;
    } catch {
      // skip malformed entry
    }
  }
  return out;
}
