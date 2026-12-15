import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { gatewayAmount, type Gateway, type GatewayNotice } from './gateway-adapters';
import { isAuthId } from '../auth/auth-secrets';

// Private process-local key. Neither it nor signed simulation events leave the API.
const key = randomBytes(32);
export const demoPaymentPrefix = 'online:demo:v1:';
export function demoPaymentMode(mode: 'development' | 'test' | 'production', value: string | undefined, external: boolean): boolean {
  if (value !== undefined && value !== 'true' && value !== 'false') throw new Error('Invalid demo payment mode');
  const enabled = value === 'true' || (value === undefined && mode === 'development' && !external);
  if (enabled && external) throw new Error('Demo payments and external gateways cannot be enabled together');
  return enabled;
}
export function demoReference(method: Gateway, paymentId: string): string {
  return `${method === 'STRIPE' ? 'cs_test_' : 'order_'}medcoredemo${paymentId.replaceAll('-', '')}`;
}
function envelope(method: Gateway, paymentId: string, amount: string) {
  if (!isAuthId(paymentId) || paymentId.length !== 36 || (method !== 'STRIPE' && method !== 'RAZORPAY')) return null;
  const amountPaise = gatewayAmount(method, amount);
  if (amountPaise === null) return null;
  return { version: 1, simulation: true, method, paymentId, currency: 'INR', amountPaise, reference: demoReference(method, paymentId), captureReference: `${method === 'STRIPE' ? 'pi_' : 'pay_'}medcoredemo${paymentId.replaceAll('-', '')}` };
}
/** Local gateway emits a deterministic capture event for an exact server reservation. */
export function createDemoProof(method: Gateway, paymentId: string, amount: string) {
  const event = envelope(method, paymentId, amount);
  if (!event) throw new Error('Invalid simulation reservation');
  const raw = Buffer.from(JSON.stringify(event));
  return { raw, signature: createHmac('sha256',key).update(raw).digest('hex') };
}
/** Exact raw-byte signature and reservation validation, then ordinary settlement
 * notices. No browser-supplied proof or payment status is ever accepted. */
export function verifyDemoProof(method: Gateway, paymentId: string, amount: string, raw: unknown, signature: unknown): GatewayNotice | null {
  const event = envelope(method,paymentId,amount);
  if (!event || !Buffer.isBuffer(raw) || raw.length > 2048 || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return null;
  if (!timingSafeEqual(createHmac('sha256',key).update(raw).digest(),Buffer.from(signature,'hex')) || !raw.equals(Buffer.from(JSON.stringify(event)))) return null;
  const common = { kind:'paid' as const, reference:event.reference, amountPaise:event.amountPaise, captureReference:event.captureReference };
  return method === 'STRIPE'
    ? { ...common, method, paymentId, eventId:`evt_medcoredemo${paymentId.replaceAll('-', '')}` }
    : { ...common, method, paymentMethod:'upi', eventId:`razorpay:v1:${createHash('sha256').update('medcore-demo-event-v1:').update(raw).digest('hex')}` };
}
