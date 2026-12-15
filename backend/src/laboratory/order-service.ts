import { randomUUID } from 'node:crypto';
import type { CurrentUser, LabStatus, LabOrderListItem, LabOrderReceipt } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { MAX_INVOICE_PAISE, paise } from '../billing/invoice-policy';
import { labOrderInput, labOrderQuery, labCollectionInput, labProcessingInput } from './order-policy';

function scope(actor: CurrentUser, permission: string): string {
  if (!actor.hospitalId || !permits(actor, permission) || (actor.role === 'DOCTOR' && !isAuthId(actor.doctorId)) || (actor.role === 'PATIENT' && !isAuthId(actor.patientId))) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  return actor.hospitalId;
}
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function conflict(message: string): never { throw new AuthHttpError(409, 'LAB_ORDER_STATE', message); }
async function audit(tx: AuthTransaction, actor: CurrentUser, h: string, id: string, action: 'LAB_ORDER_CREATED' | 'LAB_SAMPLE_COLLECTED' | 'LAB_PROCESSING_STARTED', context: AuditContext) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'LabOrder',${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
}
export async function createLabOrder(tx: AuthTransaction, actor: CurrentUser, raw: unknown, context: AuditContext): Promise<LabOrderReceipt> {
  const h = scope(actor, 'POST /lab-orders'), input = labOrderInput(raw);
  if (!input) invalidRequest();
  await lockPatientIdentity(tx, h);
  // The current treating doctor must own an active, unreleased encounter.
  const [visit] = await tx.$queryRaw<{ id: string; appointmentId: string; status: string; releasedAt: Date | null; assigned: boolean }[]>`SELECT r."id",r."appointmentId",a."status"::text AS status,r."releasedAt",EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=clock_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">clock_timestamp())) AS assigned FROM "MedicalRecord" r JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" WHERE r."hospitalId"=${h}::uuid AND r."id"=${input.medicalRecordId}::uuid AND d."id"=${actor.doctorId}::uuid AND d."userId"=${actor.id}::uuid AND d."active" AND d."deletedAt" IS NULL AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL FOR UPDATE OF p,a,r`;
  if (!visit) missing();
  if (visit.status !== 'IN_PROGRESS' || visit.releasedAt) conflict('The encounter is not open.');
  if (!visit.assigned) missing();
  const [invoice] = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS status FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${visit.appointmentId}::uuid FOR UPDATE`;
  if (invoice && invoice.status !== 'DRAFT') conflict('The encounter invoice is already finalized.');
  const ids = JSON.stringify(input.testIds);
  // Shared row locks coordinate with the catalogue writer's exclusive locks, keeping prices and reference definitions stable.
  const tests = await tx.$queryRaw<{ id: string; charge: string }[]>`SELECT "id","charge"::text AS charge FROM "LabTest" WHERE "hospitalId"=${h}::uuid AND "active" AND "id" IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb)) ORDER BY "id" FOR SHARE`;
  if (tests.length !== input.testIds.length) missing();
  if (tests.reduce((total, test) => total + paise(test.charge), 0n) > MAX_INVOICE_PAISE) conflict('The laboratory order exceeds the supported billing limit.');
  // Prevent duplicate outstanding tests on this encounter, including concurrent requests. Completed tests may be ordered again.
  const [duplicate] = await tx.$queryRaw<{ id: string }[]>`SELECT t."id" FROM "LabOrderTest" t JOIN "LabOrder" o ON o."hospitalId"=t."hospitalId" AND o."id"=t."orderId" WHERE o."hospitalId"=${h}::uuid AND o."medicalRecordId"=${visit.id}::uuid AND o."status"<>'APPROVED' AND t."testId" IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb)) LIMIT 1`;
  if (duplicate) conflict('An outstanding order already includes a selected test.');
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "LabOrder" ("id","hospitalId","medicalRecordId","status","updatedAt") VALUES (${id}::uuid,${h}::uuid,${visit.id}::uuid,'ORDERED',clock_timestamp())`;
  for (const test of tests) await tx.$executeRaw`INSERT INTO "LabOrderTest" ("id","hospitalId","orderId","testId","charge","updatedAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${test.id}::uuid,${test.charge}::numeric,clock_timestamp())`;
  await audit(tx, actor, h, id, 'LAB_ORDER_CREATED', context);
  return { id, hospitalId: h, status: 'ORDERED', sampleCollectedAt: null };
}

