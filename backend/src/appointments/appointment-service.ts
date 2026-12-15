import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  AppointmentSummary,
  AppointmentFilterOptions,
  BookingInput,
  CurrentUser,
  EmergencyBookingInput,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { isAuthId } from '../auth/auth-secrets';
import {
  getBookableSchedule,
  requireEmergencyDoctor,
} from '../availability/availability-service';
import {
  expandSlots,
  localDate,
  withinHorizon,
} from '../availability/slot-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { validClinicalKey } from '../database/clinical-key';
import {
  appointmentScope,
  bookingPatient,
  emergencyBookingInput,
  type AppointmentQuery,
} from './appointment-policy';

function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function forbidden(): never {
  throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
}
function unavailable(): never {
  throw new AuthHttpError(
    409,
    'SLOT_UNAVAILABLE',
    'This slot is no longer available. Refresh and choose another time.',
  );
}

/** Same explicit projection for list and detail; no clinical data, contacts, credentials or encrypted reason. */
async function selectAppointments(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: AppointmentQuery,
  id: string | null,
): Promise<ApiPage<AppointmentSummary>> {
  const scope = appointmentScope(
    actor,
    id ? 'GET /appointments/:id' : 'GET /appointments',
  );
  if (!scope) forbidden();
  const { page, limit, from, to, search, status, doctorId, departmentId } =
    query;
  const [row] = await tx.$queryRaw<
    { total: number; items: AppointmentSummary[] }[]
  >`
    WITH found AS (
      SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."departmentId",a."status"::text AS status,a."emergency",a."version",
        to_char(a."startsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt",
        to_char(a."endsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endsAt",
        p."name" AS "patientName",p."patientNumber",u."name" AS "doctorName",d."name" AS "departmentName",h."name" AS "hospitalName",h."timeZone"
      FROM "Appointment" a JOIN "Hospital" h ON h."id"=a."hospitalId"
      JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
      JOIN "Doctor" doc ON doc."hospitalId"=a."hospitalId" AND doc."id"=a."doctorId"
      JOIN "User" u ON u."id"=doc."userId"
      JOIN "Department" d ON d."hospitalId"=a."hospitalId" AND d."id"=a."departmentId"
      WHERE a."hospitalId"=${scope.hospitalId}::uuid AND h."status"='VERIFIED' AND a."deletedAt" IS NULL
      AND (${scope.doctorId}::uuid IS NULL OR a."doctorId"=${scope.doctorId}::uuid)
      AND (${scope.patientId}::uuid IS NULL OR a."patientId"=${scope.patientId}::uuid)
      AND (${id}::uuid IS NULL OR a."id"=${id}::uuid)
      AND (${doctorId}::uuid IS NULL OR a."doctorId"=${doctorId}::uuid)
      AND (${departmentId}::uuid IS NULL OR a."departmentId"=${departmentId}::uuid)
      AND (${status}::text IS NULL OR a."status"::text=${status}::text)
      AND (${from}::date IS NULL OR a."startsAt">=(${from}::date::timestamp AT TIME ZONE h."timeZone"))
      AND (${to}::date IS NULL OR a."startsAt"<((${to}::date+1)::timestamp AT TIME ZONE h."timeZone"))
      AND (position(lower(${search}::text) in lower(p."name"))>0 OR position(lower(${search}::text) in lower(p."patientNumber"))>0 OR position(lower(${search}::text) in lower(u."name"))>0 OR position(lower(${search}::text) in a."id"::text)>0)
    ), selected AS (SELECT * FROM found ORDER BY "startsAt" DESC,id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total,coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "startsAt" DESC,id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items.map((a) => ({
      id: a.id,
      hospitalId: a.hospitalId,
      patientId: a.patientId,
      doctorId: a.doctorId,
      departmentId: a.departmentId,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      status: a.status,
      emergency: a.emergency,
      version: a.version,
      patientName: a.patientName,
      patientNumber: a.patientNumber,
      doctorName: a.doctorName,
      departmentName: a.departmentName,
      hospitalName: a.hospitalName,
      timeZone: a.timeZone,
    })),
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}
/** Facets are independent of current filters and include historical (inactive) doctors/departments.
 * Derive them exclusively from the same authorized appointment population, not the staff directory. */
export async function appointmentFilterOptions(
  tx: AuthTransaction,
  actor: CurrentUser,
): Promise<AppointmentFilterOptions> {
  const scope = appointmentScope(actor, 'GET /appointments');
  if (!scope) forbidden();
  const [row] = await tx.$queryRaw<
    {
      hospitalId: string;
      timeZone: string;
      today: string;
      doctors: { id: string; name: string }[];
      departments: { id: string; name: string }[];
    }[]
  >`
    WITH scoped AS (
      SELECT a."doctorId",a."departmentId" FROM "Appointment" a
      WHERE a."hospitalId"=${scope.hospitalId}::uuid AND a."deletedAt" IS NULL
        AND (${scope.doctorId}::uuid IS NULL OR a."doctorId"=${scope.doctorId}::uuid)
        AND (${scope.patientId}::uuid IS NULL OR a."patientId"=${scope.patientId}::uuid)
    ), doctor_options AS (
      SELECT DISTINCT d."id",u."name" FROM scoped s
      JOIN "Doctor" d ON d."hospitalId"=${scope.hospitalId}::uuid AND d."id"=s."doctorId"
      JOIN "User" u ON u."id"=d."userId"
      ORDER BY u."name",d."id" LIMIT 201
    ), department_options AS (
      SELECT DISTINCT d."id",d."name" FROM scoped s
      JOIN "Department" d ON d."hospitalId"=${scope.hospitalId}::uuid AND d."id"=s."departmentId"
      ORDER BY d."name",d."id" LIMIT 201
    )
    SELECT h."id" AS "hospitalId",h."timeZone",to_char(clock_timestamp() AT TIME ZONE h."timeZone",'YYYY-MM-DD') AS today,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.name,d.id),'[]'::jsonb) FROM doctor_options d) AS doctors,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.name,d.id),'[]'::jsonb) FROM department_options d) AS departments
    FROM "Hospital" h WHERE h."id"=${scope.hospitalId}::uuid AND h."status"='VERIFIED'`;
  if (!row) missing();
  return {
    hospitalId: row.hospitalId,
    timeZone: row.timeZone,
    today: row.today,
    doctors: row.doctors.slice(0, 200).map((d) => ({ id: d.id, name: d.name })),
    departments: row.departments
      .slice(0, 200)
      .map((d) => ({ id: d.id, name: d.name })),
    truncated: row.doctors.length > 200 || row.departments.length > 200,
  };
}
export async function listAppointments(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: AppointmentQuery,
): Promise<
  ApiPage<AppointmentSummary> & {
    meta: ApiPage<AppointmentSummary>['meta'] & {
      filters?: AppointmentFilterOptions;
    };
  }
> {
  const result = await selectAppointments(tx, actor, query, null);
  if (!query.includeFilters) return result;
  return {
    ...result,
    meta: {
      ...result.meta,
      filters: await appointmentFilterOptions(tx, actor),
    },
  };
}
export async function readAppointment(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<AppointmentSummary> {
  if (!isAuthId(id) || !appointmentScope(actor, 'GET /appointments/:id'))
    missing();
  const result = await selectAppointments(
    tx,
    actor,
    {
      page: 1,
      limit: 1,
      search: '',
      from: null,
      to: null,
      status: null,
      doctorId: null,
      departmentId: null,
    },
    id,
  );
  if (!result.data[0]) missing();
  return result.data[0];
}

/** Account/hospital locks are held by authorizedResource. Acquire doctor account and department namespace via
 * getBookableSchedule, then patient namespace/row and slot row. All dependent writes use that order. */
export async function bookAppointment(
  tx: AuthTransaction,
  actor: CurrentUser,
  input: BookingInput,
  context: AuditContext,
): Promise<AppointmentSummary> {
  if (!actor.hospitalId || !permits(actor, 'POST /appointments')) forbidden();
  const patientId = bookingPatient(actor, input),
    hospitalId = actor.hospitalId;
  if (!patientId) forbidden();
  const schedule = await getBookableSchedule(tx, actor, input.doctorId);
  if (
    !schedule.departments.some((d) => d.id === input.departmentId && d.active)
  )
    missing();
  await lockPatientIdentity(tx, hospitalId);
  const [patient] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Patient" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${patientId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
  if (!patient) missing();
  const [slot] = await tx.$queryRaw<
    { startsAt: Date; endsAt: Date }[]
  >`SELECT "startsAt","endsAt" FROM "AppointmentSlot" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${input.slotId}::uuid AND "doctorId"=${input.doctorId}::uuid AND "departmentId"=${input.departmentId}::uuid AND "active" AND "startsAt">clock_timestamp() FOR UPDATE`;
  if (!slot) unavailable();
  const [clock] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  const day = localDate(schedule.timeZone, slot.startsAt.getTime());
  const query = { from: day, to: day, departmentId: input.departmentId };
  if (
    !clock ||
    slot.startsAt <= clock.now ||
    !withinHorizon(query, localDate(schedule.timeZone, clock.now.getTime())) ||
    !expandSlots(schedule, query).some(
      (w) =>
        w.departmentId === input.departmentId &&
        w.startsAt === slot.startsAt.toISOString() &&
        w.endsAt === slot.endsAt.toISOString(),
    )
  )
    unavailable();
  // The cache is never consulted by the writer. The existing immediate exclusion constraints are the final arbiter,
  // including emergency bookings and appointments inserted by a different connection. A conflict is a known no-op.
  const id = randomUUID();
  const [created] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","createdById","status","emergency","updatedAt")
    SELECT ${id}::uuid,${hospitalId}::uuid,${patientId}::uuid,${input.doctorId}::uuid,${input.departmentId}::uuid,${input.slotId}::uuid,${slot.startsAt},${slot.endsAt},${actor.id}::uuid,'PENDING',false,clock_timestamp()
    WHERE ${slot.startsAt}::timestamptz>clock_timestamp()
    AND NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND (a."doctorId"=${input.doctorId}::uuid OR a."patientId"=${patientId}::uuid) AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND a."startsAt"<${slot.endsAt}::timestamptz AND a."endsAt">${slot.startsAt}::timestamptz)
    ON CONFLICT DO NOTHING RETURNING "id"`;
  if (!created) unavailable();
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,'APPOINTMENT_BOOKED','Appointment',${id},${context.ip},${context.requestId})`;
  return readAppointment(tx, actor, id);
}

/** Emergency means bypass availability, not the existing overlap constraints. A fixed immediate 30-minute interval is server assigned. */
export async function bookEmergency(
  tx: AuthTransaction,
  actor: CurrentUser,
  raw: EmergencyBookingInput,
  context: AuditContext,
  clinicalKey: string | undefined,
): Promise<AppointmentSummary> {
  if (
    !actor.hospitalId ||
    actor.role !== 'RECEPTIONIST' ||
    !permits(actor, 'POST /appointments/emergency')
  )
    forbidden();
  const input = emergencyBookingInput(raw);
  if (!input)
    throw new AuthHttpError(
      400,
      'VALIDATION_ERROR',
      'Invalid emergency booking.',
    );
  if (!validClinicalKey(clinicalKey))
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Clinical encryption unavailable.',
    );
  const { hospitalId } = actor;
  await requireEmergencyDoctor(tx, actor, input.doctorId, input.departmentId);
  await lockPatientIdentity(tx, hospitalId);
  const [patient] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "Patient" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${input.patientId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
  if (!patient) missing();
  const id = randomUUID();
  const [created] = await tx.$queryRaw<{ id: string }[]>`
    WITH instant AS (SELECT date_trunc('milliseconds',clock_timestamp()) AS starts_at)
    INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","startsAt","endsAt","createdById","status","emergency","emergencyReasonCiphertext","keyVersion","updatedAt")
    SELECT ${id}::uuid,${hospitalId}::uuid,${input.patientId}::uuid,${input.doctorId}::uuid,${input.departmentId}::uuid,instant.starts_at,instant.starts_at+interval '30 minutes',${actor.id}::uuid,'PENDING',true,pgp_sym_encrypt(${input.reason}::text,${clinicalKey}::text,'cipher-algo=aes256'),1,instant.starts_at FROM instant
    WHERE NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND (a."doctorId"=${input.doctorId}::uuid OR a."patientId"=${input.patientId}::uuid) AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND (a."status"='IN_PROGRESS' OR (a."startsAt"<instant.starts_at+interval '30 minutes' AND a."endsAt">instant.starts_at)))
    ON CONFLICT DO NOTHING RETURNING "id"`;
  if (!created) unavailable();
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,'APPOINTMENT_EMERGENCY_BOOKED','Appointment',${id},${context.ip},${context.requestId},'{"version":0,"status":"PENDING","emergency":true}'::jsonb)`;
  await publishNotification(tx, 'EMERGENCY_APPOINTMENT', hospitalId, id);
  return readAppointment(tx, actor, id);
}
