import { publishLowStock } from '../notifications/stock-alerts';
import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type { CurrentUser, PrescriptionItemInput } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { validClinicalKey } from '../database/clinical-key';
import { lockPatientIdentity } from '../patients/patient-identity';
import { parseDocument } from '../prescriptions/prescription-document';
import { recordDepartmentCharges } from '../billing/department-charges';
import { MAX_INVOICE_PAISE, paise } from '../billing/invoice-policy';
import { inventoryLock } from './inventory-service';

type Action = 'verify' | 'dispense';
type Status = 'PENDING' | 'VERIFIED' | 'FULFILLED';
type SignedRow = {
  id: string; hospitalId: string; medicalRecordId: string; patientId: string;
  doctorId: string; signatureId: string; issuedAt: Date; signedAt: Date;
  status: Status; snapshot: string | null;
};
type SavedItem = Pick<PrescriptionItemInput, 'medicineId' | 'form' | 'dosage' | 'frequency' | 'durationDays'> & { id: string };
type AuthorizedItem = SavedItem & { quantity: number };
export type EligibleBatch = { id: string; quantity: number; mrp: string };
export type Allocation = { batchId: string; quantity: number; unitPrice: string };
function conflict(message: string): never {
  throw new AuthHttpError(409, 'DISPENSING_STATE', message);
}
function checkedWrite(count: number) {
  if (count !== 1) conflict('The dispensing state changed. Refresh before continuing.');
}
export function confirmed(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && Object.getPrototypeOf(raw) === Object.prototype &&
    Object.keys(raw).length === 1 && (raw as { confirm?: unknown }).confirm === true &&
    Object.prototype.hasOwnProperty.call(raw, 'confirm');
}
/** Input must be ordered by receivedAt then id, already scoped and locked by the caller.
 * No quantities or prices from the pharmacist are used. Plan all items before writing stock. */
export function allocateFifo(quantity: number, batches: readonly EligibleBatch[]): Allocation[] | null {
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) return null;
  let remaining = quantity;
  const result: Allocation[] = [];
  const seen = new Set<string>();
  for (const batch of batches) {
    if (!isAuthId(batch.id) || seen.has(batch.id) || !Number.isSafeInteger(batch.quantity) || batch.quantity < 1 || !/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(batch.mrp)) return null;
    seen.add(batch.id);
    const take = Math.min(remaining, batch.quantity);
    result.push({ batchId: batch.id, quantity: take, unitPrice: batch.mrp });
    remaining -= take;
    if (!remaining) return result;
  }
  return null;
}

