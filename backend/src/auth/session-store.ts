import { randomUUID } from 'node:crypto';
import { REFRESH_TOKEN_SECONDS, type AuthConfig } from './auth-config';
import { isAuthId, newOpaqueSecret } from './auth-secrets';
import {
  MAX_REFRESH_GENERATION,
  RefreshCredentials,
} from './refresh-credential';

const SESSION_MS = REFRESH_TOKEN_SECONDS * 1000;

/** Minimal compatible subset of the node-redis client used by auth-redis.ts. */
export interface SessionRedis {
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown>;
}

export interface SessionMetadata {
  userId: string;
  sessionId: string;
  // One server-generated device login/family identifier, stable across rotations.
  deviceId: string;
  familyId: string;
  createdAtMs: number;
  expiresAtMs: number;
  lastSeenAtMs: number;
  generation: number;
}

export interface RefreshGrant {
  session: SessionMetadata;
  refreshToken: string;
}

export type RefreshRotation =
  | { status: 'rotated'; grant: RefreshGrant }
  | { status: 'invalid' }
  | { status: 'reuse-detected'; userId: string; sessionId: string };

export function sessionEpochKey(userId: string): string {
  if (!isAuthId(userId)) throw new Error('Invalid session identity');
  return `medcore:auth:epoch:{${userId}}`;
}

export function sessionKey(userId: string, sessionId: string): string {
  if (!isAuthId(userId) || !isAuthId(sessionId))
    throw new Error('Invalid session identity');
  return `medcore:auth:rt:{${userId}}:${sessionId}`;
}

// Each operation is atomic on Redis. Both keys share the same cluster hash tag.
// No token history, scans, unbounded sets or sliding session extensions.
// ARGV: operation, lifetime(ms), max generation, ...operation-specific inputs.
const SESSION_SCRIPT = `
local op = ARGV[1]
local lifetime = tonumber(ARGV[2])
local maxGeneration = tonumber(ARGV[3])
local epochKey = KEYS[1]
if op == 'revoke_all' then
  redis.call('DEL', epochKey)
  return {'ok'}
end
local key = KEYS[2]
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local function text(n) return string.format('%.0f', n) end
local function digestValid(s)
  return s and #s == 64 and string.match(s, '^[0-9a-f]+$') ~= nil
end
local function epochValid(s)
  return s and #s == 43 and string.match(s, '^[A-Za-z0-9_-]+$') ~= nil
end
local function result(created, expires, seen, generation)
  return {'ok', text(created), text(expires), text(seen), text(generation)}
end
if op == 'create' then
  if redis.call('EXISTS', key) ~= 0 then return {'collision'} end
  local proposedEpoch, digest = ARGV[4], ARGV[5]
  if not epochValid(proposedEpoch) or not digestValid(digest) then return {'invalid'} end
  local epoch = redis.call('GET', epochKey)
  local expires = now + lifetime
  if not epoch then
    epoch = proposedEpoch
    redis.call('SET', epochKey, epoch, 'PXAT', text(expires))
  else
    if not epochValid(epoch) then return {'invalid'} end
    local ttl = redis.call('PTTL', epochKey)
    if ttl < 0 or ttl > lifetime then return {'invalid'} end
    if ttl < lifetime then redis.call('PEXPIREAT', epochKey, text(expires)) end
  end
  redis.call('HSET', key, 'schema', '1', 'epoch', epoch, 'status', 'active',
    'generation', '1', 'digest', digest, 'createdAt', text(now),
    'expiresAt', text(expires), 'lastSeenAt', text(now))
  redis.call('PEXPIREAT', key, text(expires))
  return result(now, expires, now, 1)
end
local epoch = redis.call('GET', epochKey)
if not epochValid(epoch) or redis.call('PTTL', epochKey) < 0 then return {'invalid'} end
local values = redis.call('HMGET', key, 'schema', 'epoch', 'status', 'generation',
  'digest', 'createdAt', 'expiresAt', 'lastSeenAt')
local generation, created, expires, seen = tonumber(values[4]), tonumber(values[6]), tonumber(values[7]), tonumber(values[8])
local ttl = redis.call('PTTL', key)
if values[1] ~= '1' or values[2] ~= epoch or values[3] ~= 'active' or
   not generation or generation < 1 or generation > maxGeneration or generation ~= math.floor(generation) or
   not digestValid(values[5]) or not created or not expires or not seen or
   created <= 0 or expires - created ~= lifetime or seen < created or seen >= expires or
   now < seen or now >= expires or ttl < 0 or ttl > lifetime then
  return {'invalid'}
end
local function revoke(reason)
  redis.call('HSET', key, 'status', reason, 'revokedAt', text(now))
  if reason == 'reused' then redis.call('HSET', key, 'reuseDetectedAt', text(now)) end
  redis.call('HDEL', key, 'digest')
end
if op == 'inspect' then return result(created, expires, seen, generation) end
if op == 'revoke' then
  revoke('revoked')
  return {'ok'}
end
if op ~= 'rotate' and op ~= 'revoke_token' then return {'invalid'} end
-- Only an authenticated, canonical envelope reaches this branch. An invalid
-- or forged digest at the current generation must never revoke another user.
local presented = tonumber(ARGV[4])
if not presented or presented < 1 or presented > generation or not digestValid(ARGV[5]) then return {'invalid'} end
if presented < generation then
  revoke('reused')
  return {'reuse-detected'}
end
if values[5] ~= ARGV[5] then return {'invalid'} end
if op == 'revoke_token' then
  revoke('revoked')
  return {'ok'}
end
if generation >= maxGeneration or not digestValid(ARGV[6]) then
  revoke('revoked')
  return {'invalid'}
end
redis.call('HSET', key, 'generation', text(generation + 1), 'digest', ARGV[6], 'lastSeenAt', text(now))
return result(created, expires, now, generation + 1)
`;

