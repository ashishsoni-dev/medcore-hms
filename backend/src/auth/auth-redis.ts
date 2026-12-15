import { createHmac } from 'node:crypto';
import { createClient } from 'redis';
import { RATE_LIMITS, type AuthConfig } from './auth-config';

/** Fail closed: never fall back to anonymous Redis or in-memory sessions. */
export async function connectAuthRedis(config: AuthConfig) {
  const client = createClient({
    url: config.redisUrl,
    socket: { connectTimeout: 5000, reconnectStrategy: false },
    disableOfflineQueue: true,
  });
  // Redis errors may contain connection metadata. Callers receive a sanitized failure.
  client.on('error', () => {
    /* no credential-bearing diagnostics */
  });
  try {
    await client.connect();
    if ((await client.ping()) !== 'PONG') throw new Error('Redis ping failed');
    return client;
  } catch {
    if (client.isOpen) client.destroy();
    throw new Error('Authentication Redis connection failed');
  }
}

export type AuthRedisClient = Awaited<ReturnType<typeof connectAuthRedis>>;
export type RateBucket = keyof typeof RATE_LIMITS;

export function rateKey(
  config: AuthConfig,
  bucket: RateBucket,
  subject: string,
): string {
  if (
    (bucket !== 'auth' && bucket !== 'api') ||
    typeof subject !== 'string' ||
    !subject ||
    subject.length > 128
  ) {
    throw new Error('Invalid rate-limit subject');
  }
  const digest = createHmac('sha256', config.challengeSecret)
    .update(`medcore:rate:v1:${bucket}:${subject}`)
    .digest('hex');
  return `medcore:auth:rate:${bucket}:${digest}`;
}

// Fixed window starting with the first request. INCR and expiry are atomic.
// Stop incrementing at limit + 1 to bound the counter during a flood.
const TAKE_RATE = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count < tonumber(ARGV[1]) + 1 then
  count = redis.call('INCR', KEYS[1])
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  ttl = tonumber(ARGV[2])
end
return {count, ttl}
`;

export interface RateDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export async function takeRateLimit(
  client: AuthRedisClient,
  config: AuthConfig,
  bucket: RateBucket,
  subject: string,
): Promise<RateDecision> {
  const key = rateKey(config, bucket, subject);
  const { limit, windowSeconds } = RATE_LIMITS[bucket];
  try {
    const result = await client.eval(TAKE_RATE, {
      keys: [key],
      arguments: [String(limit), String(windowSeconds)],
    });
    if (!Array.isArray(result) || result.length !== 2)
      throw new Error('Unexpected Redis reply');
    const [count, ttl] = result;
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      typeof ttl !== 'number' ||
      !Number.isSafeInteger(ttl) ||
      ttl < 0 ||
      ttl > windowSeconds
    ) {
      throw new Error('Unexpected Redis reply');
    }
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: Math.max(1, ttl),
    };
  } catch {
    throw new Error('Authentication rate-limit service unavailable');
  }
}
