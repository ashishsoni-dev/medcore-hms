import { randomUUID } from 'node:crypto';
import type { ApiPage, CurrentUser, InsuranceClaim, PatientInsuranceClaim, ReconciliationPayment, PaymentReconciliationReceipt } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { validClinicalKey } from '../database/clinical-key';
import { lockPatientIdentity } from '../patients/patient-identity';
import { conflict, missing } from './invoice-draft';
import { decimal, paise } from './invoice-policy';
import { claimInput, claimDecision, claimQuery, claimStatuses, patientClaimScope, patientClaimQuery, patientClaimStatuses, financeScope, financeText, reconciliationQuery, reconciliationInput, paymentStatuses, type FinancePermission } from './insurance-policy';

function scope(actor: CurrentUser, permission: FinancePermission): string {
  if (!financeScope(actor,permission) || !actor.hospitalId) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
  return actor.hospitalId;
}
function claimKey(key: unknown): asserts key is string {
  if (!validClinicalKey(key)) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Insurance service unavailable.');
}
function money(value: string): bigint {
  try { return paise(value); } catch { return conflict(); }
}
function iso(raw: Date | string): string {
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) conflict();
  return d.toISOString();
}
type InvoiceState = { status: string; issuedAt: Date | string | null; currency: string; total: string; paid: string; invalidPayment: boolean };
/** Claims and reconciliation use the confirmed ledger, never approved claim amounts. */
function outstanding(i: InvoiceState): string {
  const total = money(i.total), paid = money(i.paid);
  if (!i.issuedAt || i.currency !== 'INR' || i.invalidPayment !== false || total <= 0n || paid > total ||
      (paid === 0n ? i.status !== 'ISSUED' : paid === total ? i.status !== 'PAID' : i.status !== 'PARTIALLY_PAID')) conflict();
  return decimal(total-paid);
}
async function lockInvoice(tx: AuthTransaction, h: string, invoiceId: string): Promise<InvoiceState> {
  const [i] = await tx.$queryRaw<InvoiceState[]>`SELECT i."status"::text AS status,i."issuedAt",i."currency"::text AS currency,i."total"::text AS total,
    COALESCE((SELECT sum(p."amount") FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i."id" AND p."status"='SUCCEEDED' AND p."confirmedAt" IS NOT NULL),0.00)::text AS paid,
    EXISTS(SELECT 1 FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i."id" AND p."status"='SUCCEEDED' AND (p."confirmedAt" IS NULL OR p."confirmedAt"<p."createdAt" OR p."confirmedAt"<i."issuedAt" OR p."amount"<=0)) AS "invalidPayment"
    FROM "Invoice" i WHERE i."hospitalId"=${h}::uuid AND i."id"=${invoiceId}::uuid FOR UPDATE OF i`;
  if (!i) missing();
  return i;
}
async function audit(tx: AuthTransaction, actor: CurrentUser, h: string, id: string, action: string, context: AuditContext, metadata: object) {
  const n = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'InsuranceClaim',${id},${context.ip},${context.requestId},${JSON.stringify(metadata)}::jsonb)`;
  if (n !== 1) throw new Error('Insurance audit was not recorded');
}
type ClaimRow = Omit<InsuranceClaim,'approvedAmount'|'tpaReference'|'createdAt'|'updatedAt'|'outstanding'|'policyNumber'> & { approvedAmount: string | null; tpaReference: string | null; createdAt: Date | string; updatedAt: Date | string; policyNumber: string | null; invoiceState: InvoiceState };
function projectClaim(r: ClaimRow, h: string): InsuranceClaim {
  if (r.hospitalId !== h || !isAuthId(r.id) || !isAuthId(r.invoiceId) || !isAuthId(r.patientId) || !claimStatuses.includes(r.status) || !financeText(r.provider,120) || !financeText(r.policyNumber,120) || (r.tpaReference !== null && !financeText(r.tpaReference,120))) conflict();
  const requested = money(r.requestedAmount);
  if (requested <= 0n || (r.status === 'APPROVED' ? r.approvedAmount === null || money(r.approvedAmount) <= 0n || money(r.approvedAmount)>requested : r.approvedAmount !== null)) conflict();
  if (!Array.isArray(r.attachmentIds) || r.attachmentIds.some(id=>!isAuthId(id)) || new Set(r.attachmentIds).size!==r.attachmentIds.length) conflict();
  return {id:r.id,hospitalId:h,invoiceId:r.invoiceId,invoiceNumber:r.invoiceNumber,patientId:r.patientId,patientName:r.patientName,patientNumber:r.patientNumber,provider:r.provider,policyNumber:r.policyNumber!,requestedAmount:r.requestedAmount,status:r.status,...(r.approvedAmount===null?{}:{approvedAmount:r.approvedAmount}),...(r.tpaReference===null?{}:{tpaReference:r.tpaReference}),attachmentIds:r.attachmentIds,createdAt:iso(r.createdAt),updatedAt:iso(r.updatedAt),outstanding:outstanding(r.invoiceState)};
}
/** Only selected accountant-scoped rows are decrypted; policy text is never searched or audited. */
export async function listClaims(tx: AuthTransaction, actor: CurrentUser, raw: unknown, key: unknown): Promise<ApiPage<InsuranceClaim>> {
  const h = scope(actor,'GET /insurance-claims'), q = claimQuery(raw);
  if (!q) invalidRequest();
  claimKey(key);
  const [page] = await tx.$queryRaw<{total:number;items:ClaimRow[]}[]>`
    WITH visible AS (
      SELECT c."id",c."hospitalId",c."invoiceId",c."provider",c."requestedAmount"::text AS "requestedAmount",c."approvedAmount"::text AS "approvedAmount",c."status"::text AS status,c."tpaReference",c."createdAt",c."updatedAt",c."keyVersion",c."policyNumberCiphertext",i."invoiceNumber",p."id" AS "patientId",p."name" AS "patientName",p."patientNumber",i."total"::text AS "invoiceTotal",i."status"::text AS "invoiceStatus",i."currency"::text AS "invoiceCurrency",i."issuedAt"
      FROM "InsuranceClaim" c JOIN "Invoice" i ON i."hospitalId"=c."hospitalId" AND i."id"=c."invoiceId" JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
      WHERE c."hospitalId"=${h}::uuid AND (${q.id}::uuid IS NULL OR c."id"=${q.id}::uuid) AND (${q.invoiceId}::uuid IS NULL OR c."invoiceId"=${q.invoiceId}::uuid) AND (${q.status}::text IS NULL OR c."status"::text=${q.status}) AND (${q.search}::text='' OR strpos(lower(c."provider"),lower(${q.search}::text))>0 OR strpos(lower(i."invoiceNumber"),lower(${q.search}::text))>0 OR strpos(lower(p."name"),lower(${q.search}::text))>0 OR strpos(lower(p."patientNumber"),lower(${q.search}::text))>0)
    ), selected AS MATERIALIZED (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(q.page-1)*q.limit} LIMIT ${q.limit}), projected AS (
      SELECT s."id",s."hospitalId",s."invoiceId",s."invoiceNumber",s."patientId",s."patientName",s."patientNumber",s."provider",s."requestedAmount",s."approvedAmount",s."status",s."tpaReference",s."createdAt",s."updatedAt",CASE WHEN s."keyVersion"=1 THEN pgp_sym_decrypt(s."policyNumberCiphertext",${key}::text) ELSE NULL END AS "policyNumber",
        COALESCE((SELECT jsonb_agg(l."attachmentId" ORDER BY l."createdAt",l."id") FROM "InsuranceClaimAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=s."hospitalId" AND l."claimId"=s."id" AND a."status"='AVAILABLE'),'[]'::jsonb) AS "attachmentIds",
        jsonb_build_object('status',s."invoiceStatus",'issuedAt',s."issuedAt",'currency',s."invoiceCurrency",'total',s."invoiceTotal",'paid',COALESCE((SELECT sum(p."amount") FROM "Payment" p WHERE p."hospitalId"=s."hospitalId" AND p."invoiceId"=s."invoiceId" AND p."status"='SUCCEEDED' AND p."confirmedAt" IS NOT NULL),0.00)::text,'invalidPayment',EXISTS(SELECT 1 FROM "Payment" p WHERE p."hospitalId"=s."hospitalId" AND p."invoiceId"=s."invoiceId" AND p."status"='SUCCEEDED' AND (p."confirmedAt" IS NULL OR p."confirmedAt"<p."createdAt" OR p."confirmedAt"<s."issuedAt" OR p."amount"<=0))) AS "invoiceState"
      FROM selected s
    ) SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(projected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!page) throw new Error('Insurance projection unavailable');
  return {success:true,data:page.items.map(r=>projectClaim(r,h)),meta:{page:q.page,limit:q.limit,total:page.total,totalPages:Math.ceil(page.total/q.limit)}};
}
type PatientClaimRow = Omit<PatientInsuranceClaim,'createdAt'|'updatedAt'|'outstanding'> & {createdAt:Date|string;updatedAt:Date|string;invoiceState:InvoiceState};
/** Own submitted history only. This intentionally never decrypts policy text or selects staff-only documents. */
export async function listPatientClaims(tx: AuthTransaction, actor: CurrentUser, raw: unknown): Promise<ApiPage<PatientInsuranceClaim>> {
  if (!patientClaimScope(actor) || !actor.hospitalId || !actor.patientId) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
  const h=actor.hospitalId, patientId=actor.patientId, q=patientClaimQuery(raw);
  if (!q) invalidRequest();
  const [page]=await tx.$queryRaw<{total:number;items:PatientClaimRow[]}[]>`
    WITH visible AS (
      SELECT c."id",c."hospitalId",c."invoiceId",i."patientId",i."invoiceNumber",c."provider",c."status"::text AS status,c."requestedAmount"::text AS "requestedAmount",c."approvedAmount"::text AS "approvedAmount",c."createdAt",c."updatedAt",i."total"::text AS "invoiceTotal",i."status"::text AS "invoiceStatus",i."currency"::text AS "invoiceCurrency",i."issuedAt"
      FROM "InsuranceClaim" c JOIN "Invoice" i ON i."hospitalId"=c."hospitalId" AND i."id"=c."invoiceId"
      JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
      JOIN "PatientAccount" a ON a."hospitalId"=p."hospitalId" AND a."patientId"=p."id"
      WHERE c."hospitalId"=${h}::uuid AND i."patientId"=${patientId}::uuid AND a."userId"=${actor.id}::uuid AND p."deletedAt" IS NULL
        AND i."issuedAt" IS NOT NULL AND i."status" IN ('ISSUED','PARTIALLY_PAID','PAID') AND c."status" IN ('SUBMITTED','APPROVED','REJECTED')
        AND (${q.status}::text IS NULL OR c."status"::text=${q.status})
        AND (${q.search}::text='' OR strpos(lower(c."provider"),lower(${q.search}::text))>0 OR strpos(lower(i."invoiceNumber"),lower(${q.search}::text))>0)
    ), selected AS MATERIALIZED (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(q.page-1)*q.limit} LIMIT ${q.limit}), projected AS (
      SELECT s."id",s."hospitalId",s."invoiceId",s."patientId",s."invoiceNumber",s."provider",s.status,s."requestedAmount",s."approvedAmount",s."createdAt",s."updatedAt",
        jsonb_build_object('status',s."invoiceStatus",'issuedAt',s."issuedAt",'currency',s."invoiceCurrency",'total',s."invoiceTotal",'paid',COALESCE((SELECT sum(pay."amount") FROM "Payment" pay WHERE pay."hospitalId"=s."hospitalId" AND pay."invoiceId"=s."invoiceId" AND pay."status"='SUCCEEDED' AND pay."confirmedAt" IS NOT NULL),0.00)::text,'invalidPayment',EXISTS(SELECT 1 FROM "Payment" pay WHERE pay."hospitalId"=s."hospitalId" AND pay."invoiceId"=s."invoiceId" AND pay."status"='SUCCEEDED' AND (pay."confirmedAt" IS NULL OR pay."confirmedAt"<pay."createdAt" OR pay."confirmedAt"<s."issuedAt" OR pay."amount"<=0))) AS "invoiceState"
      FROM selected s
    ) SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(projected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!page || !Number.isSafeInteger(page.total) || page.total<0 || !Array.isArray(page.items) || page.items.length!==Math.min(q.limit,Math.max(0,page.total-(q.page-1)*q.limit))) conflict();
  const seen=new Set<string>();
  const data=page.items.map(r=>{
    if (r.hospitalId!==h || r.patientId!==patientId || !isAuthId(r.id) || !isAuthId(r.invoiceId) || seen.has(r.id) || !financeText(r.invoiceNumber,120) || !financeText(r.provider,120) || !patientClaimStatuses.includes(r.status) || (q.status!==null && r.status!==q.status)) conflict();
    seen.add(r.id);
    if (!r.invoiceState || !r.createdAt || !r.updatedAt) conflict();
    const requested=money(r.requestedAmount),createdAt=iso(r.createdAt),updatedAt=iso(r.updatedAt);
    if (createdAt>updatedAt || requested<=0n || requested>money(r.invoiceState.total) || (r.status==='APPROVED' ? r.approvedAmount===null || money(r.approvedAmount)<=0n || money(r.approvedAmount)>requested : r.approvedAmount!==null)) conflict();
    return {id:r.id,hospitalId:h,patientId,invoiceId:r.invoiceId,invoiceNumber:r.invoiceNumber,provider:r.provider,status:r.status,requestedAmount:r.requestedAmount,approvedAmount:r.approvedAmount,outstanding:outstanding(r.invoiceState),createdAt,updatedAt};
  });
  return {success:true,data,meta:{page:q.page,limit:q.limit,total:page.total,totalPages:Math.ceil(page.total/q.limit)}};
}
async function claimReceipt(tx: AuthTransaction, actor: CurrentUser, id: string, key: string): Promise<InsuranceClaim> {
  const page = await listClaims(tx,actor,{id},key);
  if (page.data.length !== 1 || page.data[0].id !== id) throw new Error('Insurance claim projection unavailable');
  return page.data[0];
}
export async function createClaim(tx: AuthTransaction, actor: CurrentUser, raw: unknown, key: unknown, context: AuditContext): Promise<InsuranceClaim> {
  const h = scope(actor,'POST /insurance-claims'); scope(actor,'GET /insurance-claims');
  const input = claimInput(raw);
  if (!input) invalidRequest();
  claimKey(key);
  await lockPatientIdentity(tx,h);
  const invoice = await lockInvoice(tx,h,input.invoiceId);
  if (money(input.requestedAmount)>money(outstanding(invoice))) conflict();
  const [active] = await tx.$queryRaw<{id:string}[]>`SELECT "id" FROM "InsuranceClaim" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${input.invoiceId}::uuid AND "status"<>'REJECTED' LIMIT 1`;
  if (active) conflict();
  const id = randomUUID();
  const n = await tx.$executeRaw`INSERT INTO "InsuranceClaim" ("id","hospitalId","invoiceId","provider","policyNumberCiphertext","requestedAmount","status","keyVersion","createdAt","updatedAt") VALUES (${id}::uuid,${h}::uuid,${input.invoiceId}::uuid,${input.provider},pgp_sym_encrypt(${input.policyNumber}::text,${key}::text,'cipher-algo=aes256'),${input.requestedAmount}::numeric(14,2),'DRAFT',1,clock_timestamp(),clock_timestamp())`;
  if (n!==1) conflict();
  await audit(tx,actor,h,id,'INSURANCE_CLAIM_CREATED',context,{invoiceId:input.invoiceId,status:'DRAFT'});
  return claimReceipt(tx,actor,id,key);
}
export async function updateClaim(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, key: unknown, context: AuditContext): Promise<InsuranceClaim> {
  const h = scope(actor,'PATCH /insurance-claims/:id'); scope(actor,'GET /insurance-claims');
  const input = claimDecision(raw);
  if (!input || !isAuthId(id)) invalidRequest();
  claimKey(key);
  await lockPatientIdentity(tx,h);
  // All billing mutations acquire the same tenant lock; claim and invoice remain locked until commit.
  const [current] = await tx.$queryRaw<{invoiceId:string;status:InsuranceClaim['status'];requestedAmount:string}[]>`SELECT "invoiceId","status"::text AS status,"requestedAmount"::text AS "requestedAmount" FROM "InsuranceClaim" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!current) missing();
  if (current.status === 'DRAFT' ? input.status !== 'SUBMITTED' : current.status !== 'SUBMITTED' || input.status === 'SUBMITTED') conflict();
  const invoice = await lockInvoice(tx,h,current.invoiceId);
  outstanding(invoice); // A later cash payment does not erase the historical claim decision.
  if (input.approvedAmount !== undefined && money(input.approvedAmount)>money(current.requestedAmount)) conflict();
  const changed = await tx.$executeRaw`UPDATE "InsuranceClaim" SET "status"=${input.status}::"InsuranceStatus","approvedAmount"=${input.approvedAmount??null}::numeric(14,2),"tpaReference"=COALESCE(${input.tpaReference??null}::text,"tpaReference"),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"=${current.status}::"InsuranceStatus"`;
  if (changed!==1) conflict();
  await audit(tx,actor,h,id,'INSURANCE_CLAIM_STATUS_CHANGED',context,{from:current.status,to:input.status,approvedAmount:input.approvedAmount??null});
  return claimReceipt(tx,actor,id,key);
}

