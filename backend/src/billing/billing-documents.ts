import type { CurrentUser, InvoiceItem } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { conflict, missing } from './invoice-draft';
import { decimal, MAX_INVOICE_PAISE, paise } from './invoice-policy';

type DocumentPermission = 'GET /invoices/:id/pdf' | 'GET /payments/:id/receipt';
type Identity = {
  hospitalId: string; hospitalName: string; patientId: string; patientName: string;
  patientNumber: string; invoiceId: string; invoiceNumber: string; currency: string;
};
type CommonRow = Identity & { issuedAt: Date; status: string };
type InvoiceRow = CommonRow & { total: string; paid: string; invalidPayment: boolean; items: InvoiceItem[] };
type ReceiptRow = CommonRow & { simulated?: boolean; paymentId: string; method: string; amount: string; paymentStatus: string; createdAt: Date; confirmedAt: Date };
export type InvoiceDocument = Identity & {
  kind: 'invoice'; issuedAt: string; status: 'ISSUED' | 'PARTIALLY_PAID' | 'PAID';
  total: string; paid: string; outstanding: string; items: InvoiceItem[];
};
export type ReceiptDocument = Identity & {
  kind: 'receipt'; paymentId: string; method: 'CASH' | 'STRIPE' | 'RAZORPAY';
  amount: string; confirmedAt: string; simulated?: true;
};
export type BillingDocument = InvoiceDocument | ReceiptDocument;

export function emptyDocumentQuery(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const proto = Object.getPrototypeOf(raw);
  return (proto === Object.prototype || proto === null) && Object.keys(raw).length === 0;
}
function scope(actor: CurrentUser, permission: DocumentPermission, id: string) {
  if (!isAuthId(actor.hospitalId) || !permits(actor, permission) ||
      !['ACCOUNTANT', 'RECEPTIONIST', 'PATIENT'].includes(actor.role) ||
      (actor.role === 'PATIENT' && !isAuthId(actor.patientId)))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(id)) invalidRequest();
  return { h: actor.hospitalId, patient: actor.role === 'PATIENT' ? actor.patientId : null };
}
function money(value: string): bigint {
  if (typeof value !== 'string') conflict();
  try { return paise(value); } catch { return conflict(); }
}
function iso(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) conflict();
  return value.toISOString();
}
function issued(status: string): status is InvoiceDocument['status'] {
  return status === 'ISSUED' || status === 'PARTIALLY_PAID' || status === 'PAID';
}
function identity(row: CommonRow, h: string, patient: string | null | undefined): Identity {
  if (row.hospitalId !== h || !isAuthId(row.invoiceId) || !isAuthId(row.patientId) || (patient && row.patientId !== patient)) missing();
  if (row.currency !== 'INR' || !issued(row.status) || !row.issuedAt ||
      ![row.hospitalName, row.patientName, row.patientNumber, row.invoiceNumber].every(v => typeof v === 'string' && v.trim() && v.length <= 512)) conflict();
  return { hospitalId: row.hospitalId, hospitalName: row.hospitalName, patientId: row.patientId, patientName: row.patientName, patientNumber: row.patientNumber, invoiceId: row.invoiceId, invoiceNumber: row.invoiceNumber, currency: row.currency };
}
/** A single snapshot of the issued invoice, stored lines and confirmed ledger.
 * Never use current service rates or count unconfirmed payment attempts. */
