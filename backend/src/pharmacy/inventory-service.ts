import { publishLowStock, publishBatchExpiry } from '../notifications/stock-alerts';
import { randomUUID } from 'node:crypto';
import type { CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { isAuthId } from '../auth/auth-secrets';
import { adjustmentInput, adjustedQuantity, batchInput, inventoryQuery, medicineInput, medicineUpdate, quarantineInput } from './inventory-policy';

function scope(actor: CurrentUser, permission: string): string {
  if (actor.role !== 'PHARMACIST' || !actor.hospitalId || !permits(actor, permission)) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  return actor.hospitalId;
}
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function conflict(message: string): never { throw new AuthHttpError(409, 'INVENTORY_STATE', message); }
/** Serialize stock mutations and later dispensing per tenant, after the live account lock. */
export async function inventoryLock(tx: AuthTransaction, hospitalId: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text, 94672783::bigint))`;
}
async function audit(tx: AuthTransaction, actor: CurrentUser, h: string, action: string, entity: 'Medicine' | 'MedicineBatch', id: string, context: AuditContext, metadata: Record<string, string | number> = {}) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},${entity},${id},${context.ip},${context.requestId},${JSON.stringify(metadata)}::jsonb,clock_timestamp())`;
}
async function movement(tx: AuthTransaction, actor: CurrentUser, h: string, id: string, delta: number, reason: 'RECEIPT' | 'ADJUSTMENT' | 'RETURN', reference: string | null) {
  await tx.$executeRaw`INSERT INTO "StockMovement" ("id","hospitalId","batchId","actorId","quantityDelta","reason","reference","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${id}::uuid,${actor.id}::uuid,${delta},${reason}::"StockReason",${reference},clock_timestamp())`;
}
export async function createMedicine(tx: AuthTransaction, actor: CurrentUser, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'POST /medicines'), input = medicineInput(raw);
  if (!input) invalidRequest();
  await inventoryLock(tx, h);
  const [existing] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Medicine" WHERE "hospitalId"=${h}::uuid AND lower("name")=lower(${input.name}) AND "form"=${input.form}::"MedicineForm" AND lower(coalesce("strength",''))=lower(coalesce(${input.strength}::text,'')) LIMIT 1`;
  if (existing) conflict('This medicine and formulation already exist.');
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "Medicine" ("id","hospitalId","name","form","category","strength","reorderLevel","active","createdAt","updatedAt") VALUES (${id}::uuid,${h}::uuid,${input.name},${input.form}::"MedicineForm",${input.category},${input.strength},${input.reorderLevel},true,clock_timestamp(),clock_timestamp())`;
  await audit(tx, actor, h, 'MEDICINE_CREATED', 'Medicine', id, context);
  await publishLowStock(tx, h, id);
  return { id };
}
export async function updateMedicine(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'PATCH /medicines/:id'), input = medicineUpdate(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await inventoryLock(tx, h);
  const count = await tx.$executeRaw`UPDATE "Medicine" SET "category"=${input.category},"reorderLevel"=${input.reorderLevel},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "active"`;
  if (count !== 1) missing();
  await audit(tx, actor, h, 'MEDICINE_UPDATED', 'Medicine', id, context);
  await publishLowStock(tx, h, id);
  return { id };
}
export async function receiveBatch(tx: AuthTransaction, actor: CurrentUser, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'POST /medicine-batches'), input = batchInput(raw);
  if (!input) invalidRequest();
  await inventoryLock(tx, h);
  const [medicine] = await tx.$queryRaw<{ today: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE h."timeZone")::date,'YYYY-MM-DD') AS today FROM "Medicine" m JOIN "Hospital" h ON h."id"=m."hospitalId" WHERE m."hospitalId"=${h}::uuid AND m."id"=${input.medicineId}::uuid AND m."active" FOR UPDATE OF m`;
  if (!medicine) missing();
  if (input.manufacturedOn > medicine.today || input.expiresOn < medicine.today) conflict('Cannot receive future-manufactured or expired stock.');
  const [duplicate] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "MedicineBatch" WHERE "hospitalId"=${h}::uuid AND "medicineId"=${input.medicineId}::uuid AND lower("batchNumber")=lower(${input.batchNumber}) LIMIT 1`;
  if (duplicate) conflict('Batch already exists. Use a stock adjustment for corrections.');
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "MedicineBatch" ("id","hospitalId","medicineId","batchNumber","manufacturedOn","expiresOn","quantity","unitCost","mrp","quarantined","receivedAt","createdAt","updatedAt") VALUES (${id}::uuid,${h}::uuid,${input.medicineId}::uuid,${input.batchNumber},${input.manufacturedOn}::date,${input.expiresOn}::date,${input.quantity},${input.unitCost}::numeric,${input.mrp}::numeric,false,clock_timestamp(),clock_timestamp(),clock_timestamp())`;
  await movement(tx, actor, h, id, input.quantity, 'RECEIPT', null);
  await audit(tx, actor, h, 'MEDICINE_BATCH_RECEIVED', 'MedicineBatch', id, context, { quantity: input.quantity });
  await publishLowStock(tx, h, input.medicineId);
  await publishBatchExpiry(tx, h, id);
  return { id };
}
interface LockedBatch { medicineId: string; quantity: number; quarantined: boolean; expired: boolean; active: boolean }
async function lockBatch(tx: AuthTransaction, h: string, id: string): Promise<LockedBatch> {
  const [batch] = await tx.$queryRaw<LockedBatch[]>`SELECT b."medicineId",b."quantity",b."quarantined",b."expiresOn"<(clock_timestamp() AT TIME ZONE h."timeZone")::date AS expired,m."active" FROM "MedicineBatch" b JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" JOIN "Hospital" h ON h."id"=b."hospitalId" WHERE b."hospitalId"=${h}::uuid AND b."id"=${id}::uuid FOR UPDATE OF b`;
  return batch ?? missing();
}
export async function adjustBatch(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'POST /medicine-batches/:id/adjust'), input = adjustmentInput(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await inventoryLock(tx, h);
  const batch = await lockBatch(tx, h, id);
  const next = adjustedQuantity(batch.quantity, input.quantityDelta, batch.expired || batch.quarantined || !batch.active);
  if (next === null) conflict('Adjustment exceeds available stock or increases blocked stock.');
  await tx.$executeRaw`UPDATE "MedicineBatch" SET "quantity"=${next},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`;
  await movement(tx, actor, h, id, input.quantityDelta, input.reason === 'RETURN_TO_SUPPLIER' ? 'RETURN' : 'ADJUSTMENT', input.reason);
  await audit(tx, actor, h, 'MEDICINE_BATCH_ADJUSTED', 'MedicineBatch', id, context, { quantityDelta: input.quantityDelta, reason: input.reason });
  await publishLowStock(tx, h, batch.medicineId);
  await publishBatchExpiry(tx, h, id);
  return { id, quantity: next };
}
export async function quarantineBatch(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext) {
  const h = scope(actor, 'POST /medicine-batches/:id/quarantine'), input = quarantineInput(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await inventoryLock(tx, h);
  const batch = await lockBatch(tx, h, id);
  if (batch.quarantined) return { id, quarantined: true };
  if (input.reason === 'EXPIRED' && !batch.expired) conflict('The batch has not expired.');
  await tx.$executeRaw`UPDATE "MedicineBatch" SET "quarantined"=true,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`;
  // Quarantine blocks dispensing but preserves physical quantity. Audit records the state change;
  // stock movements are append-only and require an actual nonzero quantity delta.
  await audit(tx, actor, h, 'MEDICINE_BATCH_QUARANTINED', 'MedicineBatch', id, context, { reason: input.reason });
  await publishLowStock(tx, h, batch.medicineId);
  return { id, quarantined: true };
}
function page(result: { total: number; items: unknown[] }, q: { page: number; limit: number }) {
  return { success: true as const, data: result.items, meta: { page: q.page, limit: q.limit, total: result.total, totalPages: Math.ceil(result.total / q.limit) } };
}
export async function listBatches(tx: AuthTransaction, actor: CurrentUser, raw: unknown) {
  const h = scope(actor, 'GET /medicine-batches'), q = inventoryQuery(raw);
  if (!q) invalidRequest();
  const [result] = await tx.$queryRaw<{ total: number; items: unknown[] }[]>`WITH visible AS (
    SELECT b."id",b."hospitalId",b."medicineId",m."name" AS "medicineName",m."form"::text AS form,m."strength",m."category",m."active" AS "medicineActive",b."batchNumber",to_char(b."manufacturedOn",'YYYY-MM-DD') AS "manufacturedOn",to_char(b."expiresOn",'YYYY-MM-DD') AS "expiresOn",b."receivedAt",b."quantity",b."unitCost"::text AS "unitCost",b."mrp"::text AS mrp,b."quarantined",b."expiresOn"<d.today AS expired,b."expiresOn" BETWEEN d.today AND d.today+30 AS "expiringSoon",(m."active" AND NOT b."quarantined" AND b."expiresOn">=d.today AND b."quantity">0) AS eligible
    FROM "MedicineBatch" b JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" JOIN "Hospital" h ON h."id"=b."hospitalId" CROSS JOIN LATERAL (SELECT (clock_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
    WHERE b."hospitalId"=${h}::uuid AND (${q.medicineId}::uuid IS NULL OR b."medicineId"=${q.medicineId}::uuid) AND (strpos(lower(m."name"),lower(${q.search}))>0 OR strpos(lower(b."batchNumber"),lower(${q.search}))>0)
  ), filtered AS (SELECT * FROM visible WHERE ${q.status}::text IS NULL OR CASE ${q.status}::text WHEN 'AVAILABLE' THEN eligible WHEN 'EXPIRED' THEN expired AND quantity>0 WHEN 'EXPIRING' THEN eligible AND "expiringSoon" WHEN 'QUARANTINED' THEN quarantined WHEN 'EMPTY' THEN quantity=0 ELSE false END), selected AS (SELECT * FROM filtered ORDER BY lower("medicineName"),"receivedAt",id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}) SELECT (SELECT count(*)::int FROM filtered) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower("medicineName"),"receivedAt",id),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Inventory unavailable');
  return page(result, q);
}
export async function listMovements(tx: AuthTransaction, actor: CurrentUser, raw: unknown) {
  const h = scope(actor, 'GET /stock-movements'), q = inventoryQuery(raw, true);
  if (!q) invalidRequest();
  const [result] = await tx.$queryRaw<{ total: number; items: unknown[] }[]>`WITH visible AS (
    SELECT s."id",s."hospitalId",s."batchId",b."medicineId",m."name" AS "medicineName",b."batchNumber",s."quantityDelta",s."reason"::text AS reason,s."reference",s."actorId",s."createdAt" FROM "StockMovement" s JOIN "MedicineBatch" b ON b."hospitalId"=s."hospitalId" AND b."id"=s."batchId" JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" WHERE s."hospitalId"=${h}::uuid AND (${q.medicineId}::uuid IS NULL OR b."medicineId"=${q.medicineId}::uuid) AND (${q.batchId}::uuid IS NULL OR s."batchId"=${q.batchId}::uuid)
  ), selected AS (SELECT * FROM visible ORDER BY "createdAt" DESC,id DESC OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}) SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,id DESC),'[]'::jsonb) AS items FROM selected`;
  if (!result) throw new Error('Stock movements unavailable');
  return page(result, q);
}
