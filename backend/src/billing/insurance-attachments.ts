import { randomUUID } from 'node:crypto';
import type { CurrentUser, InsuranceClaimDocument } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { validClinicalKey } from '../database/clinical-key';
import { attachmentHash, attachmentName, LocalAttachmentStorage, MAX_ATTACHMENT_BYTES, storageKey, validatedAttachment } from '../medical-records/attachment-storage';
import { lockPatientIdentity } from '../patients/patient-identity';
import { conflict, missing } from './invoice-draft';
import { claimStatuses, financeScope, type FinancePermission } from './insurance-policy';

export const MAX_CLAIM_DOCUMENTS = 10;
type Stored = InsuranceClaimDocument & { storageKey:string; sha256:string; status:string };
function scope(actor:CurrentUser,permission:FinancePermission):string {
  if (!financeScope(actor,permission) || !actor.hospitalId) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
  return actor.hospitalId;
}
function unavailable():never { throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Insurance document unavailable.'); }
function projection(row:Stored,h:string,id:string):InsuranceClaimDocument {
  if (!isAuthId(row.id) || row.hospitalId!==h || row.claimId!==id || row.status!=='AVAILABLE' || !attachmentName(row.fileName,row.mimeType) || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes<1 || row.sizeBytes>MAX_ATTACHMENT_BYTES || row.storageKey!==storageKey(h,row.id) || !/^[0-9a-f]{64}$/.test(row.sha256)) unavailable();
  const date=new Date(row.createdAt);
  if (!Number.isFinite(date.getTime())) unavailable();
  return {id:row.id,hospitalId:h,claimId:id,fileName:row.fileName,mimeType:row.mimeType,sizeBytes:row.sizeBytes,createdAt:date.toISOString()};
}
/** All claim writes share the tenant lock, including submit and document upload. */
async function lockClaim(tx:AuthTransaction,h:string,id:string) {
  await lockPatientIdentity(tx,h);
  const [claim]=await tx.$queryRaw<{status:typeof claimStatuses[number]}[]>`SELECT c."status"::text AS status FROM "InsuranceClaim" c JOIN "Invoice" i ON i."hospitalId"=c."hospitalId" AND i."id"=c."invoiceId" WHERE c."hospitalId"=${h}::uuid AND c."id"=${id}::uuid FOR UPDATE OF c`;
  if (!claim) missing();
  if (!claimStatuses.includes(claim.status)) unavailable();
  return claim;
}
async function documents(tx:AuthTransaction,h:string,id:string):Promise<Stored[]> {
  const rows=await tx.$queryRaw<Stored[]>`SELECT a."id",a."hospitalId",l."claimId",a."fileName",a."mimeType",a."sizeBytes",a."createdAt",a."storageKey",a."sha256",a."status"::text AS status FROM "InsuranceClaimAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=${h}::uuid AND l."claimId"=${id}::uuid ORDER BY a."createdAt",a."id" LIMIT ${MAX_CLAIM_DOCUMENTS+1}`;
  if (rows.length>MAX_CLAIM_DOCUMENTS || new Set(rows.map(r=>r.id)).size!==rows.length) unavailable();
  rows.forEach(r=>projection(r,h,id));
  return rows;
}
export async function uploadClaimDocument(tx:AuthTransaction,actor:CurrentUser,id:string,raw:unknown,key:unknown,context:AuditContext,storage=new LocalAttachmentStorage()):Promise<InsuranceClaimDocument> {
  const h=scope(actor,'POST /insurance-claims/:id/attachments');
  if (!isAuthId(id)) invalidRequest();
  const file=validatedAttachment(raw);
  if (!file) invalidRequest();
  if (!validClinicalKey(key)) unavailable();
  const claim=await lockClaim(tx,h,id);
  if (claim.status!=='DRAFT') conflict();
  const existing=await documents(tx,h,id),hash=attachmentHash(file.buffer);
  const duplicate=existing.find(r=>r.sha256===hash && r.fileName===file.originalname && r.sizeBytes===file.size && r.mimeType===file.mimetype);
  if (duplicate) {
    const result=projection(duplicate,h,id);
    await storage.read(result,key,duplicate.sha256);
    return result;
  }
  if (existing.length>=MAX_CLAIM_DOCUMENTS) conflict();
  const attachmentId=randomUUID(),storedKey=storageKey(h,attachmentId);
  const [saved]=await tx.$queryRaw<{createdAt:Date}[]>`INSERT INTO "Attachment" ("id","hospitalId","storageKey","fileName","mimeType","sizeBytes","sha256","status","uploadedById","updatedAt") VALUES (${attachmentId}::uuid,${h}::uuid,${storedKey},${file.originalname},${file.mimetype},${file.size}::int,${hash},'AVAILABLE',${actor.id}::uuid,clock_timestamp()) RETURNING "createdAt"`;
  if (!saved) unavailable();
  const linked=await tx.$executeRaw`INSERT INTO "InsuranceClaimAttachment" ("id","hospitalId","claimId","attachmentId") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${attachmentId}::uuid)`;
  if (linked!==1) unavailable();
  const audited=await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'INSURANCE_DOCUMENT_UPLOADED'},'InsuranceClaim',${id},${context.ip},${context.requestId},${JSON.stringify({attachmentId})}::jsonb)`;
  if (audited!==1) unavailable();
  const updated=await tx.$executeRaw`UPDATE "InsuranceClaim" SET "updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='DRAFT'`;
  if (updated!==1) conflict();
  // As with clinical attachments, an uncertain commit can leave only an encrypted orphan.
  await storage.write(h,attachmentId,file.buffer,key);
  return projection({id:attachmentId,hospitalId:h,claimId:id,fileName:file.originalname,mimeType:file.mimetype,sizeBytes:file.size,createdAt:saved.createdAt.toISOString(),storageKey:storedKey,sha256:hash,status:'AVAILABLE'},h,id);
}
export async function listClaimDocuments(tx:AuthTransaction,actor:CurrentUser,id:string):Promise<InsuranceClaimDocument[]> {
  const h=scope(actor,'GET /insurance-claims/:id/attachments');
  if (!isAuthId(id)) invalidRequest();
  await lockClaim(tx,h,id);
  return (await documents(tx,h,id)).map(r=>projection(r,h,id));
}
export async function readClaimDocument(tx:AuthTransaction,actor:CurrentUser,id:string,attachmentId:string,key:unknown,storage=new LocalAttachmentStorage()) {
  const h=scope(actor,'GET /insurance-claims/:id/attachments');
  if (!isAuthId(id) || !isAuthId(attachmentId)) invalidRequest();
  if (!validClinicalKey(key)) unavailable();
  await lockClaim(tx,h,id);
  const row=(await documents(tx,h,id)).find(r=>r.id===attachmentId);
  if (!row) missing();
  const attachment=projection(row,h,id);
  return {attachment,bytes:await storage.read(attachment,key,row.sha256)};
}
