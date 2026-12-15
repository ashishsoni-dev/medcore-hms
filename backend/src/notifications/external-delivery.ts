import type { AccountDatabase, AuthTransaction } from '../auth/account-challenges';
import { normalizeEmail, normalizePhone } from '../auth/account-input';
import { isAuthId } from '../auth/auth-secrets';
import { notificationEvent, type NotificationEventType } from './notification-events';
import { currentPublishedRecipient, eventId } from './notification-publisher';
import { reminderNotificationId } from './scheduled-alerts';
import { demoDeliveryPrefix } from './demo-delivery';
import { notificationSubject, notificationText, reminderText, receiptSubject, receiptSms, receiptText } from './delivery-templates';

export type ExternalChannel = 'EMAIL' | 'SMS';
export type DeliveryEnvelope = Readonly<{ id: string; channel: ExternalChannel; to: string; subject: string; text: string }>;
/** Only a provider-confirmed rejection before acceptance permits a retry.
 * A timeout, malformed receipt or uncertain response is never replayed. */
export type DeliveryOutcome = { status: 'accepted'; reference: string } | { status: 'retryable' | 'rejected' };
export type DeliveryTransport = (envelope: DeliveryEnvelope) => Promise<DeliveryOutcome>;
export type DeliveryTransports = Readonly<Partial<Record<ExternalChannel, DeliveryTransport>>>;
type DeliveryStatus = 'PENDING' | 'UNAVAILABLE' | 'FAILED' | 'SENT';
type Row = {
  id: string; hospitalId: string | null; notificationId: string; userId: string; channel: ExternalChannel;
  type: string; entityType: string | null; entityId: string | null; status: DeliveryStatus; attempts: number;
  createdAt: Date; updatedAt: Date; now: Date; providerReference: string | null; sentAt: Date | null;
};
type Claim = { row: Row; envelope: DeliveryEnvelope };
const pageSize = 100;
const maxAttempts = 3;
const abandonedMs = 300000;
const maxAgeMs = 86400000;
function unavailable(): never { throw new Error('External notification processing unavailable'); }
export function externalChannel(value: unknown): value is ExternalChannel { return value === 'EMAIL' || value === 'SMS'; }
function validDate(value: unknown): value is Date { return value instanceof Date && Number.isFinite(value.getTime()); }
function validRow(row: Row, id: string, channel: ExternalChannel): boolean {
  return !!row && row.id === id && row.channel === channel && isAuthId(row.notificationId) && isAuthId(row.userId)
    && (row.hospitalId === null || isAuthId(row.hospitalId)) && ['PENDING','UNAVAILABLE','FAILED','SENT'].includes(row.status)
    && Number.isInteger(row.attempts) && row.attempts >= 0 && row.attempts <= maxAttempts
    && validDate(row.createdAt) && validDate(row.updatedAt) && validDate(row.now)
    && row.createdAt <= row.updatedAt && row.updatedAt <= row.now;
}

/** Bounded discovery. The queue carries no identifiers or contact data; all
 * candidates and authorization are obtained from committed database rows. */