export async function readInvoiceDocument(tx: AuthTransaction, actor: CurrentUser, id: string): Promise<InvoiceDocument> {
  const { h, patient } = scope(actor, 'GET /invoices/:id/pdf', id);
  const [row] = await tx.$queryRaw<InvoiceRow[]>`
    SELECT i."id" AS "invoiceId",i."hospitalId",i."patientId",i."invoiceNumber",i."currency"::text AS currency,i."status"::text AS status,i."issuedAt",i."total"::text AS total,
      h."name" AS "hospitalName",p."name" AS "patientName",p."patientNumber",
      COALESCE((SELECT sum(pay."amount") FROM "Payment" pay WHERE pay."hospitalId"=i."hospitalId" AND pay."invoiceId"=i."id" AND pay."status"='SUCCEEDED' AND pay."confirmedAt" IS NOT NULL),0.00)::text AS paid,
      EXISTS(SELECT 1 FROM "Payment" pay WHERE pay."hospitalId"=i."hospitalId" AND pay."invoiceId"=i."id" AND pay."status"='SUCCEEDED' AND (pay."confirmedAt" IS NULL OR pay."confirmedAt"<pay."createdAt" OR pay."confirmedAt"<i."issuedAt" OR pay."amount"<=0)) AS "invalidPayment",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l."id",'source',l."source"::text,'sourceId',l."sourceId",'description',l."description",'quantity',l."quantity",'unitPrice',l."unitPrice"::text,'amount',l."amount"::text) ORDER BY l."createdAt",l."id") FROM "InvoiceItem" l WHERE l."hospitalId"=i."hospitalId" AND l."invoiceId"=i."id"),'[]'::jsonb) AS items
    FROM "Invoice" i JOIN "Hospital" h ON h."id"=i."hospitalId" JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
    WHERE i."hospitalId"=${h}::uuid AND i."id"=${id}::uuid AND (${patient ?? null}::uuid IS NULL OR i."patientId"=${patient ?? null}::uuid)
      AND i."issuedAt" IS NOT NULL AND i."status" IN ('ISSUED','PARTIALLY_PAID','PAID')`;
  if (!row || row.invoiceId !== id) missing();
  const base = identity(row, h, patient);
  const date = iso(row.issuedAt), total = money(row.total), paid = money(row.paid);
  if (!issued(row.status) || row.invalidPayment !== false || paid > total ||
      (row.status === 'ISSUED' && paid !== 0n) ||
      (row.status === 'PARTIALLY_PAID' && (paid <= 0n || paid >= total)) ||
      (row.status === 'PAID' && (paid <= 0n || paid !== total)) || !Array.isArray(row.items) || row.items.length === 0) conflict();
  const seen = new Set<string>(), sources = new Set<string>();
  let sum = 0n;
  const items = row.items.map(l => {
    const source = `${l.source}:${l.sourceId}`;
    if (!isAuthId(l.id) || !isAuthId(l.sourceId) || seen.has(l.id) || sources.has(source) ||
        !['CONSULTATION','LAB','PHARMACY','ROOM'].includes(l.source) || !Number.isSafeInteger(l.quantity) || l.quantity <= 0 ||
        typeof l.description !== 'string' || !l.description.trim() || l.description.length > 1024 ||
        money(l.unitPrice) * BigInt(l.quantity) !== money(l.amount)) conflict();
    seen.add(l.id); sources.add(source); sum += money(l.amount);
    if (sum > MAX_INVOICE_PAISE) conflict();
    return { id:l.id, source:l.source, sourceId:l.sourceId, description:l.description, quantity:l.quantity, unitPrice:l.unitPrice, amount:l.amount };
  });
  if (sum !== total || items.filter(l => l.source === 'CONSULTATION').length !== 1) conflict();
  return { ...base, kind:'invoice', issuedAt:date, status:row.status, total:decimal(total), paid:decimal(paid), outstanding:decimal(total-paid), items };
}
/** A receipt attests to one confirmed transaction, not the current invoice balance. */
export async function readReceiptDocument(tx: AuthTransaction, actor: CurrentUser, id: string): Promise<ReceiptDocument> {
  const { h, patient } = scope(actor, 'GET /payments/:id/receipt', id);
  const [row] = await tx.$queryRaw<ReceiptRow[]>`
    SELECT pay."id" AS "paymentId",pay."method"::text AS method,pay."status"::text AS "paymentStatus",pay."amount"::text AS amount,pay."createdAt",pay."confirmedAt",(pay."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated,
      i."id" AS "invoiceId",i."hospitalId",i."patientId",i."invoiceNumber",i."currency"::text AS currency,i."status"::text AS status,i."issuedAt",
      h."name" AS "hospitalName",p."name" AS "patientName",p."patientNumber"
    FROM "Payment" pay JOIN "Invoice" i ON i."hospitalId"=pay."hospitalId" AND i."id"=pay."invoiceId"
    JOIN "Hospital" h ON h."id"=i."hospitalId" JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
    WHERE pay."hospitalId"=${h}::uuid AND pay."id"=${id}::uuid AND (${patient ?? null}::uuid IS NULL OR i."patientId"=${patient ?? null}::uuid)
      AND pay."status"='SUCCEEDED' AND pay."confirmedAt" IS NOT NULL AND i."issuedAt" IS NOT NULL AND i."status" IN ('PARTIALLY_PAID','PAID')`;
  if (!row || row.paymentId !== id) missing();
  const base = identity(row, h, patient);
  if (row.paymentStatus !== 'SUCCEEDED' || !row.confirmedAt || (row.status !== 'PARTIALLY_PAID' && row.status !== 'PAID')) missing();
  const confirmed = iso(row.confirmedAt);
  if (confirmed < iso(row.createdAt) || confirmed < iso(row.issuedAt) || money(row.amount) <= 0n ||
      (row.method !== 'CASH' && row.method !== 'STRIPE' && row.method !== 'RAZORPAY')) conflict();
  return { ...base, kind:'receipt', paymentId:row.paymentId, method:row.method, amount:row.amount, confirmedAt:confirmed, ...(row.simulated === true ? { simulated:true as const } : {}) };
}
function escape(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]!);
}
export function billingDocumentHtml(doc: BillingDocument): string {
  const e = escape;
  const title = doc.kind === 'invoice' ? 'Invoice' : 'Payment receipt';
  const cash = (value: string) => `INR ${e(value)}`;
  const content = doc.kind === 'invoice'
    ? `<p>Issued (UTC): ${e(doc.issuedAt)}</p><p>Status: ${e(doc.status.replaceAll('_',' '))}</p><table><thead><tr><th>Service</th><th>Quantity</th><th>Unit price (INR)</th><th>Amount (INR)</th></tr></thead><tbody>${doc.items.map(l=>`<tr><td>${e(l.description)}</td><td>${l.quantity}</td><td>${e(l.unitPrice)}</td><td>${e(l.amount)}</td></tr>`).join('')}</tbody></table><section class="totals"><p>Total: ${cash(doc.total)}</p><p>Confirmed payments: ${cash(doc.paid)}</p><p class="emphasis">Outstanding: ${cash(doc.outstanding)}</p></section><p class="foot">Balance as recorded when this copy was generated. Pending and failed attempts are excluded.</p>`
    : `<p>Receipt reference: ${e(doc.paymentId)}</p><p>Confirmed (UTC): ${e(doc.confirmedAt)}</p><p>Method: ${doc.method === 'CASH' ? 'Cash' : `${e(doc.method)} (${doc.simulated ? 'simulated demo; no real funds' : 'test mode'})`}</p><section class="totals"><p class="emphasis">Amount received: ${cash(doc.amount)}</p><p>Payment status: Confirmed${doc.method === 'CASH' ? '' : ' (test transaction; no real funds)'}</p></section><p class="foot">This receipt records one confirmed payment. It is not proof of full invoice settlement.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>@page{size:A4;margin:18mm}*{box-sizing:border-box}body{font:12px Arial,sans-serif;color:#203e40}h1{font-size:24px;color:#0f766e;margin:0 0 8px}h2{font-size:16px;margin:16px 0 10px}p{margin:8px 0;overflow-wrap:anywhere}header{border-bottom:2px solid #14b8a6;padding-bottom:12px}table{width:100%;border-collapse:collapse;table-layout:fixed;margin:18px 0}th,td{padding:8px;border-bottom:1px solid #d5e5e4;text-align:right;overflow-wrap:anywhere;vertical-align:top}th:first-child,td:first-child{text-align:left;width:43%}th{background:#edf9f6}tr{break-inside:avoid}thead{display:table-header-group}.meta,.totals{background:#f2f9f7;padding:12px;margin:16px 0;break-inside:avoid}.totals{text-align:right}.emphasis{font-weight:bold;font-size:15px;color:#0f766e}.foot{color:#53696b;margin-top:24px}</style></head><body><header><h1>${e(doc.hospitalName)}</h1><h2>${title}</h2></header><section class="meta"><p>Invoice: ${e(doc.invoiceNumber)}</p><p>Patient: ${e(doc.patientName)} (${e(doc.patientNumber)})</p></section>${content}</body></html>`;
}
/** Release the DB transaction during printing. Recheck the exact authorized
 * projection afterward so account changes and concurrent settlement fail closed. */
export async function verifiedBillingPdf(load: () => Promise<BillingDocument>, render: (html: string) => Promise<Buffer>): Promise<Buffer> {
  const document = await load();
  const bytes = await render(billingDocumentHtml(document));
  const current = await load();
  if (JSON.stringify(current) !== JSON.stringify(document))
    throw new AuthHttpError(409,'DOCUMENT_CHANGED','The billing document changed. Refresh and download again.');
  return bytes;
}
