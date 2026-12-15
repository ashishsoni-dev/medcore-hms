import { createHash, randomUUID } from 'node:crypto';
import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { notificationEvent, type NotificationEventType, type NotificationEvent } from './notification-events';

// Each wired event defines its committed-state source and recipient scope.
const messages = {
  APPOINTMENT_CONFIRMED: { title: 'Appointment confirmed', message: 'Your appointment has been confirmed. Sign in to view the current booking.' },
  EMERGENCY_APPOINTMENT: { title: 'Emergency appointment', message: 'An emergency appointment has been assigned to you. Sign in to view your schedule.' },
  PRESCRIPTION_READY: { title: 'Prescription ready', message: 'Your prescription has been prepared by the pharmacy. Sign in to view it.' },
  INVOICE_GENERATED: { title: 'Invoice available', message: 'An issued invoice is available in your MedCore HMS account. Sign in to view it.' },
  PAYMENT_RECEIVED: { title: 'Payment recorded', message: 'A confirmed payment has been recorded. Sign in to view your receipt.' },
  LAB_REPORT_APPROVED: { title: 'Laboratory report approved', message: 'A laboratory report has been approved. Sign in to view the authorized report.' },
} as const satisfies Partial<Record<NotificationEventType, { title: string; message: string }>>;
export type PublishedEvent = keyof typeof messages;
type Source = { id: string; hospitalId: string; patientId: string; doctorId: string | null; readyForPatient?: boolean; simulated?: boolean };
type Recipient = { id: string; hospitalId: string; role: 'PATIENT' | 'DOCTOR' };

function unavailable(): never { throw new Error('Notification publication unavailable'); }

/** Deterministic UUIDv8 in a dedicated namespace. Existing primary-key and
 * notification/channel unique constraints provide durable deduplication without
 * a schema change. This is an identifier, never an authorization credential. */
