import type {
  ApiPage,
  BillingInvoiceSummary,
  BillingInvoice,
  BillingVisitCandidate,
  BillingRoomCandidate,
  CurrentUser,
  InvoiceItem,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { lockPatientIdentity } from '../patients/patient-identity';
import { finalRoomCharge } from '../wards/admission-policy';
import {
  invoiceScope,
  type InvoiceLineInput,
  type InvoicePermission,
  type InvoiceQuery,
  type BillingSelectionQuery,
} from './invoice-policy';
import {
  appendDraftLines,
  charge,
  conflict,
  createDraft,
  missing,
  rooms,
  visit,
  type Line,
  type Stay,
} from './invoice-draft';

function scope(actor: CurrentUser, permission: InvoicePermission): string {
  if (!invoiceScope(actor, permission) || !actor.hospitalId)
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  return actor.hospitalId;
}
type Row = BillingInvoiceSummary & { items: InvoiceItem[] | null };
function project(row: Row): BillingInvoiceSummary | BillingInvoice {
  const summary: BillingInvoiceSummary = {
    id: row.id,
    hospitalId: row.hospitalId,
    status: row.status,
    currency: row.currency,
    total: row.total,
    outstanding: row.outstanding,
    createdAt: new Date(row.createdAt).toISOString(),
    invoiceNumber: row.invoiceNumber,
    patientId: row.patientId,
    patientName: row.patientName,
    patientNumber: row.patientNumber,
    appointmentId: row.appointmentId,
  };
  if (row.items === null) return summary;
  if (
    !summary.patientId ||
    !summary.appointmentId ||
    !summary.invoiceNumber ||
    !summary.patientName ||
    !summary.patientNumber
  )
    throw new Error('Invoice projection unavailable');
  const items = row.items.map((i) => ({
    id: i.id,
    source: i.source,
    sourceId: i.sourceId,
    description: i.description,
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    amount: i.amount,
  }));
  return {
    ...summary,
    patientId: summary.patientId,
    appointmentId: summary.appointmentId,
    invoiceNumber: summary.invoiceNumber,
    patientName: summary.patientName,
    patientNumber: summary.patientNumber,
    items,
  };
}
/** A single statement scopes both counts and rows, with a masked administrative projection. */
async function read(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: InvoiceQuery,
  detail = false,
): Promise<ApiPage<BillingInvoiceSummary | BillingInvoice>> {
  const h = scope(actor, detail ? 'GET /invoices/:id' : 'GET /invoices'),
    admin = actor.role === 'HOSPITAL_ADMIN',
    patient = actor.role === 'PATIENT';
  const [row] = await tx.$queryRaw<{ total: number; items: Row[] }[]>`
    WITH visible AS (
      SELECT i."id",i."hospitalId",i."status"::text AS status,i."currency"::text AS currency,i."total"::text AS total,i."createdAt",
        CASE WHEN i."status" IN ('DRAFT','VOID') THEN '0.00' ELSE GREATEST(i."total"-COALESCE((SELECT sum(pay."amount") FROM "Payment" pay WHERE pay."hospitalId"=i."hospitalId" AND pay."invoiceId"=i."id" AND pay."status"='SUCCEEDED'),0),0)::numeric(14,2)::text END AS outstanding,
        CASE WHEN NOT ${admin}::boolean THEN i."invoiceNumber" END AS "invoiceNumber",CASE WHEN NOT ${admin}::boolean THEN i."patientId" END AS "patientId",CASE WHEN NOT ${admin}::boolean THEN p."name" END AS "patientName",CASE WHEN NOT ${admin}::boolean THEN p."patientNumber" END AS "patientNumber",CASE WHEN NOT ${admin}::boolean THEN i."appointmentId" END AS "appointmentId"
      FROM "Invoice" i JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
      WHERE i."hospitalId"=${h}::uuid AND (${q.id ?? null}::uuid IS NULL OR i."id"=${q.id ?? null}::uuid) AND (${q.status}::"InvoiceStatus" IS NULL OR i."status"=${q.status}::"InvoiceStatus")
        AND (${q.search ?? ''}='' OR strpos(lower(i."id"::text),lower(${q.search ?? ''}))>0 OR (NOT ${admin}::boolean AND (strpos(lower(i."invoiceNumber"),lower(${q.search ?? ''}))>0 OR strpos(lower(p."name"),lower(${q.search ?? ''}))>0 OR strpos(lower(p."patientNumber"),lower(${q.search ?? ''}))>0)))
        AND (NOT ${patient}::boolean OR i."patientId"=${patient ? actor.patientId : null}::uuid AND i."issuedAt" IS NOT NULL AND i."status"<>'DRAFT')
    ), selected AS (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}), projected AS (
      SELECT s.*,CASE WHEN ${detail && !admin}::boolean THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l."id",'source',l."source"::text,'sourceId',l."sourceId",'description',l."description",'quantity',l."quantity",'unitPrice',l."unitPrice"::text,'amount',l."amount"::text) ORDER BY l."createdAt",l."id") FROM "InvoiceItem" l WHERE l."hospitalId"=s."hospitalId" AND l."invoiceId"=s."id"),'[]'::jsonb) END AS items FROM selected s
    ) SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(projected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!row) throw new Error('Invoice directory unavailable');
  return {
    success: true,
    data: row.items.map(project),
    meta: {
      page: q.page,
      limit: q.limit,
      total: row.total,
      totalPages: Math.ceil(row.total / q.limit),
    },
  };
}
export async function listInvoices(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: InvoiceQuery,
) {
  return read(tx, actor, q);
}
export async function invoiceDetail(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
) {
  if (!isAuthId(id)) missing();
  const page = await read(
    tx,
    actor,
    { page: 1, limit: 1, status: null, id },
    true,
  );
  return page.data[0] ?? missing();
}
async function staffDetail(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<BillingInvoice> {
  const value = await invoiceDetail(tx, actor, id);
  if (!('items' in value)) throw new Error('Invoice detail unavailable');
  return value;
}
export async function createInvoice(
  tx: AuthTransaction,
  actor: CurrentUser,
  appointmentId: string,
  context: AuditContext,
): Promise<BillingInvoice> {
  const h = scope(actor, 'POST /invoices');
  if (!isAuthId(appointmentId)) missing();
  await lockPatientIdentity(tx, h);
  const v = await visit(tx, h, appointmentId),
    lines = [
      charge('CONSULTATION', appointmentId, 'Consultation fee', 1, v.fee),
      ...(await rooms(tx, h, appointmentId, v.patientId, null)),
    ];
  const id = await createDraft(
    tx,
    actor,
    h,
    appointmentId,
    v.patientId,
    lines,
    context,
  );
  return staffDetail(tx, actor, id);
}
export async function addInvoiceItem(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: InvoiceLineInput,
  context: AuditContext,
): Promise<BillingInvoice> {
  const h = scope(actor, 'POST /invoices/:id/items');
  if (!isAuthId(id)) missing();
  await lockPatientIdentity(tx, h);
  const [current] = await tx.$queryRaw<
    { appointmentId: string; patientId: string; status: string }[]
  >`SELECT "appointmentId","patientId","status"::text AS status FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!current) missing();
  if (current.status !== 'DRAFT') conflict();
  const v = await visit(tx, h, current.appointmentId);
  if (v.patientId !== current.patientId) conflict();
  let line: Line;
  if (input.source === 'CONSULTATION') {
    if (input.sourceId !== current.appointmentId) missing();
    line = charge(
      'CONSULTATION',
      current.appointmentId,
      'Consultation fee',
      1,
      v.fee,
    );
  } else if (input.source === 'ROOM') {
    const [room] = await rooms(
      tx,
      h,
      current.appointmentId,
      current.patientId,
      input.sourceId,
    );
    if (!room) missing();
    line = room;
  } else return conflict();
  if (line.quantity !== input.quantity) conflict();
  await appendDraftLines(
    tx,
    actor,
    h,
    id,
    [line],
    'INVOICE_DRAFT_ITEM_ADDED',
    context,
  );
  return staffDetail(tx, actor, id);
}

