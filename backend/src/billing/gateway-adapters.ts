import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { paise } from './invoice-policy';

export type Gateway = 'STRIPE' | 'RAZORPAY';
type Environment = Readonly<Record<string, string | undefined>>;
type Row = Record<string, unknown>;
export type GatewayIntent = { method: Gateway; paymentId: string; amount: string };
export type GatewayResumeIntent = GatewayIntent & { reference: string | null; createdAt: number };
export type Checkout =
  | { method: 'STRIPE'; reference: string; url: string }
  | { method: 'RAZORPAY'; reference: string; publicKey: string };
export type CheckoutOutcome = { status: 'created'; checkout: Checkout } | { status: 'invalid-intent' | 'uncertain' };
export type GatewayNotice =
  | { method: 'STRIPE'; kind: 'paid'; eventId: string; reference: string; paymentId: string; amountPaise: number; captureReference: string }
  | { method: 'STRIPE'; kind: 'expired'; eventId: string; reference: string; paymentId: string; amountPaise: number }
  | { method: 'RAZORPAY'; kind: 'paid' | 'failed-attempt'; eventId: string; reference: string; amountPaise: number; captureReference: string; paymentMethod: 'upi' | 'netbanking' };
export type VerifiedNotice = GatewayNotice | { kind: 'ignored' };
export interface GatewayAdapter {
  create(intent: unknown): Promise<CheckoutOutcome>;
  /** Read-only recovery of the original open provider checkout, never CREATE. */
  resume?(intent: unknown): Promise<Checkout | null>;
  verify(raw: unknown, signature: unknown, now?: number): VerifiedNotice | null;
  /** A signed event is not sufficient to mutate a ledger: this additionally
   * verifies the current provider resource using test credentials. */
  confirmCapture(notice: GatewayNotice): Promise<boolean>;
  /** Stripe only: a terminal unpaid session must be re-read before releasing funds. */
  confirmExpiry?(notice: GatewayNotice): Promise<boolean>;
  /** Razorpay: an authenticated paid order ties its unique receipt to our reservation. */
  confirmOrderReservation?(notice: GatewayNotice): Promise<string | null>;
}
export type GatewayAdapters = Readonly<Partial<Record<Gateway, GatewayAdapter>>>;

