import { randomUUID } from 'node:crypto';
import type {
  AddressInput,
  CurrentUser,
  Hospital,
  HospitalInput,
  HospitalStatus,
  ApiPage,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import {
  addressInput,
  hospitalScope,
  mayChangeStatus,
  type HospitalQuery,
} from './hospital-policy';

const notFound = (): never => {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
};
function platform(actor: CurrentUser) {
  if (
    !actor.active ||
    !actor.emailVerified ||
    actor.role !== 'SUPER_ADMIN' ||
    actor.hospitalId !== null
  )
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${id}::uuid,${actor.id}::uuid,${action},'Hospital',${id},${context.ip},${context.requestId})`;
}
async function read(tx: AuthTransaction, id: string): Promise<Hospital> {
  const [row] = await tx.$queryRaw<Hospital[]>`
    SELECT h."id",h."name",h."status"::text AS status,coalesce(a."city",'') AS city,
      jsonb_strip_nulls(jsonb_build_object('line1',coalesce(a."line1",''),'line2',a."line2",'city',coalesce(a."city",''),'state',coalesce(a."state",''),'postalCode',coalesce(a."postalCode",''),'country',coalesce(a."country",''))) AS address
    FROM "Hospital" h LEFT JOIN LATERAL (SELECT "line1","line2","city","state","postalCode","country" FROM "Address" WHERE "hospitalId"=h."id" AND "kind"='HOSPITAL' ORDER BY "createdAt","id" LIMIT 1) a ON true
    WHERE h."id"=${id}::uuid`;
  if (!row) return notFound();
  return row;
}
async function lockHospital(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<HospitalStatus> {
  if (!hospitalScope(actor, id)) return notFound();
  const [row] = await tx.$queryRaw<
    { status: HospitalStatus }[]
  >`SELECT "status"::text AS status FROM "Hospital" WHERE "id"=${id}::uuid FOR UPDATE`;
  if (!row) return notFound();
  return row.status;
}
async function saveAddress(
  tx: AuthTransaction,
  id: string,
  address: AddressInput,
) {
  const [existing] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Address" WHERE "hospitalId"=${id}::uuid AND "kind"='HOSPITAL' ORDER BY "createdAt","id" LIMIT 1 FOR UPDATE`;
  if (existing) {
    await tx.$executeRaw`UPDATE "Address" SET "line1"=${address.line1},"line2"=${address.line2 ?? null},"city"=${address.city},"state"=${address.state},"postalCode"=${address.postalCode},"country"=${address.country},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${id}::uuid AND "id"=${existing.id}::uuid AND "kind"='HOSPITAL'`;
  } else {
    await tx.$executeRaw`INSERT INTO "Address" ("id","hospitalId","kind","line1","line2","city","state","postalCode","country","updatedAt") VALUES (${randomUUID()}::uuid,${id}::uuid,'HOSPITAL',${address.line1},${address.line2 ?? null},${address.city},${address.state},${address.postalCode},${address.country},clock_timestamp())`;
  }
}
export async function listHospitals(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: HospitalQuery,
): Promise<ApiPage<Hospital>> {
  platform(actor);
  const { page, limit, search, status } = query;
  const [row] = await tx.$queryRaw<{ total: number; items: Hospital[] }[]>`
    WITH found AS (
      SELECT h."id",h."name",h."status"::text AS status,coalesce(a."city",'') AS city,
      jsonb_strip_nulls(jsonb_build_object('line1',coalesce(a."line1",''),'line2',a."line2",'city',coalesce(a."city",''),'state',coalesce(a."state",''),'postalCode',coalesce(a."postalCode",''),'country',coalesce(a."country",''))) AS address
      FROM "Hospital" h LEFT JOIN LATERAL (SELECT "line1","line2","city","state","postalCode","country" FROM "Address" WHERE "hospitalId"=h."id" AND "kind"='HOSPITAL' ORDER BY "createdAt","id" LIMIT 1) a ON true
      WHERE (${status}::"HospitalStatus" IS NULL OR h."status"=${status}::"HospitalStatus") AND (position(lower(${search}) in lower(h."name"))>0 OR position(lower(${search}) in lower(coalesce(a."city",'')))>0)
    ), selected AS (SELECT * FROM found ORDER BY name,id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY name,id),'[]'::jsonb) AS items FROM selected`;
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
export async function getHospital(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<Hospital> {
  if (!hospitalScope(actor, id)) return notFound();
  return read(tx, id);
}
export async function createHospital(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: HospitalInput,
  context: AuditContext,
): Promise<Hospital> {
  platform(actor);
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO "Hospital" ("id","name","status","updatedAt") VALUES (${id}::uuid,${input.name},'PENDING',clock_timestamp())`;
  await saveAddress(tx, id, input.address);
  await audit(tx, actor, id, 'HOSPITAL_CREATED', context);
  return read(tx, id);
}
export async function editHospital(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: Partial<HospitalInput>,
  context: AuditContext,
): Promise<Hospital> {
  await lockHospital(tx, actor, id);
  await tx.$executeRaw`UPDATE "Hospital" SET "name"=coalesce(${input.name ?? null}::text,"name"),"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid`;
  if (input.address) await saveAddress(tx, id, input.address);
  await audit(tx, actor, id, 'HOSPITAL_UPDATED', context);
  return read(tx, id);
}
export async function changeHospitalStatus(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  status: 'VERIFIED' | 'SUSPENDED',
  context: AuditContext,
): Promise<Hospital> {
  platform(actor);
  const from = await lockHospital(tx, actor, id);
  if (!mayChangeStatus(from, status))
    throw new AuthHttpError(
      409,
      'INVALID_HOSPITAL_TRANSITION',
      'Hospital status transition unavailable.',
    );
  if (from === status) return read(tx, id);
  if (status === 'VERIFIED') {
    const current = await read(tx, id);
    if (!addressInput(current.address))
      throw new AuthHttpError(
        409,
        'HOSPITAL_ADDRESS_REQUIRED',
        'Complete the hospital address first.',
      );
    await tx.$executeRaw`UPDATE "Hospital" SET "status"='VERIFIED',"verifiedAt"=clock_timestamp(),"verifiedById"=${actor.id}::uuid,"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid`;
  } else {
    await tx.$executeRaw`UPDATE "Hospital" SET "status"='SUSPENDED',"updatedAt"=clock_timestamp() WHERE "id"=${id}::uuid`;
    // AccountAuth takes a hospital FOR SHARE lock before issuance/refresh/authorization.
    // The exclusive status lock serializes this durable revocation with those operations.
    // Redis alone can never authorize a revoked DB session, even after re-verification.
    await tx.$executeRaw`UPDATE "AuthSession" s SET "revokedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() FROM "HospitalMembership" m WHERE m."hospitalId"=${id}::uuid AND m."userId"=s."userId" AND s."revokedAt" IS NULL`;
    await tx.$executeRaw`UPDATE "AuthChallenge" c SET "consumedAt"=clock_timestamp() FROM "HospitalMembership" m WHERE m."hospitalId"=${id}::uuid AND m."userId"=c."userId" AND c."purpose"='STAFF_INVITATION' AND c."consumedAt" IS NULL`;
  }
  await audit(
    tx,
    actor,
    id,
    status === 'VERIFIED' ? 'HOSPITAL_VERIFIED' : 'HOSPITAL_SUSPENDED',
    context,
  );
  return read(tx, id);
}
