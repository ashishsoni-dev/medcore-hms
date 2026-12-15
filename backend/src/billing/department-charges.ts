import type { CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import {
  appendDraftLines,
  charge,
  conflict,
  createDraft,
  missing,
  rooms,
  visit,
} from './invoice-draft';

type DepartmentSource = 'LAB' | 'PHARMACY';
type ChargeRow = {
  appointmentId: string;
  patientId: string;
  sourceId: string;
  quantity: number;
  unitPrice: string;
};

/** Internal hook, not an HTTP action. Call only after authorizing the resource
 * and completing its state transition inside the SAME transaction. Acquire
 * the patient-identity lock before any departmental row locks/writes.
 * No prices, patient IDs, or invoice IDs can be supplied by a client. */
export async function recordDepartmentCharges(
  tx: AuthTransaction,
  actor: CurrentUser,
  source: DepartmentSource,
  sourceId: string,
  context: AuditContext,
): Promise<string> {
  const permission =
    source === 'LAB'
      ? 'POST /lab-orders/:id/review'
      : source === 'PHARMACY'
        ? 'POST /prescriptions/:id/dispense'
        : null;
  const h = actor.hospitalId;
  if (!permission || !isAuthId(h) || !permits(actor, permission))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(sourceId)) missing();
  await lockPatientIdentity(tx, h);
  // Charge source identity is a persisted order-test or dispense-item ID,
  // not a catalogue ID. Preserve the server-snapshotted price per item.
  const rows =
    source === 'LAB'
      ? await tx.$queryRaw<ChargeRow[]>`
        SELECT m."appointmentId",m."patientId",t."id" AS "sourceId",1::int AS quantity,t."charge"::text AS "unitPrice"
        FROM "LabOrder" o JOIN "MedicalRecord" m ON m."hospitalId"=o."hospitalId" AND m."id"=o."medicalRecordId"
        JOIN "LabOrderTest" t ON t."hospitalId"=o."hospitalId" AND t."orderId"=o."id"
        WHERE o."hospitalId"=${h}::uuid AND o."id"=${sourceId}::uuid AND o."status"='APPROVED' AND o."approvedAt" IS NOT NULL
        ORDER BY t."id" FOR UPDATE OF o,t`
      : await tx.$queryRaw<ChargeRow[]>`
        SELECT m."appointmentId",m."patientId",di."id" AS "sourceId",di."quantity",di."unitPrice"::text AS "unitPrice"
        FROM "Dispense" d JOIN "Prescription" p ON p."hospitalId"=d."hospitalId" AND p."id"=d."prescriptionId"
        JOIN "MedicalRecord" m ON m."hospitalId"=p."hospitalId" AND m."id"=p."medicalRecordId"
        JOIN "DispenseItem" di ON di."hospitalId"=d."hospitalId" AND di."dispenseId"=d."id"
        JOIN "PrescriptionItem" pi ON pi."hospitalId"=di."hospitalId" AND pi."id"=di."prescriptionItemId" AND pi."prescriptionId"=p."id"
        JOIN "MedicineBatch" b ON b."hospitalId"=di."hospitalId" AND b."id"=di."batchId" AND b."medicineId"=pi."medicineId"
        WHERE d."hospitalId"=${h}::uuid AND d."id"=${sourceId}::uuid AND d."fulfilledAt" IS NOT NULL AND d."verifiedAt" IS NOT NULL AND p."signedAt" IS NOT NULL AND p."fulfillmentStatus"='FULFILLED'
        ORDER BY di."id" FOR UPDATE OF d,di`;
  const first = rows[0];
  if (!first) missing();
  if (
    rows.some(
      (r) =>
        r.appointmentId !== first.appointmentId ||
        r.patientId !== first.patientId ||
        !isAuthId(r.sourceId),
    )
  )
    conflict();
  const lines = rows.map((r) =>
    charge(
      source,
      r.sourceId,
      source === 'LAB' ? 'Laboratory test' : 'Medicine dispensing',
      r.quantity,
      r.unitPrice,
    ),
  );
  const v = await visit(tx, h, first.appointmentId);
  if (v.patientId !== first.patientId) conflict();
  const [draft] = await tx.$queryRaw<
    { id: string; patientId: string; status: string }[]
  >`SELECT "id","patientId","status"::text AS status FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND "appointmentId"=${first.appointmentId}::uuid FOR UPDATE`;
  if (draft) {
    if (draft.status !== 'DRAFT' || draft.patientId !== v.patientId) conflict();
    await appendDraftLines(
      tx,
      actor,
      h,
      draft.id,
      lines,
      'INVOICE_DEPARTMENT_ITEMS_ADDED',
      context,
    );
    return draft.id;
  }
  return createDraft(
    tx,
    actor,
    h,
    first.appointmentId,
    v.patientId,
    [
      charge('CONSULTATION', first.appointmentId, 'Consultation fee', 1, v.fee),
      ...(await rooms(tx, h, first.appointmentId, v.patientId, null)),
      ...lines,
    ],
    context,
  );
}