type ReconciliationRow = Omit<ReconciliationPayment,'createdAt'|'confirmedAt'|'reconciledAt'|'outstanding'> & {createdAt:Date|string;confirmedAt:Date|string|null;reconciledAt:Date|string|null;invoiceState:InvoiceState};
function projectPayment(r: ReconciliationRow,h:string): ReconciliationPayment {
  if (r.hospitalId!==h || !isAuthId(r.id) || !isAuthId(r.invoiceId) || !isAuthId(r.patientId) || !paymentStatuses.includes(r.status) || !['CASH','STRIPE','RAZORPAY'].includes(r.method) || money(r.amount)<=0n || (r.status==='SUCCEEDED' ? !r.confirmedAt : r.confirmedAt!==null || r.reconciledAt!==null)) conflict();
  const createdAt=iso(r.createdAt),confirmedAt=r.confirmedAt===null?null:iso(r.confirmedAt),reconciledAt=r.reconciledAt===null?null:iso(r.reconciledAt);
  if ((confirmedAt && confirmedAt<createdAt) || (reconciledAt && (!confirmedAt || reconciledAt<confirmedAt))) conflict();
  return {id:r.id,hospitalId:h,invoiceId:r.invoiceId,invoiceNumber:r.invoiceNumber,patientId:r.patientId,patientName:r.patientName,patientNumber:r.patientNumber,method:r.method,status:r.status,amount:r.amount,createdAt,confirmedAt,reconciledAt,outstanding:outstanding(r.invoiceState),...(r.simulated === true ? { simulated:true as const } : {})};
}
/** Financial reconciliation directory. Default queue is confirmed successes;
 * explicit status filters can inspect failed or pending attempts separately. */
