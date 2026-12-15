import { createHash } from 'node:crypto';
import { normalizeEmail } from '../auth/account-input';

type Environment = Readonly<Record<string, string | undefined>>;
export interface BrevoMailer {
  allows(address: unknown): boolean;
  send(to: string, subject: string, text: string): Promise<string | null>;
}
function invalid(): never { throw new Error('Invalid Brevo email configuration'); }
function deliverable(address: unknown): address is string {
  return typeof address === 'string' && normalizeEmail(address) === address
    && !address.includes('*') && !/\.(?:invalid|test|example|localhost)$/.test(address);
}
/** Server-only, bounded request and response. No automatic replay, redirects,
 * caller-defined URL, raw provider references, logs or third-party SDK. */
export function brevoMailer(env: Environment, request: typeof fetch = fetch): BrevoMailer {
  const key = env.BREVO_API_KEY, from = env.BREVO_FROM_EMAIL, raw = env.BREVO_ALLOWED_RECIPIENTS;
  if (!key || !/^[!-~]{20,512}$/.test(key) || !deliverable(from) || !raw || raw.length > 6000 || typeof request !== 'function') return invalid();
  const addresses = raw.split(',');
  if (addresses.length > 20 || new Set(addresses).size !== addresses.length || addresses.some(address => !deliverable(address))) return invalid();
  const allowed = new Set(addresses);
  return Object.freeze({
    allows(address: unknown) { return typeof address === 'string' && allowed.has(address); },
    async send(to: string, subject: string, text: string) {
      if (!allowed.has(to) || typeof subject !== 'string' || !/^[ -~]{1,120}$/.test(subject)
        || typeof text !== 'string' || !text.length || text.length > 2000 || Array.from(text).some(char => { const n = char.charCodeAt(0); return (n < 32 && n !== 10) || n === 127; })) return null;
      try {
        const response = await request('https://api.brevo.com/v3/smtp/email', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ sender: { name: 'MedCore HMS', email: from }, to: [{ email: to }], subject, textContent: text }),
        });
        if (!response.body) return null;
        const reader = response.body.getReader();
        try {
          if (response.status !== 201 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
          const chunks: Uint8Array[] = [];
          let size = 0;
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 16384) return null;
            chunks.push(part.value);
          }
          const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
          if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
          const { messageId } = body as { messageId?: unknown };
          if (typeof messageId !== 'string' || !/^<[A-Za-z0-9_.+-]{1,160}@[A-Za-z0-9.-]{1,120}>$/.test(messageId)) return null;
          // Existing notification reference column accepts only [A-Za-z0-9_-].
          return `brevo-${createHash('sha256').update(messageId).digest('hex')}`;
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } catch { return null; }
    },
  });
}

export function authBrevoMailer(mode: string, env: Environment, request: typeof fetch = fetch): BrevoMailer | undefined {
  const provider = env.AUTH_EMAIL_PROVIDER ?? 'offline';
  if (provider === 'offline') return undefined;
  if (provider !== 'brevo' || mode !== 'production' || env.AUTH_EXTERNAL_ACTIVATION !== 'approved-demo') return invalid();
  return brevoMailer(env, request);
}
