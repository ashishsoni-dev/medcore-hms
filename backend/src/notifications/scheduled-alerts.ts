import type { AccountDatabase, AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { lockPatientIdentity } from '../patients/patient-identity';
import { inventoryLock } from '../pharmacy/inventory-service';
import { notificationEvent } from './notification-events';
import { eventId, persistNotification } from './notification-publisher';
import { publishBatchExpiry, publishLowStock } from './stock-alerts';

// Internal worker contracts only. Queue payloads carry identifiers and exact
// schedule versions, never clinical data or contact addresses.
export type ReminderIntent = {
  hospitalId: string;
  appointmentId: string;
  leadMinutes: 60 | 1440;
  scheduleVersion: number;
  dueAt: string;
};
export type StockCandidate = { hospitalId: string; id: string };
export type StockScanKind = 'LOW_STOCK' | 'STOCK_EXPIRY_ALERT';
type ReminderRow = Omit<ReminderIntent, 'dueAt'> & { dueAt: Date };
type ReminderRecipient = ReminderRow & { userId: string; startsAt: Date; version: number; now: Date };
const PAGE_SIZE = 100;
function unavailable(): never { throw new Error('Scheduled notification operation unavailable'); }
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}
function timestamp(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return unavailable();
  const result = value.toISOString();
  if (!date(result)) return unavailable();
  return result;
}
function validIntent(value: ReminderIntent): boolean {
  return !!value && isAuthId(value.hospitalId) && isAuthId(value.appointmentId)
    && (value.leadMinutes === 60 || value.leadMinutes === 1440)
    && Number.isInteger(value.scheduleVersion) && value.scheduleVersion >= 0 && value.scheduleVersion <= 2147483647
    && date(value.dueAt);
}
function validStock(value: StockCandidate): boolean {
  return !!value && isAuthId(value.hospitalId) && isAuthId(value.id);
}
function kindValid(kind: StockScanKind): boolean { return kind === 'LOW_STOCK' || kind === 'STOCK_EXPIRY_ALERT'; }
function pageSize(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE) return unavailable();
  return limit;
}
function reminderKey(row: ReminderIntent): string {
  return `${row.dueAt}/${row.hospitalId}/${row.appointmentId}/${String(row.leadMinutes).padStart(4, '0')}`;
}
function stockKey(row: StockCandidate): string { return `${row.hospitalId}/${row.id}`; }
function pageOrder<T>(rows: T[], cursor: T | null, key: (row: T) => string, limit: number): T[] {
  if (rows.length > limit) return unavailable();
  let previous = cursor ? key(cursor) : '';
  for (const row of rows) {
    const next = key(row);
    if (next <= previous) return unavailable();
    previous = next;
  }
  return rows;
}

/** Due intents remain durable until the existing appointment trigger replaces
 * or removes them. A 24h reminder is no longer useful in the final hour; a
 * 1h reminder expires at the appointment start. A missed scheduler tick can
 * catch up only inside its respective window, not after the visit. */
export async function dueReminderPage(tx: AuthTransaction, cursor: ReminderIntent | null = null, limit = PAGE_SIZE): Promise<ReminderIntent[]> {
  pageSize(limit);
  if (cursor !== null && !validIntent(cursor)) return unavailable();
  const rows = await tx.$queryRaw<ReminderRow[]>`
    SELECT r."hospitalId",r."appointmentId",r."leadMinutes",r."scheduleVersion",r."dueAt"
    FROM "AppointmentReminder" r
    JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId"
    JOIN "Hospital" h ON h."id"=r."hospitalId" AND h."status"='VERIFIED'
    WHERE r."leadMinutes" IN (60,1440) AND r."dueAt"<=statement_timestamp()
      AND a."deletedAt" IS NULL AND NOT a."emergency" AND a."status" IN ('PENDING','CONFIRMED')
      AND a."version">=r."scheduleVersion" AND r."dueAt"=a."startsAt"-r."leadMinutes"*interval '1 minute'
      AND a."startsAt">statement_timestamp()+CASE WHEN r."leadMinutes"=1440 THEN interval '1 hour' ELSE interval '0' END
      AND (${cursor?.dueAt ?? null}::timestamptz IS NULL OR (r."dueAt",r."hospitalId",r."appointmentId",r."leadMinutes")>
        (${cursor?.dueAt ?? null}::timestamptz,${cursor?.hospitalId ?? null}::uuid,${cursor?.appointmentId ?? null}::uuid,${cursor?.leadMinutes ?? null}::int))
    ORDER BY r."dueAt",r."hospitalId",r."appointmentId",r."leadMinutes" LIMIT ${limit}`;
  const items = rows.map(r => ({ hospitalId: r.hospitalId, appointmentId: r.appointmentId, leadMinutes: r.leadMinutes, scheduleVersion: r.scheduleVersion, dueAt: timestamp(r.dueAt) }));
  if (items.some(r => !validIntent(r))) return unavailable();
  return pageOrder(items, cursor, reminderKey, limit);
}