export async function listReconciliation(tx:AuthTransaction,actor:CurrentUser,raw:unknown):Promise<ApiPage<ReconciliationPayment>> {
  const h=scope(actor,'GET /payments/reconciliation'),q=reconciliationQuery(raw);
  if (!q) invalidRequest();
  const [page]=await tx.$queryRaw<{total:number;items:ReconciliationRow[]}[]>`
    WITH visible AS (
      SELECT p."id",p."hospitalId",p."invoiceId",p."method"::text AS method,p."status"::text AS status,p."amount"::text AS amount,p."createdAt",p."confirmedAt",p."reconciledAt",(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated,i."invoiceNumber",pat."id" AS "patientId",pat."name" AS "patientName",pat."patientNumber",i."status"::text AS "invoiceStatus",i."currency"::text AS "invoiceCurrency",i."total"::text AS "invoiceTotal",i."issuedAt"
      FROM "Payment" p JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i."id"=p."invoiceId" JOIN "Hospital" h ON h."id"=p."hospitalId" JOIN "Patient" pat ON pat."hospitalId"=i."hospitalId" AND pat."id"=i."patientId"
      WHERE p."hospitalId"=${h}::uuid AND i."issuedAt" IS NOT NULL AND i."status" IN ('ISSUED','PARTIALLY_PAID','PAID') AND p."status"::text=${q.status} AND (p."status"<>'SUCCEEDED' OR p."confirmedAt" IS NOT NULL)
        AND (${q.from}::date IS NULL OR (COALESCE(p."confirmedAt",p."createdAt") AT TIME ZONE h."timeZone")::date>=${q.from}::date)
        AND (${q.to}::date IS NULL OR (COALESCE(p."confirmedAt",p."createdAt") AT TIME ZONE h."timeZone")::date<=${q.to}::date)
        AND (${q.reconciled}::boolean IS NULL OR (p."reconciledAt" IS NOT NULL)=${q.reconciled}::boolean)
        AND (${q.search}::text='' OR strpos(lower(i."invoiceNumber"),lower(${q.search}::text))>0 OR strpos(lower(pat."name"),lower(${q.search}::text))>0 OR strpos(lower(pat."patientNumber"),lower(${q.search}::text))>0 OR strpos(p."id"::text,lower(${q.search}::text))>0)
    ), selected AS MATERIALIZED (SELECT * FROM visible ORDER BY COALESCE("confirmedAt","createdAt") DESC,id OFFSET ${(q.page-1)*q.limit} LIMIT ${q.limit}), projected AS (
      SELECT s."id",s."hospitalId",s."invoiceId",s."method",s."status",s."amount",s."createdAt",s."confirmedAt",s."reconciledAt",s.simulated,s."invoiceNumber",s."patientId",s."patientName",s."patientNumber",
      jsonb_build_object('status',s."invoiceStatus",'issuedAt',s."issuedAt",'currency',s."invoiceCurrency",'total',s."invoiceTotal",'paid',COALESCE((SELECT sum(p."amount") FROM "Payment" p WHERE p."hospitalId"=s."hospitalId" AND p."invoiceId"=s."invoiceId" AND p."status"='SUCCEEDED' AND p."confirmedAt" IS NOT NULL),0.00)::text,'invalidPayment',EXISTS(SELECT 1 FROM "Payment" p WHERE p."hospitalId"=s."hospitalId" AND p."invoiceId"=s."invoiceId" AND p."status"='SUCCEEDED' AND (p."confirmedAt" IS NULL OR p."confirmedAt"<p."createdAt" OR p."confirmedAt"<s."issuedAt" OR p."amount"<=0))) AS "invoiceState" FROM selected s
    ) SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(projected) ORDER BY COALESCE("confirmedAt","createdAt") DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!page) throw new Error('Reconciliation projection unavailable');
  return {success:true,data:page.items.map(r=>projectPayment(r,h)),meta:{page:q.page,limit:q.limit,total:page.total,totalPages:Math.ceil(page.total/q.limit)}};
}

/** Confirms review of an already-recorded success, not receipt of new money.
 * An identical repeat preserves the original actor/timestamp and audit event. */
export async function confirmReconciliation(tx:AuthTransaction,actor:CurrentUser,id:string,raw:unknown,context:AuditContext):Promise<PaymentReconciliationReceipt> {
  const h=scope(actor,'POST /payments/:id/reconcile'); scope(actor,'GET /payments/reconciliation');
  const input=reconciliationInput(raw);
  if (!input || !isAuthId(id)) invalidRequest();
  await lockPatientIdentity(tx,h);
  const [p]=await tx.$queryRaw<{id:string;hospitalId:string;invoiceId:string;method:string;status:string;amount:string;createdAt:Date;confirmedAt:Date|null;reconciledAt:Date|null;reconciledById:string|null}[]>`SELECT "id","hospitalId","invoiceId","method"::text AS method,"status"::text AS status,"amount"::text AS amount,"createdAt","confirmedAt","reconciledAt","reconciledById" FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!p) missing();
  if (p.id!==id || p.hospitalId!==h || !isAuthId(p.invoiceId) || !['CASH','STRIPE','RAZORPAY'].includes(p.method) || p.status!=='SUCCEEDED' || !p.confirmedAt || iso(p.confirmedAt)<iso(p.createdAt) || money(p.amount)<=0n || p.amount!==input.expectedAmount || ((p.reconciledAt===null)!==(p.reconciledById===null))) conflict();
  const invoice=await lockInvoice(tx,h,p.invoiceId);
  outstanding(invoice);
  if (money(invoice.paid)<money(p.amount) || !invoice.issuedAt || iso(p.confirmedAt)<iso(invoice.issuedAt)) conflict();
  const receipt=(at:Date):PaymentReconciliationReceipt=>({id,hospitalId:h,invoiceId:p.invoiceId,amount:p.amount,reconciledAt:iso(at)});
  if (p.reconciledAt!==null) {
    if (!isAuthId(p.reconciledById) || iso(p.reconciledAt)<iso(p.confirmedAt)) conflict();
    return receipt(p.reconciledAt);
  }
  const [changed]=await tx.$queryRaw<{reconciledAt:Date}[]>`UPDATE "Payment" SET "reconciledAt"=clock_timestamp(),"reconciledById"=${actor.id}::uuid,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='SUCCEEDED' AND "confirmedAt" IS NOT NULL AND "reconciledAt" IS NULL AND "reconciledById" IS NULL RETURNING "reconciledAt"`;
  if (!changed || iso(changed.reconciledAt)<iso(p.confirmedAt)) conflict();
  const n=await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'PAYMENT_RECONCILED'},'Payment',${id},${context.ip},${context.requestId},${JSON.stringify({invoiceId:p.invoiceId,amount:p.amount})}::jsonb)`;
  if (n!==1) throw new Error('Payment reconciliation audit was not recorded');
  return receipt(changed.reconciledAt);
}