/** Acquire the patient-identity lock before any lab row locks, including later result/review work. */
export async function lockLabOrder(tx: AuthTransaction, h: string, id: string) {
  await lockPatientIdentity(tx, h);
  const [row] = await tx.$queryRaw<{ id: string; status: LabStatus; sampleCollectedAt: Date | null }[]>`SELECT o."id",o."status"::text AS status,o."sampleCollectedAt" FROM "LabOrder" o JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" WHERE o."hospitalId"=${h}::uuid AND o."id"=${id}::uuid AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') FOR UPDATE OF p,a,r,o`;
  if (!row) missing();
  return row;
}
export async function collectLabSample(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext): Promise<LabOrderReceipt> {
  const h = scope(actor, 'POST /lab-orders/:id/collect');
  if (!isAuthId(id) || !labCollectionInput(raw)) invalidRequest();
  const order = await lockLabOrder(tx, h, id);
  if (order.status !== 'ORDERED' || order.sampleCollectedAt) conflict('The order is not awaiting collection.');
  const [saved] = await tx.$queryRaw<{ sampleCollectedAt: Date }[]>`UPDATE "LabOrder" SET "status"='SAMPLE_COLLECTED',"sampleCollectedAt"=clock_timestamp(),"collectedById"=${actor.id}::uuid,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='ORDERED' AND "sampleCollectedAt" IS NULL RETURNING "sampleCollectedAt"`;
  if (!saved) conflict('The order has changed. Refresh before continuing.');
  await audit(tx, actor, h, id, 'LAB_SAMPLE_COLLECTED', context);
  return { id, hospitalId: h, status: 'SAMPLE_COLLECTED', sampleCollectedAt: saved.sampleCollectedAt.toISOString() };
}
export async function startLabProcessing(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext): Promise<LabOrderReceipt> {
  const h = scope(actor, 'PATCH /lab-orders/:id/status');
  if (!isAuthId(id) || !labProcessingInput(raw)) invalidRequest();
  const order = await lockLabOrder(tx, h, id);
  if (order.status !== 'SAMPLE_COLLECTED' || !order.sampleCollectedAt) conflict('Collect the sample before processing.');
  const changed = await tx.$executeRaw`UPDATE "LabOrder" SET "status"='PROCESSING',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='SAMPLE_COLLECTED' AND "sampleCollectedAt" IS NOT NULL`;
  if (changed !== 1) conflict('The order has changed. Refresh before continuing.');
  await audit(tx, actor, h, id, 'LAB_PROCESSING_STARTED', context);
  return { id, hospitalId: h, status: 'PROCESSING', sampleCollectedAt: order.sampleCollectedAt.toISOString() };
}
export async function listLabOrders(tx: AuthTransaction, actor: CurrentUser, raw: unknown) {
  const h = scope(actor, 'GET /lab-orders'), q = labOrderQuery(raw);
  if (!q) invalidRequest();
  if (actor.role === 'PATIENT' && q.status && q.status !== 'APPROVED') throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  // List metadata only. No values, attachments, reviewer notes, internal actor IDs or encrypted content.
  const [result] = await tx.$queryRaw<{ total: number; items: LabOrderListItem[] }[]>`WITH visible AS (
    SELECT o."id",o."hospitalId",o."medicalRecordId",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",o."status"::text AS status,o."createdAt",o."sampleCollectedAt",o."approvedAt"
    FROM "LabOrder" o JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId"
    WHERE o."hospitalId"=${h}::uuid AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') AND (${actor.role === 'LAB_TECHNICIAN' || actor.role === 'RECEPTIONIST'}::boolean OR (${actor.role === 'DOCTOR'}::boolean AND r."doctorId"=${actor.doctorId ?? null}::uuid AND d."userId"=${actor.id}::uuid) OR (${actor.role === 'PATIENT'}::boolean AND r."patientId"=${actor.patientId ?? null}::uuid AND o."status"='APPROVED' AND o."approvedAt" IS NOT NULL))
    AND (${q.status}::text IS NULL OR o."status"::text=${q.status}) AND (${q.medicalRecordId}::uuid IS NULL OR r."id"=${q.medicalRecordId}::uuid) AND (${q.id}::uuid IS NULL OR o."id"=${q.id}::uuid)
    AND (strpos(lower(p."name"),lower(${q.search}))>0 OR strpos(lower(p."patientNumber"),lower(${q.search}))>0 OR strpos(o."id"::text,lower(${q.search}))>0 OR EXISTS(SELECT 1 FROM "LabOrderTest" t JOIN "LabTest" lt ON lt."hospitalId"=t."hospitalId" AND lt."id"=t."testId" WHERE t."hospitalId"=o."hospitalId" AND t."orderId"=o."id" AND strpos(lower(lt."name"),lower(${q.search}))>0))
  ), selected AS (SELECT * FROM visible ORDER BY "createdAt" DESC,id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}), projected AS (
    SELECT s.*,coalesce((SELECT jsonb_agg(jsonb_build_object('id',t."id",'testId',t."testId",'name',lt."name",'charge',t."charge"::text) ORDER BY t."id") FROM "LabOrderTest" t JOIN "LabTest" lt ON lt."hospitalId"=t."hospitalId" AND lt."id"=t."testId" WHERE t."hospitalId"=s."hospitalId" AND t."orderId"=s."id"),'[]'::jsonb) AS tests FROM selected s
  ) SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(projected) ORDER BY "createdAt" DESC,id),'[]'::jsonb) AS items FROM projected`;
  if (!result) throw new Error('Lab order list unavailable');
  const items = result.items.map(o => ({ ...o, createdAt: new Date(o.createdAt).toISOString(), sampleCollectedAt: o.sampleCollectedAt ? new Date(o.sampleCollectedAt).toISOString() : null, approvedAt: o.approvedAt ? new Date(o.approvedAt).toISOString() : null, testIds: o.tests.map(t => t.testId) }));
  return { success: true as const, data: items, meta: { page: q.page, limit: q.limit, total: result.total, totalPages: Math.ceil(result.total / q.limit) } };
}