/** Exported for eventual delivery-time revalidation: the current schedule
 * intent must still derive the same notification ID for the same recipient. */
export function reminderNotificationId(intent: ReminderIntent, userId: string): string {
  if (!validIntent(intent) || !isAuthId(userId)) return unavailable();
  const type = intent.leadMinutes === 1440 ? 'APPOINTMENT_REMINDER_24H' : 'APPOINTMENT_REMINDER_1H';
  return eventId(type, intent.hospitalId, intent.appointmentId, userId, occurrence(intent));
}
function occurrence(intent: ReminderIntent): string { return `schedule:${intent.scheduleVersion}:${intent.dueAt}`; }
async function verifiedHospital(tx: AuthTransaction, hospitalId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Hospital" WHERE "id"=${hospitalId}::uuid AND "status"='VERIFIED' FOR SHARE`;
  if (rows.length > 1 || rows.some(r => r.id !== hospitalId)) return unavailable();
  return rows.length === 1;
}

/** Recheck under the same hospital and tenant locks as booking management.
 * Stale queue jobs, cancellations, reschedules and unlinked recipients are
 * safe no-ops. Keep the intent for delivery-time checks; deterministic IDs
 * make repeated scans/queue retries preserve existing delivery state. */
export async function processReminder(tx: AuthTransaction, intent: ReminderIntent): Promise<boolean> {
  if (!validIntent(intent)) return unavailable();
  const { hospitalId: h, appointmentId: id, leadMinutes, scheduleVersion, dueAt } = intent;
  if (!await verifiedHospital(tx, h)) return false;
  await lockPatientIdentity(tx, h);
  const rows = await tx.$queryRaw<ReminderRecipient[]>`
    SELECT r."hospitalId",r."appointmentId",r."leadMinutes",r."scheduleVersion",r."dueAt",
      a."startsAt",a."version",u."id" AS "userId",statement_timestamp() AS now
    FROM "AppointmentReminder" r
    JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId"
    JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId" AND p."deletedAt" IS NULL
    JOIN "PatientAccount" pa ON pa."hospitalId"=p."hospitalId" AND pa."patientId"=p."id"
    JOIN "HospitalMembership" m ON m."hospitalId"=pa."hospitalId" AND m."userId"=pa."userId"
    JOIN "User" u ON u."id"=m."userId" AND u."roleCode"='PATIENT' AND u."active" AND u."emailVerifiedAt" IS NOT NULL
    WHERE r."hospitalId"=${h}::uuid AND r."appointmentId"=${id}::uuid AND r."leadMinutes"=${leadMinutes}
      AND r."scheduleVersion"=${scheduleVersion} AND r."dueAt"=${dueAt}::timestamptz
      AND r."dueAt"<=statement_timestamp() AND a."deletedAt" IS NULL AND NOT a."emergency"
      AND a."status" IN ('PENDING','CONFIRMED') AND a."version">=r."scheduleVersion"
      AND r."dueAt"=a."startsAt"-r."leadMinutes"*interval '1 minute'
      AND a."startsAt">statement_timestamp()+CASE WHEN r."leadMinutes"=1440 THEN interval '1 hour' ELSE interval '0' END
    FOR SHARE OF a,r`;
  if (!rows.length) return false;
  const row = rows[0];
  if (rows.length !== 1 || row.hospitalId !== h || row.appointmentId !== id || row.leadMinutes !== leadMinutes
    || row.scheduleVersion !== scheduleVersion || timestamp(row.dueAt) !== dueAt || !isAuthId(row.userId)
    || !Number.isInteger(row.version) || row.version < scheduleVersion || row.version > 2147483647) return unavailable();
  const start = Date.parse(timestamp(row.startsAt)), now = Date.parse(timestamp(row.now));
  if (start - leadMinutes * 60000 !== Date.parse(dueAt) || now < Date.parse(dueAt)
    || start <= now + (leadMinutes === 1440 ? 3600000 : 0)) return unavailable();
  const type = leadMinutes === 1440 ? 'APPOINTMENT_REMINDER_24H' : 'APPOINTMENT_REMINDER_1H';
  await persistNotification(tx, notificationEvent(type, h, id), row.userId, {
    title: leadMinutes === 1440 ? 'Appointment reminder (24 hours)' : 'Appointment reminder (1 hour)',
    message: 'Your appointment is approaching. Sign in to check the current booking details.',
  }, occurrence(intent));
  return true;
}