/** Narrow list views for invoice writers only. Existing clinical grants stay unchanged. */
export async function billingSelections(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: BillingSelectionQuery,
): Promise<ApiPage<BillingVisitCandidate | BillingRoomCandidate>> {
  const h = scope(actor, 'GET /invoices');
  scope(
    actor,
    q.view === 'eligible-visits'
      ? 'POST /invoices'
      : 'POST /invoices/:id/items',
  );
  const offset = (q.page - 1) * q.limit;
  if (q.view === 'eligible-visits') {
    const [row] = await tx.$queryRaw<
      { total: number; items: BillingVisitCandidate[] }[]
    >`
      WITH visible AS (
        SELECT a."id",a."hospitalId",a."patientId",p."name" AS "patientName",p."patientNumber",u."name" AS "doctorName",a."startsAt",a."status"::text AS status,d."consultationFee"::text AS "consultationFee"
        FROM "Appointment" a JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
        JOIN "Doctor" d ON d."hospitalId"=a."hospitalId" AND d."id"=a."doctorId" JOIN "User" u ON u."id"=d."userId"
        JOIN "MedicalRecord" m ON m."hospitalId"=a."hospitalId" AND m."appointmentId"=a."id" AND m."patientId"=a."patientId" AND m."doctorId"=a."doctorId"
        WHERE a."hospitalId"=${h}::uuid AND a."deletedAt" IS NULL AND p."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
          AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."hospitalId"=a."hospitalId" AND i."appointmentId"=a."id")
          AND (${q.search}='' OR strpos(lower(p."name"),lower(${q.search}))>0 OR strpos(lower(p."patientNumber"),lower(${q.search}))>0 OR strpos(lower(a."id"::text),lower(${q.search}))>0)
      ), selected AS (SELECT * FROM visible ORDER BY "startsAt" DESC,id OFFSET ${offset} LIMIT ${q.limit})
      SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(selected) ORDER BY "startsAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
    if (!row) throw new Error('Billing selection unavailable');
    const data = row.items.map((r) => ({
      id: r.id,
      hospitalId: r.hospitalId,
      patientId: r.patientId,
      patientName: r.patientName,
      patientNumber: r.patientNumber,
      doctorName: r.doctorName,
      startsAt: new Date(r.startsAt).toISOString(),
      status: r.status,
      consultationFee: r.consultationFee,
    }));
    return {
      success: true,
      data,
      meta: {
        page: q.page,
        limit: q.limit,
        total: row.total,
        totalPages: Math.ceil(row.total / q.limit),
      },
    };
  }
  const invoice = await staffDetail(tx, actor, q.invoiceId);
  if (invoice.status !== 'DRAFT') conflict();
  const [row] = await tx.$queryRaw<{ total: number; items: Stay[] }[]>`
    WITH visible AS (
      SELECT b."id",b."admittedAt",b."dischargedAt",b."chargePerDay"::text AS rate
      FROM "BedAllocation" b JOIN "Invoice" i ON i."hospitalId"=b."hospitalId" AND i."appointmentId"=b."appointmentId" AND i."patientId"=b."patientId"
      JOIN "Appointment" a ON a."hospitalId"=i."hospitalId" AND a."id"=i."appointmentId" AND a."patientId"=i."patientId"
      JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
      JOIN "MedicalRecord" m ON m."hospitalId"=a."hospitalId" AND m."appointmentId"=a."id" AND m."patientId"=a."patientId" AND m."doctorId"=a."doctorId"
      WHERE i."hospitalId"=${h}::uuid AND i."id"=${invoice.id}::uuid AND i."status"='DRAFT' AND a."deletedAt" IS NULL AND p."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
        AND b."dischargedAt" IS NOT NULL AND b."dischargedAt"<=clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM "InvoiceItem" l WHERE l."hospitalId"=i."hospitalId" AND l."invoiceId"=i."id" AND l."source"='ROOM' AND l."sourceId"=b."id")
    ), selected AS (SELECT * FROM visible ORDER BY "admittedAt",id OFFSET ${offset} LIMIT ${q.limit})
    SELECT (SELECT count(*)::int FROM visible) AS total,COALESCE(jsonb_agg(to_jsonb(selected) ORDER BY "admittedAt",id),'[]'::jsonb) AS items FROM selected`;
  if (!row) throw new Error('Billing selection unavailable');
  const data = row.items.map((r) => {
    const admittedAt = new Date(r.admittedAt),
      dischargedAt = new Date(r.dischargedAt),
      line = charge(
        'ROOM',
        r.id,
        'Room charge',
        finalRoomCharge(r.rate, admittedAt, dischargedAt).billableDays,
        r.rate,
      );
    return {
      id: r.id,
      hospitalId: h,
      invoiceId: invoice.id,
      appointmentId: invoice.appointmentId,
      admittedAt: admittedAt.toISOString(),
      dischargedAt: dischargedAt.toISOString(),
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      amount: line.amount,
    };
  });
  return {
    success: true,
    data,
    meta: {
      page: q.page,
      limit: q.limit,
      total: row.total,
      totalPages: Math.ceil(row.total / q.limit),
    },
  };
}
