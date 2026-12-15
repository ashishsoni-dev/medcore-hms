import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { calendarDate } from '../availability/availability-policy';
import { notificationEvent } from './notification-events';
import { persistNotification } from './notification-publisher';

type StockRecipient = { id: string; hospitalId: string; role: string };
type StockRow = { id: string; hospitalId: string; name: string; today: string; available: string; reorderLevel: number };
type ExpiryRow = { id: string; hospitalId: string; name: string; batchNumber: string; today: string; expiresOn: string; quantity: number };
function unavailable(): never { throw new Error('Stock notification unavailable'); }
// Use safe display labels even for older inventory data. Never include patient,
// prescription, staff contact or financial details in the alert.
function label(value: unknown): string {
  if (typeof value !== 'string') return unavailable();
  const result = Array.from(value).map(c => {
    const code = c.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff) ? ' ' : c;
  }).join('').trim().slice(0, 120);
  // Avoid truncating a surrogate pair and producing malformed inbox text.
  return result.replace(/[\uD800-\uDBFF]$/, '') || 'Unnamed stock';
}
async function staff(tx: AuthTransaction, h: string): Promise<StockRecipient[]> {
  const recipients = await tx.$queryRaw<StockRecipient[]>`
    SELECT u."id",m."hospitalId",u."roleCode"::text AS role FROM "HospitalMembership" m
    JOIN "User" u ON u."id"=m."userId"
    JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
    WHERE m."hospitalId"=${h}::uuid AND u."active" AND u."emailVerifiedAt" IS NOT NULL
      AND u."roleCode" IN ('PHARMACIST','HOSPITAL_ADMIN') ORDER BY u."id"`;
  if (new Set(recipients.map(r => r.id)).size !== recipients.length || recipients.some(r => r.hospitalId !== h || !isAuthId(r.id) || !['PHARMACIST','HOSPITAL_ADMIN'].includes(r.role))) return unavailable();
  return recipients;
}
function sourceId(h: string, id: string) {
  if (!isAuthId(h) || !isAuthId(id)) return unavailable();
}
/** Called under the same tenant inventory lock as writes, or by a trusted
 * expiry job holding that lock. One low-stock alert per medicine, recipient
 * and hospital-local day; quantities are a historical snapshot, not a live count. */
export async function publishLowStock(tx: AuthTransaction, h: string, id: string): Promise<void> {
  sourceId(h, id);
  const rows = await tx.$queryRaw<StockRow[]>`
    WITH stock AS (
      SELECT m."id",m."hospitalId",m."name",m."reorderLevel",to_char(d.today,'YYYY-MM-DD') AS today,
        coalesce((SELECT sum(b."quantity") FROM "MedicineBatch" b
          WHERE b."hospitalId"=m."hospitalId" AND b."medicineId"=m."id"
            AND NOT b."quarantined" AND b."manufacturedOn"<=d.today AND b."expiresOn">=d.today AND b."quantity">0),0) AS available
      FROM "Medicine" m JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED'
      CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
      WHERE m."hospitalId"=${h}::uuid AND m."id"=${id}::uuid AND m."active"
    ) SELECT "id","hospitalId","name","reorderLevel",today,available::text AS available FROM stock WHERE available<"reorderLevel"`;
  if (!rows.length) return;
  const row = rows[0];
  if (rows.length !== 1 || row.id !== id || row.hospitalId !== h || !calendarDate(row.today)
    || typeof row.available !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(row.available)
    || !Number.isInteger(row.reorderLevel) || row.reorderLevel < 1 || row.reorderLevel > 2147483647
    || BigInt(row.available) >= BigInt(row.reorderLevel)) return unavailable();
  const name = label(row.name);
  const event = notificationEvent('LOW_STOCK', h, id);
  for (const recipient of await staff(tx, h)) {
    await persistNotification(tx, event, recipient.id, {
      title: 'Low medicine stock', message: `${name}: ${row.available} eligible units at check time, below reorder level ${row.reorderLevel}. Review current inventory.`,
    }, `day:${row.today}`);
  }
}
/** Positive, unquarantined batches only. Expiry date is inclusive; a batch
 * becomes expired the next local day. Warn once in each expiry state. */
export async function publishBatchExpiry(tx: AuthTransaction, h: string, id: string): Promise<void> {
  sourceId(h, id);
  const rows = await tx.$queryRaw<ExpiryRow[]>`
    SELECT b."id",b."hospitalId",m."name",b."batchNumber",b."quantity",
      to_char(d.today,'YYYY-MM-DD') AS today,to_char(b."expiresOn",'YYYY-MM-DD') AS "expiresOn"
    FROM "MedicineBatch" b JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId"
    JOIN "Hospital" h ON h."id"=b."hospitalId" AND h."status"='VERIFIED'
    CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
    WHERE b."hospitalId"=${h}::uuid AND b."id"=${id}::uuid AND b."quantity">0
      AND NOT b."quarantined" AND b."expiresOn"<=d.today+30`;
  if (!rows.length) return;
  const row = rows[0];
  if (rows.length !== 1 || row.id !== id || row.hospitalId !== h || !calendarDate(row.today) || !calendarDate(row.expiresOn)
    || !Number.isInteger(row.quantity) || row.quantity < 1 || row.quantity > 2147483647) return unavailable();
  const days = (Date.parse(row.expiresOn) - Date.parse(row.today)) / 86400000;
  if (days > 30) return unavailable();
  const expired = days < 0;
  const name = label(row.name), batch = label(row.batchNumber);
  const event = notificationEvent('STOCK_EXPIRY_ALERT', h, id);
  for (const recipient of await staff(tx, h)) {
    await persistNotification(tx, event, recipient.id, {
      title: expired ? 'Expired medicine batch' : 'Medicine batch expiring soon',
      message: `${name}, batch ${batch}: ${row.quantity} units at check time; expiry ${row.expiresOn}. ${expired ? 'Do not dispense; quarantine expired stock.' : 'Review current stock before expiry.'}`,
    }, `${expired ? 'expired' : 'expiring'}:${row.expiresOn}`);
  }
}