/** Nightly discovery is keyset-paginated across verified tenants. Only current
 * candidates are returned, and each is rechecked in its own locked transaction. */
export async function stockAlertPage(tx: AuthTransaction, kind: StockScanKind, cursor: StockCandidate | null = null, limit = PAGE_SIZE): Promise<StockCandidate[]> {
  pageSize(limit);
  if (!kindValid(kind) || (cursor !== null && !validStock(cursor))) return unavailable();
  const rows = kind === 'LOW_STOCK'
    ? await tx.$queryRaw<StockCandidate[]>`
      SELECT m."hospitalId",m."id" FROM "Medicine" m JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
      CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
      WHERE m."active" AND m."reorderLevel">0 AND coalesce((SELECT sum(b."quantity") FROM "MedicineBatch" b
        WHERE b."hospitalId"=m."hospitalId" AND b."medicineId"=m."id" AND b."quantity">0 AND NOT b."quarantined"
          AND b."manufacturedOn"<=d.today AND b."expiresOn">=d.today),0)<m."reorderLevel"
        AND (${cursor?.hospitalId ?? null}::uuid IS NULL OR (m."hospitalId",m."id")>(${cursor?.hospitalId ?? null}::uuid,${cursor?.id ?? null}::uuid))
      ORDER BY m."hospitalId",m."id" LIMIT ${limit}`
    : await tx.$queryRaw<StockCandidate[]>`
      SELECT b."hospitalId",b."id" FROM "MedicineBatch" b JOIN "Hospital" h ON h."id"=b."hospitalId" AND h."status"='VERIFIED'
      WHERE b."quantity">0 AND NOT b."quarantined" AND b."expiresOn"<=(statement_timestamp() AT TIME ZONE h."timeZone")::date+30
        AND (${cursor?.hospitalId ?? null}::uuid IS NULL OR (b."hospitalId",b."id")>(${cursor?.hospitalId ?? null}::uuid,${cursor?.id ?? null}::uuid))
      ORDER BY b."hospitalId",b."id" LIMIT ${limit}`;
  if (rows.some(r => !validStock(r))) return unavailable();
  return pageOrder(rows.map(r => ({ hospitalId: r.hospitalId, id: r.id })), cursor, stockKey, limit);
}
export async function processStockAlert(tx: AuthTransaction, kind: StockScanKind, candidate: StockCandidate): Promise<void> {
  if (!kindValid(kind) || !validStock(candidate)) return unavailable();
  if (!await verifiedHospital(tx, candidate.hospitalId)) return;
  await inventoryLock(tx, candidate.hospitalId);
  if (kind === 'LOW_STOCK') await publishLowStock(tx, candidate.hospitalId, candidate.id);
  else await publishBatchExpiry(tx, candidate.hospitalId, candidate.id);
}

/** One bounded page per invocation, separate transactions per candidate.
 * Caller advances the cursor only after the page succeeds. On failure the
 * same page can be retried without duplicate notifications or delivery rows. */
export async function runReminderPage(db: AccountDatabase, cursor: ReminderIntent | null = null): Promise<{ examined: number; next: ReminderIntent | null }> {
  const rows = await db.$transaction(tx => dueReminderPage(tx, cursor));
  for (const row of rows) await db.$transaction(tx => processReminder(tx, row));
  return { examined: rows.length, next: rows.length === PAGE_SIZE ? rows[rows.length - 1] : null };
}
export async function runStockPage(db: AccountDatabase, kind: StockScanKind, cursor: StockCandidate | null = null): Promise<{ examined: number; next: StockCandidate | null }> {
  const rows = await db.$transaction(tx => stockAlertPage(tx, kind, cursor));
  for (const row of rows) await db.$transaction(tx => processStockAlert(tx, kind, row));
  return { examined: rows.length, next: rows.length === PAGE_SIZE ? rows[rows.length - 1] : null };
}