async function signedItems(tx: AuthTransaction, h: string, id: string, key: string, expected: Status): Promise<AuthorizedItem[]> {
  const [r] = await tx.$queryRaw<SignedRow[]>`SELECT p."id",p."hospitalId",p."medicalRecordId",m."patientId",m."doctorId",p."signatureAttachmentId" AS "signatureId",p."issuedAt",p."signedAt",p."fulfillmentStatus"::text AS status,pgp_sym_decrypt(p."snapshotCiphertext",${key}::text) AS snapshot
    FROM "Prescription" p JOIN "MedicalRecord" m ON m."hospitalId"=p."hospitalId" AND m."id"=p."medicalRecordId"
    JOIN "Appointment" a ON a."hospitalId"=m."hospitalId" AND a."id"=m."appointmentId" AND a."patientId"=m."patientId" AND a."doctorId"=m."doctorId"
    JOIN "Patient" t ON t."hospitalId"=m."hospitalId" AND t."id"=m."patientId"
    WHERE p."hospitalId"=${h}::uuid AND p."id"=${id}::uuid AND p."signedAt" IS NOT NULL AND p."signatureAttachmentId" IS NOT NULL AND a."deletedAt" IS NULL AND t."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') FOR UPDATE OF p,a,t`;
  if (!r) throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
  if (r.status !== expected) conflict(expected === 'PENDING' ? 'Only a pending prescription can be verified.' : 'Only a verified prescription can be dispensed.');
  const doc = parseDocument(r.snapshot, {
    id, hospitalId: h, medicalRecordId: r.medicalRecordId, patientId: r.patientId,
    doctorId: r.doctorId, signatureId: r.signatureId,
    issuedAt: new Date(r.issuedAt).toISOString(), signedAt: new Date(r.signedAt).toISOString(),
  });
  if (!doc || doc.items.some(i => i.authorizedQuantity === undefined))
    conflict('A signed prescription with explicit authorized quantities is required.');
  const rows = await tx.$queryRaw<SavedItem[]>`SELECT "id","medicineId","form"::text AS form,"dosage","frequency"::text AS frequency,"durationDays" FROM "PrescriptionItem" WHERE "hospitalId"=${h}::uuid AND "prescriptionId"=${id}::uuid ORDER BY "medicineId","id"`;
  if (rows.length !== doc.items.length || new Set(rows.map(i => i.medicineId)).size !== rows.length) conflict('Signed prescription items do not match.');
  return rows.map(row => {
    const item = doc.items.find(i => i.medicineId === row.medicineId);
    if (!item || item.authorizedQuantity === undefined || item.form !== row.form || item.dosage !== row.dosage || item.frequency !== row.frequency || item.durationDays !== row.durationDays) conflict('Signed prescription items do not match.');
    return { ...row, quantity: item.authorizedQuantity };
  });
}
async function audit(tx: AuthTransaction, actor: CurrentUser, h: string, id: string, action: string, context: AuditContext) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'Prescription',${id},${context.ip},${context.requestId},clock_timestamp())`;
}

/** The live account, patient identity, inventory and row locks belong to a single
 * transaction. Verification does not reserve stock. Fulfillment either commits all
 * signed quantities, ledger, status, audit and billing or commits none. */
export async function fulfillPrescription(tx: AuthTransaction, actor: CurrentUser, id: string, action: Action, raw: unknown, key: unknown, context: AuditContext) {
  const h = actor.hospitalId;
  if ((action !== 'verify' && action !== 'dispense') || actor.role !== 'PHARMACIST' || !isAuthId(h) || !permits(actor, `POST /prescriptions/:id/${action}`))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(id) || !confirmed(raw)) invalidRequest();
  if (!validClinicalKey(key)) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Clinical service unavailable.');
  await lockPatientIdentity(tx, h);
  await inventoryLock(tx, h);
  const items = await signedItems(tx, h, id, key, action === 'verify' ? 'PENDING' : 'VERIFIED');
  const records = await tx.$queryRaw<{ id: string; verifiedAt: Date | null; fulfilledAt: Date | null; hasItems: boolean }[]>`SELECT d."id",d."verifiedAt",d."fulfilledAt",EXISTS(SELECT 1 FROM "DispenseItem" di WHERE di."hospitalId"=d."hospitalId" AND di."dispenseId"=d."id") AS "hasItems" FROM "Dispense" d WHERE d."hospitalId"=${h}::uuid AND d."prescriptionId"=${id}::uuid FOR UPDATE OF d`;
  if (action === 'verify') {
    if (records.length !== 0) conflict('A dispensing record already exists.');
    const dispenseId = randomUUID();
    checkedWrite(await tx.$executeRaw`INSERT INTO "Dispense" ("id","hospitalId","prescriptionId","pharmacistId","verifiedAt","updatedAt") VALUES (${dispenseId}::uuid,${h}::uuid,${id}::uuid,${actor.id}::uuid,clock_timestamp(),clock_timestamp())`);
    checkedWrite(await tx.$executeRaw`UPDATE "Prescription" SET "fulfillmentStatus"='VERIFIED',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "fulfillmentStatus"='PENDING'`);
    await audit(tx, actor, h, id, 'PRESCRIPTION_VERIFIED', context);
    return { id, dispenseId, fulfillmentStatus: 'VERIFIED' as const };
  }
  if (records.length !== 1 || !records[0].verifiedAt || records[0].fulfilledAt || records[0].hasItems) conflict('Invalid dispensing record.');
  const dispenseId = records[0].id;
  const plan: (Allocation & { prescriptionItemId: string; medicineId: string })[] = [];
  let amount = 0n;
  for (const item of items) {
    // Oldest received eligible batch first; id gives deterministic tie-breaking.
    const batches = await tx.$queryRaw<EligibleBatch[]>`SELECT b."id",b."quantity",b."mrp"::text AS mrp FROM "MedicineBatch" b JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" JOIN "Hospital" h ON h."id"=b."hospitalId" WHERE b."hospitalId"=${h}::uuid AND b."medicineId"=${item.medicineId}::uuid AND m."form"=${item.form}::"MedicineForm" AND m."active" AND NOT b."quarantined" AND b."quantity">0 AND b."manufacturedOn"<=(clock_timestamp() AT TIME ZONE h."timeZone")::date AND b."expiresOn">=(clock_timestamp() AT TIME ZONE h."timeZone")::date ORDER BY b."receivedAt",b."id" FOR UPDATE OF b`;
    const allocations = allocateFifo(item.quantity, batches);
    if (!allocations) conflict('Insufficient eligible stock for the full signed prescription.');
    for (const a of allocations) {
      amount += paise(a.unitPrice) * BigInt(a.quantity);
      if (amount > MAX_INVOICE_PAISE) conflict('Prescription charges exceed supported billing limits.');
      plan.push({ ...a, prescriptionItemId: item.id, medicineId: item.medicineId });
    }
  }
  for (const a of plan) {
    // Recheck expiry at write time in case the hospital-local date has changed.
    checkedWrite(await tx.$executeRaw`UPDATE "MedicineBatch" b SET "quantity"=b."quantity"-${a.quantity},"updatedAt"=clock_timestamp() FROM "Hospital" h,"Medicine" m WHERE b."hospitalId"=${h}::uuid AND b."id"=${a.batchId}::uuid AND b."medicineId"=${a.medicineId}::uuid AND h."id"=b."hospitalId" AND m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" AND m."active" AND NOT b."quarantined" AND b."quantity">=${a.quantity} AND b."manufacturedOn"<=(clock_timestamp() AT TIME ZONE h."timeZone")::date AND b."expiresOn">=(clock_timestamp() AT TIME ZONE h."timeZone")::date`);
    const itemId = randomUUID();
    checkedWrite(await tx.$executeRaw`INSERT INTO "DispenseItem" ("id","hospitalId","dispenseId","prescriptionItemId","batchId","quantity","unitPrice") VALUES (${itemId}::uuid,${h}::uuid,${dispenseId}::uuid,${a.prescriptionItemId}::uuid,${a.batchId}::uuid,${a.quantity},${a.unitPrice}::numeric(14,2))`);
    checkedWrite(await tx.$executeRaw`INSERT INTO "StockMovement" ("id","hospitalId","batchId","dispenseItemId","actorId","quantityDelta","reason","reference") VALUES (${randomUUID()}::uuid,${h}::uuid,${a.batchId}::uuid,${itemId}::uuid,${actor.id}::uuid,${-a.quantity},'DISPENSE',${dispenseId})`);
  }
  // pharmacistId retains the verifier; actual fulfiller is recorded on each movement and in audit.
  checkedWrite(await tx.$executeRaw`UPDATE "Dispense" SET "fulfilledAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${dispenseId}::uuid AND "verifiedAt" IS NOT NULL AND "fulfilledAt" IS NULL`);
  checkedWrite(await tx.$executeRaw`UPDATE "Prescription" SET "fulfillmentStatus"='FULFILLED',"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "fulfillmentStatus"='VERIFIED'`);
  const invoiceId = await recordDepartmentCharges(tx, actor, 'PHARMACY', dispenseId, context);
  await audit(tx, actor, h, id, 'PRESCRIPTION_FULFILLED', context);
  await publishNotification(tx, 'PRESCRIPTION_READY', h, id);
  for (const medicineId of new Set(items.map(item => item.medicineId))) await publishLowStock(tx, h, medicineId);
  return { id, dispenseId, fulfillmentStatus: 'FULFILLED' as const, invoiceId };
}
