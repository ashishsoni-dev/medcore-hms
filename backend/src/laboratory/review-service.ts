import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type { CurrentUser, LabReviewReceipt } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { validClinicalKey } from '../database/clinical-key';
import { recordDepartmentCharges } from '../billing/department-charges';
import { lockLabOrder } from './order-service';
import { labReviewInput } from './review-policy';

function conflict(message: string): never { throw new AuthHttpError(409, 'LAB_ORDER_STATE', message); }

/** Review exactly one complete submitted revision. The caller owns the authorized
 * transaction, including departmental billing. No external delivery occurs here. */
export async function reviewLabOrder(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, key: unknown, context: AuditContext): Promise<LabReviewReceipt> {
  if (!actor.hospitalId || !permits(actor, 'POST /lab-orders/:id/review')) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const h = actor.hospitalId, input = labReviewInput(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  if (!validClinicalKey(key)) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Clinical service unavailable.');
  const order = await lockLabOrder(tx, h, id);
  if (order.status !== 'PENDING_APPROVAL' || !order.sampleCollectedAt) conflict('The order is not awaiting review.');
  // The same order lock protects submissions and reviews. LEFT JOIN makes a
  // missing result visible rather than silently approving an incomplete set.
  const rows = await tx.$queryRaw<{ resultId: string | null; revision: number | null; usable: boolean }[]>`SELECT v."id" AS "resultId",v."revision",coalesce(v."keyVersion"=1 AND ((v."attachmentId" IS NULL AND v."valueCiphertext" IS NOT NULL) OR (v."attachmentId" IS NOT NULL AND EXISTS(SELECT 1 FROM "LabOrderAttachment" l JOIN "Attachment" a ON a."hospitalId"=l."hospitalId" AND a."id"=l."attachmentId" WHERE l."hospitalId"=t."hospitalId" AND l."orderId"=t."orderId" AND l."attachmentId"=v."attachmentId" AND a."status"='AVAILABLE' AND a."mimeType"='application/pdf' AND a."storageKey"='local-v1/'||a."hospitalId"::text||'/'||a."id"::text))),false) AS usable FROM "LabOrderTest" t LEFT JOIN LATERAL (SELECT r."id",r."revision",r."valueCiphertext",r."keyVersion",r."attachmentId" FROM "LabResult" r WHERE r."hospitalId"=t."hospitalId" AND r."orderTestId"=t."id" ORDER BY r."revision" DESC LIMIT 1) v ON true WHERE t."hospitalId"=${h}::uuid AND t."orderId"=${id}::uuid ORDER BY t."id"`;
  if (!rows.length || rows.length > 30 || rows.some(r => !isAuthId(r.resultId) || r.revision !== input.expectedRevision || !r.usable) || new Set(rows.map(r => r.resultId)).size !== rows.length) conflict('The results have changed or are incomplete. Refresh before continuing.');
  const status = input.approved ? 'APPROVED' : 'REJECTED';
  const [saved] = await tx.$queryRaw<{ approvedAt: Date | null }[]>`UPDATE "LabOrder" SET "status"=${status}::"LabStatus","approvedAt"=CASE WHEN ${input.approved}::boolean THEN clock_timestamp() ELSE NULL END,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='PENDING_APPROVAL' AND "approvedAt" IS NULL RETURNING "approvedAt"`;
  if (!saved || (input.approved ? !saved.approvedAt : saved.approvedAt !== null)) conflict('The order has changed. Refresh before continuing.');
  // Use the existing encrypted review column for a versioned immutable decision
  // snapshot, even for approvals with no note. This binds the exact result IDs.
  const snapshot = JSON.stringify({ version: 1, revision: input.expectedRevision, resultIds: rows.map(r => r.resultId), reason: input.reason ?? null });
  const inserted = await tx.$executeRaw`INSERT INTO "LabApproval" ("id","hospitalId","orderId","approved","reasonCiphertext","keyVersion","reviewedById","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${input.approved},pgp_sym_encrypt(${snapshot}::text,${key}::text,'cipher-algo=aes256'),1,${actor.id}::uuid,clock_timestamp())`;
  if (inserted !== 1) throw new Error('Laboratory review was not recorded');
  if (input.approved) await recordDepartmentCharges(tx, actor, 'LAB', id, context);
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${input.approved ? 'LAB_REPORT_APPROVED' : 'LAB_REPORT_REJECTED'},'LabOrder',${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
  if (audited !== 1) throw new Error('Laboratory review audit was not recorded');
  if (input.approved) await publishNotification(tx, 'LAB_REPORT_APPROVED', h, id);
  return { id, hospitalId: h, status, sampleCollectedAt: order.sampleCollectedAt.toISOString(), approvedAt: saved.approvedAt?.toISOString() ?? null, revision: input.expectedRevision };
}