export const MAX_GATEWAY_BODY_BYTES = 256 * 1024;
const maxBytes = MAX_GATEWAY_BODY_BYTES;
const version = '2024-06-20';
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(value);
const id = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && value === value.trim() && pattern.test(value);
const stripeRef = (v: unknown): v is string => id(v, /^cs_test_[A-Za-z0-9]{8,160}$/);
const intentRef = (v: unknown): v is string => id(v, /^pi_[A-Za-z0-9]{8,160}$/);
const orderRef = (v: unknown): v is string => id(v, /^order_[A-Za-z0-9]{8,64}$/);
const captureRef = (v: unknown): v is string => id(v, /^pay_[A-Za-z0-9]{8,64}$/);
function row(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype ? value as Row : null;
}
export function gatewayAmount(method: Gateway, value: unknown): number | null {
  const minimum = method === 'STRIPE' ? 50 : method === 'RAZORPAY' ? 100 : null;
  if (minimum === null || typeof value !== 'string' || value !== value.trim()) return null;
  try {
    const amount = paise(value);
    // Conservative common digit bound; account-specific limits also apply.
    return amount >= BigInt(minimum) && amount <= 999999999n ? Number(amount) : null;
  } catch { return null; }
}
function validAmount(method: Gateway, value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= (method === 'STRIPE' ? 50 : 100) && value <= 999999999;
}
function checkoutIntent(method: Gateway, raw: unknown): { paymentId: string; amount: number } | null {
  const r = row(raw);
  if (!r || Object.keys(r).length !== 3 || !Object.hasOwn(r, 'method') || !Object.hasOwn(r, 'paymentId') || !Object.hasOwn(r, 'amount') || r.method !== method || !uuid(r.paymentId)) return null;
  const amount = gatewayAmount(method, r.amount);
  return amount === null ? null : { paymentId: r.paymentId, amount };
}
function resumeIntent(method: Gateway, raw: unknown): { paymentId: string; amount: number; reference: string | null; createdAt: number } | null {
  const r = row(raw);
  if (!r || Object.keys(r).length !== 5 || !['method','paymentId','amount','reference','createdAt'].every(k => Object.hasOwn(r,k))) return null;
  const input = checkoutIntent(method,{ method: r.method, paymentId: r.paymentId, amount: r.amount });
  const ref = method === 'STRIPE' ? stripeRef : orderRef;
  if (!input || (r.reference !== null && !ref(r.reference)) || typeof r.createdAt !== 'number' || !Number.isSafeInteger(r.createdAt) || r.createdAt < 300 || r.createdAt > 253402296799) return null;
  return { ...input, reference: r.reference, createdAt: r.createdAt };
}
function invalid(): never { throw new Error('Invalid test payment gateway configuration'); }
function required(env: Environment, key: string, pattern: RegExp): string {
  const value = env[key];
  return id(value, pattern) ? value : invalid();
}
function returnUrl(env: Environment): string {
  const raw = env.AUTH_ALLOWED_ORIGIN;
  try {
    const u = new URL(raw ?? '');
    if (u.protocol !== 'https:' || u.origin !== raw || u.username || u.password) return invalid();
    return `${u.origin}/portal?tab=billing`;
  } catch { return invalid(); }
}
function jsonBytes(bytes: Buffer): Row | null {
  if (!bytes.length || bytes.length > maxBytes) return null;
  try { return row(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))); }
  catch { return null; }
}
async function responseJson(response: Response): Promise<Row | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  try {
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maxBytes) return null;
      chunks.push(result.value);
    }
    return jsonBytes(Buffer.concat(chunks));
  } catch { return null; }
  finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
