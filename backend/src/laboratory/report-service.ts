import type { CurrentUser, LabReportDetail, LabStatus } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { validClinicalKey } from '../database/clinical-key';
import { lockPatientIdentity } from '../patients/patient-identity';
import { readResultSnapshot, readReviewSnapshot } from './report-policy';

interface ReportHeader {
  id: string; hospitalId: string; hospitalName: string; medicalRecordId: string;
  patientId: string; patientName: string; patientNumber: string; doctorId: string; doctorName: string;
  status: LabStatus; createdAt: Date; sampleCollectedAt: Date | null; approvedAt: Date | null;
}
interface ResultRow {
  id: string; testId: string; name: string; resultId: string | null; revision: number | null;
  snapshot: string | null; unit: string | null; abnormal: boolean | null; attachmentId: string | null; attachmentUsable: boolean; keyVersion: number | null;
}
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function unavailable(): never { throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Laboratory report unavailable.'); }
/** Authorize the exact order and actor before decrypting results. The tenant identity lock also serializes lab writes. */
export async function authorizeLabReport(tx: AuthTransaction, actor: CurrentUser, id: string, approvedOnly: boolean): Promise<ReportHeader> {
  if (!actor.hospitalId || !permits(actor, 'GET /lab-orders/:id/report') || (actor.role === 'DOCTOR' && !isAuthId(actor.doctorId)) || (actor.role === 'PATIENT' && !isAuthId(actor.patientId))) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(id)) invalidRequest();
  const h = actor.hospitalId;
  await lockPatientIdentity(tx, h);
  const [row] = await tx.$queryRaw<ReportHeader[]>`SELECT o."id",o."hospitalId",h."name" AS "hospitalName",o."medicalRecordId",r."patientId",p."name" AS "patientName",p."patientNumber",r."doctorId",u."name" AS "doctorName",o."status"::text AS status,o."createdAt",o."sampleCollectedAt",o."approvedAt" FROM "LabOrder" o JOIN "Hospital" h ON h."id"=o."hospitalId" JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId" JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId" WHERE o."hospitalId"=${h}::uuid AND o."id"=${id}::uuid AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') AND (${actor.role === 'LAB_TECHNICIAN'}::boolean OR (${actor.role === 'DOCTOR'}::boolean AND r."doctorId"=${actor.doctorId ?? null}::uuid AND d."userId"=${actor.id}::uuid) OR (${actor.role === 'PATIENT'}::boolean AND r."patientId"=${actor.patientId ?? null}::uuid)) AND (${!approvedOnly && actor.role === 'LAB_TECHNICIAN'}::boolean OR (o."status"='APPROVED' AND o."approvedAt" IS NOT NULL)) FOR SHARE OF p,a,r,o`;
  if (!row || row.id !== id || row.hospitalId !== h) missing();
  if (actor.role === 'DOCTOR' && row.doctorId !== actor.doctorId || actor.role === 'PATIENT' && row.patientId !== actor.patientId) missing();
  if ((approvedOnly || actor.role !== 'LAB_TECHNICIAN') && (row.status !== 'APPROVED' || !row.approvedAt)) missing();
  return row;
}
export async function readLabReport(tx: AuthTransaction, actor: CurrentUser, id: string, key: unknown, approvedOnly = false): Promise<LabReportDetail> {
  const row = await authorizeLabReport(tx, actor, id, approvedOnly);
  if (!validClinicalKey(key)) unavailable();
  const h = row.hospitalId;
  const hasResults = ['PENDING_APPROVAL','REJECTED','APPROVED'].includes(row.status);
  const rows = await tx.$queryRaw<ResultRow[]>`SELECT t."id",t."testId",lt."name",v."id" AS "resultId",v."revision",v."unit",v."abnormal",v."attachmentId",v."keyVersion",EXISTS(SELECT 1 FROM "LabOrderAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=t."hospitalId" AND l."orderId"=t."orderId" AND l."attachmentId"=v."attachmentId" AND a."status"='AVAILABLE' AND a."mimeType"='application/pdf' AND a."storageKey"='local-v1/'||a."hospitalId"::text||'/'||a."id"::text) AS "attachmentUsable",CASE WHEN v."keyVersion"=1 THEN pgp_sym_decrypt(v."valueCiphertext",${key}::text) END AS snapshot FROM "LabOrderTest" t JOIN "LabTest" lt ON lt."hospitalId"=t."hospitalId" AND lt."id"=t."testId" LEFT JOIN LATERAL (SELECT r."id",r."revision",r."unit",r."abnormal",r."keyVersion",r."valueCiphertext",r."attachmentId" FROM "LabResult" r WHERE r."hospitalId"=t."hospitalId" AND r."orderTestId"=t."id" ORDER BY r."revision" DESC LIMIT 1) v ON true WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid ORDER BY t."id"`;
  if (!rows.length || rows.length > 30 || new Set(rows.map(r => r.testId)).size !== rows.length || rows.some(r => !isAuthId(r.id) || !isAuthId(r.testId) || typeof r.name !== 'string' || !r.name.trim() || r.name.length > 120)) unavailable();
  const revision = hasResults ? rows[0].revision : 0;
  if (revision === null || !Number.isInteger(revision) || (hasResults ? revision < 1 || rows.some(r => r.revision !== revision || !isAuthId(r.resultId)) || new Set(rows.map(r => r.resultId)).size !== rows.length : rows.some(r => r.resultId !== null || r.revision !== null))) unavailable();
  if (hasResults && !row.sampleCollectedAt) unavailable();
  let rejectionReason: string | null = null;
  if (row.status === 'APPROVED' || row.status === 'REJECTED') {
    const approved = row.status === 'APPROVED';
    if (approved !== !!row.approvedAt) unavailable();
    const [decision] = await tx.$queryRaw<{ approved: boolean; snapshot: string | null }[]>`SELECT "approved",CASE WHEN "keyVersion"=1 THEN pgp_sym_decrypt("reasonCiphertext",${key}::text) END AS snapshot FROM "LabApproval" WHERE "hospitalId"=${h}::uuid AND "orderId"=${id}::uuid ORDER BY "createdAt" DESC,"id" DESC LIMIT 1`;
    const snapshot = decision && decision.approved === approved ? readReviewSnapshot(decision.snapshot, approved) : null;
    if (!snapshot || snapshot.revision !== revision || snapshot.resultIds.length !== rows.length || rows.some(r => !r.resultId || !snapshot.resultIds.includes(r.resultId))) unavailable();
    if (!approved) rejectionReason = snapshot.reason;
  }
  const results = hasResults ? rows.map(r => {
    const attachmentId = r.attachmentId ?? null;
    if (attachmentId !== null && (!isAuthId(attachmentId) || !r.attachmentUsable || r.keyVersion !== 1)) unavailable();
    const result = r.snapshot === null && attachmentId !== null && r.unit === null && r.abnormal === null
      ? { testId: r.testId, value: null, unit: null, abnormal: null, referenceRange: null }
      : readResultSnapshot(r.testId, r.snapshot, r.unit, r.abnormal);
    if (!result) unavailable();
    return { ...result, testName: r.name, ...(attachmentId ? { attachmentId } : {}) };
  }) : [];
  return { id, hospitalId: h, hospitalName: row.hospitalName, medicalRecordId: row.medicalRecordId, patientId: row.patientId, patientName: row.patientName, patientNumber: row.patientNumber, doctorId: row.doctorId, doctorName: row.doctorName, status: row.status, createdAt: row.createdAt.toISOString(), sampleCollectedAt: row.sampleCollectedAt?.toISOString() ?? null, approvedAt: row.approvedAt?.toISOString() ?? null, revision, tests: rows.map(r => ({ testId: r.testId, name: r.name })), results, rejectionReason };
}
