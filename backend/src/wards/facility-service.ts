import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  FacilityDirectoryEntry,
  FacilityKind,
  FacilityMutation,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { lockPatientIdentity } from '../patients/patient-identity';
import { facilityScope, type FacilityQuery } from './facility-policy';
const missing = (): never => {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
};
const conflict = (code: string, message: string): never => {
  throw new AuthHttpError(409, code, message);
};
// All facility changes and later admission/discharge operations use this same namespace.
// It is shared with staff role changes, avoiding a role-change/ward-assignment race.
export async function facilityLock(tx: AuthTransaction, hospitalId: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text,94672777::bigint))`;
}
export async function listFacilities(
  tx: AuthTransaction,
  actor: CurrentUser,
  kind: FacilityKind,
  query: FacilityQuery,
): Promise<ApiPage<FacilityDirectoryEntry>> {
  if (!facilityScope(actor, kind, 'read')) return missing();
  const h = actor.hospitalId,
    role = actor.role,
    uid = actor.id,
    { page, limit, search, parentId, id } = query;
  const [row] = await tx.$queryRaw<
    { total: number; items: FacilityDirectoryEntry[] }[]
  >`
    WITH wards AS (SELECT w.* FROM "Ward" w WHERE w."hospitalId"=${h}::uuid AND (${role}='HOSPITAL_ADMIN' OR (w."active" AND (${role}='DOCTOR' OR EXISTS (SELECT 1 FROM "WardNurseAssignment" n WHERE n."hospitalId"=w."hospitalId" AND n."wardId"=w."id" AND n."nurseId"=${uid}::uuid))))),
    rooms AS (SELECT r.* FROM "Room" r JOIN wards w ON w."id"=r."wardId" AND w."hospitalId"=r."hospitalId" WHERE ${role}='HOSPITAL_ADMIN' OR r."active"),
    beds AS (SELECT b.*,r."wardId",r."chargePerDay",(b."active" AND r."active" AND w."active") AS enabled,
      EXISTS (SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b."id" AND a."dischargedAt" IS NULL AND a."admittedAt"<=CURRENT_TIMESTAMP) AS occupied
      FROM "Bed" b JOIN rooms r ON r."id"=b."roomId" AND r."hospitalId"=b."hospitalId" JOIN wards w ON w."id"=r."wardId" AND w."hospitalId"=r."hospitalId"
      WHERE (${role}='HOSPITAL_ADMIN' OR b."active") AND (${role}<>'DOCTOR' OR EXISTS (SELECT 1 FROM "BedAllocation" a JOIN "PatientCareAssignment" c ON c."hospitalId"=a."hospitalId" AND c."patientId"=a."patientId" JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId" WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b."id" AND a."dischargedAt" IS NULL AND a."admittedAt"<=CURRENT_TIMESTAMP AND p."deletedAt" IS NULL AND c."staffId"=${uid}::uuid AND c."startsAt"<=CURRENT_TIMESTAMP AND (c."endsAt" IS NULL OR c."endsAt">CURRENT_TIMESTAMP)))),
    counts AS (SELECT "wardId",count(*) FILTER(WHERE enabled)::int AS total,count(*) FILTER(WHERE enabled AND occupied)::int AS occupied FROM beds GROUP BY "wardId"),
    room_counts AS (SELECT "roomId",count(*) FILTER(WHERE enabled)::int AS total,count(*) FILTER(WHERE enabled AND occupied)::int AS occupied FROM beds GROUP BY "roomId"),
    found AS (
      SELECT w."id",w."hospitalId",'WARD'::text AS kind,w."name",w."active",NULL::uuid AS "parentId",w."id" AS "wardId",NULL::text AS "chargePerDay",coalesce(c.total,0) AS "activeBeds",coalesce(c.occupied,0) AS "occupiedBeds",
      CASE WHEN ${role}='HOSPITAL_ADMIN' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',u."id",'name',u."name",'active',u."active") ORDER BY lower(u."name"),u."id"),'[]'::jsonb) FROM "WardNurseAssignment" n JOIN "User" u ON u."id"=n."nurseId" WHERE n."hospitalId"=w."hospitalId" AND n."wardId"=w."id" AND u."roleCode"='NURSE') ELSE '[]'::jsonb END AS nurses
      FROM wards w LEFT JOIN counts c ON c."wardId"=w."id" WHERE ${kind}='WARD' AND (${role}<>'DOCTOR' OR c.total>0)
      UNION ALL
      SELECT r."id",r."hospitalId",'ROOM',r."name",r."active",r."wardId",r."wardId",r."chargePerDay"::text,coalesce(c.total,0),coalesce(c.occupied,0),'[]'::jsonb FROM rooms r LEFT JOIN room_counts c ON c."roomId"=r."id" WHERE ${kind}='ROOM' AND (${role}<>'DOCTOR' OR c.total>0)
      UNION ALL
      SELECT b."id",b."hospitalId",'BED',b."name",b."active",b."roomId",b."wardId",b."chargePerDay"::text,b.enabled::int,(b.enabled AND b.occupied)::int,'[]'::jsonb FROM beds b WHERE ${kind}='BED'
    ),filtered AS (SELECT * FROM found WHERE (${parentId}::uuid IS NULL OR "parentId"=${parentId}::uuid) AND (${id ?? null}::uuid IS NULL OR "id"=${id ?? null}::uuid) AND position(lower(${search}) in lower(name))>0),
    selected AS (SELECT * FROM filtered ORDER BY lower(name),id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM filtered) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower(name),id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items,
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}
async function findFacility(
  tx: AuthTransaction,
  actor: CurrentUser,
  kind: FacilityKind,
  id: string,
) {
  const result = await listFacilities(tx, actor, kind, {
    page: 1,
    limit: 1,
    search: '',
    parentId: null,
    id,
  });
  return result.data[0] ?? missing();
}
async function parentActive(
  tx: AuthTransaction,
  h: string,
  kind: FacilityKind,
  parentId: string | null,
) {
  if (kind === 'WARD') return;
  if (!parentId) return missing();
  const rows =
    kind === 'ROOM'
      ? await tx.$queryRaw<
          { active: boolean }[]
        >`SELECT "active" FROM "Ward" WHERE "hospitalId"=${h}::uuid AND "id"=${parentId}::uuid`
      : await tx.$queryRaw<
          { active: boolean }[]
        >`SELECT r."active" AND w."active" AS active FROM "Room" r JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId" WHERE r."hospitalId"=${h}::uuid AND r."id"=${parentId}::uuid`;
  if (!rows[0]) return missing();
  if (!rows[0].active)
    conflict('FACILITY_PARENT_INACTIVE', 'Activate the parent facility first.');
}
async function uniqueName(
  tx: AuthTransaction,
  h: string,
  kind: FacilityKind,
  parent: string | null,
  name: string,
  id: string | null,
) {
  const [row] = await tx.$queryRaw<
    { used: boolean }[]
  >`SELECT CASE ${kind} WHEN 'WARD' THEN EXISTS (SELECT 1 FROM "Ward" WHERE "hospitalId"=${h}::uuid AND lower("name")=lower(${name}) AND (${id}::uuid IS NULL OR "id"<>${id}::uuid)) WHEN 'ROOM' THEN EXISTS (SELECT 1 FROM "Room" WHERE "hospitalId"=${h}::uuid AND "wardId"=${parent}::uuid AND lower("name")=lower(${name}) AND (${id}::uuid IS NULL OR "id"<>${id}::uuid)) ELSE EXISTS (SELECT 1 FROM "Bed" WHERE "hospitalId"=${h}::uuid AND "roomId"=${parent}::uuid AND lower("name")=lower(${name}) AND (${id}::uuid IS NULL OR "id"<>${id}::uuid)) END AS used`;
  if (!row || row.used)
    conflict(
      'FACILITY_NAME_EXISTS',
      'This name already exists in the selected directory.',
    );
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  kind: FacilityKind,
  id: string,
  action: string,
  context: AuditContext,
  nurseId?: string,
) {
  const entity = { WARD: 'Ward', ROOM: 'Room', BED: 'Bed' }[kind];
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},${entity},${id},${context.ip},${context.requestId},${JSON.stringify(nurseId ? { nurseId } : {})}::jsonb)`;
}
export async function createFacility(
  tx: AuthTransaction,
  actor: CurrentUser,
  kind: FacilityKind,
  input: FacilityMutation,
  context: AuditContext,
): Promise<FacilityDirectoryEntry> {
  if (!facilityScope(actor, kind, 'create') || !actor.hospitalId || !input.name)
    return missing();
  const h = actor.hospitalId,
    id = randomUUID(),
    parent = input.parentId ?? null;
  await facilityLock(tx, h);
  await parentActive(tx, h, kind, parent);
  await uniqueName(tx, h, kind, parent, input.name, null);
  const count =
    kind === 'WARD'
      ? await tx.$executeRaw`INSERT INTO "Ward" ("id","hospitalId","name","updatedAt") VALUES (${id}::uuid,${h}::uuid,${input.name},clock_timestamp()) ON CONFLICT DO NOTHING`
      : kind === 'ROOM'
        ? await tx.$executeRaw`INSERT INTO "Room" ("id","hospitalId","wardId","name","chargePerDay","updatedAt") VALUES (${id}::uuid,${h}::uuid,${parent}::uuid,${input.name},${input.chargePerDay}::decimal(14,2),clock_timestamp()) ON CONFLICT DO NOTHING`
        : await tx.$executeRaw`INSERT INTO "Bed" ("id","hospitalId","roomId","name","updatedAt") VALUES (${id}::uuid,${h}::uuid,${parent}::uuid,${input.name},clock_timestamp()) ON CONFLICT DO NOTHING`;
  if (count !== 1)
    conflict(
      'FACILITY_NAME_EXISTS',
      'This name already exists in the selected directory.',
    );
  await audit(tx, actor, h, kind, id, `${kind}_CREATED`, context);
  return findFacility(tx, actor, kind, id);
}
async function guardDeactivation(
  tx: AuthTransaction,
  h: string,
  kind: FacilityKind,
  id: string,
) {
  const [row] = await tx.$queryRaw<
    { used: boolean }[]
  >`SELECT (CASE ${kind} WHEN 'WARD' THEN EXISTS (SELECT 1 FROM "Room" WHERE "hospitalId"=${h}::uuid AND "wardId"=${id}::uuid AND "active") WHEN 'ROOM' THEN EXISTS (SELECT 1 FROM "Bed" WHERE "hospitalId"=${h}::uuid AND "roomId"=${id}::uuid AND "active") ELSE false END OR EXISTS (SELECT 1 FROM "BedAllocation" a JOIN "Bed" b ON b."hospitalId"=a."hospitalId" AND b."id"=a."bedId" JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId" WHERE a."hospitalId"=${h}::uuid AND a."dischargedAt" IS NULL AND CASE ${kind} WHEN 'WARD' THEN r."wardId"=${id}::uuid WHEN 'ROOM' THEN r."id"=${id}::uuid ELSE b."id"=${id}::uuid END)) AS used`;
  if (!row || row.used)
    conflict(
      'FACILITY_IN_USE',
      'Resolve open allocations and deactivate active children first.',
    );
}
export async function updateFacility(
  tx: AuthTransaction,
  actor: CurrentUser,
  kind: FacilityKind,
  id: string,
  input: FacilityMutation,
  context: AuditContext,
): Promise<FacilityDirectoryEntry> {
  if (!facilityScope(actor, kind, 'edit') || !actor.hospitalId || !isAuthId(id))
    return missing();
  const h = actor.hospitalId;
  await facilityLock(tx, h);
  const current = await findFacility(tx, actor, kind, id);
  if (input.addNurseId || input.removeNurseId) {
    if (kind !== 'WARD') return missing();
    await lockPatientIdentity(tx, h);
    const nurseId = input.addNurseId ?? input.removeNurseId;
    if (!nurseId) return missing();
    const exists = current.nurses.some((n) => n.id === nurseId);
    if (input.addNurseId) {
      if (exists) return current;
      if (!current.active || current.nurses.length >= 50)
        conflict(
          'WARD_ASSIGNMENT_UNAVAILABLE',
          'Activate the ward and keep at most 50 assigned nurses.',
        );
      const [n] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT u."id" FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE m."hospitalId"=${h}::uuid AND u."id"=${nurseId}::uuid AND u."roleCode"='NURSE' AND u."active" AND u."emailVerifiedAt" IS NOT NULL`;
      if (!n) return missing();
      await tx.$executeRaw`INSERT INTO "WardNurseAssignment" ("hospitalId","wardId","nurseId") VALUES (${h}::uuid,${id}::uuid,${nurseId}::uuid)`;
    } else {
      if (!exists) return current;
      await tx.$executeRaw`DELETE FROM "WardNurseAssignment" WHERE "hospitalId"=${h}::uuid AND "wardId"=${id}::uuid AND "nurseId"=${nurseId}::uuid`;
    }
    await audit(
      tx,
      actor,
      h,
      kind,
      id,
      input.addNurseId ? 'WARD_NURSE_ASSIGNED' : 'WARD_NURSE_REMOVED',
      context,
      nurseId,
    );
    return findFacility(tx, actor, kind, id);
  }
  const name = input.name ?? current.name,
    active = input.active ?? current.active,
    fee = input.chargePerDay ?? current.chargePerDay;
  if (
    name === current.name &&
    active === current.active &&
    fee === current.chargePerDay
  )
    return current;
  if (name !== current.name)
    await uniqueName(tx, h, kind, current.parentId, name, id);
  if (active && !current.active)
    await parentActive(tx, h, kind, current.parentId);
  if (!active && current.active) await guardDeactivation(tx, h, kind, id);
  const count =
    kind === 'WARD'
      ? await tx.$executeRaw`UPDATE "Ward" SET "name"=${name},"active"=${active},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`
      : kind === 'ROOM'
        ? await tx.$executeRaw`UPDATE "Room" SET "name"=${name},"active"=${active},"chargePerDay"=${fee}::decimal(14,2),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`
        : await tx.$executeRaw`UPDATE "Bed" SET "name"=${name},"active"=${active},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid`;
  if (count !== 1) return missing();
  await audit(
    tx,
    actor,
    h,
    kind,
    id,
    `${kind}_${current.active === active ? 'UPDATED' : active ? 'REACTIVATED' : 'DEACTIVATED'}`,
    context,
  );
  return findFacility(tx, actor, kind, id);
}