function signatureMatches(digest: Buffer, signature: unknown): boolean {
  return id(signature, /^[a-fA-F0-9]{64}$/) && timingSafeEqual(digest, Buffer.from(signature, 'hex'));
}
function seconds(now: number): number | null {
  return Number.isSafeInteger(now) && now > 0 ? Math.floor(now / 1000) : null;
}
function eventTime(value: unknown, now: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now + 300;
}
function stripeSignature(raw: Buffer, header: unknown, secret: string, now: number): boolean {
  const current = seconds(now);
  if (current === null || typeof header !== 'string' || header.length > 4096) return false;
  const fields = header.split(',');
  if (fields.length > 16 || fields.some(s => !/^[a-z0-9]+=[a-zA-Z0-9]+$(?![\s\S])/.test(s))) return false;
  const time = fields.filter(s => s.startsWith('t='));
  const signatures = fields.filter(s => s.startsWith('v1='));
  if (time.length !== 1 || !/^t=[1-9]\d{0,11}$/.test(time[0]) || !signatures.length || signatures.length > 8 || signatures.some(s => !/^v1=[a-fA-F0-9]{64}$/.test(s))) return false;
  const timestamp = Number(time[0].slice(2));
  if (!Number.isSafeInteger(timestamp) || Math.abs(timestamp - current) > 300) return false;
  const digest = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(raw).digest();
  let match = false;
  for (const candidate of signatures) match = signatureMatches(digest, candidate.slice(3)) || match;
  return match;
}
function stripeSession(r: Row | null, paymentId: string, amount: number): r is Row & { id: string } {
  return !!r && stripeRef(r.id) && r.object === 'checkout.session' && r.livemode === false && r.mode === 'payment' && r.currency === 'inr' && r.amount_total === amount && r.amount_subtotal === amount && r.client_reference_id === paymentId && row(r.metadata)?.medcore_payment_id === paymentId && Array.isArray(r.payment_method_types) && r.payment_method_types.length === 1 && r.payment_method_types[0] === 'card';
}
function stripeUrl(raw: unknown, reference: string): string | null {
  if (typeof raw !== 'string' || raw !== raw.trim() || raw.length > 4096 || /\s/.test(raw)) return null;
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  try {
    const u = new URL(raw);
    return u.origin === 'https://checkout.stripe.com' && !u.username && !u.password && !u.search && [`/c/pay/${reference}`, `/pay/${reference}`].includes(u.pathname) && u.href === raw ? raw : null;
  } catch { return null; }
}
function openStripeCheckout(data: Row | null, paymentId: string, amount: number, redirect: string): Checkout | null {
  if (!stripeSession(data,paymentId,amount) || data.status !== 'open' || data.payment_status !== 'unpaid' || data.success_url !== redirect || data.cancel_url !== redirect) return null;
  const url = stripeUrl(data.url,data.id);
  return url ? { method: 'STRIPE', reference: data.id, url } : null;
}
function openRazorOrder(data: Row | null, paymentId: string, amount: number): data is Row & { id: string; attempts: number } {
  return !!data && orderRef(data.id) && data.entity === 'order' && data.receipt === paymentId && data.currency === 'INR' && data.amount === amount && data.amount_due === amount && data.amount_paid === 0 && typeof data.attempts === 'number' && Number.isSafeInteger(data.attempts) && (data.status === 'created' ? data.attempts === 0 : data.status === 'attempted' && data.attempts >= 1 && data.attempts <= 10);
}
function collection(data: Row | null, limit: number): Row[] | null {
  if (!data || data.entity !== 'collection' || !Array.isArray(data.items) || data.count !== data.items.length || data.items.length > limit) return null;
  const items = data.items.map(row);
  return items.every((item): item is Row => item !== null) ? items : null;
}
/** Only a provider-validated, exact test checkout can be bound to the ledger. */
export function validGatewayCheckout(raw: unknown, method: Gateway): raw is Checkout {
  const r = row(raw);
  if (!r || Object.keys(r).length !== 3 || !Object.hasOwn(r,'method') || !Object.hasOwn(r,'reference') || r.method !== method) return false;
  return method === 'STRIPE'
    ? Object.hasOwn(r,'url') && stripeRef(r.reference) && stripeUrl(r.url,r.reference) !== null
    : method === 'RAZORPAY' && Object.hasOwn(r,'publicKey') && orderRef(r.reference) && id(r.publicKey,/^rzp_test_[A-Za-z0-9]{8,64}$/);
}
function stripeNotice(raw: unknown, signature: unknown, secret: string, now: number): VerifiedNotice | null {
  if (!Buffer.isBuffer(raw) || !raw.length || raw.length > maxBytes || !stripeSignature(raw, signature, secret, now)) return null;
  const event = jsonBytes(raw), current = seconds(now);
  if (!event || current === null || event.object !== 'event' || event.livemode !== false || !id(event.id, /^evt_[A-Za-z0-9]{8,160}$/) || !eventTime(event.created, current) || typeof event.type !== 'string') return null;
  if (!['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.expired'].includes(event.type)) return { kind: 'ignored' };
  const data = row(row(event.data)?.object);
  if (!data || !uuid(data.client_reference_id) || !validAmount('STRIPE', data.amount_total) || !stripeSession(data, data.client_reference_id, data.amount_total)) return null;
  const common = { method: 'STRIPE' as const, eventId: event.id, reference: data.id, paymentId: data.client_reference_id, amountPaise: data.amount_total };
  if (event.type === 'checkout.session.expired') return data.status === 'expired' && data.payment_status === 'unpaid' ? { ...common, kind: 'expired' } : null;
  if (data.status !== 'complete') return null;
  if (data.payment_status === 'unpaid' && event.type === 'checkout.session.completed') return { kind: 'ignored' };
  return data.payment_status === 'paid' && intentRef(data.payment_intent) ? { ...common, kind: 'paid', captureReference: data.payment_intent } : null;
}
function razorpayPayment(data: Row | null): data is Row & { id: string; order_id: string; amount: number; method: 'upi' | 'netbanking' } {
  return !!data && data.entity === 'payment' && captureRef(data.id) && orderRef(data.order_id) && validAmount('RAZORPAY', data.amount) && data.currency === 'INR' && (data.method === 'upi' || data.method === 'netbanking');
}
function captured(data: Row): boolean { return data.status === 'captured' && data.captured === true && data.amount_refunded === 0; }
function razorpayNotice(raw: unknown, signature: unknown, secret: string, account: string, now: number): VerifiedNotice | null {
  const current = seconds(now);
  if (current === null || !Buffer.isBuffer(raw) || !raw.length || raw.length > maxBytes || !signatureMatches(createHmac('sha256', secret).update(raw).digest(), signature)) return null;
  const event = jsonBytes(raw);
  if (!event || event.entity !== 'event' || event.account_id !== account || !eventTime(event.created_at, current) || typeof event.event !== 'string') return null;
  if (!['payment.captured', 'payment.failed'].includes(event.event)) return { kind: 'ignored' };
  const data = row(row(row(event.payload)?.payment)?.entity);
  if (!razorpayPayment(data)) return null;
  const paid = event.event === 'payment.captured';
  if (paid ? !captured(data) : data.status !== 'failed' || data.captured !== false) return null;
  // The provider event-ID header is outside the signed body. Exact replay
  // identity is derived from authenticated bytes; ledger state must additionally
  // deduplicate multiple differently encoded events for the same capture.
  return { method: 'RAZORPAY', kind: paid ? 'paid' : 'failed-attempt', eventId: `razorpay:v1:${createHash('sha256').update(raw).digest('hex')}`, reference: data.order_id, amountPaise: data.amount, captureReference: data.id, paymentMethod: data.method };
}
const uncertain = (): CheckoutOutcome => ({ status: 'uncertain' });
const badIntent = (): CheckoutOutcome => ({ status: 'invalid-intent' });
function stripe(env: Environment, request: typeof fetch): GatewayAdapter {
  const secret = required(env, 'STRIPE_TEST_SECRET_KEY', /^sk_test_[A-Za-z0-9]{16,256}$/);
  const webhook = required(env, 'STRIPE_TEST_WEBHOOK_SECRET', /^whsec_[A-Za-z0-9]{16,256}$/);
  const redirect = returnUrl(env);
  const headers = { Authorization: `Bearer ${secret}`, 'Stripe-Version': version };
  return {
    async create(raw) {
      const input = checkoutIntent('STRIPE', raw);
      if (!input) return badIntent();
      const body = new URLSearchParams({ mode: 'payment', success_url: redirect, cancel_url: redirect, client_reference_id: input.paymentId, 'metadata[medcore_payment_id]': input.paymentId, 'payment_method_types[0]': 'card', 'line_items[0][price_data][currency]': 'inr', 'line_items[0][price_data][unit_amount]': String(input.amount), 'line_items[0][price_data][product_data][name]': 'MedCore HMS test payment', 'line_items[0][quantity]': '1' });
      try {
        const response = await request('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `medcore-checkout/${input.paymentId}` }, body: body.toString() });
        const data = await responseJson(response);
        const checkout = openStripeCheckout(data,input.paymentId,input.amount,redirect);
        return checkout ? { status: 'created', checkout } : uncertain();
      } catch { return uncertain(); }
    },
    async resume(raw) {
      const input = resumeIntent('STRIPE',raw);
      if (!input) return null;
      const get = async (path: string) => responseJson(await request(`https://api.stripe.com/v1/checkout/sessions${path}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
      try {
        let reference = input.reference;
        if (reference === null) {
          // Bound the search to the reservation's creation window. A truncated
          // list, no match or conflicting metadata is not proof of cancellation.
          const query = new URLSearchParams({ 'created[gte]': String(input.createdAt-300), 'created[lte]': String(input.createdAt+3600), limit: '20' });
          const list = await get(`?${query}`);
          if (!list || list.object !== 'list' || list.url !== '/v1/checkout/sessions' || list.has_more !== false || !Array.isArray(list.data) || list.data.length > 20) return null;
          const items = list.data.map(row);
          if (!items.every((item): item is Row => item !== null && stripeRef(item.id))) return null;
          const matches = items.filter(item => item.client_reference_id === input.paymentId || row(item.metadata)?.medcore_payment_id === input.paymentId);
          if (matches.length !== 1 || !stripeSession(matches[0],input.paymentId,input.amount)) return null;
          reference = matches[0].id;
        }
        const data = await get(`/${reference}`);
        return data?.id === reference ? openStripeCheckout(data,input.paymentId,input.amount,redirect) : null;
      } catch { return null; }
    },
    verify: (raw, signature, now = Date.now()) => stripeNotice(raw, signature, webhook, now),
    async confirmExpiry(notice) {
      if (!notice || notice.method !== 'STRIPE' || notice.kind !== 'expired' || !stripeRef(notice.reference) || !uuid(notice.paymentId) || !validAmount('STRIPE', notice.amountPaise)) return false;
      try {
        const data = await responseJson(await request(`https://api.stripe.com/v1/checkout/sessions/${notice.reference}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
        return stripeSession(data, notice.paymentId, notice.amountPaise) && data.id === notice.reference && data.status === 'expired' && data.payment_status === 'unpaid';
      } catch { return false; }
    },
    async confirmCapture(notice) {
      if (!notice || notice.method !== 'STRIPE' || notice.kind !== 'paid' || !stripeRef(notice.reference) || !uuid(notice.paymentId) || !intentRef(notice.captureReference) || !validAmount('STRIPE', notice.amountPaise)) return false;
      try {
        const data = await responseJson(await request(`https://api.stripe.com/v1/checkout/sessions/${notice.reference}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
        return stripeSession(data, notice.paymentId, notice.amountPaise) && data.id === notice.reference && data.status === 'complete' && data.payment_status === 'paid' && data.payment_intent === notice.captureReference;
      } catch { return false; }
    },
  };
}
function razorpay(env: Environment, request: typeof fetch): GatewayAdapter {
  const key = required(env, 'RAZORPAY_TEST_KEY_ID', /^rzp_test_[A-Za-z0-9]{8,64}$/);
  const secret = required(env, 'RAZORPAY_TEST_KEY_SECRET', /^[!-~]{16,128}$/);
  const webhook = required(env, 'RAZORPAY_TEST_WEBHOOK_SECRET', /^[!-~]{16,128}$/);
  const account = required(env, 'RAZORPAY_TEST_ACCOUNT_ID', /^acc_[A-Za-z0-9]{8,64}$/);
  if (secret === webhook) return invalid();
  const headers = { Authorization: `Basic ${Buffer.from(`${key}:${secret}`, 'utf8').toString('base64')}` };
  return {
    async create(raw) {
      const input = checkoutIntent('RAZORPAY', raw);
      if (!input) return badIntent();
      try {
        const response = await request('https://api.razorpay.com/v1/orders', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: input.amount, currency: 'INR', receipt: input.paymentId, partial_payment: false }) });
        const data = await responseJson(response);
        if (!data || !orderRef(data.id) || data.entity !== 'order' || data.receipt !== input.paymentId || data.currency !== 'INR' || data.amount !== input.amount || data.amount_due !== input.amount || data.amount_paid !== 0 || data.attempts !== 0 || data.status !== 'created') return uncertain();
        return { status: 'created', checkout: { method: 'RAZORPAY', reference: data.id, publicKey: key } };
      } catch { return uncertain(); }
    },
    async resume(raw) {
      const input = resumeIntent('RAZORPAY',raw);
      if (!input) return null;
      const get = async (path: string) => responseJson(await request(`https://api.razorpay.com/v1/orders${path}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
      try {
        let reference = input.reference;
        if (reference === null) {
          const query = new URLSearchParams({ receipt: input.paymentId, count: '2' });
          const items = collection(await get(`?${query}`),2);
          if (!items || items.length !== 1 || !openRazorOrder(items[0],input.paymentId,input.amount)) return null;
          reference = items[0].id;
        }
        const data = await get(`/${reference}`);
        if (!openRazorOrder(data,input.paymentId,input.amount) || data.id !== reference) return null;
        if (data.attempts > 0) {
          const attempts = collection(await get(`/${reference}/payments`),10);
          const seen = new Set<string>();
          if (!attempts || attempts.length !== data.attempts) return null;
          for (const payment of attempts) {
            if (!razorpayPayment(payment) || payment.order_id !== reference || payment.amount !== input.amount || payment.status !== 'failed' || payment.captured !== false || payment.amount_refunded !== 0 || seen.has(payment.id)) return null;
            seen.add(payment.id);
          }
          const current = await get(`/${reference}`);
          if (!openRazorOrder(current,input.paymentId,input.amount) || current.id !== reference || current.attempts !== data.attempts) return null;
        }
        return { method: 'RAZORPAY', reference, publicKey: key };
      } catch { return null; }
    },
    verify: (raw, signature, now = Date.now()) => razorpayNotice(raw, signature, webhook, account, now),
    async confirmOrderReservation(notice) {
      if (!notice || notice.method !== 'RAZORPAY' || notice.kind !== 'paid' || !orderRef(notice.reference) || !captureRef(notice.captureReference) || !validAmount('RAZORPAY', notice.amountPaise) || !['upi','netbanking'].includes(notice.paymentMethod)) return null;
      try {
        const data = await responseJson(await request(`https://api.razorpay.com/v1/orders/${notice.reference}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
        if (!data || data.id !== notice.reference || data.entity !== 'order' || data.currency !== 'INR' || data.amount !== notice.amountPaise || data.amount_paid !== notice.amountPaise || data.amount_due !== 0 || data.status !== 'paid' || !uuid(data.receipt)) return null;
        return data.receipt;
      } catch { return null; }
    },
    async confirmCapture(notice) {
      if (!notice || notice.method !== 'RAZORPAY' || notice.kind !== 'paid' || !orderRef(notice.reference) || !captureRef(notice.captureReference) || !validAmount('RAZORPAY', notice.amountPaise) || !['upi','netbanking'].includes(notice.paymentMethod)) return false;
      try {
        const data = await responseJson(await request(`https://api.razorpay.com/v1/payments/${notice.captureReference}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers }));
        return razorpayPayment(data) && captured(data) && data.id === notice.captureReference && data.order_id === notice.reference && data.amount === notice.amountPaise && data.method === notice.paymentMethod;
      } catch { return false; }
    },
  };
}
/** Phase 5 activation only; no adapter exposes or accepts live credentials.
 * The transport layer does not write to the ledger; only the separate
 * verified settlement service may do so. */
export function gatewayAdapters(mode: 'development' | 'test' | 'production', env: Environment, request: typeof fetch = fetch): GatewayAdapters {
  if (!['development','test','production'].includes(mode)) return invalid();
  const s = env.PAYMENT_STRIPE_MODE ?? 'offline', r = env.PAYMENT_RAZORPAY_MODE ?? 'offline';
  if (!['offline','test'].includes(s) || !['offline','test'].includes(r)) return invalid();
  if (s === 'offline' && r === 'offline') return Object.freeze({});
  if (mode !== 'production' || env.PAYMENT_TEST_ACTIVATION !== 'approved-demo' || typeof request !== 'function') return invalid();
  return Object.freeze({ ...(s === 'test' ? { STRIPE: stripe(env, request) } : {}), ...(r === 'test' ? { RAZORPAY: razorpay(env, request) } : {}) });
}
