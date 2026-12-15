import type { ApiPage, AuditEntry, CurrentUser } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError } from '../auth/http-policy';
import { auditActions, auditScope, type AuditQuery } from './audit-policy';

const missing = (): never => {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
};
const pairs = JSON.stringify(
  Object.entries(auditActions).map(([action, entityType]) => ({
    action,
    entityType,
  })),
);
export async function listAuditEntries(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: AuditQuery,
): Promise<ApiPage<AuditEntry>> {
  const hospitalId = auditScope(actor, query.hospitalId);
  if (!hospitalId) return missing();
  const [hospital] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Hospital" WHERE "id"=${hospitalId}::uuid`;
  if (!hospital) return missing();
  const { page, limit, from, to } = query;
  // Never select AuditLog.* or metadata. Both event type and action must match the allowlist.
  // UTC calendar days are inclusive; the exclusive upper instant avoids precision gaps.
  const [row] = await tx.$queryRaw<{ total: number; items: AuditEntry[] }[]>`
    WITH found AS (
      SELECT a."id", a."hospitalId", a."actorId", a."action", a."entityType", a."entityId", a."createdAt" AS "timestamp"
      FROM "AuditLog" a
      JOIN jsonb_to_recordset(${pairs}::jsonb) AS allowed(action text, "entityType" text)
        ON allowed.action=a."action" AND allowed."entityType"=a."entityType"
      WHERE a."hospitalId"=${hospitalId}::uuid AND a."actorId" IS NOT NULL AND a."entityId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND (${from}::date IS NULL OR a."createdAt">=(${from}::date::timestamp AT TIME ZONE 'UTC'))
        AND (${to}::date IS NULL OR a."createdAt"< ((${to}::date + 1)::timestamp AT TIME ZONE 'UTC'))
    ), selected AS (
      SELECT f.*, u."name" AS "actorName"
      FROM (SELECT * FROM found ORDER BY "timestamp" DESC, "id" DESC OFFSET ${(page - 1) * limit} LIMIT ${limit}) f
      LEFT JOIN "User" u ON u."id"=f."actorId" AND (u."roleCode"='SUPER_ADMIN' OR EXISTS (
        SELECT 1 FROM "HospitalMembership" m WHERE m."userId"=u."id" AND m."hospitalId"=f."hospitalId"
      ))
    )
    SELECT (SELECT count(*)::int FROM found) AS total,
      coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "timestamp" DESC,"id" DESC),'[]'::jsonb) AS items FROM selected`;
  // Explicit response projection even if the database adapter returns additional properties.
  const data = row.items.map((item) => ({
    id: item.id,
    hospitalId: item.hospitalId,
    actorId: item.actorId,
    actorName: item.actorName,
    action: item.action,
    entityType: item.entityType,
    entityId: item.entityId,
    timestamp: new Date(item.timestamp).toISOString(),
  }));
  return {
    success: true,
    data,
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}