export async function deliveryPage(tx: AuthTransaction, channel: ExternalChannel, enabled: boolean, cursor: string | null = null): Promise<string[]> {
  if (!externalChannel(channel) || typeof enabled !== 'boolean' || (cursor !== null && !isAuthId(cursor))) return unavailable();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT d."id" FROM "NotificationDelivery" d JOIN "Notification" n ON n."id"=d."notificationId"
      AND n."hospitalId" IS NOT DISTINCT FROM d."hospitalId"
    WHERE d."channel"=${channel}::"DeliveryChannel" AND d."sentAt" IS NULL AND d."providerReference" IS NULL
      AND ((d."status"='PENDING' AND (d."attempts"=0 OR d."updatedAt"<=statement_timestamp()-interval '5 minutes'))
        OR (${enabled}::boolean AND d."status"='UNAVAILABLE' AND d."attempts" BETWEEN 1 AND 2
          AND d."updatedAt"<=statement_timestamp()-d."attempts"*interval '1 minute'))
      AND (${cursor}::uuid IS NULL OR d."id">${cursor}::uuid) ORDER BY d."id" LIMIT ${pageSize}`;
  if (rows.length > pageSize) return unavailable();
  let previous = cursor ?? '';
  for (const row of rows) {
    if (!isAuthId(row.id) || row.id <= previous) return unavailable();
    previous = row.id;
  }
  return rows.map(row => row.id);
}

/** Use the exact locked row, channel and attempt number for every transition.
 * A PENDING row with attempts>0 is a reserved attempt, not a replayable job. */
async function transition(tx: AuthTransaction, row: Row, status: DeliveryStatus, attempts: number, reference: string | null = null): Promise<void> {
  const changed = await tx.$executeRaw`
    UPDATE "NotificationDelivery" SET "status"=${status}::"DeliveryStatus","attempts"=${attempts},
      "providerReference"=${reference},"sentAt"=CASE WHEN ${status}::"DeliveryStatus"='SENT' THEN clock_timestamp() ELSE NULL END,
      "updatedAt"=clock_timestamp()
    WHERE "id"=${row.id}::uuid AND "hospitalId" IS NOT DISTINCT FROM ${row.hospitalId}::uuid
      AND "notificationId"=${row.notificationId}::uuid AND "channel"=${row.channel}::"DeliveryChannel"
      AND "status"=${row.status}::"DeliveryStatus" AND "attempts"=${row.attempts}
      AND "sentAt" IS NULL AND "providerReference" IS NULL`;
  if (changed !== 1) return unavailable();
}

async function currentReminder(tx: AuthTransaction, row: Row, lead: 60 | 1440): Promise<boolean> {
  const rows = await tx.$queryRaw<{ scheduleVersion: number; dueAt: Date }[]>`
    SELECT r."scheduleVersion",r."dueAt" FROM "AppointmentReminder" r
    JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId"
    JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId" AND p."deletedAt" IS NULL
    JOIN "PatientAccount" pa ON pa."hospitalId"=p."hospitalId" AND pa."patientId"=p."id" AND pa."userId"=${row.userId}::uuid
    JOIN "HospitalMembership" m ON m."hospitalId"=pa."hospitalId" AND m."userId"=pa."userId"
    JOIN "User" u ON u."id"=m."userId" AND u."roleCode"='PATIENT' AND u."active" AND u."emailVerifiedAt" IS NOT NULL
    JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
    WHERE r."hospitalId"=${row.hospitalId}::uuid AND r."appointmentId"=${row.entityId}::uuid AND r."leadMinutes"=${lead}
      AND r."dueAt"<=statement_timestamp() AND a."deletedAt" IS NULL AND NOT a."emergency"
      AND a."status" IN ('PENDING','CONFIRMED') AND a."version">=r."scheduleVersion"
      AND r."dueAt"=a."startsAt"-r."leadMinutes"*interval '1 minute'
      AND a."startsAt">statement_timestamp()+CASE WHEN r."leadMinutes"=1440 THEN interval '1 hour' ELSE interval '0' END`;
  if (!rows.length) return false;
  const intent = rows[0];
  if (rows.length !== 1 || !validDate(intent.dueAt) || !isAuthId(row.hospitalId) || !isAuthId(row.entityId)) return unavailable();
  return reminderNotificationId({ hospitalId: row.hospitalId, appointmentId: row.entityId, leadMinutes: lead,
    scheduleVersion: intent.scheduleVersion, dueAt: intent.dueAt.toISOString() }, row.userId) === row.notificationId;
}

async function currentStock(tx: AuthTransaction, row: Row, type: 'LOW_STOCK' | 'STOCK_EXPIRY_ALERT'): Promise<boolean> {
  // Recheck current inventory and the exact alert occurrence; do not deliver
  // yesterday's low-stock alert or a warning superseded by actual expiry.
  const rows = type === 'LOW_STOCK'
    ? await tx.$queryRaw<{ occurrence: string }[]>`
      SELECT 'day:'||to_char(d.today,'YYYY-MM-DD') AS occurrence
      FROM "Medicine" m JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
      CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
      WHERE m."hospitalId"=${row.hospitalId}::uuid AND m."id"=${row.entityId}::uuid AND m."active" AND m."reorderLevel">0
        AND coalesce((SELECT sum(b."quantity") FROM "MedicineBatch" b WHERE b."hospitalId"=m."hospitalId" AND b."medicineId"=m."id"
          AND b."quantity">0 AND NOT b."quarantined" AND b."manufacturedOn"<=d.today AND b."expiresOn">=d.today),0)<m."reorderLevel"`
    : await tx.$queryRaw<{ occurrence: string }[]>`
      SELECT CASE WHEN b."expiresOn"<d.today THEN 'expired:' ELSE 'expiring:' END||to_char(b."expiresOn",'YYYY-MM-DD') AS occurrence
      FROM "MedicineBatch" b JOIN "Hospital" h ON h."id"=b."hospitalId" AND h."status"='VERIFIED'
      CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
      WHERE b."hospitalId"=${row.hospitalId}::uuid AND b."id"=${row.entityId}::uuid AND b."quantity">0 AND NOT b."quarantined"
        AND b."expiresOn"<=d.today+30`;
  if (!rows.length) return false;
  if (rows.length !== 1 || !/^(day|expired|expiring):\d{4}-\d{2}-\d{2}$/.test(rows[0].occurrence)
    || !isAuthId(row.hospitalId) || !isAuthId(row.entityId)) return unavailable();
  return eventId(type, row.hospitalId, row.entityId, row.userId, rows[0].occurrence) === row.notificationId;
}

async function recipientAddress(tx: AuthTransaction, row: Row): Promise<string | null> {
  if (!isAuthId(row.hospitalId) || !isAuthId(row.entityId)) return null;
  let event;
  try { event = notificationEvent(row.type as NotificationEventType, row.hospitalId, row.entityId); }
  catch { return null; }
  if (event.entityType !== row.entityType || !event.channels.includes(row.channel)) return null;
  const stock = event.type === 'LOW_STOCK' || event.type === 'STOCK_EXPIRY_ALERT';
  const reminder = event.type === 'APPOINTMENT_REMINDER_24H' || event.type === 'APPOINTMENT_REMINDER_1H';
  if (event.type === 'LOW_STOCK' || event.type === 'STOCK_EXPIRY_ALERT') {
    if (!await currentStock(tx, row, event.type)) return null;
  } else if (reminder) {
    if (!await currentReminder(tx, row, event.type === 'APPOINTMENT_REMINDER_24H' ? 1440 : 60)) return null;
  } else if (eventId(event.type, row.hospitalId, row.entityId, row.userId) !== row.notificationId
    || !await currentPublishedRecipient(tx, event.type, row.hospitalId, row.entityId, row.userId)) return null;
  const roles = stock ? ['PHARMACIST','HOSPITAL_ADMIN'] : event.type === 'EMERGENCY_APPOINTMENT' ? ['DOCTOR'] : event.type === 'LAB_REPORT_APPROVED' ? ['DOCTOR','PATIENT'] : ['PATIENT'];
  const rows = await tx.$queryRaw<{ id: string; hospitalId: string; role: string; address: string | null }[]>`
    SELECT u."id",m."hospitalId",u."roleCode"::text AS role,
      CASE WHEN ${row.channel}::"DeliveryChannel"='EMAIL' THEN u."email"
        WHEN u."phoneVerifiedAt" IS NOT NULL THEN u."phone" ELSE NULL END AS address
    FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" AND m."hospitalId"=${row.hospitalId}::uuid
    JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
    WHERE u."id"=${row.userId}::uuid AND u."active" AND u."emailVerifiedAt" IS NOT NULL`;
  if (!rows.length) return null;
  const contact = rows[0];
  if (rows.length !== 1 || contact.id !== row.userId || contact.hospitalId !== row.hospitalId) return unavailable();
  if (!roles.includes(contact.role) || contact.address === null) return null;
  const normalized = row.channel === 'EMAIL' ? normalizeEmail(contact.address) : normalizePhone(contact.address);
  return normalized === contact.address ? normalized : null;
}

/** Recheck the exact confirmed payment, current patient account and email
 * again while constructing the receipt. No payment amount is sent by SMS. */
async function paymentReceiptEmail(tx: AuthTransaction, row: Row, to: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string; hospitalId: string; invoiceNumber: string; currency: string; amount: string;
    method: string; confirmedAt: Date; createdAt: Date; issuedAt: Date }[]>`
    SELECT pay."id",pay."hospitalId",i."invoiceNumber",i."currency",pay."amount"::text AS amount,
      pay."method"::text AS method,pay."confirmedAt",pay."createdAt",i."issuedAt"
    FROM "Payment" pay JOIN "Invoice" i ON i."hospitalId"=pay."hospitalId" AND i."id"=pay."invoiceId"
    JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p."id"=i."patientId" AND p."deletedAt" IS NULL
    JOIN "PatientAccount" pa ON pa."hospitalId"=p."hospitalId" AND pa."patientId"=p."id" AND pa."userId"=${row.userId}::uuid
    JOIN "HospitalMembership" m ON m."hospitalId"=pa."hospitalId" AND m."userId"=pa."userId"
    JOIN "User" u ON u."id"=m."userId" AND u."roleCode"='PATIENT' AND u."active" AND u."emailVerifiedAt" IS NOT NULL AND u."email"=${to}
    JOIN "Hospital" h ON h."id"=i."hospitalId" AND h."status"='VERIFIED'
    WHERE pay."hospitalId"=${row.hospitalId}::uuid AND pay."id"=${row.entityId}::uuid
      AND pay."status"='SUCCEEDED' AND pay."confirmedAt" IS NOT NULL AND pay."amount">0
      AND i."issuedAt" IS NOT NULL AND i."status" IN ('PARTIALLY_PAID','PAID') AND i."currency"='INR'`;
  if (!rows.length) return null;
  const receipt = rows[0];
  if (rows.length !== 1 || receipt.id !== row.entityId || receipt.hospitalId !== row.hospitalId
    || receipt.currency !== 'INR' || !validDate(receipt.confirmedAt) || !validDate(receipt.createdAt) || !validDate(receipt.issuedAt)
    || receipt.confirmedAt < receipt.createdAt || receipt.confirmedAt < receipt.issuedAt || receipt.confirmedAt > row.now) return unavailable();
  return receiptText(receipt.invoiceNumber, receipt.amount, receipt.method, receipt.confirmedAt.toISOString());
}

async function claim(tx: AuthTransaction, channel: ExternalChannel, id: string, enabled: boolean, simulate = false): Promise<Claim | null> {
  const rows = await tx.$queryRaw<Row[]>`
    WITH locked AS MATERIALIZED (
      SELECT d."id",d."hospitalId",d."notificationId",d."channel"::text AS channel,d."status"::text AS status,d."attempts",
        n."userId",n."type",n."linkedEntityType" AS "entityType",n."linkedEntityId" AS "entityId",n."createdAt",d."updatedAt",
        d."providerReference",d."sentAt"
      FROM "NotificationDelivery" d JOIN "Notification" n ON n."id"=d."notificationId" AND n."hospitalId" IS NOT DISTINCT FROM d."hospitalId"
      WHERE d."id"=${id}::uuid AND d."channel"=${channel}::"DeliveryChannel" FOR UPDATE OF d
    ) SELECT locked.*,clock_timestamp()::timestamptz(3) AS now FROM locked`;
  if (!rows.length) return null;
  const row = rows[0];
  if (rows.length !== 1 || !validRow(row, id, channel)) return unavailable();
  if (row.status === 'SENT' || row.status === 'FAILED') return null;
  if (row.sentAt !== null || row.providerReference !== null) return unavailable();
  const age = row.now.getTime() - row.updatedAt.getTime();
  if (row.status === 'PENDING' && row.attempts > 0) {
    // Crash or loss of acknowledgement: fail closed, never resend.
    if (age >= abandonedMs) await transition(tx, row, 'FAILED', row.attempts);
    return null;
  }
  if (simulate && row.status === 'UNAVAILABLE') return null;
  if (row.status === 'UNAVAILABLE' && (!enabled || row.attempts === 0 || row.attempts >= maxAttempts || age < row.attempts * 60000)) return null;
  if (row.now.getTime() - row.createdAt.getTime() >= maxAgeMs || !enabled) {
    await transition(tx, row, row.attempts ? 'FAILED' : 'UNAVAILABLE', row.attempts);
    return null;
  }
  const to = await recipientAddress(tx, row);
  if (!to) {
    await transition(tx, row, row.attempts ? 'FAILED' : 'UNAVAILABLE', row.attempts);
    return null;
  }
  const payment = row.type === 'PAYMENT_RECEIVED';
  const text = payment ? channel === 'EMAIL' ? await paymentReceiptEmail(tx, row, to) : receiptSms
    : row.type.startsWith('APPOINTMENT_REMINDER_') ? reminderText : notificationText;
  if (!text) {
    await transition(tx, row, row.attempts ? 'FAILED' : 'UNAVAILABLE', row.attempts);
    return null;
  }
  const attempts = row.attempts + 1;
  await transition(tx, row, 'PENDING', attempts);
  return { row: { ...row, status: 'PENDING', attempts }, envelope: Object.freeze({
    id, channel, to, subject: payment ? receiptSubject : notificationSubject, text,
  }) };
}

/** Commit reservation BEFORE any network call. Do not hold database locks
 * during provider I/O. Real-provider status means acceptance, not final delivery.
 * Simulated deliveries use a separate atomic path and a distinct reference.
 * No automatic replay after an ambiguous acknowledgement or a crashed sender. */
export async function processExternalDelivery(db: AccountDatabase, channel: ExternalChannel, id: string, transport?: DeliveryTransport, simulate = false, simulateFictional = false): Promise<void> {
  if (!externalChannel(channel) || !isAuthId(id) || (transport !== undefined && typeof transport !== 'function') || typeof simulate !== 'boolean' || (simulate && transport) || typeof simulateFictional !== 'boolean' || (simulateFictional && (channel !== 'EMAIL' || simulate || !transport))) return unavailable();
  if (simulate) {
    // The local inbox is the recipient: validation, reservation and recording
    // are one database transaction, not an external send or retry.
    await db.$transaction(async tx => {
      const reserved = await claim(tx, channel, id, true, true);
      if (reserved) await transition(tx, reserved.row, 'SENT', reserved.row.attempts, `${demoDeliveryPrefix}${id}`);
    });
    return;
  }
  const reserved = await db.$transaction(async tx => {
    const claimed = await claim(tx, channel, id, !!transport);
    if (claimed && simulateFictional && claimed.row.attempts === 1 && claimed.envelope.to.endsWith('.invalid')) {
      // Only a fresh fictional address can take the labelled, atomic inbox path.
      await transition(tx, claimed.row, 'SENT', claimed.row.attempts, `${demoDeliveryPrefix}${id}`);
      return null;
    }
    return claimed;
  });
  if (!reserved || !transport) return;
  let result: DeliveryOutcome | undefined;
  try { result = await transport(reserved.envelope); }
  catch { /* Unknown provider outcome: no retry. Never retain raw diagnostics. */ }
  const reference = result?.status === 'accepted' && typeof result.reference === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(result.reference) && !result.reference.startsWith(demoDeliveryPrefix) ? result.reference : null;
  const status = reference ? 'SENT' : result?.status === 'retryable' && reserved.row.attempts < maxAttempts ? 'UNAVAILABLE' : 'FAILED';
  await db.$transaction(tx => transition(tx, reserved.row, status, reserved.row.attempts, reference));
}

export async function runExternalDeliveryJob(db: AccountDatabase, channel: ExternalChannel, name: unknown, data: unknown, transport?: DeliveryTransport, simulate = false, simulateFictional = false): Promise<number> {
  if (typeof simulate !== 'boolean' || (simulate && transport) || typeof simulateFictional !== 'boolean' || (simulateFictional && (channel !== 'EMAIL' || simulate || !transport)) || !externalChannel(channel) || name !== channel.toLowerCase() || !data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).length !== 1 || !Object.hasOwn(data, 'version') || (data as { version?: unknown }).version !== 1) throw new Error('Invalid external notification job');
  try {
    let cursor: string | null = null, examined = 0;
    for (;;) {
      const rows: string[] = await db.$transaction(tx => deliveryPage(tx, channel, !!transport, cursor));
      for (const id of rows) await processExternalDelivery(db, channel, id, transport, simulate, simulateFictional);
      examined += rows.length;
      if (rows.length < pageSize) return examined;
      cursor = rows[rows.length - 1];
    }
  } catch { throw new Error('External notification scan failed'); }
}