export class SessionStore {
  private readonly credentials: RefreshCredentials;

  constructor(
    private readonly client: SessionRedis,
    config: Pick<AuthConfig, 'challengeSecret'>,
  ) {
    this.credentials = new RefreshCredentials(config.challengeSecret);
  }

  private async run(
    op: string,
    keys: string[],
    args: string[] = [],
  ): Promise<string[]> {
    try {
      const reply = await this.client.eval(SESSION_SCRIPT, {
        keys,
        arguments: [
          op,
          String(SESSION_MS),
          String(MAX_REFRESH_GENERATION),
          ...args,
        ],
      });
      if (
        !Array.isArray(reply) ||
        reply.length === 0 ||
        !reply.every((value) => typeof value === 'string')
      ) {
        throw new Error('Unexpected session reply');
      }
      return reply as string[];
    } catch {
      throw new Error('Authentication session service unavailable');
    }
  }

  private keys(userId: string, sessionId: string): string[] {
    return [sessionEpochKey(userId), sessionKey(userId, sessionId)];
  }

  private metadata(
    userId: string,
    sessionId: string,
    reply: string[],
  ): SessionMetadata {
    if (
      reply.length !== 5 ||
      reply[0] !== 'ok' ||
      !reply.slice(1).every((value) => /^[0-9]+$/.test(value))
    ) {
      throw new Error('Authentication session service unavailable');
    }
    const [createdAtMs, expiresAtMs, lastSeenAtMs, generation] = reply
      .slice(1)
      .map(Number);
    if (
      ![createdAtMs, expiresAtMs, lastSeenAtMs, generation].every(
        Number.isSafeInteger,
      ) ||
      createdAtMs <= 0 ||
      expiresAtMs - createdAtMs !== SESSION_MS ||
      lastSeenAtMs < createdAtMs ||
      lastSeenAtMs >= expiresAtMs ||
      generation < 1 ||
      generation > MAX_REFRESH_GENERATION
    ) {
      throw new Error('Authentication session service unavailable');
    }
    return {
      userId,
      sessionId,
      deviceId: sessionId,
      familyId: sessionId,
      createdAtMs,
      expiresAtMs,
      lastSeenAtMs,
      generation,
    };
  }

  /** Trusted caller only: create after successful identity and account checks. */
  async create(userId: string): Promise<RefreshGrant> {
    const sessionId = randomUUID();
    const keys = this.keys(userId, sessionId);
    const issued = this.credentials.issue(userId, sessionId, 1);
    const reply = await this.run('create', keys, [
      newOpaqueSecret(),
      issued.reference.digest,
    ]);
    const session = this.metadata(userId, sessionId, reply);
    if (session.generation !== 1)
      throw new Error('Authentication session service unavailable');
    return { session, refreshToken: issued.token };
  }

  async findActive(
    userId: string,
    sessionId: string,
  ): Promise<SessionMetadata | null> {
    if (!isAuthId(userId) || !isAuthId(sessionId)) return null;
    const reply = await this.run('inspect', this.keys(userId, sessionId));
    if (reply.length === 1 && reply[0] === 'invalid') return null;
    return this.metadata(userId, sessionId, reply);
  }

  async rotate(token: unknown): Promise<RefreshRotation> {
    const previous = this.credentials.parse(token);
    if (!previous) return { status: 'invalid' };
    const { userId, sessionId, generation, digest } = previous;
    const next =
      generation < MAX_REFRESH_GENERATION
        ? this.credentials.issue(userId, sessionId, generation + 1)
        : null;
    const reply = await this.run('rotate', this.keys(userId, sessionId), [
      String(generation),
      digest,
      next?.reference.digest ?? '',
    ]);
    if (reply.length === 1 && reply[0] === 'invalid')
      return { status: 'invalid' };
    if (reply.length === 1 && reply[0] === 'reuse-detected')
      return { status: 'reuse-detected', userId, sessionId };
    const session = this.metadata(userId, sessionId, reply);
    if (!next || session.generation !== generation + 1)
      throw new Error('Authentication session service unavailable');
    return { status: 'rotated', grant: { session, refreshToken: next.token } };
  }

  private revocationResult(reply: string[]): boolean {
    if (reply.length === 1 && reply[0] === 'invalid') return false;
    if (
      reply.length === 1 &&
      (reply[0] === 'ok' || reply[0] === 'reuse-detected')
    )
      return true;
    throw new Error('Authentication session service unavailable');
  }

  /** A valid refresh credential may revoke only its own family. */
  async revokeByRefresh(token: unknown): Promise<boolean> {
    const previous = this.credentials.parse(token);
    if (!previous) return false;
    return this.revocationResult(
      await this.run(
        'revoke_token',
        this.keys(previous.userId, previous.sessionId),
        [String(previous.generation), previous.digest],
      ),
    );
  }

  /** Trusted server-side caller only, after identity/session verification. */
  async revokeSession(userId: string, sessionId: string): Promise<boolean> {
    if (!isAuthId(userId) || !isAuthId(sessionId)) return false;
    return this.revocationResult(
      await this.run('revoke', this.keys(userId, sessionId)),
    );
  }

  /** Trusted account service only, e.g. successful password reset. */
  async revokeAll(userId: string): Promise<void> {
    const reply = await this.run('revoke_all', [sessionEpochKey(userId)]);
    if (reply.length !== 1 || reply[0] !== 'ok')
      throw new Error('Authentication session service unavailable');
  }
}
