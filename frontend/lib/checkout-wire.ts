import type { BillingInvoice, BillingPayment, CurrentUser, TestCheckoutDescriptor, TestCheckoutRequest, TestCheckoutResult, TestGateway, SimulatedCheckoutRequest, SimulatedCheckoutResult } from '@medcore/types';
import { fullInvoice, paymentProjection } from './invoice-wire.ts';

export const checkoutPermission = 'POST /invoices/:id/checkout';
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(value);
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const matching = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && value === value.trim() && pattern.test(value);
export function checkoutPaise(method: unknown, value: unknown): number | null {
  if ((method !== 'STRIPE' && method !== 'RAZORPAY') || typeof value !== 'string' || !/^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(value)) return null;
  const amount = BigInt(value.replace('.', ''));
  return amount >= BigInt(method === 'STRIPE' ? 50 : 100) && amount <= BigInt(999999999) ? Number(amount) : null;
}
export function canCheckout(user: CurrentUser, invoice: BillingInvoice): boolean {
  return user.role === 'PATIENT' && user.active === true && user.emailVerified === true && uuid(user.id) && uuid(user.hospitalId) && uuid(user.patientId) && !!fullInvoice(invoice,user) && ['ISSUED','PARTIALLY_PAID'].includes(invoice.status) && [checkoutPermission,'GET /invoices/:id','GET /invoices/:id/payments'].every(p => user.permissions.includes(p));
}
export function startCheckoutBody(user: CurrentUser, invoice: BillingInvoice, method: TestGateway, key: string, confirmed: boolean): TestCheckoutRequest | null {
  return canCheckout(user,invoice) && confirmed === true && uuid(key) && checkoutPaise(method,invoice.outstanding) !== null
    ? { method, expectedOutstanding: invoice.outstanding, idempotencyKey: key, confirmed: true } : null;
}
export function resumeCheckoutBody(user: CurrentUser, invoice: BillingInvoice, raw: BillingPayment, confirmed: boolean): TestCheckoutRequest | null {
  const payment = paymentProjection(raw,invoice);
  return canCheckout(user,invoice) && confirmed === true && payment && payment.status === 'PENDING' && payment.amount === invoice.outstanding && checkoutPaise(payment.method,payment.amount) !== null
    ? { paymentId: payment.id, expectedOutstanding: payment.amount, confirmed: true } : null;
}
/** The browser rechecks the trusted hosted origin and exact test session path.
 * No arbitrary redirect, secret key, private metadata or live-mode descriptor. */
export function checkoutDescriptor(raw: unknown, method: TestGateway): TestCheckoutDescriptor | null {
  if (method === 'STRIPE') {
    if (!exact(raw,['method','reference','url']) || raw.method !== method || !matching(raw.reference,/^cs_test_[A-Za-z0-9]{8,160}$/) || typeof raw.url !== 'string' || raw.url.length > 4096 || /\s/.test(raw.url) || Array.from(raw.url).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return null;
    try {
      const u = new URL(raw.url);
      if (u.origin !== 'https://checkout.stripe.com' || u.username || u.password || u.search || ![`/c/pay/${raw.reference}`,`/pay/${raw.reference}`].includes(u.pathname) || u.href !== raw.url) return null;
      return { method, reference: raw.reference, url: raw.url };
    } catch { return null; }
  }
  if (method !== 'RAZORPAY' || !exact(raw,['method','reference','publicKey']) || raw.method !== method || !matching(raw.reference,/^order_[A-Za-z0-9]{8,64}$/) || !matching(raw.publicKey,/^rzp_test_[A-Za-z0-9]{8,64}$/)) return null;
  return { method, reference: raw.reference, publicKey: raw.publicKey };
}
export function checkoutResult(raw: unknown, body: TestCheckoutRequest, method: TestGateway): TestCheckoutResult | null {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const r = raw as Record<string,unknown>;
  if (!uuid(r.paymentId) || r.amount !== body.expectedOutstanding || checkoutPaise(method,r.amount) === null || ('paymentId' in body ? r.paymentId !== body.paymentId : body.method !== method)) return null;
  const common = { paymentId:r.paymentId, amount:body.expectedOutstanding };
  if (r.status === 'pending' && exact(r,['status','paymentId','amount'])) return { ...common,status:'pending' };
  if (r.status === 'existing' && exact(r,['status','paymentId','amount','paymentStatus']) && (r.paymentStatus === 'PENDING' || r.paymentStatus === 'SUCCEEDED' || r.paymentStatus === 'FAILED' || r.paymentStatus === 'CANCELLED')) return { ...common,status:'existing',paymentStatus:r.paymentStatus };
  const status = 'paymentId' in body ? 'resumed' : 'created';
  if (r.status !== status || !exact(r,['status','paymentId','amount','checkout'])) return null;
  const checkout = checkoutDescriptor(r.checkout,method);
  return checkout ? { ...common,status,checkout } : null;
}
/** Never initiate another reservation when a pending row is visible. The
 * server also serializes and checks the entire ledger, not just this page. */
export function onlineCheckoutAction(user: CurrentUser, invoice: BillingInvoice, rows: BillingPayment[], page: number, method: TestGateway): 'start' | BillingPayment | null {
  if (!canCheckout(user,invoice) || checkoutPaise(method,invoice.outstanding) === null || !Number.isSafeInteger(page) || page < 1) return null;
  const pending = rows.filter(p => p.status === 'PENDING');
  if (pending.length) return pending.length === 1 && pending[0].method === method && resumeCheckoutBody(user,invoice,pending[0],true) ? pending[0] : null;
  return page === 1 ? 'start' : null;
}
export function stripeCheckoutAction(user: CurrentUser, invoice: BillingInvoice, rows: BillingPayment[], page: number): 'start' | BillingPayment | null {
  return onlineCheckoutAction(user,invoice,rows,page,'STRIPE');
}

export function simulatedCheckoutBody(user: CurrentUser, invoice: BillingInvoice, method: TestGateway, key: string, confirmed: boolean): SimulatedCheckoutRequest | null {
  const body = startCheckoutBody(user,invoice,method,key,confirmed);
  return body && 'method' in body ? { ...body, simulation:true } : null;
}
export function simulatedCheckoutResult(raw: unknown, body: SimulatedCheckoutRequest): SimulatedCheckoutResult | null {
  if (!exact(raw,['status','paymentId','amount','simulated']) || raw.status !== 'simulated' || raw.simulated !== true || !uuid(raw.paymentId) || raw.amount !== body.expectedOutstanding || checkoutPaise(body.method,raw.amount) === null) return null;
  return { status:'simulated',paymentId:raw.paymentId,amount:body.expectedOutstanding,simulated:true };
}
