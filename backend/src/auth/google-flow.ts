import { createHmac } from 'node:crypto';
import type { AuthConfig } from './auth-config';
import { isOpaqueSecret, newOpaqueSecret } from './auth-secrets';
import {
  GOOGLE_FLOW_SECONDS,
  GOOGLE_COMPLETE_SECONDS,
  callbackParams,
  digest,
  googleAuthorizationUrl,
  googleIdentity,
  googleLink,
  type GoogleConfig,
  type GoogleIdentity,
  type GoogleLink,
  type GooglePending,
} from './google-policy';
import { readCookie, cookieNames, type Headers } from './http-policy';

export interface GoogleRedis {
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown>;
}
export type GoogleProvider = (
  code: string,
  verifier: string,
  nonce: string,
) => Promise<GoogleIdentity | null>;
const SET = `return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2], 'NX')`;
const TAKE = `local v=redis.call('GET',KEYS[1]); if not v then return false end; local x=cjson.decode(v); if x.state~=ARGV[1] then return false end; redis.call('DEL',KEYS[1]); return v`;
const TAKE_READY = `local v=redis.call('GET',KEYS[1]); if not v then return false end; redis.call('DEL',KEYS[1]); return v`;
export function googleCookieName(config: Pick<AuthConfig, 'mode'>) {
  return `${config.mode === 'production' ? '__Host-' : ''}medcore_google`;
}
export function googleCookie(
  config: Pick<AuthConfig, 'mode'>,
  flow: string,
  seconds: number,
) {
  if (
    (flow !== '' && !isOpaqueSecret(flow)) ||
    !Number.isSafeInteger(seconds) ||
    seconds < 0 ||
    seconds > GOOGLE_FLOW_SECONDS
  )
    throw new Error('Invalid OAuth cookie');
  return `${googleCookieName(config)}=${flow}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${config.mode === 'production' ? '; Secure' : ''}`;
}
export function googleFlowCookie(
  config: Pick<AuthConfig, 'mode'>,
  headers: Headers,
): string | null {
  const v = readCookie(headers, googleCookieName(config));
  return isOpaqueSecret(v) ? v : null;
}
export function hasRefreshCookie(
  config: Pick<AuthConfig, 'mode'>,
  headers: Headers,
): boolean {
  // Treat malformed/duplicate refresh cookies as existing sessions, too.
  const raw = headers.cookie;
  if (raw === undefined) return false;
  if (typeof raw !== 'string' || raw.length > 8192) return true;
  return raw
    .split(';')
    .some((part) => part.trim().startsWith(`${cookieNames(config).refresh}=`));
}
export function googleFlowKey(
  config: Pick<AuthConfig, 'challengeSecret'>,
  flow: string,
  kind: 'pending' | 'ready',
): string {
  if (!isOpaqueSecret(flow)) throw new Error('Invalid OAuth flow');
  return `medcore:auth:google:${kind}:${createHmac('sha256', config.challengeSecret).update(flow).digest('hex')}`;
}
function parseRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
export class GoogleFlow {
  constructor(
    private readonly redis: GoogleRedis,
    private readonly auth: AuthConfig,
    readonly config: GoogleConfig,
    private readonly provider: GoogleProvider,
  ) {}
  async start(link: GoogleLink | null) {
    if (link !== null && !googleLink(link))
      throw new Error('Invalid OAuth link');
    const flow = newOpaqueSecret();
    const pending: GooglePending = {
      state: newOpaqueSecret(),
      nonce: newOpaqueSecret(),
      verifier: newOpaqueSecret(),
      link,
    };
    const result = await this.redis.eval(SET, {
      keys: [googleFlowKey(this.auth, flow, 'pending')],
      arguments: [
        JSON.stringify({ ...pending, state: digest(pending.state) }),
        String(GOOGLE_FLOW_SECONDS),
      ],
    });
    if (result !== 'OK') throw new Error('OAuth flow unavailable');
    return {
      flow,
      authorizationUrl: googleAuthorizationUrl(this.config, pending),
    };
  }
  async callback(headers: Headers, query: unknown): Promise<boolean> {
    const flow = googleFlowCookie(this.auth, headers),
      params = callbackParams(query);
    if (!flow || !params) return false;
    // Only the matching browser and exact state may atomically consume this attempt.
    const raw = await this.redis.eval(TAKE, {
      keys: [googleFlowKey(this.auth, flow, 'pending')],
      arguments: [digest(params.state)],
    });
    const pending = parseRecord(raw);
    if (
      !pending ||
      !params.code ||
      !isOpaqueSecret(pending.verifier) ||
      !isOpaqueSecret(pending.nonce) ||
      (pending.link !== null && !googleLink(pending.link))
    )
      return false;
    const identity = googleIdentity(
      await this.provider(params.code, pending.verifier, pending.nonce),
    );
    if (!identity) return false;
    const result = await this.redis.eval(SET, {
      keys: [googleFlowKey(this.auth, flow, 'ready')],
      arguments: [
        JSON.stringify({ identity, link: pending.link }),
        String(GOOGLE_COMPLETE_SECONDS),
      ],
    });
    return result === 'OK';
  }
  async complete(
    headers: Headers,
  ): Promise<{ identity: GoogleIdentity; link: GoogleLink | null } | null> {
    if (hasRefreshCookie(this.auth, headers)) return null;
    const flow = googleFlowCookie(this.auth, headers);
    if (!flow) return null;
    const raw = await this.redis.eval(TAKE_READY, {
      keys: [googleFlowKey(this.auth, flow, 'ready')],
      arguments: [],
    });
    const ready = parseRecord(raw);
    if (!ready || (ready.link !== null && !googleLink(ready.link))) return null;
    const identity = googleIdentity(ready.identity);
    return identity ? { identity, link: ready.link } : null;
  }
}
