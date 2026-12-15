import { randomUUID } from 'node:crypto';
import type { CurrentUser, LabResultReceipt } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { validClinicalKey } from '../database/clinical-key';
import { assertUnusedLabPdfs } from './attachment-service';
import { lockLabOrder } from './order-service';
import { evaluateLabResult, labResultSubmission, type StoredReferenceRange } from './result-policy';

function conflict(message: string): never { throw new AuthHttpError(409, 'LAB_ORDER_STATE', message); }

/** Submit a complete revision of the order. Prior results remain immutable; review is a separate transaction. */
export async function submitLabResults(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, key: unknown, context: AuditContext): Promise<LabResultReceipt> {
  if (!actor.hospitalId || !permits(actor, 'PATCH /lab-orders/:id/result')) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const h = actor.hospitalId, input = labResultSubmission(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  if (!validClinicalKey(key)) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Clinical service unavailable.');
  const order = await lockLabOrder(tx, h, id);
  if ((order.status !== 'PROCESSING' && order.status !== 'REJECTED') || !order.sampleCollectedAt) conflict('The order is not awaiting results.');
  // Demographic age is evaluated at collection in the hospital's calendar. The patient identity lock
  // and row locks held by lockLabOrder prevent concurrent demographic or order state changes.
  const [demographics] = await tx.$queryRaw<{ ageYears: number; sex: string }[]>`SELECT extract(year FROM age((o."sampleCollectedAt" AT TIME ZONE h."timeZone")::date,p."dateOfBirth"))::int AS "ageYears",p."sex" FROM "LabOrder" o JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Hospital" h ON h."id"=o."hospitalId" WHERE o."hospitalId"=${h}::uuid AND o."id"=${id}::uuid`;
  if (!demographics) throw new Error('Laboratory demographic context unavailable');
  const tests = await tx.$queryRaw<{ id: string; testId: string; revision: number; ranges: StoredReferenceRange[] }[]>`SELECT t."id",t."testId",coalesce((SELECT max(v."revision") FROM "LabResult" v WHERE v."hospitalId"=t."hospitalId" AND v."orderTestId"=t."id"),0)::int AS revision,coalesce((SELECT jsonb_agg(jsonb_build_object('id',r."id",'unit',r."unit",'lower',r."lower"::text,'upper',r."upper"::text,'sex',r."sex",'minAgeYears',r."minAgeYears",'maxAgeYears',r."maxAgeYears") ORDER BY r."id") FROM "LabReferenceRange" r WHERE r."hospitalId"=t."hospitalId" AND r."testId"=t."testId"),'[]'::jsonb) AS ranges FROM "LabOrderTest" t WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid ORDER BY t."id"`;
  if (!tests.length || tests.length !== input.results.length || tests.some(t => !input.results.some(v => v.testId === t.testId))) invalidRequest();
  if ((order.status === 'PROCESSING' && input.expectedRevision !== 0) || (order.status === 'REJECTED' && input.expectedRevision === 0) || tests.some(t => t.revision !== input.expectedRevision)) conflict('The results have changed. Refresh before continuing.');
  const revision = input.expectedRevision + 1;
  const attachments = [...new Set(input.results.flatMap(r => r.attachmentId ? [r.attachmentId] : []))];
  if (attachments.length) await assertUnusedLabPdfs(tx, h, id, attachments);
  // Validate every result before writing anything; store the exact applied reference snapshot with the encrypted value.
  const prepared = tests.map(t => {
    const entry = input.results.find(v => v.testId === t.testId);
    if (!entry) invalidRequest();
    const evaluated = entry.value === null
      ? { ...entry, abnormal: null, referenceRange: null }
      : evaluateLabResult({ testId: entry.testId, value: entry.value, unit: entry.unit }, t.ranges, demographics.ageYears, demographics.sex);
    if (!evaluated) invalidRequest();
    return { orderTestId: t.id, evaluated: { ...evaluated, ...(entry.attachmentId ? { attachmentId: entry.attachmentId } : {}) } };
  });
  for (const { orderTestId, evaluated } of prepared) {
    const snapshot = evaluated.value === null ? null : JSON.stringify({ version: 1, value: evaluated.value, referenceRange: evaluated.referenceRange });
    await tx.$executeRaw`INSERT INTO "LabResult" ("id","hospitalId","orderTestId","revision","valueCiphertext","unit","abnormal","keyVersion","recordedById","createdAt","attachmentId") VALUES (${randomUUID()}::uuid,${h}::uuid,${orderTestId}::uuid,${revision},pgp_sym_encrypt(${snapshot}::text,${key}::text,'cipher-algo=aes256'),${evaluated.unit}::text,${evaluated.abnormal}::boolean,1,${actor.id}::uuid,clock_timestamp(),${evaluated.attachmentId ?? null}::uuid)`;
  }
  const changed = await tx.$executeRaw`UPDATE "LabOrder" SET "status"='PENDING_APPROVAL',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"=${order.status}::"LabStatus" AND "approvedAt" IS NULL`;
  if (changed !== 1) conflict('The order has changed. Refresh before continuing.');
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'LAB_RESULTS_SUBMITTED'},'LabOrder',${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
  return { id, hospitalId: h, status: 'PENDING_APPROVAL', sampleCollectedAt: order.sampleCollectedAt.toISOString(), revision, results: prepared.map(p => p.evaluated) };
}
