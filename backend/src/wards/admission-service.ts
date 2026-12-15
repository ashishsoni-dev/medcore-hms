import { randomUUID } from 'node:crypto';
import type {
  AdmissionCandidate,
  ApiPage,
  BedStay,
  CurrentUser,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { lockPatientIdentity } from '../patients/patient-identity';
import { facilityLock } from './facility-service';
import {
  admissionScope,
  finalRoomCharge,
  type AdmissionInput,
  type AdmissionPermission,
  type CandidateQuery,
  type StayQuery,
} from './admission-policy';
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function conflict(): never {
  throw new AuthHttpError(
    409,
    'BED_ALLOCATION_STATE',
    'The bed, patient or encounter is no longer available. Refresh before making changes.',
  );
}
function scope(actor: CurrentUser, permission: AdmissionPermission): string {
  if (!admissionScope(actor, permission) || !actor.hospitalId)
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  return actor.hospitalId;
}
interface StayRow extends Omit<
  BedStay,
  'billableDays' | 'roomChargeTotal' | 'admittedAt' | 'dischargedAt'
> {
  admittedAt: string;
  dischargedAt: string | null;
}
export async function listStays(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: StayQuery,
): Promise<ApiPage<BedStay>> {
  const h = scope(actor, 'GET /bed-allocations'),
    admin = actor.role === 'HOSPITAL_ADMIN',
    nurse = actor.role === 'NURSE';
  const [row] = await tx.$queryRaw<{ total: number; items: StayRow[] }[]>`
    WITH visible AS (
      SELECT a."id",a."hospitalId",w."id" AS "wardId",r."id" AS "roomId",b."id" AS "bedId",w."name" AS "wardName",r."name" AS "roomName",b."name" AS "bedName",
        CASE WHEN NOT ${admin}::boolean THEN a."patientId" END AS "patientId",CASE WHEN NOT ${admin}::boolean THEN p."name" END AS "patientName",CASE WHEN NOT ${admin}::boolean THEN p."patientNumber" END AS "patientNumber",CASE WHEN NOT ${admin}::boolean THEN a."appointmentId" END AS "appointmentId",
        a."admittedAt",a."dischargedAt",a."chargePerDay"::text AS "chargePerDay",(${nurse}::boolean AND a."dischargedAt" IS NULL AND a."admittedAt"<=statement_timestamp()::timestamptz(3) AND b."active" AND r."active" AND w."active") AS "canDischarge"
      FROM "BedAllocation" a JOIN "Bed" b ON b."hospitalId"=a."hospitalId" AND b."id"=a."bedId" JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId" JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId" JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
      WHERE a."hospitalId"=${h}::uuid AND (${q.wardId}::uuid IS NULL OR w."id"=${q.wardId}::uuid) AND (${q.bedId}::uuid IS NULL OR b."id"=${q.bedId}::uuid) AND (${q.id ?? null}::uuid IS NULL OR a."id"=${q.id ?? null}::uuid) AND (${q.active}::boolean IS NULL OR (a."dischargedAt" IS NULL)=${q.active}::boolean)
        AND (${admin}::boolean OR ${nurse}::boolean AND w."active" AND EXISTS(SELECT 1 FROM "WardNurseAssignment" n WHERE n."hospitalId"=w."hospitalId" AND n."wardId"=w."id" AND n."nurseId"=${actor.id}::uuid) OR NOT ${nurse}::boolean AND NOT ${admin}::boolean AND p."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=a."hospitalId" AND c."patientId"=a."patientId" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=statement_timestamp() AND (c."endsAt" IS NULL OR c."endsAt">statement_timestamp())))
    ),selected AS (SELECT * FROM visible ORDER BY "admittedAt" DESC,id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit})
    SELECT (SELECT count(*)::int FROM visible) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "admittedAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  if (!row) throw new Error('Bed stay directory unavailable');
  const data = row.items.map((s): BedStay => {
    const admittedAt = new Date(s.admittedAt),
      dischargedAt = s.dischargedAt ? new Date(s.dischargedAt) : null;
    return {
      ...s,
      admittedAt: admittedAt.toISOString(),
      dischargedAt: dischargedAt?.toISOString() ?? null,
      ...(dischargedAt
        ? finalRoomCharge(s.chargePerDay, admittedAt, dischargedAt)
        : { billableDays: null, roomChargeTotal: null }),
      canDischarge:
        s.canDischarge &&
        actor.permissions.includes('POST /bed-allocations/:id/discharge'),
    };
  });
  return {
    success: true,
    data,
    meta: {
      page: q.page,
      limit: q.limit,
      total: row.total,
      totalPages: Math.ceil(row.total / q.limit),
    },
  };
}
async function byId(tx: AuthTransaction, actor: CurrentUser, id: string) {
  const p = await listStays(tx, actor, {
    page: 1,
    limit: 1,
    wardId: null,
    bedId: null,
    active: null,
    id,
  });
  return p.data[0] ?? missing();
}
// Same tenant and active ward assignment are validated before patient lookup.
async function availableBed(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  id: string,
) {
  const [bed] = await tx.$queryRaw<
    { rate: string; busy: boolean }[]
  >`SELECT r."chargePerDay"::text AS rate,EXISTS(SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b."id" AND (a."dischargedAt" IS NULL OR a."dischargedAt">clock_timestamp())) AS busy FROM "Bed" b JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId" JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId" WHERE b."hospitalId"=${h}::uuid AND b."id"=${id}::uuid AND b."active" AND r."active" AND w."active" AND EXISTS(SELECT 1 FROM "WardNurseAssignment" n WHERE n."hospitalId"=w."hospitalId" AND n."wardId"=w."id" AND n."nurseId"=${actor.id}::uuid) FOR UPDATE OF b,r,w`;
  if (!bed) missing();
  if (bed.busy) conflict();
  return bed;
}
async function candidate(
  tx: AuthTransaction,
  h: string,
  bedId: string,
  patientNumber: string | null,
  patientId: string | null,
  appointmentId: string | null,
): Promise<AdmissionCandidate> {
  const rows = await tx.$queryRaw<
    AdmissionCandidate[]
  >`SELECT p."hospitalId",p."id" AS "patientId",p."name" AS "patientName",p."patientNumber",ap."id" AS "appointmentId",${bedId}::uuid AS "bedId" FROM "Patient" p JOIN "Appointment" ap ON ap."hospitalId"=p."hospitalId" AND ap."patientId"=p."id" JOIN "MedicalRecord" m ON m."hospitalId"=ap."hospitalId" AND m."appointmentId"=ap."id" AND m."patientId"=p."id" AND m."doctorId"=ap."doctorId" WHERE p."hospitalId"=${h}::uuid AND p."deletedAt" IS NULL AND (${patientNumber}::text IS NULL OR p."patientNumber"=${patientNumber}) AND (${patientId}::uuid IS NULL OR p."id"=${patientId}::uuid) AND (${appointmentId}::uuid IS NULL OR ap."id"=${appointmentId}::uuid) AND ap."status"='IN_PROGRESS' AND ap."deletedAt" IS NULL AND m."releasedAt" IS NULL AND NOT EXISTS(SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=p."hospitalId" AND a."patientId"=p."id" AND (a."dischargedAt" IS NULL OR a."dischargedAt">clock_timestamp())) LIMIT 2 FOR UPDATE OF p,ap,m`;
  if (rows.length !== 1) missing();
  return rows[0];
}
export async function lookupAdmission(
  tx: AuthTransaction,
  actor: CurrentUser,
  q: CandidateQuery,
) {
  const h = scope(actor, 'GET /bed-allocations/admission-candidate');
  await facilityLock(tx, h);
  await lockPatientIdentity(tx, h);
  await availableBed(tx, actor, h, q.bedId);
  return candidate(tx, h, q.bedId, q.patientNumber, null, null);
}
async function audit(
  tx: AuthTransaction,
  actor: CurrentUser,
  h: string,
  id: string,
  action: string,
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${h}::uuid,${actor.id}::uuid,${action},'BedAllocation',${id},${context.ip},${context.requestId},'{}'::jsonb,clock_timestamp())`;
}
export async function admit(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: AdmissionInput,
  context: AuditContext,
) {
  const h = scope(actor, 'POST /bed-allocations');
  await facilityLock(tx, h);
  await lockPatientIdentity(tx, h);
  const bed = await availableBed(tx, actor, h, input.bedId);
  const p = await candidate(
      tx,
      h,
      input.bedId,
      null,
      input.patientId,
      input.appointmentId,
    ),
    id = randomUUID();
  const changed =
    await tx.$executeRaw`INSERT INTO "BedAllocation" ("id","hospitalId","bedId","patientId","appointmentId","admittedById","admittedAt","chargePerDay","updatedAt") VALUES (${id}::uuid,${h}::uuid,${p.bedId}::uuid,${p.patientId}::uuid,${p.appointmentId}::uuid,${actor.id}::uuid,clock_timestamp(),${bed.rate}::decimal(14,2),clock_timestamp())`;
  if (changed !== 1) conflict();
  await audit(tx, actor, h, id, 'BED_ADMITTED', context);
  return byId(tx, actor, id);
}
export async function discharge(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  context: AuditContext,
) {
  const h = scope(actor, 'POST /bed-allocations/:id/discharge');
  if (!isAuthId(id)) missing();
  await facilityLock(tx, h);
  await lockPatientIdentity(tx, h);
  const current = await byId(tx, actor, id);
  if (current.dischargedAt) return current;
  if (!current.canDischarge) conflict();
  const changed =
    await tx.$executeRaw`UPDATE "BedAllocation" SET "dischargedAt"=GREATEST(clock_timestamp(),"admittedAt"+interval '1 millisecond'),"dischargedById"=${actor.id}::uuid,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${id}::uuid AND "dischargedAt" IS NULL`;
  if (changed !== 1) conflict();
  await audit(tx, actor, h, id, 'BED_DISCHARGED', context);
  return byId(tx, actor, id);
}
