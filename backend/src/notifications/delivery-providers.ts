import { normalizeEmail, normalizePhone } from '../auth/account-input';
import { isAuthId } from '../auth/auth-secrets';
import type { DeliveryEnvelope, DeliveryOutcome, DeliveryTransport, DeliveryTransports } from './external-delivery';
import { validDeliveryText } from './delivery-templates';
import { brevoMailer } from './brevo-email';

type Environment = Readonly<Record<string, string | undefined>>;
type Fetcher = typeof fetch;
const maxReplyBytes = 16384;
const maxRecipients = 20;
const rejected: DeliveryOutcome = Object.freeze({ status: 'rejected' });
const retryable: DeliveryOutcome = Object.freeze({ status: 'retryable' });
function invalid(): never { throw new Error('Invalid external notification provider configuration'); }
function required(env: Environment, key: string, pattern: RegExp): string {
  const value = env[key];
  if (typeof value !== 'string' || value !== value.trim() || !pattern.test(value)) return invalid();
  return value;
}
function canonical(value: unknown, normalize: (value: unknown) => string | null): value is string {
  return typeof value === 'string' && normalize(value) === value;
}
const testPhone = /^\+150055500\d{2}$/;
function recipients(value: unknown, kind: 'EMAIL' | 'SMS'): Set<string> {
  if (typeof value !== 'string' || value.length > 6000) return invalid();
  const list = value.split(',');
  if (!list.length || list.length > maxRecipients || new Set(list).size !== list.length || list.some(address => kind === 'EMAIL'
    ? !canonical(address, normalizeEmail) || address.includes('*') || address.endsWith('@resend.dev')
    : !canonical(address, normalizePhone) || testPhone.test(address))) return invalid();
  return new Set(list);
}
function validEnvelope(envelope: DeliveryEnvelope, channel: 'EMAIL' | 'SMS', allowed: Set<string>): boolean {
  return !!envelope && envelope.channel === channel && isAuthId(envelope.id) && allowed.has(envelope.to)
    && Object.keys(envelope).length === 5 && ['id','channel','to','subject','text'].every(key => Object.hasOwn(envelope, key))
    && validDeliveryText(channel, envelope.subject, envelope.text);
}

/** Small bounded JSON responses; never log raw provider data or secrets. */
async function json(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maxReplyBytes) return null;
      chunks.push(result.value);
    }
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
  finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
/** The existing worker's earliest retry is one minute later. Longer or
 * unrecognized Retry-After instructions are terminal rather than retried early. */
function retryWindow(response: Response): boolean {
  const header = response.headers.get('retry-after');
  return header === null || (/^\d{1,4}$/.test(header) && Number(header) <= 60);
}
function resendTransport(env: Environment, request: Fetcher): DeliveryTransport {
  const key = required(env, 'RESEND_API_KEY', /^re_[A-Za-z0-9_-]{8,256}$/);
  const from = env.RESEND_FROM_EMAIL;
  if (!canonical(from, normalizeEmail)) return invalid();
  const allowed = recipients(env.RESEND_ALLOWED_RECIPIENTS, 'EMAIL');
  return async envelope => {
    if (!validEnvelope(envelope, 'EMAIL', allowed)) return rejected;
    try {
      const response = await request('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `medcore-notification/${envelope.id}` },
        body: JSON.stringify({ from, to: [envelope.to], subject: envelope.subject, text: envelope.text }),
      });
      const data = await json(response);
      if ((response.status === 200 || response.status === 201) && isAuthId(data?.id)) return { status: 'accepted', reference: data.id };
      if (response.status === 429 && data?.name === 'rate_limit_exceeded' && retryWindow(response)) return retryable;
      // Quota exhaustion, auth errors, redirects, malformed success, timeouts,
      // conflicts and unknown 5xx outcomes are never automatically replayed.
      return rejected;
    } catch { return rejected; }
  };
}
function brevoTransport(env: Environment, request: Fetcher): DeliveryTransport {
  const mailer = brevoMailer(env, request);
  return async envelope => {
    if (!envelope || envelope.channel !== 'EMAIL' || !isAuthId(envelope.id) || !mailer.allows(envelope.to)
      || Object.keys(envelope).length !== 5 || !['id','channel','to','subject','text'].every(key => Object.hasOwn(envelope, key))
      || !validDeliveryText('EMAIL', envelope.subject, envelope.text)) return rejected;
    const reference = await mailer.send(envelope.to, envelope.subject, envelope.text);
    // Unknown outcomes and quota/rate errors are terminal; never replay a Brevo send.
    return reference ? { status: 'accepted', reference } : rejected;
  };
}
function twilioTransport(env: Environment, request: Fetcher): DeliveryTransport {
  const account = required(env, 'TWILIO_ACCOUNT_SID', /^AC[0-9a-fA-F]{32}$/);
  const token = required(env, 'TWILIO_AUTH_TOKEN', /^[0-9a-fA-F]{32}$/);
  const from = env.TWILIO_FROM_NUMBER;
  if (!canonical(from, normalizePhone) || testPhone.test(from)) return invalid();
  const allowed = recipients(env.TWILIO_ALLOWED_RECIPIENTS, 'SMS');
  return async envelope => {
    if (!validEnvelope(envelope, 'SMS', allowed)) return rejected;
    try {
      const response = await request(`https://api.twilio.com/2010-04-01/Accounts/${account}/Messages.json`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Basic ${Buffer.from(`${account}:${token}`, 'utf8').toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ From: from, To: envelope.to, Body: envelope.text, ValidityPeriod: '60' }).toString(),
      });
      const data = await json(response);
      if (response.status === 201 && typeof data?.sid === 'string' && /^SM[0-9a-fA-F]{32}$/.test(data.sid)
        && data.account_sid === account && data.to === envelope.to && data.from === from
        && data.direction === 'outbound-api' && data.error_code === null
        && typeof data.status === 'string' && ['queued','sending','sent','delivered','accepted'].includes(data.status)) return { status: 'accepted', reference: data.sid };
      if (response.status === 429 && data?.code === 20429 && retryWindow(response)) return retryable;
      return rejected;
    } catch { return rejected; }
  };
}

/** Explicit deployment-time activation only. Local development never sends
 * messages even if provider secrets happen to be present in its environment. */
export function deliveryTransports(mode: 'development' | 'production', env: Environment, request: Fetcher = fetch): DeliveryTransports {
  if (mode !== 'development' && mode !== 'production') return invalid();
  const email = env.NOTIFICATION_EMAIL_PROVIDER ?? 'offline';
  const sms = env.NOTIFICATION_SMS_PROVIDER ?? 'offline';
  if (!['offline','resend','brevo'].includes(email) || !['offline','twilio'].includes(sms)) return invalid();
  if (email === 'offline' && sms === 'offline') return Object.freeze({});
  if (mode !== 'production' || env.NOTIFICATION_EXTERNAL_ACTIVATION !== 'approved-demo' || typeof request !== 'function') return invalid();
  return Object.freeze({ ...(email === 'resend' ? { EMAIL: resendTransport(env, request) } : email === 'brevo' ? { EMAIL: brevoTransport(env, request) } : {}),
    ...(sms === 'twilio' ? { SMS: twilioTransport(env, request) } : {}) });
}
