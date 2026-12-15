import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type { BillingInvoice, CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { conflict, missing, rooms, type Line } from './invoice-draft';
import { decimal, invoiceFinalizeInput, invoiceScope, MAX_INVOICE_PAISE, paise } from './invoice-policy';
import { invoiceDetail } from './invoice-service';

type Locked = {
  appointmentId: string;
  patientId: string;
  recordId: string;
  status: string;
  visitStatus: string;
  issuedAt: Date | null;
  currency: string;
  total: string;
};
type Source = Pick<Line, 'source' | 'sourceId' | 'quantity' | 'unitPrice'>;
function money(value: string): bigint {
  try { return paise(value); } catch { return conflict(); }
}
function blocked(message: string): never {
  throw new AuthHttpError(409, 'INVOICE_STATE', message);
}
function sourceKey(line: Source): string {
  return `${line.source}:${line.sourceId}`;
}

/** Verify persisted charges exactly. The consultation fee is the original draft
 * snapshot, not today's doctor tariff. Other sources have frozen source prices. */
export function verifiedTotal(appointmentId: string, lines: readonly Line[], expected: readonly Source[]): string {
  const sources = new Map(expected.map(s => [sourceKey(s), s]));
  if (sources.size !== expected.length) conflict();
  let consultation = false;
  let total = 0n;
  for (const line of lines) {
    if (!isAuthId(line.sourceId) || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) conflict();
    const amount = money(line.unitPrice) * BigInt(line.quantity);
    if (amount > MAX_INVOICE_PAISE || amount !== money(line.amount)) conflict();
    if (line.source === 'CONSULTATION') {
      if (consultation || line.sourceId !== appointmentId || line.quantity !== 1) conflict();
      consultation = true;
    } else {
      const key = sourceKey(line), source = sources.get(key);
      if (!source || source.quantity !== line.quantity || money(source.unitPrice) !== money(line.unitPrice)) conflict();
      sources.delete(key);
    }
    total += amount;
    if (total > MAX_INVOICE_PAISE) conflict();
  }
  if (!consultation || sources.size !== 0) blocked('All completed visit charges must be included before finalizing.');
  return decimal(total);
}

/** Finalize exactly once, under the same hospital patient-identity lock used
 * by clinical writes and department charge hooks. No payment or delivery is
 * simulated. The surrounding authorized transaction owns every write. */
export async function finalizeInvoice(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext): Promise<BillingInvoice> {
  if (!invoiceScope(actor, 'POST /invoices/:id/finalize') || !invoiceScope(actor, 'GET /invoices/:id') || !actor.hospitalId)
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const h = actor.hospitalId, input = invoiceFinalizeInput(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  await lockPatientIdentity(tx, h);
  const [current] = await tx.$queryRaw<Locked[]>`
    SELECT i."appointmentId",i."patientId",r."id" AS "recordId",i."status"::text AS status,a."status"::text AS "visitStatus",i."issuedAt",i."currency"::text AS currency,i."total"::text AS total
    FROM "Invoice" i JOIN "Appointment" a ON a."hospitalId"=i."hospitalId" AND a."id"=i."appointmentId" AND a."patientId"=i."patientId"
    JOIN "MedicalRecord" r ON r."hospitalId"=a."hospitalId" AND r."appointmentId"=a."id" AND r."patientId"=a."patientId" AND r."doctorId"=a."doctorId"
    JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId"
    WHERE i."hospitalId"=${h}::uuid AND i."id"=${id}::uuid AND a."deletedAt" IS NULL AND p."deletedAt" IS NULL FOR UPDATE OF i,a`;
  if (!current) missing();
  if (current.status !== 'DRAFT' || current.issuedAt !== null || current.currency !== 'INR') conflict();
  if (current.visitStatus !== 'COMPLETED') blocked('Complete the encounter before finalizing its invoice.');
  if (current.total !== input.expectedTotal) blocked('The invoice total has changed. Refresh before finalizing.');
  const [state] = await tx.$queryRaw<{ roomPending: boolean; labPending: boolean; pharmacyPending: boolean; hasPayment: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM "BedAllocation" b WHERE b."hospitalId"=${h}::uuid AND b."appointmentId"=${current.appointmentId}::uuid AND b."patientId"=${current.patientId}::uuid AND (b."dischargedAt" IS NULL OR b."dischargedAt">clock_timestamp())) AS "roomPending",
      EXISTS(SELECT 1 FROM "LabOrder" o WHERE o."hospitalId"=${h}::uuid AND o."medicalRecordId"=${current.recordId}::uuid AND (o."status"<>'APPROVED' OR o."approvedAt" IS NULL OR NOT EXISTS(SELECT 1 FROM "LabOrderTest" t WHERE t."hospitalId"=o."hospitalId" AND t."orderId"=o."id"))) AS "labPending",
      EXISTS(SELECT 1 FROM "Prescription" p WHERE p."hospitalId"=${h}::uuid AND p."medicalRecordId"=${current.recordId}::uuid AND (p."fulfillmentStatus"<>'FULFILLED' OR p."signedAt" IS NULL OR NOT EXISTS(SELECT 1 FROM "Dispense" d JOIN "DispenseItem" di ON di."hospitalId"=d."hospitalId" AND di."dispenseId"=d."id" WHERE d."hospitalId"=p."hospitalId" AND d."prescriptionId"=p."id" AND d."fulfilledAt" IS NOT NULL AND d."verifiedAt" IS NOT NULL))) AS "pharmacyPending",
      EXISTS(SELECT 1 FROM "Payment" pay WHERE pay."hospitalId"=${h}::uuid AND pay."invoiceId"=${id}::uuid) AS "hasPayment"`;
  if (!state || state.hasPayment) conflict();
  if (state.roomPending) blocked('Discharge the patient and include all room charges before finalizing.');
  if (state.labPending || state.pharmacyPending) blocked('Complete outstanding laboratory and pharmacy work before finalizing.');
  const roomLines = await rooms(tx, h, current.appointmentId, current.patientId, null);
  const departmentLines = await tx.$queryRaw<Source[]>`
    SELECT 'LAB' AS source,t."id" AS "sourceId",1::int AS quantity,t."charge"::text AS "unitPrice"
    FROM "LabOrder" o JOIN "LabOrderTest" t ON t."hospitalId"=o."hospitalId" AND t."orderId"=o."id"
    WHERE o."hospitalId"=${h}::uuid AND o."medicalRecordId"=${current.recordId}::uuid AND o."status"='APPROVED' AND o."approvedAt" IS NOT NULL
    UNION ALL
    SELECT 'PHARMACY' AS source,di."id" AS "sourceId",di."quantity",di."unitPrice"::text AS "unitPrice"
    FROM "Prescription" p JOIN "Dispense" d ON d."hospitalId"=p."hospitalId" AND d."prescriptionId"=p."id"
    JOIN "DispenseItem" di ON di."hospitalId"=d."hospitalId" AND di."dispenseId"=d."id"
    JOIN "PrescriptionItem" pi ON pi."hospitalId"=di."hospitalId" AND pi."id"=di."prescriptionItemId" AND pi."prescriptionId"=p."id"
    JOIN "MedicineBatch" b ON b."hospitalId"=di."hospitalId" AND b."id"=di."batchId" AND b."medicineId"=pi."medicineId"
    WHERE p."hospitalId"=${h}::uuid AND p."medicalRecordId"=${current.recordId}::uuid AND p."signedAt" IS NOT NULL AND p."fulfillmentStatus"='FULFILLED' AND d."verifiedAt" IS NOT NULL AND d."fulfilledAt" IS NOT NULL`;
  const lines = await tx.$queryRaw<Line[]>`SELECT "source"::text AS source,"sourceId","description","quantity","unitPrice"::text AS "unitPrice","amount"::text AS amount FROM "InvoiceItem" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid ORDER BY "createdAt","id"`;
  const total = verifiedTotal(current.appointmentId, lines, [...roomLines, ...departmentLines]);
  if (total !== current.total || total !== input.expectedTotal) conflict();
  const changed = await tx.$executeRaw`UPDATE "Invoice" SET "status"='ISSUED',"issuedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"='DRAFT' AND "issuedAt" IS NULL AND "total"=${total}::numeric(14,2)`;
  if (changed !== 1) conflict();
  const audited = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${'INVOICE_FINALIZED'},'Invoice',${id},${context.ip},${context.requestId})`;
  if (audited !== 1) throw new Error('Invoice audit was not recorded');
  const result = await invoiceDetail(tx, actor, id);
  if (!('items' in result) || result.status !== 'ISSUED' || result.total !== total || result.outstanding !== total) throw new Error('Issued invoice projection unavailable');
  await publishNotification(tx, 'INVOICE_GENERATED', h, id);
  return result;
}
