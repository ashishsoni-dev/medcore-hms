import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  HospitalAdminSummary,
  HospitalAdminUpdate,
  ProvisionAdminInput,
} from '@medcore/types';
import type {
  AuthTransaction,
  ChallengeDelivery,
} from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { isAuthId, newOpaqueSecret } from '../auth/auth-secrets';
import { AuthHttpError } from '../auth/http-policy';
import { activationState, isPlatformAdmin } from './admin-policy';

interface AdminRow {
  id: string;
  hospitalId: string;
  name: string;
  email: string;
  phone: string | null;
  active: boolean;
  emailVerifiedAt: Date | null;
  passwordChangedAt: Date | null;
}
interface AdminDependencies {
  hashPassword: (password: string) => Promise<string>;
  issueInvitation: (
    tx: AuthTransaction,
    userId: string,
  ) => Promise<ChallengeDelivery | null>;
  ensureDelivery: (email: string) => void;
}
interface AdminResult {
  user: HospitalAdminSummary;
  delivery: ChallengeDelivery | null;
}
function platform(actor: CurrentUser, hospitalId: string) {
  if (!isPlatformAdmin(actor))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(hospitalId))
    throw new AuthHttpError(400, 'VALIDATION_ERROR', 'Invalid request.');
}
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
async function hospitalStatus(tx: AuthTransaction, id: string) {
  const [hospital] = await tx.$queryRaw<
    { status: string }[]
  >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${id}::uuid FOR SHARE`;
  if (!hospital) missing();
  return hospital.status;
}
function verified(status: string) {
  if (status !== 'VERIFIED')
    throw new AuthHttpError(
      409,
      'HOSPITAL_NOT_VERIFIED',
      'Verify the hospital before provisioning or enabling an administrator.',
    );
}
function project(row: AdminRow): HospitalAdminSummary {
  return {
    id: row.id,
    hospitalId: row.hospitalId,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: 'HOSPITAL_ADMIN',
    active: row.active,
    activation: activationState(row),
  };
}
async function readAdmin(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
): Promise<AdminRow> {
  // Match account-auth lock order: target User first, then hospital FOR SHARE.
  const [row] = await tx.$queryRaw<
    AdminRow[]
  >`SELECT u."id",m."hospitalId",u."name",u."email",u."phone",u."active",u."emailVerifiedAt",u."passwordChangedAt" FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE u."id"=${id}::uuid AND m."hospitalId"=${hospitalId}::uuid AND u."roleCode"='HOSPITAL_ADMIN' FOR UPDATE OF u`;
  if (!row) missing();
  return row;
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
async function invite(
  tx: AuthTransaction,
  deps: AdminDependencies,
  id: string,
) {
  const delivery = await deps.issueInvitation(tx, id);
  if (!delivery)
    throw new AuthHttpError(
      429,
      'CHALLENGE_UNAVAILABLE',
      'Invitation unavailable or rate limited. Try again later.',
    );
  return delivery;
}
export async function listHospitalAdmins(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  page: number,
): Promise<ApiPage<HospitalAdminSummary>> {
  platform(actor, hospitalId);
  if (!Number.isInteger(page) || page < 1 || page > 100000)
    throw new AuthHttpError(400, 'VALIDATION_ERROR', 'Invalid request.');
  await hospitalStatus(tx, hospitalId);
  const [row] = await tx.$queryRaw<
    { total: number; items: HospitalAdminSummary[] }[]
  >`
    WITH found AS (SELECT u."id",m."hospitalId",u."name",u."email",u."phone",u."active",u."roleCode"::text AS role,
      CASE WHEN u."active" THEN 'ACTIVE' WHEN u."emailVerifiedAt" IS NULL AND u."passwordChangedAt" IS NULL THEN 'UNACTIVATED' ELSE 'DISABLED' END AS activation
      FROM "User" u JOIN "HospitalMembership" m ON m."userId"=u."id" WHERE m."hospitalId"=${hospitalId}::uuid AND u."roleCode"='HOSPITAL_ADMIN'),
    selected AS (SELECT * FROM found ORDER BY name,id OFFSET ${(page - 1) * 20} LIMIT 20)
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY name,id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items,
    meta: {
      page,
      limit: 20,
      total: row.total,
      totalPages: Math.ceil(row.total / 20),
    },
  };
}
export async function provisionHospitalAdmin(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  input: ProvisionAdminInput,
  context: AuditContext,
  deps: AdminDependencies,
): Promise<AdminResult> {
  platform(actor, hospitalId);
  verified(await hospitalStatus(tx, hospitalId));
  deps.ensureDelivery(input.email);
  const id = randomUUID();
  // A high-entropy initial password is immediately discarded; no known/default password exists.
  const hash = await deps.hashPassword(`Aa7!${newOpaqueSecret()}`);
  const inserted = await tx.$queryRaw<
    { id: string }[]
  >`INSERT INTO "User" ("id","name","email","phone","passwordHash","roleCode","active","updatedAt") VALUES (${id}::uuid,${input.name},${input.email},${input.phone ?? null},${hash},'HOSPITAL_ADMIN',false,clock_timestamp()) ON CONFLICT ("email") DO NOTHING RETURNING "id"`;
  if (!inserted.length)
    throw new AuthHttpError(
      409,
      'ADMIN_EMAIL_UNAVAILABLE',
      'Administrator could not be provisioned with this email.',
    );
  await tx.$executeRaw`INSERT INTO "HospitalMembership" ("hospitalId","userId","updatedAt") VALUES (${hospitalId}::uuid,${id}::uuid,clock_timestamp())`;
  const delivery = await invite(tx, deps, id);
  await audit(tx, actor, hospitalId, id, 'HOSPITAL_ADMIN_PROVISIONED', context);
  return {
    user: project({
      id,
      hospitalId,
      name: input.name,
      email: input.email,
      phone: input.phone ?? null,
      active: false,
      emailVerifiedAt: null,
      passwordChangedAt: null,
    }),
    delivery,
  };
}
export async function updateHospitalAdmin(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  id: string,
  input: HospitalAdminUpdate,
  context: AuditContext,
  deps: AdminDependencies,
): Promise<AdminResult> {
  platform(actor, hospitalId);
  if (!isAuthId(id)) missing();
  const row = await readAdmin(tx, hospitalId, id);
  const status = await hospitalStatus(tx, hospitalId);
  if (input.active === true) {
    verified(status);
    if (row.active) return { user: project(row), delivery: null };
    if (activationState(row) === 'UNACTIVATED') {
      deps.ensureDelivery(row.email);
      const delivery = await invite(tx, deps, id);
      await audit(
        tx,
        actor,
        hospitalId,
        id,
        'HOSPITAL_ADMIN_INVITATION_REISSUED',
        context,
      );
      return { user: project(row), delivery };
    }
    if (!row.emailVerifiedAt)
      throw new AuthHttpError(
        409,
        'ADMIN_ACTIVATION_REQUIRED',
        'Administrator email verification is required.',
      );
    // Even a previously disabled legacy identity cannot resurrect an older session or challenge.
    await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "revokedAt" IS NULL`;
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "consumedAt" IS NULL`;
    await tx.$executeRaw`UPDATE "User" SET "active"=true,"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid AND "roleCode"='HOSPITAL_ADMIN'`;
    await audit(tx, actor, hospitalId, id, 'HOSPITAL_ADMIN_ENABLED', context);
    return { user: project({ ...row, active: true }), delivery: null };
  }
  if (input.active === false) {
    await tx.$executeRaw`UPDATE "User" SET "active"=false,"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid AND "roleCode"='HOSPITAL_ADMIN'`;
    // Durable revocation is authoritative even if Redis still contains old session hashes.
    await tx.$executeRaw`UPDATE "AuthSession" SET "revokedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "revokedAt" IS NULL`;
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "consumedAt" IS NULL`;
    await audit(
      tx,
      actor,
      hospitalId,
      id,
      activationState(row) === 'UNACTIVATED'
        ? 'HOSPITAL_ADMIN_INVITATION_CANCELLED'
        : 'HOSPITAL_ADMIN_DISABLED',
      context,
    );
    return { user: project({ ...row, active: false }), delivery: null };
  }
  const name = input.name ?? row.name,
    phone = input.phone === undefined ? row.phone : input.phone || null;
  if (name === row.name && phone === row.phone)
    return { user: project(row), delivery: null };
  const phoneChanged = phone !== row.phone;
  await tx.$executeRaw`UPDATE "User" SET "name"=${name},"phone"=${phone},"phoneVerifiedAt"=CASE WHEN ${phoneChanged} THEN NULL ELSE "phoneVerifiedAt" END,"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid AND "roleCode"='HOSPITAL_ADMIN'`;
  if (phoneChanged)
    await tx.$executeRaw`UPDATE "AuthChallenge" SET "consumedAt"=clock_timestamp() WHERE "userId"=${id}::uuid AND "purpose"='PHONE_VERIFICATION' AND "consumedAt" IS NULL`;
  await audit(tx, actor, hospitalId, id, 'HOSPITAL_ADMIN_UPDATED', context);
  return { user: project({ ...row, name, phone }), delivery: null };
}
