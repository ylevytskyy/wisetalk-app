import { createHash, randomUUID } from 'node:crypto';
import type { Valkey } from '@wisetalk/server-kernel';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export interface EdgeRateLimitOptions {
  enabled?: boolean;
  linkCompletePerMin?: number;
  apiPerMin?: number;
  windowSec?: number;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = math.max(1, math.ceil(window / 1000))
  if #oldest >= 2 then
    retry = math.max(1, math.ceil((tonumber(oldest[2]) + window - now) / 1000))
  end
  return {0, retry}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

/**
 * Sliding-window rate limiter backed by Valkey when configured, with a bounded in-memory fallback for unit tests.
 */
export class EdgeRateLimiter {
  private readonly memory = new Map<string, number[]>();

  constructor(private readonly valkey?: Valkey) {}

  async check(bucket: string, key: string, limit: number, windowSec = 60, nowMs = Date.now()): Promise<RateLimitResult> {
    if (limit <= 0) return { allowed: false, retryAfterSec: windowSec };
    const windowMs = windowSec * 1000;
    const hashedKey = createHash('sha256').update(`edge-rl:${bucket}:${key}`).digest('hex').slice(0, 32);
    const fullKey = `edge:rl:${bucket}:${hashedKey}`;

    if (this.valkey !== undefined) {
      const member = `${nowMs}:${randomUUID()}`;
      const res = (await this.valkey.eval(SLIDING_WINDOW_LUA, 1, fullKey, nowMs, windowMs, limit, member)) as [number, number];
      return { allowed: res[0] === 1, retryAfterSec: res[1] };
    }

    const cutoff = nowMs - windowMs;
    const timestamps = (this.memory.get(fullKey) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((timestamps[0]! + windowMs - nowMs) / 1000));
      this.memory.set(fullKey, timestamps);
      return { allowed: false, retryAfterSec };
    }
    timestamps.push(nowMs);
    this.memory.set(fullKey, timestamps);
    if (this.memory.size > 10_000) {
      const firstKey = this.memory.keys().next().value;
      if (firstKey !== undefined) this.memory.delete(firstKey);
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}

function classifyRoute(method: string, path: string): { bucket: string; kind: 'linkComplete' | 'api' } | undefined {
  if (method === 'POST' && /^\/v1\/devices\/link\/sessions\/[^/]+\/complete$/.test(path)) {
    return { bucket: 'link-complete', kind: 'linkComplete' };
  }
  if (method === 'POST' && path === '/v1/echo') {
    return { bucket: 'echo', kind: 'linkComplete' };
  }
  if (
    (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
    (path.startsWith('/v1/conversations') ||
      path.startsWith('/v1/keys') ||
      path.startsWith('/v1/contacts') ||
      path.startsWith('/v1/media') ||
      path.startsWith('/v1/transfers') ||
      path.startsWith('/v1/groups') ||
      path.startsWith('/v1/calls'))
  ) {
    return { bucket: 'api-write', kind: 'api' };
  }
  return undefined;
}

export function edgeRateLimitMiddleware(
  limiter: EdgeRateLimiter,
  options: EdgeRateLimitOptions = {},
): (
  req: { method: string; path: string; ip?: string; socket?: { remoteAddress?: string } },
  res: { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } },
  next: (err?: unknown) => void,
) => void {
  const enabled = options.enabled ?? true;
  const linkCompleteLimit = options.linkCompletePerMin ?? 60;
  const apiLimit = options.apiPerMin ?? 600;
  const windowSec = options.windowSec ?? 60;

  return (req, res, next) => {
    if (!enabled) {
      next();
      return;
    }
    const route = classifyRoute(req.method, req.path);
    if (route === undefined) {
      next();
      return;
    }
    const clientIp = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const limit = route.kind === 'linkComplete' ? linkCompleteLimit : apiLimit;
    void limiter
      .check(route.bucket, clientIp, limit, windowSec)
      .then((result) => {
        if (!result.allowed) {
          res.setHeader('Retry-After', String(result.retryAfterSec));
          res.status(429).json({ statusCode: 429, code: 'RATE_LIMITED', message: 'too many requests' });
          return;
        }
        next();
      })
      .catch(() => {
        // Fail open on transient Valkey hiccup rather than taking down all API traffic; readiness probe surfaces Valkey outages.
        next();
      });
  };
}
