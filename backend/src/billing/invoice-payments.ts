import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type { ApiPage, BillingInvoice, BillingPayment, CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { conflict, missing, recalculate } from './invoice-draft';
import { cashPaymentInput, invoiceScope, paise, paymentPageQuery, type InvoicePermission } from './invoice-policy';
import { invoiceDetail } from './invoice-service';

function scope(actor: CurrentUser, permission: InvoicePermission): string {
  if (!invoiceScope(actor, permission) || !actor.hospitalId)
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  return actor.hospitalId;
}

/** Only the room selection workflow can safely reconstruct a removed charge
 * from an immutable service record. Consultation and automatic department
 * charges are deliberately protected. Finalization still requires every room. */
export async function removeDraftItem(tx: AuthTransaction, actor: CurrentUser, id: string, itemId: string, context: AuditContext): Promise<BillingInvoice> {
  const h = scope(actor, 'DELETE /invoices/:id/items/:itemId');
  scope(actor, 'GET /invoices/:id');
  if (!isAuthId(id) || !isAuthId(itemId)) invalidRequest();
  await lockPatientIdentity(tx, h);
  const [invoice] = await tx.$queryRaw<{status: string; issuedAt: Date | null}[]>`SELECT "status"::text AS status,"issuedAt" FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!invoice) missing();
  if (invoice.status !== 'DRAFT' || invoice.issuedAt !== null) conflict();
  const [item] = await tx.$queryRaw<{source: string; sourceId: string; amount: string}[]>`SELECT "source"::text AS source,"sourceId","amount"::text AS amount FROM "InvoiceItem" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid AND "id"=${itemId}::uuid FOR UPDATE`;
  if (!item) missing();
  if (item.source !== 'ROOM') conflict();
  const changed = await tx.$executeRaw`DELETE FROM "InvoiceItem" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid AND "id"=${itemId}::uuid AND "source"='ROOM'`;
  if (changed !== 1) conflict();
  await recalculate(tx, h, id);
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'INVOICE_DRAFT_ITEM_REMOVED'},'Invoice',${id},${context.ip},${context.requestId},${JSON.stringify({ itemId, source: item.source, sourceId: item.sourceId, amount: item.amount })}::jsonb)`;
  if (audited !== 1) throw new Error('Invoice removal audit was not recorded');
  const result = await invoiceDetail(tx, actor, id);
  if (!('items' in result) || result.status !== 'DRAFT' || result.items.some(i => i.id === itemId)) throw new Error('Draft invoice projection unavailable');
  return result;
}

type PaymentRow = Omit<BillingPayment, 'createdAt' | 'confirmedAt'> & { createdAt: Date | string; confirmedAt: Date | string | null };
type ExistingPayment = PaymentRow & { recordedById: string | null };
function project(row: PaymentRow): BillingPayment {
  return { id: row.id, hospitalId: row.hospitalId, invoiceId: row.invoiceId, method: row.method, status: row.status, amount: row.amount, createdAt: new Date(row.createdAt).toISOString(), confirmedAt: row.confirmedAt === null ? null : new Date(row.confirmedAt).toISOString(), ...(row.simulated === true ? { simulated:true as const } : {}) };
}

export async function listInvoicePayments(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown): Promise<ApiPage<BillingPayment>> {
  const h = scope(actor, 'GET /invoices/:id/payments');
  const q = paymentPageQuery(raw);
  if (!isAuthId(id) || !q) invalidRequest();
  const patient = actor.role === 'PATIENT';
  const [row] = await tx.$queryRaw<{visible: boolean; total: number; items: PaymentRow[]}[]>`
    WITH authorized AS (
      SELECT i."id",i."hospitalId" FROM "Invoice" i WHERE i."hospitalId"=${h}::uuid AND i."id"=${id}::uuid
      AND (NOT ${patient}::boolean OR (i."patientId"=${patient ? actor.patientId : null}::uuid AND i."issuedAt" IS NOT NULL AND i."status"<>'DRAFT'))
    ), visible AS (
      SELECT p."id",p."hospitalId",p."invoiceId",p."method"::text AS method,p."status"::text AS status,p."amount"::text AS amount,p."createdAt",p."confirmedAt",(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated
      FROM "Payment" p JOIN authorized a ON a."hospitalId"=p."hospitalId" AND a."id"=p."invoiceId"
    ), selected AS (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(q.page-1)*q.limit} LIMIT ${q.limit})
    SELECT EXISTS(SELECT 1 FROM authorized) AS visible,(SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!row || !row.visible) missing();
  return { success: true, data: row.items.map(project), meta: { page: q.page, limit: q.limit, total: row.total, totalPages: Math.ceil(row.total/q.limit) } };
}

/** Successful cash records are the only cash entries. No provider event or
 * simulated electronic confirmation. Keys are tenant-scoped and bound to the
 * original invoice, amount and recording account. Future online writers must
 * use the same hospital/invoice lock and outstanding-balance rules. */
export async function recordCashPayment(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext): Promise<BillingPayment> {
  const h = scope(actor, 'POST /invoices/:id/cash-payments');
  const input = cashPaymentInput(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await lockPatientIdentity(tx, h);
  const [invoice] = await tx.$queryRaw<{status: string; issuedAt: Date | null; currency: string; total: string}[]>`SELECT "status"::text AS status,"issuedAt","currency"::text AS currency,"total"::text AS total FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!invoice) missing();
  if (!invoice.issuedAt || invoice.currency !== 'INR' || !['ISSUED','PARTIALLY_PAID','PAID'].includes(invoice.status)) conflict();
  const key = `cash:v1:${h}:${input.idempotencyKey}`;
  const [existing] = await tx.$queryRaw<ExistingPayment[]>`SELECT "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"createdAt","confirmedAt","recordedById" FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "idempotencyKey"=${key}`;
  if (existing) {
    if (existing.invoiceId !== id || existing.recordedById !== actor.id || existing.method !== 'CASH' || existing.status !== 'SUCCEEDED' || existing.amount !== input.amount || !existing.confirmedAt) conflict();
    return project(existing);
  }
  if (invoice.status === 'PAID') conflict();
  const [ledger] = await tx.$queryRaw<{paid: string; pending: boolean; unconfirmed: boolean}[]>`
    SELECT COALESCE(sum("amount") FILTER (WHERE "status"='SUCCEEDED'),0)::numeric::text AS paid,
      COALESCE(bool_or("status"='PENDING'),false) AS pending,
      COALESCE(bool_or("status"='SUCCEEDED' AND "confirmedAt" IS NULL),false) AS unconfirmed
    FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid`;
  if (!ledger || ledger.pending || ledger.unconfirmed) conflict();
  let paid: bigint, total: bigint;
  try {
    paid = paise(ledger.paid === '0' ? '0.00' : ledger.paid);
    total = paise(invoice.total);
  } catch {
    return conflict();
  }
  const amount = paise(input.amount);
  if (paid >= total || (paid === 0n ? invoice.status !== 'ISSUED' : invoice.status !== 'PARTIALLY_PAID') || amount > total-paid) conflict();
  const status = paid + amount === total ? 'PAID' : 'PARTIALLY_PAID';
  const paymentId = randomUUID();
  const [payment] = await tx.$queryRaw<PaymentRow[]>`
    WITH stamp AS (SELECT clock_timestamp() AS captured)
    INSERT INTO "Payment" ("id","hospitalId","invoiceId","method","status","amount","idempotencyKey","recordedById","confirmedAt","createdAt","updatedAt")
    SELECT ${paymentId}::uuid,${h}::uuid,${id}::uuid,'CASH'::"PaymentMethod",'SUCCEEDED'::"PaymentStatus",${input.amount}::numeric(14,2),${key}::text,${actor.id}::uuid,captured,captured,captured FROM stamp WHERE true
    ON CONFLICT ("idempotencyKey") DO NOTHING
    RETURNING "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"createdAt","confirmedAt"`;
  if (!payment) conflict();
  const changed = await tx.$executeRaw`UPDATE "Invoice" SET "status"=${status}::"InvoiceStatus","updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"=${invoice.status}::"InvoiceStatus" AND "issuedAt" IS NOT NULL AND "total"=${invoice.total}::numeric(14,2)`;
  if (changed !== 1) conflict();
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'CASH_PAYMENT_RECORDED'},'Payment',${paymentId},${context.ip},${context.requestId})`;
  if (audited !== 1) throw new Error('Cash payment audit was not recorded');
  await publishNotification(tx, 'PAYMENT_RECEIVED', h, paymentId);
  return project(payment);
}
