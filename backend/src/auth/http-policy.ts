import { createHmac, timingSafeEqual } from 'node:crypto';
import { isOpaqueSecret, newOpaqueSecret } from './auth-secrets';
import { RefreshCredentials } from './refresh-credential';
import type { AuthConfig } from './auth-config';

export const CSRF_SECONDS = 30 * 60;
export type Headers = Record<string, string | string[] | undefined>;
export interface AuthRequest {
  headers: Headers;
  method: string;
  path: string;
  socket: { remoteAddress?: string };
  authContext?: { ip: string; requestId: string };
}
export interface AuthResponse {
  setHeader(name: string, value: string | string[]): void;
  status(code: number): AuthResponse;
  json(value: unknown): void;
}
export function header(headers: Headers, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}
export function readCookie(headers: Headers, name: string): string | null {
  const raw = header(headers, 'cookie');
  if (!raw || raw.length > 8192) return null;
  const values = raw
    .split(';')
    .map((v) => v.trim())
    .filter((v) => v.startsWith(`${name}=`));
  if (values.length !== 1) return null;
  const value = values[0].slice(name.length + 1);
  return /^[A-Za-z0-9_.-]{1,220}$/.test(value) ? value : null;
}
export function bearer(headers: Headers): string | null {
  const raw = header(headers, 'authorization');
  return raw &&
    raw.length <= 4103 &&
    /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw)
    ? raw.slice(7)
    : null;
}
export function cookieNames(config: Pick<AuthConfig, 'mode'>) {
  const prefix = config.mode === 'production' ? '__Host-' : '';
  return { refresh: `${prefix}medcore_refresh`, flow: `${prefix}medcore_csrf` };
}
export function authCookie(
  config: Pick<AuthConfig, 'mode'>,
  name: string,
  value: string,
  maxAge: number,
): string {
  if (
    !Object.values(cookieNames(config)).includes(name) ||
    (value && !/^[A-Za-z0-9_.-]{1,220}$/.test(value)) ||
    !Number.isSafeInteger(maxAge) ||
    maxAge < 0
  )
    throw new Error('Invalid cookie');
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${config.mode === 'production' ? '; Secure' : ''}`;
}
export class CsrfPolicy {
  private readonly refresh: RefreshCredentials;
  constructor(private readonly config: AuthConfig) {
    this.refresh = new RefreshCredentials(config.challengeSecret);
  }
  private binding(headers: Headers): string {
    const ref = this.refresh.parse(
      readCookie(headers, cookieNames(this.config).refresh),
    );
    return ref ? `${ref.userId}:${ref.sessionId}` : 'anonymous';
  }
  private tag(flow: string, binding: string, issued: number): Buffer {
    return createHmac('sha256', this.config.csrfSecret)
      .update(JSON.stringify(['medcore:csrf:v1', flow, binding, issued]))
      .digest();
  }
  issue(
    headers: Headers,
    now = Math.floor(Date.now() / 1000),
  ): { token: string; cookie: string } {
    const name = cookieNames(this.config).flow;
    const old = readCookie(headers, name);
    const flow = isOpaqueSecret(old) ? old : newOpaqueSecret();
    return {
      token: `c1.${now}.${this.tag(flow, this.binding(headers), now).toString('base64url')}`,
      cookie: authCookie(this.config, name, flow, 2 * 60 * 60),
    };
  }
  valid(headers: Headers, now = Math.floor(Date.now() / 1000)): boolean {
    if (header(headers, 'origin') !== this.config.allowedOrigin) return false;
    const flow = readCookie(headers, cookieNames(this.config).flow);
    const token = header(headers, 'x-csrf-token');
    if (!isOpaqueSecret(flow) || !token || token.length > 80) return false;
    const [prefix, timestamp, tag, extra] = token.split('.');
    if (
      prefix !== 'c1' ||
      extra !== undefined ||
      !/^\d{1,12}$/.test(timestamp ?? '') ||
      !isOpaqueSecret(tag)
    )
      return false;
    const issued = Number(timestamp);
    return (
      Number.isSafeInteger(issued) &&
      issued <= now &&
      now - issued < CSRF_SECONDS &&
      timingSafeEqual(
        this.tag(flow, this.binding(headers), issued),
        Buffer.from(tag, 'base64url'),
      )
    );
  }
}
export function isJson(headers: Headers): boolean {
  return /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
    header(headers, 'content-type') ?? '',
  );
}
export function errorBody(code: string, message: string) {
  return { success: false as const, error: { code, message } };
}
export function ok<T>(data: T, message = 'OK') {
  return { success: true as const, data, message };
}
export class AuthHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function invalidRequest(): never {
  throw new AuthHttpError(400, 'VALIDATION_ERROR', 'Invalid request.');
}
export function unauthorized(): never {
  throw new AuthHttpError(
    401,
    'UNAUTHORIZED',
    'Invalid credentials or session.',
  );
}
export function unavailable(): never {
  throw new AuthHttpError(
    503,
    'SERVICE_UNAVAILABLE',
    'Authentication service unavailable.',
  );
}