export function eventId(type: NotificationEventType, hospitalId: string, entityId: string, recipientId: string, occurrence?: string): string {
  const parts = ['medcore-notification-v1', type, hospitalId, entityId, recipientId];
  if (occurrence !== undefined) parts.push(occurrence);
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function source(tx: AuthTransaction, type: PublishedEvent, h: string, id: string): Promise<Source | null> {
  let rows: Source[];
  if (type === 'INVOICE_GENERATED') {
    rows = await tx.$queryRaw<Source[]>`
      SELECT i."id",i."hospitalId",i."patientId",NULL::uuid AS "doctorId" FROM "Invoice" i
      WHERE i."hospitalId"=${h}::uuid AND i."id"=${id}::uuid
        AND i."issuedAt" IS NOT NULL AND i."status" IN ('ISSUED','PARTIALLY_PAID','PAID')`;
  } else if (type === 'PAYMENT_RECEIVED') {
    rows = await tx.$queryRaw<Source[]>`
      SELECT p."id",p."hospitalId",i."patientId",NULL::uuid AS "doctorId",(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated FROM "Payment" p
      JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i."id"=p."invoiceId"
      WHERE p."hospitalId"=${h}::uuid AND p."id"=${id}::uuid AND p."status"='SUCCEEDED'
        AND p."confirmedAt" IS NOT NULL AND p."amount">0 AND i."issuedAt" IS NOT NULL
        AND i."status" IN ('PARTIALLY_PAID','PAID')`;
  } else if (type === 'APPOINTMENT_CONFIRMED') {
    rows = await tx.$queryRaw<Source[]>`
      SELECT a."id",a."hospitalId",a."patientId",NULL::uuid AS "doctorId" FROM "Appointment" a
      WHERE a."hospitalId"=${h}::uuid AND a."id"=${id}::uuid AND a."deletedAt" IS NULL AND a."status"='CONFIRMED'`;
  } else if (type === 'EMERGENCY_APPOINTMENT') {
    rows = await tx.$queryRaw<Source[]>`
      SELECT a."id",a."hospitalId",a."patientId",a."doctorId" FROM "Appointment" a
      WHERE a."hospitalId"=${h}::uuid AND a."id"=${id}::uuid AND a."deletedAt" IS NULL AND a."emergency" AND a."status"='PENDING'`;
  } else if (type === 'PRESCRIPTION_READY') {
    rows = await tx.$queryRaw<Source[]>`
      SELECT p."id",p."hospitalId",r."patientId",NULL::uuid AS "doctorId",
        (a."status"='COMPLETED' AND r."releasedAt" IS NOT NULL AND p."signedAt"<=r."releasedAt") AS "readyForPatient"
      FROM "Prescription" p JOIN "MedicalRecord" r ON r."hospitalId"=p."hospitalId" AND r."id"=p."medicalRecordId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      WHERE p."hospitalId"=${h}::uuid AND p."id"=${id}::uuid AND p."fulfillmentStatus"='FULFILLED'
        AND p."signedAt" IS NOT NULL AND p."signatureAttachmentId" IS NOT NULL AND p."snapshotCiphertext" IS NOT NULL
        AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
        AND EXISTS(SELECT 1 FROM "Dispense" d WHERE d."hospitalId"=p."hospitalId" AND d."prescriptionId"=p."id" AND d."verifiedAt" IS NOT NULL AND d."fulfilledAt">=p."signedAt")`;
  } else {
    rows = await tx.$queryRaw<Source[]>`
      SELECT o."id",o."hospitalId",r."patientId",r."doctorId" FROM "LabOrder" o
      JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId"
        AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      WHERE o."hospitalId"=${h}::uuid AND o."id"=${id}::uuid AND o."status"='APPROVED'
        AND o."approvedAt" IS NOT NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')`;
  }
  if (!rows.length) return null;
  const row = rows[0];
  if (rows.length !== 1 || row.hospitalId !== h || row.id !== id || !isAuthId(row.patientId)
    || ((type === 'LAB_REPORT_APPROVED' || type === 'EMERGENCY_APPOINTMENT') ? !isAuthId(row.doctorId) : row.doctorId !== null)
    || (type === 'PRESCRIPTION_READY' && typeof row.readyForPatient !== 'boolean')) return unavailable();
  return row;
}

async function currentRecipients(tx: AuthTransaction, type: PublishedEvent, h: string, row: Source): Promise<Recipient[]> {
  const patientAllowed = type !== 'EMERGENCY_APPOINTMENT';
  const recipients = await tx.$queryRaw<Recipient[]>`
    WITH patient AS (
      SELECT p."hospitalId",p."id" FROM "Patient" p
      WHERE p."hospitalId"=${h}::uuid AND p."id"=${row.patientId}::uuid AND p."deletedAt" IS NULL
    ), candidates AS (
      SELECT pa."hospitalId",pa."userId" AS id,'PATIENT'::text AS role FROM patient p
      JOIN "PatientAccount" pa ON pa."hospitalId"=p."hospitalId" AND pa."patientId"=p."id"
      WHERE ${patientAllowed}::boolean
      UNION ALL
      SELECT d."hospitalId",d."userId" AS id,'DOCTOR'::text AS role FROM patient p
      JOIN "Doctor" d ON d."hospitalId"=p."hospitalId" AND d."id"=${row.doctorId}::uuid
        AND d."active" AND d."deletedAt" IS NULL
    )
    SELECT c.id,c."hospitalId",c.role FROM candidates c
    JOIN "HospitalMembership" m ON m."hospitalId"=c."hospitalId" AND m."userId"=c.id
    JOIN "User" u ON u."id"=m."userId" AND u."roleCode"::text=c.role
    JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
    WHERE u."active" AND u."emailVerifiedAt" IS NOT NULL ORDER BY c.id`;
  if (recipients.length > (row.doctorId && patientAllowed ? 2 : 1) || new Set(recipients.map(r => r.id)).size !== recipients.length
    || new Set(recipients.map(r => r.role)).size !== recipients.length
    || recipients.some(r => r.hospitalId !== h || !isAuthId(r.id) || (!((patientAllowed && r.role === 'PATIENT') || (row.doctorId && r.role === 'DOCTOR'))))) return unavailable();
  return recipients;
}

/** External dispatch must check the committed source and recipient again. A
 * legitimately cancelled, missing, or no longer released source is a no-op. */
export async function currentPublishedRecipient(tx: AuthTransaction, type: string, h: string, id: string, userId: string): Promise<boolean> {
  if (!Object.hasOwn(messages, type) || !isAuthId(h) || !isAuthId(id) || !isAuthId(userId)) return false;
  const known = type as PublishedEvent;
  const row = await source(tx, known, h, id);
  if (!row || (known === 'PRESCRIPTION_READY' && !row.readyForPatient)) return false;
  return (await currentRecipients(tx, known, h, row)).some(recipient => recipient.id === userId);
}

/** Publish inside the same authorized domain transaction, after the successful
 * state transition and audit. No network, queue RPC, email or SMS here. The
 * persistent delivery rows are the outbox; workers may process only committed
 * PENDING external deliveries. In-app is delivered by committing its row.
 * A valid event without an active linked account has no inbox recipient. */
export async function publishNotification(tx: AuthTransaction, type: PublishedEvent, h: string, id: string): Promise<void> {
  if (!Object.prototype.hasOwnProperty.call(messages, type)) return unavailable();
  const event = notificationEvent(type, h, id);
  const row = await source(tx, type, h, id);
  if (!row) return unavailable();
  if (type === 'PRESCRIPTION_READY' && !row.readyForPatient) return;
  for (const recipient of await currentRecipients(tx, type, h, row)) await persistNotification(tx, event, recipient.id, type === 'PAYMENT_RECEIVED' && row.simulated === true ? { title:'Simulated payment recorded', message:'A simulated demo payment was confirmed. No real funds were transferred. Sign in to view the receipt.' } : messages[type]);
}

/** Internal persistence only. Callers resolve the event source and authorized
 * recipients in the same transaction before calling this function. Occurrence
 * distinguishes repeatable alerts without changing existing clinical event IDs. */
export async function persistNotification(tx: AuthTransaction, event: NotificationEvent, recipientId: string, text: { title: string; message: string }, occurrence?: string): Promise<void> {
  const h = event.hospitalId, id = event.entityId;
  if (!isAuthId(h) || !isAuthId(id) || !isAuthId(recipientId)) return unavailable();
  const notificationId = eventId(event.type, h, id, recipientId, occurrence);
  const inserted = await tx.$executeRaw`
    INSERT INTO "Notification" ("id","hospitalId","userId","type","title","message","linkedEntityType","linkedEntityId","createdAt")
    VALUES (${notificationId}::uuid,${h}::uuid,${recipientId}::uuid,${event.type},${text.title},${text.message},${event.entityType},${id}::uuid,clock_timestamp())
    ON CONFLICT ("id") DO NOTHING`;
  if (inserted === 0) {
    // Do not reset read state or requeue already recorded deliveries. Verify
    // the existing row really represents this exact event and recipient.
    const [existing] = await tx.$queryRaw<{ matches: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM "Notification" n WHERE n."id"=${notificationId}::uuid
        AND n."hospitalId"=${h}::uuid AND n."userId"=${recipientId}::uuid
        AND n."type"=${event.type} AND n."linkedEntityType"=${event.entityType} AND n."linkedEntityId"=${id}::uuid) AS matches`;
    if (!existing?.matches) return unavailable();
    return;
  }
  if (inserted !== 1) return unavailable();
  for (const channel of event.channels) {
    const inApp = channel === 'IN_APP';
    const delivered = await tx.$executeRaw`
      INSERT INTO "NotificationDelivery" ("id","hospitalId","notificationId","channel","status","attempts","sentAt","createdAt","updatedAt")
      VALUES (${randomUUID()}::uuid,${h}::uuid,${notificationId}::uuid,${channel}::"DeliveryChannel",${inApp ? 'SENT' : 'PENDING'}::"DeliveryStatus",${inApp ? 1 : 0},CASE WHEN ${inApp}::boolean THEN clock_timestamp() ELSE NULL END,clock_timestamp(),clock_timestamp())`;
    if (delivered !== 1) return unavailable();
  }
}

/** A completed record can be released after pharmacy fulfillment. The shared
 * patient namespace lock serializes release and fulfillment; either ordering
 * publishes once when both prerequisites hold. */
export async function publishReleasedPrescriptions(tx: AuthTransaction, hospitalId: string, recordId: string): Promise<void> {
  if (!isAuthId(hospitalId) || !isAuthId(recordId)) return unavailable();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT p."id" FROM "Prescription" p JOIN "MedicalRecord" r ON r."hospitalId"=p."hospitalId" AND r."id"=p."medicalRecordId"
    WHERE p."hospitalId"=${hospitalId}::uuid AND p."medicalRecordId"=${recordId}::uuid
      AND p."fulfillmentStatus"='FULFILLED' AND p."signedAt" IS NOT NULL AND p."signedAt"<=r."releasedAt"
      AND p."signatureAttachmentId" IS NOT NULL AND p."snapshotCiphertext" IS NOT NULL ORDER BY p."id"`;
  if (rows.some(r => !isAuthId(r.id)) || new Set(rows.map(r => r.id)).size !== rows.length) return unavailable();
  for (const row of rows) await publishNotification(tx, 'PRESCRIPTION_READY', hospitalId, row.id);
}
