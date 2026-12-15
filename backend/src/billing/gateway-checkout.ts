import { randomUUID } from 'node:crypto';
import type { CurrentUser, PaymentStatus } from '@medcore/types';
import type { AccountDatabase, AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { gatewayAmount, validGatewayCheckout, type Checkout, type Gateway, type GatewayAdapters } from './gateway-adapters';
import { conflict, missing } from './invoice-draft';
import { createDemoProof, demoPaymentPrefix, demoReference } from './demo-payment-proof';
import { settleDemoCapture } from './gateway-settlement';
import { decimal, paise } from './invoice-policy';

export const checkoutPermission = 'POST /invoices/:id/checkout';
/** Caller must use authorizedResource with checkoutPermission, never a caller-supplied actor. */
export type CheckoutAccess = <T>(work: (tx: AuthTransaction, actor: CurrentUser) => Promise<T>) => Promise<T>;
type Input = { method: Gateway; expectedOutstanding: string; idempotencyKey: string; confirmed: true };
type Owner = { hospitalId: string; patientId: string; userId: string };
type Invoice = { id: string; hospitalId: string; patientId: string; status: string; issuedAt: Date | null; currency: string; total: string };
type Reservation = Owner & { paymentId: string; invoiceId: string; method: Gateway; amount: string; key: string };
type PaymentRow = { id: string; hospitalId: string; invoiceId: string; recordedById: string | null; method: string; amount: string; idempotencyKey: string; status: PaymentStatus; confirmedAt: Date | null; providerReference: string | null };
type ResumeInput = { paymentId: string; expectedOutstanding: string; confirmed: true };
type ResumeRow = PaymentRow & { createdAt: Date };
type ResumeReservation = Reservation & { reference: string | null; createdAt: number };
type Existing = { status: 'existing'; paymentId: string; amount: string; paymentStatus: PaymentStatus };
export type CheckoutResult = Existing | { status: 'pending'; paymentId: string; amount: string } | { status: 'created'; paymentId: string; amount: string; checkout: Checkout };
export type ResumeResult = Existing | { status: 'pending'; paymentId: string; amount: string } | { status: 'resumed'; paymentId: string; amount: string; checkout: Checkout };
const uuid = (v: unknown): v is string => isAuthId(v) && v.length === 36;
const validStamp = (v: unknown): v is Date => v instanceof Date && Number.isFinite(v.getTime());

export function checkoutInput(raw: unknown): Input | null {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length !== 4 || !['method','expectedOutstanding','idempotencyKey','confirmed'].every(k => Object.hasOwn(r,k)) || (r.method !== 'STRIPE' && r.method !== 'RAZORPAY') || r.confirmed !== true || !uuid(r.idempotencyKey) || typeof r.expectedOutstanding !== 'string' || gatewayAmount(r.method,r.expectedOutstanding) === null) return null;
  return { method: r.method, expectedOutstanding: r.expectedOutstanding, idempotencyKey: r.idempotencyKey, confirmed: true };
}
export function resumeInput(raw: unknown): ResumeInput | null {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length !== 3 || !['paymentId','expectedOutstanding','confirmed'].every(k => Object.hasOwn(r,k)) || r.confirmed !== true || !uuid(r.paymentId) || typeof r.expectedOutstanding !== 'string' || gatewayAmount('STRIPE',r.expectedOutstanding) === null) return null;
  return { paymentId: r.paymentId, expectedOutstanding: r.expectedOutstanding, confirmed: true };
}
function owner(actor: CurrentUser): Owner {
  if (actor.role !== 'PATIENT' || !uuid(actor.id) || !uuid(actor.hospitalId) || !uuid(actor.patientId) || ![checkoutPermission,'GET /invoices/:id','GET /invoices/:id/payments'].every(p => permits(actor,p))) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
  return { hospitalId: actor.hospitalId, patientId: actor.patientId, userId: actor.id };
}
function exactMoney(value: string): bigint {
  try {
    const n = paise(value);
    if (decimal(n) !== value) return conflict();
    return n;
  } catch { return conflict(); }
}
async function ownedInvoice(tx: AuthTransaction, o: Owner, invoiceId: string): Promise<Invoice> {
  await lockPatientIdentity(tx,o.hospitalId);
  // Live patient link is checked again after taking the shared billing lock.
  const [i] = await tx.$queryRaw<Invoice[]>`
    SELECT i."id",i."hospitalId",i."patientId",i."status"::text AS status,i."issuedAt",i."currency"::text AS currency,i."total"::text AS total
    FROM "Invoice" i JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
    JOIN "PatientAccount" a ON a."hospitalId"=p."hospitalId" AND a."patientId"=p."id"
    WHERE i."hospitalId"=${o.hospitalId}::uuid AND i."id"=${invoiceId}::uuid AND i."patientId"=${o.patientId}::uuid AND a."userId"=${o.userId}::uuid AND p."deletedAt" IS NULL
    AND i."issuedAt" IS NOT NULL AND i."status"<>'DRAFT' FOR UPDATE OF i`;
  if (!i || i.id !== invoiceId || i.hospitalId !== o.hospitalId || i.patientId !== o.patientId) missing();
  if (!validStamp(i.issuedAt) || i.currency !== 'INR' || !['ISSUED','PARTIALLY_PAID','PAID'].includes(i.status) || exactMoney(i.total) <= 0n) conflict();
  return i;
}
async function paymentByKey(tx: AuthTransaction, h: string, key: string): Promise<PaymentRow | undefined> {
  const rows = await tx.$queryRaw<PaymentRow[]>`SELECT "id","hospitalId","invoiceId","recordedById","method"::text AS method,"amount"::text AS amount,"idempotencyKey","status"::text AS status,"confirmedAt","providerReference" FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "idempotencyKey"=${key} FOR UPDATE`;
  if (rows.length > 1) conflict();
  return rows[0];
}
function matching(p: PaymentRow, r: Omit<Reservation,'paymentId'>): boolean {
  return uuid(p.id) && p.hospitalId === r.hospitalId && p.invoiceId === r.invoiceId && p.recordedById === r.userId && p.method === r.method && p.amount === r.amount && p.idempotencyKey === r.key && ['PENDING','SUCCEEDED','FAILED','CANCELLED'].includes(p.status) && (p.status === 'SUCCEEDED' ? validStamp(p.confirmedAt) : p.confirmedAt === null);
}
function existing(p: PaymentRow): Existing {
  return { status: 'existing', paymentId: p.id, amount: p.amount, paymentStatus: p.status };
}
async function reserve(tx: AuthTransaction, actor: CurrentUser, invoiceId: string, input: Input, context: AuditContext, simulation = false): Promise<Reservation | Existing> {
  const o = owner(actor), i = await ownedInvoice(tx,o,invoiceId);
  const key = `${simulation ? demoPaymentPrefix : 'online:v1:'}${o.hospitalId}:${input.idempotencyKey}`;
  const wanted = { ...o, invoiceId, method: input.method, amount: input.expectedOutstanding, key };
  const previous = await paymentByKey(tx,o.hospitalId,key);
  if (previous) {
    if (!matching(previous,wanted) || (simulation && (previous.status !== 'SUCCEEDED' || previous.providerReference !== demoReference(input.method,previous.id) || i.status !== 'PAID'))) conflict();
    // Even a lost creation response must never create another order.
    return existing(previous);
  }
  if (i.status === 'PAID') conflict();
  const [ledger] = await tx.$queryRaw<{ paid: string; pending: boolean; invalid: boolean }[]>`
    SELECT COALESCE(sum("amount") FILTER (WHERE "status"='SUCCEEDED'),0)::numeric::text AS paid,
      COALESCE(bool_or("status"='PENDING'),false) AS pending,
      COALESCE(bool_or(("status"='SUCCEEDED')<>("confirmedAt" IS NOT NULL)),false) AS invalid
    FROM "Payment" WHERE "hospitalId"=${o.hospitalId}::uuid AND "invoiceId"=${invoiceId}::uuid`;
  if (!ledger || ledger.pending !== false || ledger.invalid !== false) conflict();
  const total = exactMoney(i.total), paid = exactMoney(ledger.paid === '0' ? '0.00' : ledger.paid);
  if (paid >= total || (paid === 0n ? i.status !== 'ISSUED' : i.status !== 'PARTIALLY_PAID')) conflict();
  const amount = decimal(total-paid);
  if (amount !== input.expectedOutstanding || gatewayAmount(input.method,amount) === null) conflict();
  const r: Reservation = { ...wanted, amount, paymentId: randomUUID() };
  const changed = await tx.$executeRaw`
    INSERT INTO "Payment" ("id","hospitalId","invoiceId","method","status","amount","idempotencyKey","recordedById","updatedAt")
    VALUES (${r.paymentId}::uuid,${r.hospitalId}::uuid,${r.invoiceId}::uuid,${r.method}::"PaymentMethod",'PENDING',${r.amount}::numeric(14,2),${r.key},${r.userId}::uuid,clock_timestamp()) ON CONFLICT ("idempotencyKey") DO NOTHING`;
  if (changed !== 1) conflict();
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${r.hospitalId}::uuid,${r.userId}::uuid,${'ONLINE_CHECKOUT_RESERVED'},'Payment',${r.paymentId},${context.ip},${context.requestId})`;
  if (audited !== 1) throw new Error('Checkout reservation audit was not recorded');
  return r;
}
/** Bind provider acknowledgement in a separate server-owned transaction. The
 * original account may have been revoked while the remote request was in
 * flight; preserving the reference is still necessary for safe settlement.
 * No checkout secret/URL is stored, no successful payment is written. */
async function bind(tx: AuthTransaction, r: Reservation, checkout: Checkout, context: AuditContext): Promise<void> {
  const [h] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Hospital" WHERE "id"=${r.hospitalId}::uuid FOR SHARE`;
  if (h?.id !== r.hospitalId) conflict();
  await lockPatientIdentity(tx,r.hospitalId);
  const [i] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice" WHERE "hospitalId"=${r.hospitalId}::uuid AND "id"=${r.invoiceId}::uuid AND "patientId"=${r.patientId}::uuid FOR UPDATE`;
  if (i?.id !== r.invoiceId) conflict();
  await bindReference(tx,r,checkout,context);
}
async function bindReference(tx: AuthTransaction, r: Reservation, checkout: Checkout, context: AuditContext): Promise<void> {
  const updated = await tx.$executeRaw`
    UPDATE "Payment" SET "providerReference"=${checkout.reference},"updatedAt"=clock_timestamp()
    WHERE "hospitalId"=${r.hospitalId}::uuid AND "id"=${r.paymentId}::uuid AND "invoiceId"=${r.invoiceId}::uuid AND "recordedById"=${r.userId}::uuid AND "method"=${r.method}::"PaymentMethod" AND "amount"=${r.amount}::numeric(14,2) AND "idempotencyKey"=${r.key} AND "status"='PENDING' AND "confirmedAt" IS NULL AND "providerReference" IS NULL`;
  if (updated !== 1) {
    const current = await paymentByKey(tx,r.hospitalId,r.key);
    if (updated === 0 && current && matching(current,r) && current.id === r.paymentId && current.providerReference === checkout.reference && ['PENDING','SUCCEEDED','CANCELLED'].includes(current.status)) return;
    conflict();
  }
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${r.hospitalId}::uuid,${'ONLINE_CHECKOUT_REFERENCE_BOUND'},'Payment',${r.paymentId},${context.ip},${context.requestId})`;
  if (audited !== 1) throw new Error('Checkout reference audit was not recorded');
}
/** Session-bound checkout orchestration. Signed settlement and recovery must
 * be connected before enabling adapters. Remote IO happens only after reservation commit,
 * never inside a SQL transaction. An ambiguous outcome remains PENDING. */
export async function beginTestCheckout(access: CheckoutAccess, db: AccountDatabase, adapters: GatewayAdapters, invoiceId: string, raw: unknown, context: AuditContext): Promise<CheckoutResult> {
  const input = checkoutInput(raw);
  if (!uuid(invoiceId) || !input) invalidRequest();
  const adapter = adapters[input.method];
  if (!adapter) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Online test payment is unavailable.');
  const reserved = await access((tx,actor) => reserve(tx,actor,invoiceId,input,context));
  if ('status' in reserved) return reserved;
  const r = reserved;
  let checkout: Checkout | null = null;
  try {
    const outcome = await adapter.create({ method: r.method, paymentId: r.paymentId, amount: r.amount });
    if (outcome.status === 'created' && validGatewayCheckout(outcome.checkout,r.method)) checkout = outcome.checkout;
  } catch { /* No remote response is safe evidence of cancellation. */ }
  if (checkout) await db.$transaction(tx => bind(tx,r,checkout,context));
  const result = checkout;
  // Revalidate the original session and exact own invoice/payment before any
  // hosted checkout URL or public key may reach the initiating browser.
  return access(async (tx,actor) => {
    const o = owner(actor);
    if (o.hospitalId !== r.hospitalId || o.patientId !== r.patientId || o.userId !== r.userId) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
    const i = await ownedInvoice(tx,o,r.invoiceId);
    const p = await paymentByKey(tx,r.hospitalId,r.key);
    if (!p || !matching(p,r) || p.id !== r.paymentId) conflict();
    if (p.status !== 'PENDING') return existing(p);
    if (i.status === 'PAID' || p.providerReference !== (result?.reference ?? null)) conflict();
    return result ? { status: 'created', paymentId: p.id, amount: p.amount, checkout: result } : { status: 'pending', paymentId: p.id, amount: p.amount };
  });
}

/** The browser supplies only the internal payment ID and reviewed amount.
 * All provider identity is loaded from the original, owned reservation. */
async function loadResume(tx: AuthTransaction, actor: CurrentUser, invoiceId: string, input: ResumeInput): Promise<ResumeReservation | Existing> {
  const o = owner(actor), i = await ownedInvoice(tx,o,invoiceId);
  const rows = await tx.$queryRaw<ResumeRow[]>`SELECT "id","hospitalId","invoiceId","recordedById","method"::text AS method,"amount"::text AS amount,"idempotencyKey","status"::text AS status,"confirmedAt","providerReference","createdAt" FROM "Payment" WHERE "hospitalId"=${o.hospitalId}::uuid AND "invoiceId"=${invoiceId}::uuid AND "id"=${input.paymentId}::uuid FOR UPDATE`;
  if (rows.length === 0) missing();
  if (rows.length !== 1) conflict();
  const p = rows[0];
  const prefix = `online:v1:${o.hospitalId}:`;
  if (p.id !== input.paymentId || p.recordedById !== o.userId || p.hospitalId !== o.hospitalId || p.invoiceId !== invoiceId) missing();
  if ((p.method !== 'STRIPE' && p.method !== 'RAZORPAY') || typeof p.idempotencyKey !== 'string' || !p.idempotencyKey.startsWith(prefix) || !uuid(p.idempotencyKey.slice(prefix.length)) || gatewayAmount(p.method,p.amount) === null || p.amount !== input.expectedOutstanding || !validStamp(p.createdAt) || (p.providerReference !== null && typeof p.providerReference !== 'string')) conflict();
  const r: ResumeReservation = { ...o, invoiceId, paymentId: p.id, method: p.method, amount: p.amount, key: p.idempotencyKey, reference: p.providerReference, createdAt: Math.floor(p.createdAt.getTime()/1000) };
  if (!matching(p,r)) conflict();
  if (p.status !== 'PENDING') return existing(p);
  const [ledger] = await tx.$queryRaw<{ paid: string; pending: number; invalid: boolean }[]>`
    SELECT COALESCE(sum("amount") FILTER (WHERE "status"='SUCCEEDED'),0)::numeric::text AS paid,
      count(*) FILTER (WHERE "status"='PENDING')::int AS pending,
      COALESCE(bool_or(("status"='SUCCEEDED')<>("confirmedAt" IS NOT NULL)),false) AS invalid
    FROM "Payment" WHERE "hospitalId"=${o.hospitalId}::uuid AND "invoiceId"=${invoiceId}::uuid`;
  if (!ledger || ledger.pending !== 1 || ledger.invalid !== false) conflict();
  const total = exactMoney(i.total), paid = exactMoney(ledger.paid === '0' ? '0.00' : ledger.paid);
  if (paid >= total || (paid === 0n ? i.status !== 'ISSUED' : i.status !== 'PARTIALLY_PAID') || decimal(total-paid) !== r.amount) conflict();
  return r;
}
/** No provider creation, ledger settlement or cancellation is performed by
 * resume. A second live authorization transaction gates reference binding and
 * any return of hosted checkout details. */
export async function resumeTestCheckout(access: CheckoutAccess, adapters: GatewayAdapters, invoiceId: string, raw: unknown, context: AuditContext): Promise<ResumeResult> {
  const input = resumeInput(raw);
  if (!uuid(invoiceId) || !input) invalidRequest();
  const original = await access((tx,actor) => loadResume(tx,actor,invoiceId,input));
  if ('status' in original) return original;
  const adapter = adapters[original.method];
  if (!adapter?.resume) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Online test payment is unavailable.');
  let checkout: Checkout | null = null;
  try {
    const result = await adapter.resume({ method: original.method, paymentId: original.paymentId, amount: original.amount, reference: original.reference, createdAt: original.createdAt });
    if (validGatewayCheckout(result,original.method) && (original.reference === null || original.reference === result.reference)) checkout = result;
  } catch { /* A lookup failure is not a terminal payment outcome. */ }
  const result = checkout;
  return access(async (tx,actor) => {
    const o = owner(actor);
    if (o.hospitalId !== original.hospitalId || o.patientId !== original.patientId || o.userId !== original.userId) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
    const current = await loadResume(tx,actor,invoiceId,input);
    if ('status' in current) return current;
    if (current.key !== original.key || current.method !== original.method || current.createdAt !== original.createdAt || (original.reference !== null && current.reference !== original.reference)) conflict();
    if (!result) return { status: 'pending', paymentId: current.paymentId, amount: current.amount };
    if (current.reference !== null && current.reference !== result.reference) conflict();
    if (current.reference === null) await bindReference(tx,current,result,context);
    return { status: 'resumed', paymentId: current.paymentId, amount: current.amount, checkout: result };
  });
}

export function demoCheckoutInput(raw: unknown): Input | null {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const { simulation, ...input } = raw as Record<string,unknown>;
  return simulation === true ? checkoutInput(input) : null;
}
/** One atomic, authorized demo transaction. A failed proof, audit, or delivery
 * rolls back reservation and ledger together; no external network calls. */
export async function simulateCheckout(access: CheckoutAccess, invoiceId: string, raw: unknown, context: AuditContext) {
  const input = demoCheckoutInput(raw);
  if (!uuid(invoiceId) || !input) invalidRequest();
  return access(async (tx,actor) => {
    const r = await reserve(tx,actor,invoiceId,input,context,true);
    if ('status' in r) {
      if (r.paymentStatus !== 'SUCCEEDED') conflict();
      return { status:'simulated' as const, paymentId:r.paymentId, amount:r.amount, simulated:true as const };
    }
    const proof = createDemoProof(r.method,r.paymentId,r.amount);
    await settleDemoCapture(tx,r.method,r.paymentId,r.amount,proof.raw,proof.signature,context);
    return { status:'simulated' as const, paymentId:r.paymentId, amount:r.amount, simulated:true as const };
  });
}
