import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  ProvisionStaffInput,
  StaffRole,
  StaffSummary,
  StaffUpdate,
} from '@medcore/types';
import type {
  AuthTransaction,
  ChallengeDelivery,
} from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId, newOpaqueSecret } from '../auth/auth-secrets';
import { AuthHttpError } from '../auth/http-policy';
import { activationState } from '../hospitals/admin-policy';
import { staffScope, type StaffQuery } from './staff-policy';

interface StaffRow {
  id: string;
  hospitalId: string;
  name: string;
  email: string;
  phone: string | null;
  role: StaffRole;
  active: boolean;
  emailVerifiedAt: Date | null;
  passwordChangedAt: Date | null;
  labApprovalAllowed: boolean;
  departmentIds: string[];
  departments: StaffSummary['departments'];
}
interface Dependencies {
  hashPassword: (password: string) => Promise<string>;
  issueInvitation: (
    tx: AuthTransaction,
    id: string,
  ) => Promise<ChallengeDelivery | null>;
  ensureDelivery: (email: string) => void;
}
interface StaffResult {
  user: StaffSummary;
  delivery: ChallengeDelivery | null;
}
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function conflict(code: string, message: string): never {
  throw new AuthHttpError(409, code, message);
}
function project(row: StaffRow): StaffSummary {
  return {
    id: row.id,
    hospitalId: row.hospitalId,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    active: row.active,
    activation: activationState(row),
    labApprovalAllowed: row.labApprovalAllowed,
    departmentIds: [...row.departmentIds].sort(),
    departments: [...row.departments].sort((a, b) => a.id.localeCompare(b.id)),
  };
}
async function verified(tx: AuthTransaction, hospitalId: string) {
  const [hospital] = await tx.$queryRaw<
    { status: string }[]
  >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${hospitalId}::uuid FOR SHARE`;
  if (!hospital) missing();
  if (hospital.status !== 'VERIFIED')
    conflict('HOSPITAL_NOT_VERIFIED', 'Hospital must be verified.');
}
async function departmentLock(tx: AuthTransaction, hospitalId: string) {
  // Same namespace as department edit/deactivation; target user lock must already be held for edits.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text, 94672777::bigint))`;
}
async function validateDepartments(
  tx: AuthTransaction,
  hospitalId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<
    StaffSummary['departments']
  >`SELECT "id","name","active" FROM "Department" WHERE "hospitalId"=${hospitalId}::uuid AND "active" AND "id" IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) ORDER BY "id" FOR SHARE`;
  if (rows.length !== ids.length)
    conflict(
      'STAFF_DEPARTMENT_UNAVAILABLE',
      'Select active departments from this hospital.',
    );
  return rows;
}
async function replaceDepartments(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
  ids: string[],
) {
  await tx.$executeRaw`DELETE FROM "StaffDepartment" WHERE "hospitalId"=${hospitalId}::uuid AND "userId"=${id}::uuid AND "departmentId" NOT IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
  for (const departmentId of ids)
    await tx.$executeRaw`INSERT INTO "StaffDepartment" ("id","hospitalId","userId","departmentId","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${id}::uuid,${departmentId}::uuid,clock_timestamp()) ON CONFLICT ("hospitalId","userId","departmentId") DO NOTHING`;
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${action},'User',${id},${context.ip},${context.requestId})`;
}
async function revoke(tx: AuthTransaction, id: string, challenges: boolean) {
  await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "revokedAt" IS NULL`;
  if (challenges)
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "consumedAt" IS NULL`;
}
async function invite(tx: AuthTransaction, deps: Dependencies, id: string) {
  const delivery = await deps.issueInvitation(tx, id);
  if (!delivery)
    throw new AuthHttpError(
      429,
      'CHALLENGE_UNAVAILABLE',
      'Invitation unavailable or rate limited. Try again later.',
    );
  return delivery;
}
async function lockStaff(tx: AuthTransaction, hospitalId: string, id: string) {
  const [row] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT u."id" FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."id"=${id}::uuid AND m."hospitalId"=${hospitalId}::uuid AND u."roleCode" IN ('DOCTOR','NURSE','RECEPTIONIST','LAB_TECHNICIAN','PHARMACIST','ACCOUNTANT') FOR UPDATE OF u`;
  if (!row) missing();
}
async function readStaff(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
): Promise<StaffRow> {
  const [row] = await tx.$queryRaw<
    StaffRow[]
  >`SELECT u."id",m."hospitalId",u."name",u."email",u."phone",u."roleCode"::text AS role,u."active",u."emailVerifiedAt",u."passwordChangedAt",m."labApprovalAllowed",ARRAY(SELECT s."departmentId"::text FROM "StaffDepartment" s WHERE s."hospitalId"=m."hospitalId" AND s."userId"=u."id" ORDER BY s."departmentId") AS "departmentIds",(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d."id",'name',d."name",'active',d."active") ORDER BY d."id"),'[]'::jsonb) FROM "StaffDepartment" s JOIN "Department" d ON d."hospitalId"=s."hospitalId" AND d."id"=s."departmentId" WHERE s."hospitalId"=m."hospitalId" AND s."userId"=u."id") AS departments FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."id"=${id}::uuid AND m."hospitalId"=${hospitalId}::uuid AND u."roleCode" IN ('DOCTOR','NURSE','RECEPTIONIST','LAB_TECHNICIAN','PHARMACIST','ACCOUNTANT')`;
  if (!row) missing();
  return row;
}
export async function listStaff(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: StaffQuery,
): Promise<ApiPage<StaffSummary>> {
  const scope = staffScope(actor, 'GET /staff', query.hospitalId);
  if (!scope) missing();
  const { hospitalId } = scope,
    { page, limit, search, role } = query;
  const [row] = await tx.$queryRaw<{ total: number; items: StaffSummary[] }[]>`
    WITH found AS (SELECT u."id",m."hospitalId",u."name",u."email",u."phone",u."roleCode"::text AS role,u."active",m."labApprovalAllowed",
      CASE WHEN u."active" THEN 'ACTIVE' WHEN u."emailVerifiedAt" IS NULL AND u."passwordChangedAt" IS NULL THEN 'UNACTIVATED' ELSE 'DISABLED' END AS activation,
      ARRAY(SELECT s."departmentId"::text FROM "StaffDepartment" s WHERE s."hospitalId"=m."hospitalId" AND s."userId"=u."id" ORDER BY s."departmentId") AS "departmentIds",(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d."id",'name',d."name",'active',d."active") ORDER BY d."id"),'[]'::jsonb) FROM "StaffDepartment" s JOIN "Department" d ON d."hospitalId"=s."hospitalId" AND d."id"=s."departmentId" WHERE s."hospitalId"=m."hospitalId" AND s."userId"=u."id") AS departments
      FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."roleCode" IN ('DOCTOR','NURSE','RECEPTIONIST','LAB_TECHNICIAN','PHARMACIST','ACCOUNTANT')
      AND (${hospitalId}::uuid IS NULL OR m."hospitalId"=${hospitalId}::uuid) AND (${role}::"RoleCode" IS NULL OR u."roleCode"=${role}::"RoleCode") AND (position(lower(${search}) in lower(u."name"))>0 OR position(lower(${search}) in lower(u."email"))>0)),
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
export async function provisionStaff(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: ProvisionStaffInput,
  context: AuditContext,
  deps: Dependencies,
): Promise<StaffResult> {
  const scope = staffScope(actor, 'POST /staff', null);
  if (!scope?.hospitalId) missing();
  const hospitalId = scope.hospitalId,
    ids = input.departmentIds ?? [],
    lab = input.labApprovalAllowed ?? false;
  await verified(tx, hospitalId);
  await departmentLock(tx, hospitalId);
  const departments = await validateDepartments(tx, hospitalId, ids);
  deps.ensureDelivery(input.email);
  const id = randomUUID(),
    hash = await deps.hashPassword(`Aa7!${newOpaqueSecret()}`);
  const inserted = await tx.$queryRaw<
    { id: string }[]
  >`INSERT INTO "User" ("id","name","email","phone","passwordHash","roleCode","active","updatedAt") VALUES (${id}::uuid,${input.name},${input.email},${input.phone ?? null},${hash},${input.role}::"RoleCode",false,clock_timestamp()) ON CONFLICT ("email") DO NOTHING RETURNING "id"`;
  if (!inserted.length)
    conflict(
      'STAFF_EMAIL_UNAVAILABLE',
      'Staff account could not be provisioned with this email.',
    );
  await tx.$executeRaw`INSERT INTO "HospitalMembership" ("hospitalId","userId","labApprovalAllowed","updatedAt") VALUES (${hospitalId}::uuid,${id}::uuid,${lab},clock_timestamp())`;
  await replaceDepartments(tx, hospitalId, id, ids);
  const delivery = await invite(tx, deps, id);
  await audit(tx, actor, hospitalId, id, 'STAFF_PROVISIONED', context);
  return {
    user: project({
      id,
      hospitalId,
      name: input.name,
      email: input.email,
      phone: input.phone ?? null,
      role: input.role,
      active: false,
      emailVerifiedAt: null,
      passwordChangedAt: null,
      labApprovalAllowed: lab,
      departmentIds: ids,
      departments,
    }),
    delivery,
  };
}
export async function updateStaff(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: StaffUpdate,
  context: AuditContext,
  deps: Dependencies,
): Promise<StaffResult> {
  const scope = staffScope(actor, 'PATCH /staff/:id', null);
  if (!scope?.hospitalId || !isAuthId(id)) missing();
  const hospitalId = scope.hospitalId;
  await lockStaff(tx, hospitalId, id);
  await verified(tx, hospitalId);
  await departmentLock(tx, hospitalId);
  const row = await readStaff(tx, hospitalId, id);
  if (input.active !== undefined) {
    if (input.active) {
      if (row.active) return { user: project(row), delivery: null };
      await validateDepartments(tx, hospitalId, row.departmentIds);
      if (activationState(row) === 'UNACTIVATED') {
        deps.ensureDelivery(row.email);
        const delivery = await invite(tx, deps, id);
        await audit(
          tx,
          actor,
          hospitalId,
          id,
          'STAFF_INVITATION_REISSUED',
          context,
        );
        return { user: project(row), delivery };
      }
      if (!row.emailVerifiedAt)
        conflict(
          'STAFF_ACTIVATION_REQUIRED',
          'Staff email verification is required.',
        );
    }
    await revoke(tx, id, true);
    await tx.$executeRaw`UPDATE "User" SET "active"=${input.active},"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid`;
    await audit(
      tx,
      actor,
      hospitalId,
      id,
      input.active
        ? 'STAFF_ENABLED'
        : activationState(row) === 'UNACTIVATED'
          ? 'STAFF_INVITATION_CANCELLED'
          : 'STAFF_DISABLED',
      context,
    );
    return { user: project({ ...row, active: input.active }), delivery: null };
  }
  const role = input.role ?? row.role,
    name = input.name ?? row.name,
    phone = input.phone === undefined ? row.phone : input.phone || null;
  const lab =
      input.labApprovalAllowed ??
      (role === 'LAB_TECHNICIAN' && row.labApprovalAllowed),
    ids = input.departmentIds ?? row.departmentIds;
  if (lab && role !== 'LAB_TECHNICIAN')
    conflict(
      'LAB_APPROVAL_ROLE_REQUIRED',
      'Lab approval requires the laboratory role.',
    );
  const roleChanged = role !== row.role,
    phoneChanged = phone !== row.phone,
    assignmentChanged =
      JSON.stringify(ids) !== JSON.stringify(row.departmentIds);
  const accessChanged =
    roleChanged || assignmentChanged || lab !== row.labApprovalAllowed;
  if (!accessChanged && name === row.name && !phoneChanged)
    return { user: project(row), delivery: null };
  if (roleChanged) {
    // Preserve linked doctor identity and clinical ownership. Review role changes on inactive accounts only.
    if (row.active)
      conflict(
        'STAFF_DISABLE_BEFORE_ROLE_CHANGE',
        'Disable staff before changing the role.',
      );
    const [linked] = await tx.$queryRaw<
      { used: boolean }[]
    >`SELECT (EXISTS (SELECT 1 FROM "Doctor" WHERE "hospitalId"=${hospitalId}::uuid AND "userId"=${id}::uuid) OR EXISTS (SELECT 1 FROM "PatientCareAssignment" WHERE "hospitalId"=${hospitalId}::uuid AND "staffId"=${id}::uuid AND ("endsAt" IS NULL OR "endsAt">clock_timestamp())) OR EXISTS (SELECT 1 FROM "WardNurseAssignment" WHERE "hospitalId"=${hospitalId}::uuid AND "nurseId"=${id}::uuid)) AS used`;
    if (!linked || linked.used)
      conflict(
        'STAFF_ROLE_IN_USE',
        'Resolve linked doctor profiles, ward assignments and active care assignments before changing roles.',
      );
  }
  const departments = assignmentChanged
    ? await validateDepartments(tx, hospitalId, ids)
    : row.departments;
  if (assignmentChanged && row.role === 'DOCTOR') {
    const linked = await tx.$queryRaw<
      { departmentId: string }[]
    >`SELECT x."departmentId" FROM "DoctorDepartment" x JOIN "Doctor" d ON d."hospitalId"=x."hospitalId" AND d."id"=x."doctorId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."userId"=${id}::uuid`;
    if (linked.some((item) => !ids.includes(item.departmentId)))
      conflict(
        'STAFF_DOCTOR_DEPARTMENT_IN_USE',
        'Update the linked doctor profile before removing its staff department.',
      );
  }
  // Clear an obsolete lab grant before moving away from the laboratory role.
  if (row.labApprovalAllowed && role !== 'LAB_TECHNICIAN')
    await tx.$executeRaw`UPDATE "HospitalMembership" SET "labApprovalAllowed"=false,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "userId"=${id}::uuid`;
  await tx.$executeRaw`UPDATE "User" SET "name"=${name},"phone"=${phone},"roleCode"=${role}::"RoleCode","phoneVerifiedAt"=CASE WHEN ${phoneChanged} THEN NULL ELSE "phoneVerifiedAt" END,"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid`;
  if (
    lab !== row.labApprovalAllowed &&
    !(row.labApprovalAllowed && role !== 'LAB_TECHNICIAN')
  )
    await tx.$executeRaw`UPDATE "HospitalMembership" SET "labApprovalAllowed"=${lab},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "userId"=${id}::uuid`;
  if (assignmentChanged) await replaceDepartments(tx, hospitalId, id, ids);
  await revoke(tx, id, accessChanged);
  if (phoneChanged && !accessChanged)
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "purpose"='PHONE_VERIFICATION' AND "consumedAt" IS NULL`;
  await audit(
    tx,
    actor,
    hospitalId,
    id,
    accessChanged ? 'STAFF_ACCESS_UPDATED' : 'STAFF_UPDATED',
    context,
  );
  return {
    user: project({
      ...row,
      role,
      name,
      phone,
      labApprovalAllowed: lab,
      departmentIds: ids,
      departments,
    }),
    delivery: null,
  };
}
