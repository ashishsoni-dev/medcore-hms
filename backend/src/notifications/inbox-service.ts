import type { CurrentUser, Notification, NotificationInboxPage, NotificationDetail, NotificationDeliverySummary } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { notificationQuery, notificationReadInput, notificationReadAllInput, notificationDetailQuery, notificationScope, notificationType, type InboxPermission } from './inbox-policy';

type InboxRow = {
  id: string;
  userId: string;
  hospitalId: string | null;
  type: string;
  title: string;
  message: string;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  createdAt: Date | string;
  readAt: Date | string | null;
};
function authorize(actor: CurrentUser, permission: InboxPermission) {
  if (!notificationScope(actor, permission)) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function inconsistent(): never { throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Notification data unavailable.'); }
function owned(row: InboxRow | undefined, actor: CurrentUser): row is InboxRow {
  return !!row && row.userId === actor.id && row.hospitalId === actor.hospitalId;
}
function instant(value: Date | string): string {
  if (!(value instanceof Date) && typeof value !== 'string') return inconsistent();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return inconsistent();
  return date.toISOString();
}
function safeText(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max && !Array.from(value).some(c => {
    const n = c.codePointAt(0)!;
    return n < 32 || (n >= 127 && n <= 159) || (n >= 0xd800 && n <= 0xdfff);
  });
}
function project(row: InboxRow, actor: CurrentUser): Notification {
  if (!owned(row, actor) || !isAuthId(row.id) || !notificationType(row.type) || !safeText(row.title, 160) || !safeText(row.message, 1000)) return inconsistent();
  const createdAt = instant(row.createdAt);
  const readAt = row.readAt === null ? undefined : instant(row.readAt);
  if (readAt !== undefined && readAt < createdAt) return inconsistent();
  if (row.linkedEntityType === null && row.linkedEntityId === null) {
    return { id: row.id, type: row.type, title: row.title, message: row.message, createdAt, ...(readAt ? { readAt } : {}) };
  }
  if (typeof row.linkedEntityType !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(row.linkedEntityType) || !isAuthId(row.linkedEntityId)) return inconsistent();
  return { id: row.id, type: row.type, title: row.title, message: row.message, createdAt, ...(readAt ? { readAt } : {}), linkedEntity: { type: row.linkedEntityType, id: row.linkedEntityId } };
}
/** Count and page share a single SQL snapshot. Persisted in-app and simulated deliveries are visible;
 * actual external-only attempts never appear as inbox entries. */
export async function listNotifications(tx: AuthTransaction, actor: CurrentUser, raw: unknown): Promise<NotificationInboxPage> {
  authorize(actor, 'GET /notifications/me');
  const q = notificationQuery(raw);
  if (!q) return invalidRequest();
  const [result] = await tx.$queryRaw<{ total: number; unreadCount: number; items: InboxRow[] }[]>`
    WITH owned AS (
      SELECT n."id",n."userId",n."hospitalId",n."type",n."title",n."message",n."linkedEntityType",n."linkedEntityId",n."createdAt",n."readAt"
      FROM "Notification" n
      WHERE n."userId"=${actor.id}::uuid AND n."hospitalId" IS NOT DISTINCT FROM ${actor.hospitalId}::uuid
        AND EXISTS (SELECT 1 FROM "NotificationDelivery" d WHERE d."notificationId"=n."id" AND d."hospitalId" IS NOT DISTINCT FROM n."hospitalId" AND ((d."channel"='IN_APP' AND d."status"='SENT') OR (d."channel" IN ('EMAIL','SMS') AND d."status"='SENT' AND d."attempts"=1 AND d."providerReference"='medcore-demo-v1-'||d."id"::text)))
    ), filtered AS (
      SELECT * FROM owned WHERE (${q.read}::boolean IS NULL OR ("readAt" IS NOT NULL)=${q.read}::boolean)
      AND (${q.type}::text IS NULL OR "type"=${q.type}::text)
      AND (${q.search}::text='' OR strpos(lower("title"),lower(${q.search}::text))>0 OR strpos(lower("message"),lower(${q.search}::text))>0)
    ), selected AS (
      SELECT * FROM filtered ORDER BY "createdAt" DESC,"id" DESC OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}
    )
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      (SELECT count(*)::int FROM owned WHERE "readAt" IS NULL) AS "unreadCount",
      coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,"id" DESC),'[]'::jsonb) AS items FROM selected`;
  if (!result || !Number.isSafeInteger(result.total) || result.total < 0 || !Number.isSafeInteger(result.unreadCount) || result.unreadCount < 0 || !Array.isArray(result.items) || result.items.length !== Math.min(q.limit, Math.max(0, result.total - (q.page - 1) * q.limit))) return inconsistent();
  const data = result.items.map(row => project(row, actor));
  if (new Set(data.map(row => row.id)).size !== data.length || data.some(row => (q.read !== null && !!row.readAt !== q.read) || (q.type !== null && row.type !== q.type)) || data.filter(row => !row.readAt).length > result.unreadCount || (q.read === false && result.total > result.unreadCount)) return inconsistent();
  return { success: true, data, unreadCount: result.unreadCount, meta: { page: q.page, limit: q.limit, total: result.total, totalPages: Math.ceil(result.total / q.limit) } };
}
type DeliveryRow = {
  notificationId: string;
  hospitalId: string | null;
  channel: NotificationDeliverySummary['channel'];
  status: NotificationDeliverySummary['status'];
  attempts: number;
  sentAt: Date | string | null;
  simulated?: boolean;
};
/** Own inbox detail only. Both notification and delivery rows use the same
 * statement snapshot. Only a derived simulation marker is selected, never a raw provider reference,
 * recipient address or worker diagnostic. */
export async function readNotificationDetail(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown): Promise<NotificationDetail> {
  authorize(actor, 'GET /notifications/:id');
  if (!isAuthId(id) || !notificationDetailQuery(raw)) return invalidRequest();
  const rows = await tx.$queryRaw<(InboxRow & { deliveries: DeliveryRow[] })[]>`
    SELECT n."id",n."userId",n."hospitalId",n."type",n."title",n."message",n."linkedEntityType",n."linkedEntityId",n."createdAt",n."readAt",
      coalesce((SELECT jsonb_agg(jsonb_build_object('notificationId',d."notificationId",'hospitalId',d."hospitalId",'channel',d."channel",'status',d."status",'attempts',d."attempts",'sentAt',d."sentAt",'simulated',coalesce(d."channel" IN ('EMAIL','SMS') AND d."providerReference"='medcore-demo-v1-'||d."id"::text,false)) ORDER BY d."channel")
        FROM "NotificationDelivery" d WHERE d."notificationId"=n."id" AND d."hospitalId" IS NOT DISTINCT FROM n."hospitalId"),'[]'::jsonb) AS deliveries
    FROM "Notification" n WHERE n."id"=${id}::uuid AND n."userId"=${actor.id}::uuid AND n."hospitalId" IS NOT DISTINCT FROM ${actor.hospitalId}::uuid
      AND EXISTS (SELECT 1 FROM "NotificationDelivery" d WHERE d."notificationId"=n."id" AND d."hospitalId" IS NOT DISTINCT FROM n."hospitalId" AND ((d."channel"='IN_APP' AND d."status"='SENT') OR (d."channel" IN ('EMAIL','SMS') AND d."status"='SENT' AND d."attempts"=1 AND d."providerReference"='medcore-demo-v1-'||d."id"::text)))`;
  const row = rows[0];
  if (!owned(row, actor) || row.id !== id) return missing();
  if (rows.length !== 1 || !Array.isArray(row.deliveries) || row.deliveries.length < 1 || row.deliveries.length > 3) return inconsistent();
  const notification = project(row, actor);
  const channels = new Set<string>();
  const deliveries: NotificationDeliverySummary[] = row.deliveries.map(d => {
    if (!d || d.notificationId !== id || d.hospitalId !== actor.hospitalId || !['IN_APP','EMAIL','SMS'].includes(d.channel) || channels.has(d.channel)
      || !['PENDING','SENT','FAILED','UNAVAILABLE'].includes(d.status) || !Number.isInteger(d.attempts) || d.attempts < 0 || d.attempts > 3) return inconsistent();
    if (d.simulated !== undefined && typeof d.simulated !== 'boolean' || d.simulated && (d.channel === 'IN_APP' || d.status !== 'SENT' || d.attempts !== 1)) return inconsistent();
    channels.add(d.channel);
    const sentAt = d.sentAt === null ? undefined : instant(d.sentAt);
    if ((d.status === 'SENT') !== !!sentAt || (sentAt && (d.attempts < 1 || sentAt < notification.createdAt)) || (d.channel === 'IN_APP' && (d.status !== 'SENT' || d.attempts !== 1))) return inconsistent();
    return { channel: d.channel, status: d.status, attempts: d.attempts, ...(sentAt ? { sentAt } : {}), ...(d.simulated ? { simulated: true as const } : {}) };
  });
  if (!channels.has('IN_APP') && !deliveries.some(d => d.simulated === true)) return inconsistent();
  return { notification, deliveries };
}

/** Lock the exact owned inbox entry. Repeating a mark-read preserves the original timestamp;
 * no delivery record, linked resource, or notification content is changed. */
export async function markNotification(tx: AuthTransaction, actor: CurrentUser, id: string, raw: unknown): Promise<Notification> {
  authorize(actor, 'PATCH /notifications/:id');
  const input = notificationReadInput(raw);
  if (!isAuthId(id) || !input) return invalidRequest();
  const [row] = await tx.$queryRaw<InboxRow[]>`
    SELECT n."id",n."userId",n."hospitalId",n."type",n."title",n."message",n."linkedEntityType",n."linkedEntityId",n."createdAt",n."readAt"
    FROM "Notification" n WHERE n."id"=${id}::uuid AND n."userId"=${actor.id}::uuid AND n."hospitalId" IS NOT DISTINCT FROM ${actor.hospitalId}::uuid
      AND EXISTS (SELECT 1 FROM "NotificationDelivery" d WHERE d."notificationId"=n."id" AND d."hospitalId" IS NOT DISTINCT FROM n."hospitalId" AND ((d."channel"='IN_APP' AND d."status"='SENT') OR (d."channel" IN ('EMAIL','SMS') AND d."status"='SENT' AND d."attempts"=1 AND d."providerReference"='medcore-demo-v1-'||d."id"::text))) FOR UPDATE OF n`;
  if (!owned(row, actor) || row.id !== id) return missing();
  const previous = project(row, actor);
  if (input.read === !!previous.readAt) return previous;
  const [updated] = await tx.$queryRaw<InboxRow[]>`
    UPDATE "Notification" SET "readAt"=CASE WHEN ${input.read}::boolean THEN greatest(clock_timestamp(),"createdAt") ELSE NULL END
    WHERE "id"=${id}::uuid AND "userId"=${actor.id}::uuid AND "hospitalId" IS NOT DISTINCT FROM ${actor.hospitalId}::uuid
    RETURNING "id","userId","hospitalId","type","title","message","linkedEntityType","linkedEntityId","createdAt","readAt"`;
  const next = project(updated, actor);
  if (next.id !== previous.id || !!next.readAt !== input.read || next.createdAt !== previous.createdAt || next.type !== previous.type || next.title !== previous.title || next.message !== previous.message || next.linkedEntity?.id !== previous.linkedEntity?.id || next.linkedEntity?.type !== previous.linkedEntity?.type) return inconsistent();
  return next;
}

/** Mark the entire current owned inbox, independently of UI filters. The account
 * transaction serializes this with per-entry changes. External-only deliveries
 * not simulated and notifications arriving after this statement's snapshot are untouched. */
export async function markAllNotifications(tx: AuthTransaction, actor: CurrentUser, raw: unknown): Promise<{ updated: number }> {
  authorize(actor, 'POST /notifications/read-all');
  if (!notificationReadAllInput(raw)) return invalidRequest();
  const updated = await tx.$executeRaw`
    UPDATE "Notification" n SET "readAt"=greatest(clock_timestamp(),n."createdAt")
    WHERE n."userId"=${actor.id}::uuid AND n."hospitalId" IS NOT DISTINCT FROM ${actor.hospitalId}::uuid AND n."readAt" IS NULL
      AND EXISTS (SELECT 1 FROM "NotificationDelivery" d WHERE d."notificationId"=n."id" AND d."hospitalId" IS NOT DISTINCT FROM n."hospitalId" AND ((d."channel"='IN_APP' AND d."status"='SENT') OR (d."channel" IN ('EMAIL','SMS') AND d."status"='SENT' AND d."attempts"=1 AND d."providerReference"='medcore-demo-v1-'||d."id"::text)))`;
  if (!Number.isSafeInteger(updated) || updated < 0) return inconsistent();
  return { updated };
}
