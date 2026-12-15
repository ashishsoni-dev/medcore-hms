import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  CurrentUser,
  PatientDirectoryEntry,
  PatientInput,
  PatientProfile,
  PatientUpdate,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import {
  auditPatientRegistration,
  lockPatientIdentity,
  patientIdentityAvailable,
} from './patient-identity';
import { patientScope, type PatientQuery } from './patient-policy';

function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function forbidden(): never {
  throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
export async function listPatients(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: PatientQuery,
): Promise<ApiPage<PatientDirectoryEntry>> {
  const scope = patientScope(actor, 'GET /patients');
  if (!scope || !actor.hospitalId) forbidden();
  // Administrative projection must not enable demographic inference via filters.
  if (scope === 'directory' && query.sex !== null) forbidden();
  const clinical = scope === 'clinical',
    demographics = scope !== 'directory',
    intake = scope === 'intake';
  const { page, limit, search, sex, registered } = query;
  const days =
    registered === 'today'
      ? 0
      : registered === 'last7'
        ? 6
        : registered === 'last30'
          ? 29
          : null;
  const [row] = await tx.$queryRaw<
    {
      total: number;
      items: (Omit<
        PatientDirectoryEntry,
        'dateOfBirth' | 'sex' | 'phoneMasked'
      > & {
        dateOfBirth: string | null;
        sex: string | null;
        phoneMasked: string | null;
      })[];
    }[]
  >`
    WITH found AS (
      SELECT p."id", p."patientNumber", p."name", p."createdAt" AS "registeredAt",
        CASE WHEN ${demographics}::boolean THEN to_char(p."dateOfBirth",'YYYY-MM-DD') END AS "dateOfBirth",
        CASE WHEN ${demographics}::boolean THEN p."sex" END AS "sex",
        CASE WHEN ${intake}::boolean AND p."phone" IS NOT NULL THEN '••••• ' || right(p."phone",4) END AS "phoneMasked"
      FROM "Patient" p
      WHERE p."hospitalId"=${actor.hospitalId}::uuid AND p."deletedAt" IS NULL
      AND (NOT ${clinical}::boolean OR EXISTS (
        SELECT 1 FROM "PatientCareAssignment" a WHERE a."hospitalId"=p."hospitalId" AND a."patientId"=p."id"
        AND a."staffId"=${actor.id}::uuid AND a."startsAt"<=CURRENT_TIMESTAMP AND (a."endsAt" IS NULL OR a."endsAt">CURRENT_TIMESTAMP)
      ) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(p."hospitalId",p."id",${actor.id}::uuid)))
      AND (position(lower(${search}::text) in lower(p."name"))>0 OR position(lower(${search}::text) in lower(p."patientNumber"))>0)
      AND (${sex}::text IS NULL OR p."sex"=${sex}::text)
      AND (${days}::int IS NULL OR (p."createdAt" AT TIME ZONE 'Asia/Kolkata')::date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date - ${days}::int)
    ), selected AS (SELECT * FROM found ORDER BY "registeredAt" DESC, id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total, coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "registeredAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items.map((item) => ({
      id: item.id,
      patientNumber: item.patientNumber,
      name: item.name,
      registeredAt: item.registeredAt,
      ...(demographics && item.dateOfBirth && item.sex
        ? { dateOfBirth: item.dateOfBirth, sex: item.sex }
        : {}),
      ...(intake && item.phoneMasked ? { phoneMasked: item.phoneMasked } : {}),
    })),
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}

interface ProfileRow extends Omit<
  PatientDirectoryEntry,
  'dateOfBirth' | 'sex'
> {
  dateOfBirth: string | null;
  sex: string | null;
  email: string | null;
  phone: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelationship: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}
export async function readPatient(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<PatientProfile | PatientDirectoryEntry> {
  const scope = patientScope(actor, 'GET /patients/:id', id);
  if (!scope || !actor.hospitalId) missing();
  const full = scope === 'own' || scope === 'intake',
    clinical = scope === 'clinical',
    demographics = full || clinical;
  const [row] = await tx.$queryRaw<ProfileRow[]>`
    SELECT p."id",p."patientNumber",p."name",to_char(p."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "registeredAt",
      CASE WHEN ${demographics}::boolean THEN to_char(p."dateOfBirth",'YYYY-MM-DD') END AS "dateOfBirth",
      CASE WHEN ${demographics}::boolean THEN p."sex" END AS "sex",
      CASE WHEN ${full}::boolean THEN p."email" END AS "email", CASE WHEN ${full}::boolean THEN p."phone" END AS "phone",
      CASE WHEN ${full}::boolean THEN p."emergencyContactName" END AS "emergencyContactName",
      CASE WHEN ${full}::boolean THEN p."emergencyContactPhone" END AS "emergencyContactPhone",
      CASE WHEN ${full}::boolean THEN p."emergencyContactRelationship" END AS "emergencyContactRelationship",
      a."line1",a."line2",a."city",a."state",a."postalCode",a."country"
    FROM "Patient" p LEFT JOIN "Address" a ON ${full}::boolean AND a."hospitalId"=p."hospitalId" AND a."id"=p."addressId" AND a."kind"='PATIENT'
    WHERE p."hospitalId"=${actor.hospitalId}::uuid AND p."id"=${id}::uuid AND p."deletedAt" IS NULL
      AND (NOT ${clinical}::boolean OR EXISTS (SELECT 1 FROM "PatientCareAssignment" c WHERE c."hospitalId"=p."hospitalId" AND c."patientId"=p."id" AND c."staffId"=${actor.id}::uuid AND c."startsAt"<=CURRENT_TIMESTAMP AND (c."endsAt" IS NULL OR c."endsAt">CURRENT_TIMESTAMP)) OR (${actor.role === 'NURSE'}::boolean AND medcore_has_ward_care(p."hospitalId",p."id",${actor.id}::uuid)))`;
  if (!row) missing();
  const summary = {
    id: row.id,
    patientNumber: row.patientNumber,
    name: row.name,
    registeredAt: row.registeredAt,
  };
  if (!demographics) return summary;
  if (!row.dateOfBirth || !row.sex)
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Patient profile unavailable.',
    );
  const basic = { ...summary, dateOfBirth: row.dateOfBirth, sex: row.sex };
  if (!full) return basic;
  return {
    ...basic,
    ...(row.email ? { email: row.email } : {}),
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.line1 && row.city && row.state && row.postalCode && row.country
      ? {
          address: {
            line1: row.line1,
            ...(row.line2 ? { line2: row.line2 } : {}),
            city: row.city,
            state: row.state,
            postalCode: row.postalCode,
            country: row.country,
          },
        }
      : {}),
    ...(row.emergencyContactName &&
    row.emergencyContactPhone &&
    row.emergencyContactRelationship
      ? {
          emergencyContact: {
            name: row.emergencyContactName,
            phone: row.emergencyContactPhone,
            relationship: row.emergencyContactRelationship,
          },
        }
      : {}),
  };
}
export async function createPatient(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: PatientInput,
  context: AuditContext,
): Promise<PatientProfile> {
  if (patientScope(actor, 'POST /patients') !== 'intake' || !actor.hospitalId)
    forbidden();
  const hospitalId = actor.hospitalId;
  if (!(await patientIdentityAvailable(tx, hospitalId, input)))
    throw new AuthHttpError(
      409,
      'PATIENT_POSSIBLE_DUPLICATE',
      'A matching patient identity already exists. Review the directory.',
    );
  const id = randomUUID(),
    patientNumber = `P-${id}`,
    addressId = input.address ? randomUUID() : null;
  if (input.address) {
    const a = input.address;
    await tx.$executeRaw`INSERT INTO "Address" ("id","hospitalId","kind","line1","line2","city","state","postalCode","country","updatedAt") VALUES (${addressId}::uuid,${hospitalId}::uuid,'PATIENT',${a.line1},${a.line2 ?? null},${a.city},${a.state},${a.postalCode},${a.country},clock_timestamp())`;
  }
  const contact = input.emergencyContact;
  const [created] = await tx.$queryRaw<
    { registeredAt: string }[]
  >`INSERT INTO "Patient" ("id","hospitalId","patientNumber","name","dateOfBirth","sex","email","phone","addressId","emergencyContactName","emergencyContactPhone","emergencyContactRelationship","updatedAt") VALUES (${id}::uuid,${hospitalId}::uuid,${patientNumber},${input.name},${input.dateOfBirth}::date,${input.sex},${input.email ?? null},${input.phone ?? null},${addressId}::uuid,${contact?.name ?? null},${contact?.phone ?? null},${contact?.relationship ?? null},clock_timestamp()) RETURNING to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "registeredAt"`;
  await auditPatientRegistration(tx, hospitalId, id, actor.id, context);
  return { ...input, id, patientNumber, registeredAt: created.registeredAt };
}

/** All patient mutations take the namespace lock before the patient row lock.
 * Later appointment, bed and care writers must lock this same row, verify it
 * is active and hold that lock through the dependent write. */
async function lockActivePatient(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
) {
  await lockPatientIdentity(tx, hospitalId);
  const [row] = await tx.$queryRaw<{ id: string; addressId: string | null }[]>`
    SELECT "id","addressId" FROM "Patient" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
  if (!row) missing();
  return row;
}
async function auditPatientChange(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
  actorId: string,
  action: 'PATIENT_UPDATED' | 'PATIENT_ARCHIVED',
  context: AuditContext,
) {
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actorId}::uuid,${action},'Patient',${id},${context.ip},${context.requestId})`;
}
export async function updatePatient(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: PatientUpdate,
  context: AuditContext,
): Promise<PatientProfile> {
  const scope = patientScope(actor, 'PATCH /patients/:id', id);
  if (!scope || !actor.hospitalId) missing();
  if (
    scope === 'own' &&
    Object.keys(input).some(
      (key) => !['email', 'phone', 'address', 'emergencyContact'].includes(key),
    )
  )
    forbidden();
  const hospitalId = actor.hospitalId;
  const locked = await lockActivePatient(tx, hospitalId, id);
  const current = (await readPatient(tx, actor, id)) as PatientProfile;
  const name = input.name ?? current.name,
    dateOfBirth = input.dateOfBirth ?? current.dateOfBirth,
    sex = input.sex ?? current.sex;
  const email =
    input.email !== undefined ? input.email : (current.email ?? null);
  const phone =
    input.phone !== undefined ? input.phone : (current.phone ?? null);
  const address =
    input.address !== undefined ? input.address : (current.address ?? null);
  const contact =
    input.emergencyContact !== undefined
      ? input.emergencyContact
      : (current.emergencyContact ?? null);
  const sameAddress =
    JSON.stringify(address) === JSON.stringify(current.address ?? null);
  const sameContact =
    JSON.stringify(contact) ===
    JSON.stringify(current.emergencyContact ?? null);
  const identityChanged =
    name !== current.name ||
    dateOfBirth !== current.dateOfBirth ||
    email !== (current.email ?? null) ||
    phone !== (current.phone ?? null);
  if (!identityChanged && sex === current.sex && sameAddress && sameContact)
    return current;
  if (
    identityChanged &&
    !(await patientIdentityAvailable(
      tx,
      hospitalId,
      { name, dateOfBirth, email, phone },
      id,
    ))
  ) {
    throw new AuthHttpError(
      409,
      'PATIENT_POSSIBLE_DUPLICATE',
      'A matching patient identity already exists. Review the directory.',
    );
  }
  // Replace the address reference rather than modifying any shared or historical address row.
  let addressId = locked.addressId;
  if (!sameAddress) {
    addressId = address ? randomUUID() : null;
    if (address)
      await tx.$executeRaw`INSERT INTO "Address" ("id","hospitalId","kind","line1","line2","city","state","postalCode","country","updatedAt") VALUES (${addressId}::uuid,${hospitalId}::uuid,'PATIENT',${address.line1},${address.line2 ?? null},${address.city},${address.state},${address.postalCode},${address.country},clock_timestamp())`;
  }
  // The User and PatientAccount tables are deliberately not modified: these
  // are clinical/administrative contact details, not verified login credentials.
  await tx.$executeRaw`UPDATE "Patient" SET "name"=${name},"dateOfBirth"=${dateOfBirth}::date,"sex"=${sex},"email"=${email},"phone"=${phone},"addressId"=${addressId}::uuid,"emergencyContactName"=${contact?.name ?? null},"emergencyContactPhone"=${contact?.phone ?? null},"emergencyContactRelationship"=${contact?.relationship ?? null},"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "deletedAt" IS NULL`;
  await auditPatientChange(
    tx,
    hospitalId,
    id,
    actor.id,
    'PATIENT_UPDATED',
    context,
  );
  return {
    id,
    patientNumber: current.patientNumber,
    registeredAt: current.registeredAt,
    name,
    dateOfBirth,
    sex,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(address ? { address } : {}),
    ...(contact ? { emergencyContact: contact } : {}),
  };
}
export async function archivePatient(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  context: AuditContext,
): Promise<{ accepted: true }> {
  if (
    patientScope(actor, 'DELETE /patients/:id', id) !== 'intake' ||
    !actor.hospitalId
  )
    forbidden();
  const hospitalId = actor.hospitalId;
  await lockActivePatient(tx, hospitalId, id);
  const [dependencies] = await tx.$queryRaw<{ blocked: boolean }[]>`
    SELECT (EXISTS (SELECT 1 FROM "PatientAccount" WHERE "hospitalId"=${hospitalId}::uuid AND "patientId"=${id}::uuid)
      OR EXISTS (SELECT 1 FROM "PatientCareAssignment" WHERE "hospitalId"=${hospitalId}::uuid AND "patientId"=${id}::uuid AND ("endsAt" IS NULL OR "endsAt">CURRENT_TIMESTAMP))
      OR EXISTS (SELECT 1 FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "patientId"=${id}::uuid AND "deletedAt" IS NULL AND "status" IN ('PENDING','CONFIRMED','IN_PROGRESS'))
      OR EXISTS (SELECT 1 FROM "BedAllocation" WHERE "hospitalId"=${hospitalId}::uuid AND "patientId"=${id}::uuid AND "dischargedAt" IS NULL)
      OR EXISTS (SELECT 1 FROM "Invoice" WHERE "hospitalId"=${hospitalId}::uuid AND "patientId"=${id}::uuid AND "status" IN ('DRAFT','ISSUED','PARTIALLY_PAID'))) AS blocked`;
  if (!dependencies || dependencies.blocked)
    throw new AuthHttpError(
      409,
      'PATIENT_ARCHIVE_BLOCKED',
      'Patient has an account or unfinished care or billing dependencies.',
    );
  await tx.$executeRaw`UPDATE "Patient" SET "deletedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "deletedAt" IS NULL`;
  await auditPatientChange(
    tx,
    hospitalId,
    id,
    actor.id,
    'PATIENT_ARCHIVED',
    context,
  );
  return { accepted: true };
}
