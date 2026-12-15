import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  Department,
  DepartmentInput,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { departmentScope, type DepartmentQuery } from './department-policy';

const missing = (): never => {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
};
const duplicate = (): never => {
  throw new AuthHttpError(
    409,
    'DEPARTMENT_NAME_EXISTS',
    'A department with this name already exists.',
  );
};
async function hospital(tx: AuthTransaction, id: string, write: boolean) {
  // Same lock mode as AccountAuth. Do not upgrade its tenant FOR SHARE lock.
  const [row] = await tx.$queryRaw<
    { status: string }[]
  >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${id}::uuid FOR SHARE`;
  if (!row) missing();
  if (write && row.status !== 'VERIFIED')
    throw new AuthHttpError(
      409,
      'HOSPITAL_NOT_VERIFIED',
      'Hospital must be verified.',
    );
}
async function writeLock(tx: AuthTransaction, hospitalId: string) {
  // Serializes department name uniqueness (including case variants) across API writers.
  // Future staff/doctor/booking writes must lock selected active department rows before assignment.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text, 94672777::bigint))`;
}
async function uniqueName(
  tx: AuthTransaction,
  hospitalId: string,
  name: string,
  exclude: string | null,
) {
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Department" WHERE "hospitalId"=${hospitalId}::uuid AND lower("name")=lower(${name}) AND (${exclude}::uuid IS NULL OR "id"<>${exclude}::uuid) LIMIT 1`;
  if (row) duplicate();
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${action},'Department',${id},${context.ip},${context.requestId})`;
}
export async function listDepartments(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  query: DepartmentQuery,
): Promise<ApiPage<Department>> {
  if (!departmentScope(actor, hospitalId, 'read')) missing();
  await hospital(tx, hospitalId, false);
  const { page, limit, search, active } = query;
  const [row] = await tx.$queryRaw<{ total: number; items: Department[] }[]>`
    WITH found AS (SELECT "id","hospitalId","name","active","consultationFee"::text AS "consultationFee" FROM "Department" WHERE "hospitalId"=${hospitalId}::uuid AND (${active}::boolean IS NULL OR "active"=${active}::boolean) AND position(lower(${search}) in lower("name"))>0),
    selected AS (SELECT * FROM found ORDER BY lower(name),id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower(name),id),'[]'::jsonb) AS items FROM selected`;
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
export async function createDepartment(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  input: DepartmentInput,
  context: AuditContext,
): Promise<Department> {
  if (!departmentScope(actor, hospitalId, 'create')) missing();
  await hospital(tx, hospitalId, true);
  await writeLock(tx, hospitalId);
  await uniqueName(tx, hospitalId, input.name, null);
  const id = randomUUID();
  const [row] = await tx.$queryRaw<
    Department[]
  >`INSERT INTO "Department" ("id","hospitalId","name","consultationFee","active","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${input.name},${input.consultationFee ?? '0.00'}::decimal(14,2),${input.active ?? true},clock_timestamp()) ON CONFLICT ("hospitalId","name") DO NOTHING RETURNING "id","hospitalId","name","active","consultationFee"::text AS "consultationFee"`;
  if (!row) duplicate();
  await audit(tx, actor, hospitalId, id, 'DEPARTMENT_CREATED', context);
  return row;
}
export async function updateDepartment(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: Partial<DepartmentInput>,
  context: AuditContext,
): Promise<Department> {
  const hospitalId = actor.hospitalId;
  if (
    !hospitalId ||
    !isAuthId(id) ||
    !departmentScope(actor, hospitalId, 'edit')
  )
    return missing();
  await hospital(tx, hospitalId, true);
  await writeLock(tx, hospitalId);
  const [current] = await tx.$queryRaw<
    Department[]
  >`SELECT "id","hospitalId","name","active","consultationFee"::text AS "consultationFee" FROM "Department" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid FOR UPDATE`;
  if (!current) return missing();
  const name = input.name ?? current.name,
    fee = input.consultationFee ?? current.consultationFee,
    active = input.active ?? current.active;
  if (
    name === current.name &&
    fee === current.consultationFee &&
    active === current.active
  )
    return current;
  if (name !== current.name) await uniqueName(tx, hospitalId, name, id);
  if (current.active && !active) {
    // Preserve history and existing references; active assignments and open encounters must be resolved first.
    const [dependency] = await tx.$queryRaw<{ used: boolean }[]>`SELECT (
      EXISTS (SELECT 1 FROM "StaffDepartment" s JOIN "User" u ON u."id"=s."userId" WHERE s."hospitalId"=${hospitalId}::uuid AND s."departmentId"=${id}::uuid AND u."active") OR
      EXISTS (SELECT 1 FROM "DoctorDepartment" d JOIN "Doctor" p ON p."hospitalId"=d."hospitalId" AND p."id"=d."doctorId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."departmentId"=${id}::uuid AND p."active" AND p."deletedAt" IS NULL) OR
      EXISTS (SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND a."departmentId"=${id}::uuid AND a."deletedAt" IS NULL AND a."status" IN ('PENDING','CONFIRMED','IN_PROGRESS'))
      ) AS used`;
    if (!dependency || dependency.used)
      throw new AuthHttpError(
        409,
        'DEPARTMENT_IN_USE',
        'Resolve active assignments and open appointments before deactivation.',
      );
  }
  const [row] = await tx.$queryRaw<
    Department[]
  >`UPDATE "Department" SET "name"=${name},"consultationFee"=${fee}::decimal(14,2),"active"=${active},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid RETURNING "id","hospitalId","name","active","consultationFee"::text AS "consultationFee"`;
  if (!row) return missing();
  await audit(
    tx,
    actor,
    hospitalId,
    id,
    current.active === active
      ? 'DEPARTMENT_UPDATED'
      : active
        ? 'DEPARTMENT_REACTIVATED'
        : 'DEPARTMENT_DEACTIVATED',
    context,
  );
  return row;
}
