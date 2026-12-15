import { createHash } from 'node:crypto';
import type { AuthMode } from './auth-config';
import { normalizeEmail } from './account-input';
import { isAuthId, isOpaqueSecret, isPasswordInput } from './auth-secrets';

export const GOOGLE_FLOW_SECONDS = 300;
export const GOOGLE_COMPLETE_SECONDS = 120;
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}
export interface GoogleIdentity {
  subject: string;
  email: string;
}
export interface GoogleLink {
  userId: string;
  proof: string;
}
export interface GooglePending {
  state: string;
  nonce: string;
  verifier: string;
  link: GoogleLink | null;
}
export type GoogleAction =
  | { action: 'start' }
  | { action: 'link'; email: string; password: string }
  | { action: 'complete' };
export function parseGoogleConfig(
  mode: AuthMode,
  env: Readonly<Record<string, string | undefined>>,
): GoogleConfig | null {
  const clientId = env.AUTH_GOOGLE_CLIENT_ID,
    clientSecret = env.AUTH_GOOGLE_CLIENT_SECRET,
    redirectUri = env.AUTH_GOOGLE_REDIRECT_URI;
  if (!clientId && !clientSecret && !redirectUri) return null;
  if (
    !clientId ||
    !/^[A-Za-z0-9_-]{8,200}\.apps\.googleusercontent\.com$/.test(clientId) ||
    !clientSecret ||
    !/^[A-Za-z0-9_-]{12,256}$/.test(clientSecret) ||
    !redirectUri
  )
    throw new Error('Invalid Google OAuth configuration');
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new Error('Invalid Google OAuth configuration');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/auth/google/callback' ||
    url.href !== redirectUri ||
    (mode === 'production'
      ? url.protocol !== 'https:'
      : redirectUri !== 'http://127.0.0.1:3001/auth/google/callback')
  )
    throw new Error('Invalid Google OAuth configuration');
  return { clientId, clientSecret, redirectUri };
}
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
export function googleAction(v: unknown): GoogleAction | null {
  if (!object(v)) return null;
  if (
    (v.action === 'start' || v.action === 'complete') &&
    Object.keys(v).length === 1
  )
    return { action: v.action };
  const email = normalizeEmail(v.email);
  if (
    v.action === 'link' &&
    Object.keys(v).length === 3 &&
    Object.hasOwn(v, 'email') &&
    Object.hasOwn(v, 'password') &&
    email &&
    isPasswordInput(v.password)
  )
    return { action: 'link', email, password: v.password };
  return null;
}
export function digest(v: string): string {
  return createHash('sha256').update(v).digest('base64url');
}
export function googleAuthorizationUrl(
  config: GoogleConfig,
  pending: GooglePending,
): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: digest(pending.verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return url.href;
}
export function googleLink(v: unknown): v is GoogleLink {
  return object(v) && isAuthId(v.userId) && isOpaqueSecret(v.proof);
}
export function googleIdentity(v: unknown): GoogleIdentity | null {
  if (
    !object(v) ||
    typeof v.subject !== 'string' ||
    !/^[A-Za-z0-9_-]{1,255}$/.test(v.subject)
  )
    return null;
  const email = normalizeEmail(v.email);
  return email ? { subject: v.subject, email } : null;
}
/** Called only after Google's signature and key verification. Check the exact request binding again. */
export function identityFromClaims(
  v: unknown,
  config: GoogleConfig,
  nonce: string,
  now = Math.floor(Date.now() / 1000),
): GoogleIdentity | null {
  if (
    !object(v) ||
    (v.iss !== 'https://accounts.google.com' &&
      v.iss !== 'accounts.google.com') ||
    v.aud !== config.clientId ||
    (v.azp !== undefined && v.azp !== config.clientId) ||
    !isOpaqueSecret(nonce) ||
    v.nonce !== nonce ||
    v.email_verified !== true ||
    typeof v.exp !== 'number' ||
    !Number.isSafeInteger(v.exp) ||
    v.exp <= now ||
    typeof v.iat !== 'number' ||
    !Number.isSafeInteger(v.iat) ||
    v.iat > now + 60 ||
    v.iat < now - 600 ||
    v.exp <= v.iat
  )
    return null;
  return googleIdentity({ subject: v.sub, email: v.email });
}
export function callbackParams(
  v: unknown,
): { state: string; code: string | null } | null {
  if (!object(v) || !isOpaqueSecret(v.state)) return null;
  if (
    typeof v.error === 'string' &&
    v.error.length <= 128 &&
    v.code === undefined
  )
    return { state: v.state, code: null };
  if (
    v.error !== undefined ||
    typeof v.code !== 'string' ||
    v.code.length < 1 ||
    v.code.length > 2048 ||
    !/^[A-Za-z0-9_./~-]+$/.test(v.code)
  )
    return null;
  return { state: v.state, code: v.code };
}
