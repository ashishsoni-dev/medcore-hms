import { randomUUID } from 'node:crypto';
import type { AccountDatabase, AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { publishNotification } from '../notifications/notification-publisher';
import { gatewayAmount, type Gateway, type GatewayAdapters, type GatewayNotice } from './gateway-adapters';
import { conflict } from './invoice-draft';
import { demoPaymentPrefix, demoReference, verifyDemoProof } from './demo-payment-proof';
import { paise, decimal } from './invoice-policy';

type Locator = { id: string; hospitalId: string; invoiceId: string };
type Payment = Locator & { method: string; status: string; amount: string; idempotencyKey: string; providerReference: string | null; recordedById: string | null; confirmedAt: Date | null };
type Invoice = { id: string; hospitalId: string; status: string; total: string; currency: string; issuedAt: Date | null };
type EventRow = { hospitalId: string; paymentId: string; processedAt: Date | null };
type Outcome = 'confirmed' | 'cancelled' | 'ignored' | 'duplicate' | 'failed-attempt';
const uuid = (v: unknown): v is string => isAuthId(v) && v.length === 36;
const stamp = (v: unknown): v is Date => v instanceof Date && Number.isFinite(v.getTime());
const matches = (v: unknown, pattern: RegExp): v is string => typeof v === 'string' && v === v.trim() && pattern.test(v);
function money(v: string): bigint {
  try { return paise(v === '0' ? '0.00' : v); } catch { return conflict(); }
}
function unavailable(): never {
  throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Payment verification unavailable.');
}
/** Defense in depth: only the verified adapters may construct notices. The
 * persisted reference, payment identity and amount are independently checked. */
function validNotice(n: GatewayNotice, method: Gateway): boolean {
  if (n.method !== method || !Number.isSafeInteger(n.amountPaise) || n.amountPaise < (method === 'STRIPE' ? 50 : 100) || n.amountPaise > 999999999) return false;
  if (n.method === 'STRIPE') return uuid(n.paymentId) && matches(n.eventId, /^evt_[A-Za-z0-9]{8,160}$/) && matches(n.reference, /^cs_test_[A-Za-z0-9]{8,160}$/) && (n.kind === 'expired' || (n.kind === 'paid' && matches(n.captureReference, /^pi_[A-Za-z0-9]{8,160}$/)));
  return matches(n.eventId, /^razorpay:v1:[a-f0-9]{64}$/) && matches(n.reference, /^order_[A-Za-z0-9]{8,64}$/) && matches(n.captureReference, /^pay_[A-Za-z0-9]{8,64}$/) && (n.kind === 'paid' || n.kind === 'failed-attempt') && ['upi','netbanking'].includes(n.paymentMethod);
}
async function getEvent(tx: AuthTransaction, p: Payment, key: string): Promise<boolean> {
  const rows = await tx.$queryRaw<EventRow[]>`SELECT "hospitalId","paymentId","processedAt" FROM "PaymentEvent" WHERE "provider"=${p.method}::"PaymentMethod" AND "providerEventId"=${key}`;
  if (!rows.length) return false;
  if (rows.length !== 1 || rows[0].hospitalId !== p.hospitalId || rows[0].paymentId !== p.id || !stamp(rows[0].processedAt)) conflict();
  return true;
}
async function addEvent(tx: AuthTransaction, p: Payment, key: string): Promise<void> {
  const inserted = await tx.$executeRaw`INSERT INTO "PaymentEvent" ("id","hospitalId","paymentId","provider","providerEventId","processedAt") VALUES (${randomUUID()}::uuid,${p.hospitalId}::uuid,${p.id}::uuid,${p.method}::"PaymentMethod",${key},clock_timestamp()) ON CONFLICT ("provider","providerEventId") DO NOTHING`;
  // The global provider-key uniqueness also protects two different tenants
  // settling concurrently. A conflicting key must roll back this transaction.
  if (inserted !== 1) conflict();
}
async function apply(tx: AuthTransaction, n: GatewayNotice, reservationId: string | null, context: AuditContext, simulation = false): Promise<Outcome> {
  // Terminal provider proof also identifies the original reservation by its
  // opaque UUID. Both lookup keys must converge on one row; a collision must
  // never bind or settle another payment. Failed attempts cannot recover IDs.
  const locators = await tx.$queryRaw<Locator[]>`SELECT "id","hospitalId","invoiceId" FROM "Payment" WHERE ("providerReference"=${n.reference} AND "method"=${n.method}::"PaymentMethod") OR "id"=${reservationId}::uuid`;
  const l = locators[0];
  if (locators.length !== 1 || !uuid(l.id) || !uuid(l.hospitalId) || !uuid(l.invoiceId) || (reservationId !== null && l.id !== reservationId)) conflict();
  const [hospital] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Hospital" WHERE "id"=${l.hospitalId}::uuid FOR SHARE`;
  if (hospital?.id !== l.hospitalId) conflict();
  // Settlement is a provider-authenticated financial obligation, even if the
  // initiating patient session is revoked or hospital later suspended. Follow
  // the same lock order as checkout/cash. Notification recipients are rechecked.
  await lockPatientIdentity(tx,l.hospitalId);
  const [i] = await tx.$queryRaw<Invoice[]>`SELECT "id","hospitalId","status"::text AS status,"total"::text AS total,"currency"::text AS currency,"issuedAt" FROM "Invoice" WHERE "hospitalId"=${l.hospitalId}::uuid AND "id"=${l.invoiceId}::uuid FOR UPDATE`;
  const [p] = await tx.$queryRaw<Payment[]>`SELECT "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"idempotencyKey","providerReference","recordedById","confirmedAt" FROM "Payment" WHERE "hospitalId"=${l.hospitalId}::uuid AND "invoiceId"=${l.invoiceId}::uuid AND "id"=${l.id}::uuid FOR UPDATE`;
  const prefix = `${simulation ? demoPaymentPrefix : 'online:v1:'}${l.hospitalId}:`;
  if (simulation && (n.kind !== 'paid' || reservationId !== l.id || n.reference !== demoReference(n.method,l.id))) conflict();
  if (!i || i.id !== l.invoiceId || i.hospitalId !== l.hospitalId || i.currency !== 'INR' || !stamp(i.issuedAt) || !['ISSUED','PARTIALLY_PAID','PAID'].includes(i.status) || !p || p.id !== l.id || p.hospitalId !== l.hospitalId || p.invoiceId !== l.invoiceId || p.method !== n.method || (p.providerReference !== n.reference && !(p.providerReference === null && p.status === 'PENDING' && reservationId === p.id && n.kind !== 'failed-attempt')) || !uuid(p.recordedById) || typeof p.idempotencyKey !== 'string' || !p.idempotencyKey.startsWith(prefix) || !uuid(p.idempotencyKey.slice(prefix.length)) || p.amount !== decimal(BigInt(n.amountPaise)) || gatewayAmount(n.method,p.amount) !== n.amountPaise || !['PENDING','SUCCEEDED','CANCELLED'].includes(p.status) || (p.status === 'SUCCEEDED' ? !stamp(p.confirmedAt) : p.confirmedAt !== null)) conflict();
  const total = money(i.total);
  if (total <= 0n || money(p.amount) > total) conflict();
  const seen = await getEvent(tx,p,n.eventId);
  if (n.kind === 'failed-attempt') {
    // A failed Razorpay payment is not terminal for the order. It never frees
    // the reservation, changes the ledger or triggers a payment receipt.
    if (!['PENDING','SUCCEEDED'].includes(p.status)) conflict();
    if (seen) return 'duplicate';
    await addEvent(tx,p,n.eventId);
    return 'failed-attempt';
  }
  const marker = n.kind === 'paid' ? `capture:v1:${n.captureReference}` : `expired:v1:${n.reference}`;
  const marked = await getEvent(tx,p,marker);
  const terminal = n.kind === 'paid' ? 'SUCCEEDED' : 'CANCELLED';
  if (p.status === terminal) {
    if (!marked || (terminal === 'SUCCEEDED' && i.status !== 'PAID')) conflict();
    if (!seen) await addEvent(tx,p,n.eventId);
    return 'duplicate';
  }
  if (p.status !== 'PENDING' || seen || marked || i.status === 'PAID') conflict();
  const [ledger] = await tx.$queryRaw<{ paid: string; pendingCount: number; invalid: boolean }[]>`
    SELECT COALESCE(sum("amount") FILTER (WHERE "status"='SUCCEEDED'),0)::numeric::text AS paid,
      count(*) FILTER (WHERE "status"='PENDING')::int AS "pendingCount",
      COALESCE(bool_or(("status"='SUCCEEDED')<>("confirmedAt" IS NOT NULL)),false) AS invalid
    FROM "Payment" WHERE "hospitalId"=${l.hospitalId}::uuid AND "invoiceId"=${l.invoiceId}::uuid`;
  if (!ledger || ledger.pendingCount !== 1 || ledger.invalid !== false) conflict();
  const paid = money(ledger.paid);
  if (paid >= total || total-paid !== money(p.amount) || (paid === 0n ? i.status !== 'ISSUED' : i.status !== 'PARTIALLY_PAID')) conflict();
  // Recover a lost creation acknowledgement only after all terminal-state,
  // identity, collision and ledger checks. Binding and settlement are atomic.
  if (p.providerReference === null) {
    const recovered = await tx.$executeRaw`UPDATE "Payment" SET "providerReference"=${n.reference},"updatedAt"=clock_timestamp()
      WHERE "hospitalId"=${l.hospitalId}::uuid AND "id"=${l.id}::uuid AND "invoiceId"=${l.invoiceId}::uuid AND "method"=${n.method}::"PaymentMethod" AND "amount"=${p.amount}::numeric(14,2) AND "status"='PENDING' AND "confirmedAt" IS NULL AND "providerReference" IS NULL`;
    if (recovered !== 1) conflict();
    const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${l.hospitalId}::uuid,${'ONLINE_CHECKOUT_REFERENCE_RECOVERED'},'Payment',${l.id},${context.ip},${context.requestId})`;
    if (audited !== 1) throw new Error('Payment recovery audit unavailable');
  }
  await addEvent(tx,p,marker);
  await addEvent(tx,p,n.eventId);
  const changed = await tx.$executeRaw`
    UPDATE "Payment" SET "status"=${terminal}::"PaymentStatus","confirmedAt"=CASE WHEN ${terminal}='SUCCEEDED' THEN clock_timestamp() ELSE NULL END,"updatedAt"=clock_timestamp()
    WHERE "hospitalId"=${l.hospitalId}::uuid AND "id"=${l.id}::uuid AND "invoiceId"=${l.invoiceId}::uuid AND "method"=${n.method}::"PaymentMethod" AND "providerReference"=${n.reference} AND "amount"=${p.amount}::numeric(14,2) AND "status"='PENDING' AND "confirmedAt" IS NULL`;
  if (changed !== 1) conflict();
  if (n.kind === 'paid') {
    const updated = await tx.$executeRaw`UPDATE "Invoice" SET "status"='PAID',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${l.hospitalId}::uuid AND "id"=${l.invoiceId}::uuid AND "status"=${i.status}::"InvoiceStatus" AND "issuedAt" IS NOT NULL AND "currency"='INR' AND "total"=${i.total}::numeric(14,2)`;
    if (updated !== 1) conflict();
  }
  const action = simulation ? 'DEMO_PAYMENT_CONFIRMED' : n.kind === 'paid' ? 'ONLINE_PAYMENT_CONFIRMED' : 'ONLINE_CHECKOUT_EXPIRED';
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${l.hospitalId}::uuid,${action},'Payment',${l.id},${context.ip},${context.requestId})`;
  if (audited !== 1) throw new Error('Payment settlement audit unavailable');
  if (n.kind === 'paid') await publishNotification(tx,'PAYMENT_RECEIVED',l.hospitalId,l.id);
  return n.kind === 'paid' ? 'confirmed' : 'cancelled';
}
/** Internal signed-webhook handler. No user/session identity or browser payment
 * callback is accepted. Network proof is obtained before the transaction; all
 * writes (event markers, payment, invoice, audit, receipt) commit together. */
export async function settleTestWebhook(db: AccountDatabase, adapters: GatewayAdapters, method: Gateway, raw: unknown, signature: unknown, context: AuditContext, now = Date.now()): Promise<{ status: Outcome }> {
  if (method !== 'STRIPE' && method !== 'RAZORPAY') invalidRequest();
  const adapter = adapters[method];
  if (!adapter) unavailable();
  const notice = adapter.verify(raw,signature,now);
  if (!notice) invalidRequest();
  if (notice.kind === 'ignored') return { status: 'ignored' };
  if (!validNotice(notice,method)) invalidRequest();
  let reservationId: string | null = null;
  if (notice.kind === 'paid' || notice.kind === 'expired') {
    let verified = false;
    try { verified = notice.kind === 'paid' ? await adapter.confirmCapture(notice) : (await adapter.confirmExpiry?.(notice)) === true; } catch { /* No unconfirmed payment transition. */ }
    if (verified !== true) unavailable();
    if (notice.method === 'STRIPE') reservationId = notice.paymentId;
    else {
      // Capture proof alone identifies an order, not the local reservation.
      // Its authenticated paid-order receipt must independently match.
      try { reservationId = await adapter.confirmOrderReservation?.(notice) ?? null; } catch { /* Missing proof stays pending. */ }
      if (!uuid(reservationId)) unavailable();
    }
  }
  return { status: await db.$transaction(tx => apply(tx,notice,reservationId,context)) };
}

/** Only the internal authenticated demo flow calls this, never a public webhook.
 * The dedicated reservation namespace excludes actual gateway payments. */
export async function settleDemoCapture(tx: AuthTransaction, method: Gateway, paymentId: string, amount: string, raw: unknown, signature: unknown, context: AuditContext): Promise<void> {
  const notice = verifyDemoProof(method,paymentId,amount,raw,signature);
  if (!notice || !validNotice(notice,method)) invalidRequest();
  if (await apply(tx,notice,paymentId,context,true) !== 'confirmed') conflict();
}
