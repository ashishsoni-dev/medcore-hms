import { randomUUID } from 'node:crypto';
import type { CurrentUser, LabOrderPdf, LabReportDetail } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { validClinicalKey } from '../database/clinical-key';
import { attachmentHash, attachmentName, LocalAttachmentStorage, MAX_ATTACHMENT_BYTES, storageKey, validatedAttachment } from '../medical-records/attachment-storage';
import { lockLabOrder } from './order-service';

interface StoredPdf {
  id: string; hospitalId: string; orderId: string; fileName: string;
  mimeType: string; sizeBytes: number; createdAt: Date; storageKey: string; sha256: string;
}
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function unavailable(): never { throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Laboratory attachment unavailable.'); }
function conflict(): never { throw new AuthHttpError(409, 'LAB_ORDER_STATE', 'Attachments are accepted only while entering or replacing results.'); }
function projection(row: StoredPdf, h: string, orderId: string): LabOrderPdf {
  if (!isAuthId(row.id) || row.hospitalId !== h || row.orderId !== orderId || row.mimeType !== 'application/pdf' || !attachmentName(row.fileName, row.mimeType) || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1 || row.sizeBytes > MAX_ATTACHMENT_BYTES || row.storageKey !== storageKey(h, row.id) || !/^[0-9a-f]{64}$/.test(row.sha256)) unavailable();
  return { id: row.id, hospitalId: h, orderId, fileName: row.fileName, mimeType: 'application/pdf', sizeBytes: row.sizeBytes, createdAt: row.createdAt.toISOString() };
}
function writable(report: Pick<LabReportDetail, 'status' | 'sampleCollectedAt'>) {
  return !!report.sampleCollectedAt && (report.status === 'PROCESSING' || report.status === 'REJECTED');
}
/** Caller holds the order lock. Only never-submitted files linked to this exact order are selectable. */
async function unusedPdfs(tx: AuthTransaction, h: string, orderId: string) {
  return tx.$queryRaw<StoredPdf[]>`SELECT a."id",a."hospitalId",l."orderId",a."fileName",a."mimeType",a."sizeBytes",a."createdAt",a."storageKey",a."sha256" FROM "LabOrderAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=${h}::uuid AND l."orderId"=${orderId}::uuid AND a."status"='AVAILABLE' AND a."mimeType"='application/pdf' AND NOT EXISTS(SELECT 1 FROM "LabResult" v WHERE v."hospitalId"=a."hospitalId" AND v."attachmentId"=a."id") ORDER BY a."createdAt" DESC,a."id" LIMIT 31`;
}
export async function assertUnusedLabPdfs(tx: AuthTransaction, h: string, orderId: string, ids: string[]) {
  const rows = await unusedPdfs(tx, h, orderId);
  const available = rows.map(r => projection(r, h, orderId));
  if (ids.some(id => !available.some(a => a.id === id))) missing();
}
export async function uploadLabPdf(tx: AuthTransaction, actor: CurrentUser, orderId: string, raw: unknown, key: unknown, context: AuditContext, storage = new LocalAttachmentStorage()): Promise<LabOrderPdf> {
  if (!actor.hospitalId || !permits(actor, 'POST /lab-orders/:id/attachments')) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const h = actor.hospitalId;
  if (!isAuthId(orderId)) invalidRequest();
  const file = validatedAttachment(raw);
  if (!file || file.mimetype !== 'application/pdf') invalidRequest();
  if (!validClinicalKey(key)) unavailable();
  const order = await lockLabOrder(tx, h, orderId);
  if (!writable({ status: order.status, sampleCollectedAt: order.sampleCollectedAt?.toISOString() ?? null })) conflict();
  const existing = await unusedPdfs(tx, h, orderId);
  const hash = attachmentHash(file.buffer);
  const duplicate = existing.find(r => r.sha256 === hash && r.fileName === file.originalname && r.sizeBytes === file.size);
  if (duplicate) {
    const pdf = projection(duplicate, h, orderId);
    await storage.read(pdf, key, duplicate.sha256);
    return pdf;
  }
  if (existing.length >= 30) throw new AuthHttpError(409, 'LAB_ORDER_STATE', 'Select an existing uploaded PDF before uploading more files.');
  const id = randomUUID(), storedKey = storageKey(h, id);
  const [saved] = await tx.$queryRaw<{ createdAt: Date }[]>`INSERT INTO "Attachment" ("id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256","status","uploadedById","updatedAt") VALUES (${id}::uuid,${h}::uuid,${storedKey},${file.originalname},${file.mimetype},${file.size}::int,${hash},'AVAILABLE',${actor.id}::uuid,clock_timestamp()) RETURNING "createdAt"`;
  if (!saved) unavailable();
  await tx.$executeRaw`INSERT INTO "LabOrderAttachment" ("id","hospitalId","orderId","attachmentId") VALUES (${randomUUID()}::uuid,${h}::uuid,${orderId}::uuid,${id}::uuid)`;
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'LAB_PDF_UPLOADED'},'LabOrder',${orderId},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
  // As with private clinical attachments, an uncertain commit can leave an encrypted orphan, never a public file.
  await storage.write(h, id, file.buffer, key);
  return projection({ id, hospitalId: h, orderId, fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size, createdAt: saved.createdAt, storageKey: storedKey, sha256: hash }, h, orderId);
}
/** Report must have been authorized and read in this same transaction. */
export async function listLabPdfs(tx: AuthTransaction, actor: CurrentUser, report: LabReportDetail): Promise<LabOrderPdf[]> {
  if (actor.role !== 'LAB_TECHNICIAN' || actor.hospitalId !== report.hospitalId || !permits(actor, 'GET /lab-orders/:id/report')) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!writable(report)) return [];
  return (await unusedPdfs(tx, report.hospitalId, report.id)).map(r => projection(r, report.hospitalId, report.id));
}
/** Never download a previous revision, or an unused file for a doctor/patient. */
export async function readLabPdf(tx: AuthTransaction, actor: CurrentUser, report: LabReportDetail, attachmentId: string, key: unknown, storage = new LocalAttachmentStorage()) {
  if (!isAuthId(attachmentId)) invalidRequest();
  if (actor.hospitalId !== report.hospitalId || !permits(actor, 'GET /lab-orders/:id/report')) missing();
  if (actor.role === 'DOCTOR' && actor.doctorId !== report.doctorId || actor.role === 'PATIENT' && actor.patientId !== report.patientId || actor.role !== 'LAB_TECHNICIAN' && report.status !== 'APPROVED') missing();
  if (!validClinicalKey(key)) unavailable();
  const h = report.hospitalId, orderId = report.id;
  let row: StoredPdf | undefined;
  if (report.results.some(r => r.attachmentId === attachmentId)) {
    [row] = await tx.$queryRaw<StoredPdf[]>`SELECT a."id",a."hospitalId",l."orderId",a."fileName",a."mimeType",a."sizeBytes",a."createdAt",a."storageKey",a."sha256" FROM "LabOrderAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=${h}::uuid AND l."orderId"=${orderId}::uuid AND a."id"=${attachmentId}::uuid AND a."status"='AVAILABLE' AND a."mimeType"='application/pdf'`;
  } else if (actor.role === 'LAB_TECHNICIAN' && writable(report)) {
    row = (await unusedPdfs(tx, h, orderId)).find(r => r.id === attachmentId);
  }
  if (!row || row.id !== attachmentId) missing();
  const attachment = projection(row, h, orderId);
  return { attachment, bytes: await storage.read(attachment, key, row.sha256) };
}
