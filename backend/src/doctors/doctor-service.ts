import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  DoctorAdminSummary,
  DoctorSummary,
  DoctorInput,
  DoctorUpdate,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError } from '../auth/http-policy';
import { doctorScope, type DoctorQuery } from './doctor-policy';

function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function conflict(code: string, message: string): never {
  throw new AuthHttpError(409, code, message);
}
function publicProfile(row: DoctorAdminSummary): DoctorSummary {
  return {
    id: row.id,
    name: row.name,
    specialisation: row.specialisation,
    departmentIds: row.departmentIds,
    consultationFee: row.consultationFee,
    active: row.active,
  };
}
function adminProfile(row: DoctorAdminSummary): DoctorAdminSummary {
  return {
    ...publicProfile(row),
    hospitalId: row.hospitalId,
    userId: row.userId,
    accountActive: row.accountActive,
    staffDepartments: row.staffDepartments.map(({ id, name, active }) => ({
      id,
      name,
      active,
    })),
  };
}
export async function listDoctors(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: DoctorQuery,
): Promise<ApiPage<DoctorSummary | DoctorAdminSummary>> {
  const scope = doctorScope(actor, 'GET /doctors', query.hospitalId);
  if (!scope) missing();
  const { hospitalId, admin } = scope,
    { page, limit, search, specialisation, departmentId } = query;
  const [row] = await tx.$queryRaw<
    { total: number; items: DoctorAdminSummary[] }[]
  >`
    WITH found AS (
      SELECT d."id",d."hospitalId",d."userId",u."name",d."specialisation",d."consultationFee"::text AS "consultationFee",d."active",
        (u."active" AND u."emailVerifiedAt" IS NOT NULL) AS "accountActive",
        ARRAY(SELECT x."departmentId"::text FROM "DoctorDepartment" x JOIN "Department" p ON p."hospitalId"=x."hospitalId" AND p."id"=x."departmentId" WHERE x."hospitalId"=d."hospitalId" AND x."doctorId"=d."id" AND (${admin}::boolean OR (p."active" AND EXISTS(SELECT 1 FROM "StaffDepartment" sd WHERE sd."hospitalId"=x."hospitalId" AND sd."departmentId"=x."departmentId" AND sd."userId"=d."userId"))) ORDER BY x."departmentId") AS "departmentIds",
        (SELECT coalesce(jsonb_agg(jsonb_build_object('id',p."id",'name',p."name",'active',p."active") ORDER BY p."id"),'[]'::jsonb) FROM "StaffDepartment" s JOIN "Department" p ON p."hospitalId"=s."hospitalId" AND p."id"=s."departmentId" WHERE s."hospitalId"=d."hospitalId" AND s."userId"=d."userId") AS "staffDepartments"
      FROM "Doctor" d JOIN "User" u ON u."id"=d."userId" JOIN "Hospital" h ON h."id"=d."hospitalId"
      WHERE d."deletedAt" IS NULL AND u."roleCode"='DOCTOR' AND (${hospitalId}::uuid IS NULL OR d."hospitalId"=${hospitalId}::uuid)
      AND (${admin}::boolean OR (d."active" AND u."active" AND u."emailVerifiedAt" IS NOT NULL AND h."status"='VERIFIED'
        AND EXISTS (SELECT 1 FROM "HospitalMembership" m WHERE m."hospitalId"=d."hospitalId" AND m."userId"=d."userId")
        AND EXISTS (SELECT 1 FROM "DoctorDepartment" x JOIN "Department" p ON p."hospitalId"=x."hospitalId" AND p."id"=x."departmentId" JOIN "StaffDepartment" sd ON sd."hospitalId"=x."hospitalId" AND sd."departmentId"=x."departmentId" AND sd."userId"=d."userId" WHERE x."hospitalId"=d."hospitalId" AND x."doctorId"=d."id" AND p."active")))
      AND (position(lower(${search}) in lower(u."name"))>0 OR position(lower(${search}) in lower(d."specialisation"))>0)
      AND position(lower(${specialisation}) in lower(d."specialisation"))>0
      AND (${departmentId}::uuid IS NULL OR EXISTS (SELECT 1 FROM "DoctorDepartment" x JOIN "Department" p ON p."hospitalId"=x."hospitalId" AND p."id"=x."departmentId" WHERE x."hospitalId"=d."hospitalId" AND x."doctorId"=d."id" AND x."departmentId"=${departmentId}::uuid AND (${admin}::boolean OR (p."active" AND EXISTS(SELECT 1 FROM "StaffDepartment" sd WHERE sd."hospitalId"=x."hospitalId" AND sd."departmentId"=x."departmentId" AND sd."userId"=d."userId")))))
    ), selected AS (SELECT * FROM found ORDER BY lower(name),id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower(name),id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items.map((item) =>
      admin ? adminProfile(item) : publicProfile(item),
    ),
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}
async function lockAccount(
  tx: AuthTransaction,
  hospitalId: string,
  userId: string,
) {
  // Same lock order as staff updates and invitation activation: user, hospital, department namespace.
  const [account] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT u."id" FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."id"=${userId}::uuid AND m."hospitalId"=${hospitalId}::uuid AND u."roleCode"='DOCTOR' FOR UPDATE OF u`;
  if (!account) missing();
  const [hospital] = await tx.$queryRaw<
    { status: string }[]
  >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${hospitalId}::uuid FOR SHARE`;
  if (!hospital) missing();
  if (hospital.status !== 'VERIFIED')
    conflict('HOSPITAL_NOT_VERIFIED', 'Hospital must be verified.');
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text,94672777::bigint))`;
}
async function readProfile(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
): Promise<DoctorAdminSummary> {
  const [row] = await tx.$queryRaw<DoctorAdminSummary[]>`
    SELECT d."id",d."hospitalId",d."userId",u."name",d."specialisation",d."consultationFee"::text AS "consultationFee",d."active",(u."active" AND u."emailVerifiedAt" IS NOT NULL) AS "accountActive",
    ARRAY(SELECT x."departmentId"::text FROM "DoctorDepartment" x WHERE x."hospitalId"=d."hospitalId" AND x."doctorId"=d."id" ORDER BY x."departmentId") AS "departmentIds",
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id',p."id",'name',p."name",'active',p."active") ORDER BY p."id"),'[]'::jsonb) FROM "StaffDepartment" s JOIN "Department" p ON p."hospitalId"=s."hospitalId" AND p."id"=s."departmentId" WHERE s."hospitalId"=d."hospitalId" AND s."userId"=d."userId") AS "staffDepartments"
    FROM "Doctor" d JOIN "User" u ON u."id"=d."userId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."id"=${id}::uuid AND d."deletedAt" IS NULL AND u."roleCode"='DOCTOR'`;
  if (!row) missing();
  return adminProfile(row);
}
async function validateDepartments(
  tx: AuthTransaction,
  hospitalId: string,
  userId: string,
  ids: string[],
) {
  if (!ids.length)
    conflict(
      'DOCTOR_DEPARTMENT_UNAVAILABLE',
      'Assign at least one active staff department.',
    );
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT p."id" FROM "Department" p JOIN "StaffDepartment" s ON s."hospitalId"=p."hospitalId" AND s."departmentId"=p."id" WHERE p."hospitalId"=${hospitalId}::uuid AND s."userId"=${userId}::uuid AND p."active" ORDER BY p."id" FOR SHARE OF p`;
  if (!ids.every((id) => rows.some((row) => row.id === id)))
    conflict(
      'DOCTOR_DEPARTMENT_UNAVAILABLE',
      'Choose active departments assigned to this doctor account.',
    );
}
async function addDepartments(
  tx: AuthTransaction,
  hospitalId: string,
  doctorId: string,
  ids: string[],
) {
  for (const id of ids)
    await tx.$executeRaw`INSERT INTO "DoctorDepartment" ("id","hospitalId","doctorId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${doctorId}::uuid,${id}::uuid,clock_timestamp())`;
}
async function revoke(tx: AuthTransaction, userId: string) {
  await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "userId"=${userId}::uuid AND "revokedAt" IS NULL`;
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${action},'Doctor',${id},${context.ip},${context.requestId})`;
}
export async function createDoctor(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: DoctorInput,
  context: AuditContext,
): Promise<DoctorAdminSummary> {
  const scope = doctorScope(actor, 'POST /doctors', null);
  if (!scope?.hospitalId || !isAuthId(input.userId)) missing();
  const hospitalId = scope.hospitalId;
  await lockAccount(tx, hospitalId, input.userId);
  await validateDepartments(tx, hospitalId, input.userId, input.departmentIds);
  const id = randomUUID();
  const inserted = await tx.$queryRaw<
    { id: string }[]
  >`INSERT INTO "Doctor" ("id","hospitalId","userId","specialisation","consultationFee","active","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${input.userId}::uuid,${input.specialisation},${input.consultationFee}::decimal(14,2),true,clock_timestamp()) ON CONFLICT ("hospitalId","userId") DO NOTHING RETURNING "id"`;
  if (!inserted.length)
    conflict(
      'DOCTOR_PROFILE_EXISTS',
      'This staff account already has a doctor profile.',
    );
  await addDepartments(tx, hospitalId, id, input.departmentIds);
  await revoke(tx, input.userId);
  await audit(tx, actor, hospitalId, id, 'DOCTOR_PROFILE_CREATED', context);
  return readProfile(tx, hospitalId, id);
}
export async function updateDoctor(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: DoctorUpdate,
  context: AuditContext,
): Promise<DoctorAdminSummary> {
  const scope = doctorScope(actor, 'PATCH /doctors/:id', null);
  if (!scope?.hospitalId || !isAuthId(id)) missing();
  const hospitalId = scope.hospitalId;
  const [target] = await tx.$queryRaw<
    { userId: string }[]
  >`SELECT "userId" FROM "Doctor" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "deletedAt" IS NULL`;
  if (!target) missing();
  await lockAccount(tx, hospitalId, target.userId);
  const row = await readProfile(tx, hospitalId, id);
  const ids = input.departmentIds ?? row.departmentIds;
  const removed = row.departmentIds.filter((dept) => !ids.includes(dept));
  const added = ids.filter((dept) => !row.departmentIds.includes(dept));
  const assignmentsChanged = removed.length > 0 || added.length > 0;
  const active = input.active ?? row.active,
    specialisation = input.specialisation ?? row.specialisation,
    fee = input.consultationFee ?? row.consultationFee;
  if (
    !assignmentsChanged &&
    active === row.active &&
    specialisation === row.specialisation &&
    fee === row.consultationFee
  )
    return row;
  if (assignmentsChanged || (active && !row.active))
    await validateDepartments(tx, hospitalId, row.userId, ids);
  if (!active && row.active) {
    const [dependency] = await tx.$queryRaw<
      { used: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "deletedAt" IS NULL AND "status" IN ('PENDING','CONFIRMED','IN_PROGRESS')) AS used`;
    if (!dependency || dependency.used)
      conflict(
        'DOCTOR_PROFILE_IN_USE',
        'Resolve open appointments before deactivating this profile.',
      );
  }
  for (const dept of removed) {
    const [dependency] = await tx.$queryRaw<
      { used: boolean }[]
    >`SELECT (EXISTS(SELECT 1 FROM "DoctorAvailability" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "departmentId"=${dept}::uuid) OR EXISTS(SELECT 1 FROM "AppointmentSlot" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "departmentId"=${dept}::uuid) OR EXISTS(SELECT 1 FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "departmentId"=${dept}::uuid)) AS used`;
    if (!dependency || dependency.used)
      conflict(
        'DOCTOR_DEPARTMENT_IN_USE',
        'Department has linked schedules, slots or appointment history. Preserve the assignment.',
      );
  }
  for (const dept of removed)
    await tx.$executeRaw`DELETE FROM "DoctorDepartment" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "departmentId"=${dept}::uuid`;
  await addDepartments(tx, hospitalId, id, added);
  await tx.$executeRaw`UPDATE "Doctor" SET "specialisation"=${specialisation},"consultationFee"=${fee}::decimal(14,2),"active"=${active},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid`;
  if (assignmentsChanged || active !== row.active) await revoke(tx, row.userId);
  await audit(
    tx,
    actor,
    hospitalId,
    id,
    active !== row.active
      ? active
        ? 'DOCTOR_PROFILE_ENABLED'
        : 'DOCTOR_PROFILE_DISABLED'
      : 'DOCTOR_PROFILE_UPDATED',
    context,
  );
  return readProfile(tx, hospitalId, id);
}
