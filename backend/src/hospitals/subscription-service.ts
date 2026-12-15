import { randomUUID } from 'node:crypto';
import type { ApiPage, CurrentUser, Subscription, SubscriptionStatus } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { calendarDate } from '../availability/availability-policy';
import { effectiveSubscriptionStatus, subscriptionAmount, subscriptionCreate, subscriptionQuery, subscriptionScope, subscriptionStatus, subscriptionUpdate, validSubscriptionStatus, type SubscriptionPermission } from './subscription-policy';

type SubscriptionRow = Omit<Subscription, 'effectiveStatus' | 'asOfDate' | 'createdAt' | 'updatedAt'> & { createdAt: Date | string; updatedAt: Date | string };
const missing = (): never => { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); };
const conflict = (): never => { throw new AuthHttpError(409, 'SUBSCRIPTION_CONFLICT', 'Subscription period or status conflicts with the current record. Refresh and review.'); };
function scope(actor: CurrentUser, permission: SubscriptionPermission) {
  if (!subscriptionScope(actor, permission)) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
/** Serialize all writes for the same hospital. Date is calculated by PostgreSQL in that hospital's time zone. */
async function hospitalDate(tx: AuthTransaction, id: string, write: boolean): Promise<string> {
  const rows = write
    ? await tx.$queryRaw<{ today: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE "timeZone",'YYYY-MM-DD') AS today FROM "Hospital" WHERE "id"=${id}::uuid FOR UPDATE`
    : await tx.$queryRaw<{ today: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE "timeZone",'YYYY-MM-DD') AS today FROM "Hospital" WHERE "id"=${id}::uuid FOR SHARE`;
  if (!rows[0]) return missing();
  if (!calendarDate(rows[0].today)) throw new Error('Invalid hospital calendar');
  return rows[0].today;
}
function project(row: SubscriptionRow, hospitalId: string, today: string): Subscription {
  if (!row || row.hospitalId !== hospitalId || !isAuthId(row.id) || !subscriptionStatus(row.status) || !calendarDate(row.periodStart) || !calendarDate(row.periodEnd) || row.periodStart > row.periodEnd || row.currency !== 'INR' || !subscriptionAmount(row.amount)) return conflict();
  const created = new Date(row.createdAt), updated = new Date(row.updatedAt);
  if (!Number.isFinite(created.getTime()) || !Number.isFinite(updated.getTime()) || updated < created) return conflict();
  return { id: row.id, hospitalId, status: row.status, periodStart: row.periodStart, periodEnd: row.periodEnd, amount: row.amount, currency: 'INR', effectiveStatus: effectiveSubscriptionStatus(row.status, row.periodStart, row.periodEnd, today), asOfDate: today, createdAt: created.toISOString(), updatedAt: updated.toISOString() };
}
async function audit(tx: AuthTransaction, actor: CurrentUser, row: Subscription, from: SubscriptionStatus | null, context: AuditContext) {
  const action = from === null ? 'SUBSCRIPTION_CREATED' : 'SUBSCRIPTION_STATUS_CHANGED';
  const metadata = JSON.stringify({ from, to: row.status, periodStart: row.periodStart, periodEnd: row.periodEnd, amount: row.amount, currency: row.currency });
  const n = await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${row.hospitalId}::uuid,${actor.id}::uuid,${action},'HospitalSubscription',${row.id},${context.ip},${context.requestId},${metadata}::jsonb)`;
  if (n !== 1) throw new Error('Subscription audit was not recorded');
}
export async function listSubscriptions(tx: AuthTransaction, actor: CurrentUser, hospitalId: string, raw: unknown): Promise<ApiPage<Subscription>> {
  scope(actor, 'GET /hospitals/:id/subscriptions');
  const q = subscriptionQuery(raw);
  if (!isAuthId(hospitalId) || !q) invalidRequest();
  const today = await hospitalDate(tx, hospitalId, false);
  const [page] = await tx.$queryRaw<{ total: number; items: SubscriptionRow[] }[]>`
    WITH found AS (SELECT "id","hospitalId","status"::text AS status,to_char("periodStart",'YYYY-MM-DD') AS "periodStart",to_char("periodEnd",'YYYY-MM-DD') AS "periodEnd","amount"::text AS amount,"currency"::text AS currency,"createdAt","updatedAt" FROM "HospitalSubscription" WHERE "hospitalId"=${hospitalId}::uuid),
    selected AS (SELECT * FROM found ORDER BY "periodStart" DESC,id OFFSET ${(q.page-1)*q.limit} LIMIT ${q.limit})
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "periodStart" DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!page || !Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.items) || page.items.length !== Math.min(q.limit, Math.max(0, page.total-(q.page-1)*q.limit)) || new Set(page.items.map(r => r.id)).size !== page.items.length) return conflict();
  return { success: true, data: page.items.map(r => project(r, hospitalId, today)), meta: { page: q.page, limit: q.limit, total: page.total, totalPages: Math.ceil(page.total/q.limit) } };
}
export async function createSubscription(tx: AuthTransaction, actor: CurrentUser, hospitalId: string, raw: unknown, context: AuditContext): Promise<Subscription> {
  scope(actor, 'POST /hospitals/:id/subscriptions');
  const input = subscriptionCreate(raw);
  if (!isAuthId(hospitalId) || !input) invalidRequest();
  const today = await hospitalDate(tx, hospitalId, true);
  if (!validSubscriptionStatus(input.status, input.periodStart, input.periodEnd, today)) return conflict();
  // All periods, even inactive and expired, are history records. Never overlap or overwrite them.
  const [overlap] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "HospitalSubscription" WHERE "hospitalId"=${hospitalId}::uuid AND "periodStart"<=${input.periodEnd}::date AND "periodEnd">=${input.periodStart}::date LIMIT 1`;
  if (overlap) return conflict();
  const id = randomUUID();
  const [stored] = await tx.$queryRaw<SubscriptionRow[]>`INSERT INTO "HospitalSubscription" ("id","hospitalId","status","periodStart","periodEnd","amount","currency","createdAt","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${input.status}::"SubscriptionStatus",${input.periodStart}::date,${input.periodEnd}::date,${input.amount}::numeric(14,2),'INR',clock_timestamp(),clock_timestamp()) RETURNING "id","hospitalId","status"::text AS status,to_char("periodStart",'YYYY-MM-DD') AS "periodStart",to_char("periodEnd",'YYYY-MM-DD') AS "periodEnd","amount"::text AS amount,"currency"::text AS currency,"createdAt","updatedAt"`;
  const row = project(stored, hospitalId, today);
  if (row.id !== id || row.status !== input.status || row.periodStart !== input.periodStart || row.periodEnd !== input.periodEnd || row.amount !== input.amount) return conflict();
  await audit(tx, actor, row, null, context);
  return row;
}
export async function updateSubscription(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown, context: AuditContext): Promise<Subscription> {
  scope(actor, 'PATCH /subscriptions/:id');
  const input = subscriptionUpdate(raw);
  if (!isAuthId(id) || !input) invalidRequest();
  const h = input.hospitalId, today = await hospitalDate(tx, h, true);
  const [stored] = await tx.$queryRaw<SubscriptionRow[]>`SELECT "id","hospitalId","status"::text AS status,to_char("periodStart",'YYYY-MM-DD') AS "periodStart",to_char("periodEnd",'YYYY-MM-DD') AS "periodEnd","amount"::text AS amount,"currency"::text AS currency,"createdAt","updatedAt" FROM "HospitalSubscription" WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!stored || stored.id !== id || stored.hospitalId !== h) return missing();
  const current = project(stored, h, today);
  if (input.expectedStatus !== current.status || input.expectedUpdatedAt !== current.updatedAt) return conflict();
  if (input.status === current.status) return current;
  if (current.status === 'EXPIRED' || (today > current.periodEnd && input.status !== 'EXPIRED') || !validSubscriptionStatus(input.status, current.periodStart, current.periodEnd, today)) return conflict();
  const [updated] = await tx.$queryRaw<SubscriptionRow[]>`UPDATE "HospitalSubscription" SET "status"=${input.status}::"SubscriptionStatus","updatedAt"=greatest(clock_timestamp(),"updatedAt"+interval '1 millisecond') WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "status"=${input.expectedStatus}::"SubscriptionStatus" AND "updatedAt"=${input.expectedUpdatedAt}::timestamptz RETURNING "id","hospitalId","status"::text AS status,to_char("periodStart",'YYYY-MM-DD') AS "periodStart",to_char("periodEnd",'YYYY-MM-DD') AS "periodEnd","amount"::text AS amount,"currency"::text AS currency,"createdAt","updatedAt"`;
  const row = project(updated, h, today);
  if (row.id !== id || row.status !== input.status || row.amount !== current.amount || row.periodStart !== current.periodStart || row.periodEnd !== current.periodEnd || row.createdAt !== current.createdAt || row.updatedAt <= current.updatedAt) return conflict();
  await audit(tx, actor, row, current.status, context);
  return row;
}
