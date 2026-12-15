import { publishNotification } from '../notifications/notification-publisher';
import { randomUUID } from 'node:crypto';
import type {
  AppointmentDetail,
  AppointmentHistoryEntry,
  AppointmentStatus,
  AppointmentSummary,
  CurrentUser,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { getBookableSchedule } from '../availability/availability-service';
import {
  expandSlots,
  localDate,
  withinHorizon,
} from '../availability/slot-policy';
import { lockPatientIdentity } from '../patients/patient-identity';
import { isAuthId } from '../auth/auth-secrets';
import {
  appointmentScope,
  canMutateAppointment,
  canSetAppointmentStatus,
  validAppointmentChange,
  type AppointmentMutation,
} from './appointment-policy';
import { readAppointment } from './appointment-service';

function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function changed(): never {
  throw new AuthHttpError(
    409,
    'APPOINTMENT_CHANGED',
    'Appointment changed. Reload before continuing.',
  );
}
function stateConflict(): never {
  throw new AuthHttpError(
    409,
    'APPOINTMENT_STATE',
    'Appointment action is no longer permitted.',
  );
}
function unavailable(): never {
  throw new AuthHttpError(
    409,
    'SLOT_UNAVAILABLE',
    'This slot is no longer available. Refresh and choose another time.',
  );
}

export async function readAppointmentDetail(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<AppointmentDetail> {
  const scope = appointmentScope(actor, 'GET /appointments/:id');
  if (!scope || !isAuthId(id)) missing();
  await lockPatientIdentity(tx, scope.hospitalId);
  const item = await readAppointment(tx, actor, id);
  const rows = await tx.$queryRaw<AppointmentHistoryEntry[]>`
    SELECT "action",to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
      CASE WHEN "action"='APPOINTMENT_BOOKED' THEN 'PENDING' ELSE "metadata"->>'status' END AS status
    FROM "AuditLog" WHERE "hospitalId"=${item.hospitalId}::uuid AND "entityType"='Appointment' AND "entityId"=${item.id}
    AND "action" IN ('APPOINTMENT_BOOKED','APPOINTMENT_CONFIRMED','APPOINTMENT_RESCHEDULED','APPOINTMENT_CANCELLED','APPOINTMENT_NO_SHOW','APPOINTMENT_EMERGENCY_BOOKED','APPOINTMENT_STARTED','APPOINTMENT_COMPLETED')
    ORDER BY COALESCE(("metadata"->>'version')::integer,0) DESC,"createdAt" DESC,"id" DESC LIMIT 101`;
  return {
    ...item,
    history: rows
      .slice(0, 100)
      .map((row) => ({ action: row.action, at: row.at, status: row.status })),
    historyTruncated: rows.length > 100,
  };
}

interface LockedAppointment {
  id: string;
  patientId: string;
  doctorId: string;
  departmentId: string;
  slotId: string | null;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  emergency: boolean;
  version: number;
}

/** All scheduling writers share the patient namespace lock. Reschedule additionally obtains the doctor
 * account/department locks first, just as booking and schedule administration do. */
export async function manageAppointment(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: AppointmentMutation,
  context: AuditContext,
): Promise<AppointmentSummary | { accepted: true }> {
  if (!canMutateAppointment(actor, input.kind) || !actor.hospitalId)
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (input.kind === 'status' && !canSetAppointmentStatus(actor, input.status))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(id)) missing();
  const hospitalId = actor.hospitalId;
  // Establish visibility before acquiring resource-specific locks; never trust caller-supplied owner, doctor or department.
  const prior = await readAppointment(tx, actor, id);
  if (prior.version !== input.version) changed();
  const schedule =
    input.kind === 'reschedule'
      ? await getBookableSchedule(tx, actor, prior.doctorId)
      : null;
  await lockPatientIdentity(tx, hospitalId);
  if (
    input.kind === 'reschedule' ||
    (input.kind === 'status' &&
      (input.status === 'CONFIRMED' ||
        input.status === 'IN_PROGRESS' ||
        input.status === 'COMPLETED'))
  ) {
    const [patient] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "Patient" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${prior.patientId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
    if (!patient) missing();
  }
  const [current] = await tx.$queryRaw<LockedAppointment[]>`
    SELECT "id","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status"::text AS status,"emergency","version"
    FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "deletedAt" IS NULL
      AND (${actor.role === 'PATIENT' ? actor.patientId : null}::uuid IS NULL OR "patientId"=${actor.role === 'PATIENT' ? actor.patientId : null}::uuid) FOR UPDATE`;
  if (
    !current ||
    (actor.role === 'DOCTOR' && current.doctorId !== actor.doctorId)
  )
    missing();
  if (
    current.version !== input.version ||
    current.patientId !== prior.patientId ||
    current.doctorId !== prior.doctorId ||
    current.departmentId !== prior.departmentId
  )
    changed();
  const [clock] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  if (
    !clock ||
    !validAppointmentChange(
      current,
      input,
      clock.now,
      actor.role === 'RECEPTIONIST',
    )
  )
    stateConflict();
  if (
    input.kind === 'status' &&
    (input.status === 'IN_PROGRESS' || input.status === 'COMPLETED')
  ) {
    return changeEncounter(
      tx,
      actor,
      hospitalId,
      current,
      input.status,
      context,
    );
  }
  // A record or invoice must never be reassigned, cancelled or hidden by a scheduling action.
  const [dependency] = await tx.$queryRaw<
    { used: boolean }[]
  >`SELECT EXISTS(SELECT 1 FROM "MedicalRecord" WHERE "hospitalId"=${hospitalId}::uuid AND "appointmentId"=${id}::uuid) OR EXISTS(SELECT 1 FROM "Invoice" WHERE "hospitalId"=${hospitalId}::uuid AND "appointmentId"=${id}::uuid) AS used`;
  if (!dependency || dependency.used)
    throw new AuthHttpError(
      409,
      'APPOINTMENT_IN_USE',
      'Clinical or billing history prevents this action.',
    );
  let status = current.status,
    action: string,
    affected: number;
  let metadata: Record<string, string | number> = {
    version: current.version + 1,
    status,
  };
  if (input.kind === 'reschedule') {
    if (
      !schedule ||
      !schedule.departments.some(
        (d) => d.id === current.departmentId && d.active,
      )
    )
      unavailable();
    if (current.slotId === input.slotId) stateConflict();
    const [slot] = await tx.$queryRaw<
      { startsAt: Date; endsAt: Date }[]
    >`SELECT "startsAt","endsAt" FROM "AppointmentSlot" WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${input.slotId}::uuid AND "doctorId"=${current.doctorId}::uuid AND "departmentId"=${current.departmentId}::uuid AND "active" AND "startsAt">clock_timestamp() FOR UPDATE`;
    if (!slot) unavailable();
    const day = localDate(schedule.timeZone, slot.startsAt.getTime()),
      query = { from: day, to: day, departmentId: current.departmentId };
    if (
      !withinHorizon(
        query,
        localDate(schedule.timeZone, clock.now.getTime()),
      ) ||
      !expandSlots(schedule, query).some(
        (w) =>
          w.departmentId === current.departmentId &&
          w.startsAt === slot.startsAt.toISOString() &&
          w.endsAt === slot.endsAt.toISOString(),
      )
    )
      unavailable();
    // Namespace lock serializes all application booking and reschedule writers. The immediate GiST constraints remain enabled as the final guard.
    affected =
      await tx.$executeRaw`UPDATE "Appointment" SET "slotId"=${input.slotId}::uuid,"startsAt"=${slot.startsAt},"endsAt"=${slot.endsAt},"version"="version"+1,"updatedAt"=clock_timestamp()
      WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "version"=${input.version} AND "deletedAt" IS NULL AND "startsAt">clock_timestamp() AND ${slot.startsAt}::timestamptz>clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND a."id"<>${id}::uuid AND (a."doctorId"=${current.doctorId}::uuid OR a."patientId"=${current.patientId}::uuid) AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND a."startsAt"<${slot.endsAt}::timestamptz AND a."endsAt">${slot.startsAt}::timestamptz)`;
    if (affected !== 1) unavailable();
    action = 'APPOINTMENT_RESCHEDULED';
    metadata = {
      ...metadata,
      previousStartsAt: current.startsAt.toISOString(),
      previousEndsAt: current.endsAt.toISOString(),
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
    };
  } else if (input.kind === 'archive') {
    affected =
      await tx.$executeRaw`UPDATE "Appointment" SET "deletedAt"=clock_timestamp(),"version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "version"=${input.version} AND "deletedAt" IS NULL AND "status" IN ('CANCELLED','NO_SHOW')`;
    action = 'APPOINTMENT_ARCHIVED';
  } else {
    status =
      input.kind === 'cancel'
        ? 'CANCELLED'
        : input.kind === 'status'
          ? input.status
          : current.status;
    action =
      status === 'CANCELLED'
        ? 'APPOINTMENT_CANCELLED'
        : status === 'CONFIRMED'
          ? 'APPOINTMENT_CONFIRMED'
          : 'APPOINTMENT_NO_SHOW';
    affected =
      await tx.$executeRaw`UPDATE "Appointment" SET "status"=${status}::"AppointmentStatus","version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "version"=${input.version} AND "deletedAt" IS NULL AND "status"=${current.status}::"AppointmentStatus" AND (${status}::text<>'CANCELLED' OR "startsAt">clock_timestamp() OR ("emergency" AND ${actor.role === 'RECEPTIONIST'}::boolean))`;
    metadata = { ...metadata, status };
  }
  if (affected !== 1) changed();
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${action},'Appointment',${id},${context.ip},${context.requestId},${JSON.stringify(metadata)}::jsonb,clock_timestamp())`;
  if (action === 'APPOINTMENT_CONFIRMED')
    await publishNotification(tx, 'APPOINTMENT_CONFIRMED', hospitalId, id);
  if (input.kind === 'archive') return { accepted: true };
  return readAppointment(tx, actor, id);
}

/** The actor, active patient, shared patient namespace and appointment row are already locked.
 * Starting and completing an encounter cannot create orphan records, rewrite clinical history or release another assignment. */
async function changeEncounter(
  tx: AuthTransaction,
  actor: CurrentUser,
  hospitalId: string,
  current: LockedAppointment,
  status: 'IN_PROGRESS' | 'COMPLETED',
  context: AuditContext,
): Promise<AppointmentSummary> {
  const { id, patientId, doctorId } = current;
  const [record] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "MedicalRecord" WHERE "hospitalId"=${hospitalId}::uuid AND "appointmentId"=${id}::uuid AND "doctorId"=${doctorId}::uuid AND "patientId"=${patientId}::uuid FOR UPDATE`;
  let recordId: string;
  if (status === 'IN_PROGRESS') {
    if (record) stateConflict();
    // Scheduled intervals alone do not prevent two overdue encounters from being open simultaneously.
    const [conflict] = await tx.$queryRaw<
      { busy: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "id"<>${id}::uuid AND "deletedAt" IS NULL AND "status"='IN_PROGRESS' AND ("doctorId"=${doctorId}::uuid OR "patientId"=${patientId}::uuid)) AS busy`;
    if (!conflict || conflict.busy)
      throw new AuthHttpError(
        409,
        'ENCOUNTER_IN_PROGRESS',
        'Complete the existing encounter before starting another.',
      );
    recordId = randomUUID();
    await tx.$executeRaw`INSERT INTO "MedicalRecord" ("id","hospitalId","patientId","doctorId","appointmentId","updatedAt") VALUES (${recordId}::uuid,${hospitalId}::uuid,${patientId}::uuid,${doctorId}::uuid,${id}::uuid,clock_timestamp())`;
    // Use the new record UUID as the encounter assignment identifier (separate table).
    // Completion can close exactly this assignment, leaving any independent ward/care assignments unchanged.
    await tx.$executeRaw`INSERT INTO "PatientCareAssignment" ("id","hospitalId","patientId","staffId","startsAt","updatedAt") VALUES (${recordId}::uuid,${hospitalId}::uuid,${patientId}::uuid,${actor.id}::uuid,clock_timestamp(),clock_timestamp())`;
    await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","createdAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,'MEDICAL_RECORD_CREATED','MedicalRecord',${recordId},${context.ip},${context.requestId},clock_timestamp())`;
  } else {
    if (!record) stateConflict();
    recordId = record.id;
    const [stay] = await tx.$queryRaw<
      { busy: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM "BedAllocation" WHERE "hospitalId"=${hospitalId}::uuid AND "appointmentId"=${id}::uuid AND "dischargedAt" IS NULL) AS busy`;
    if (!stay || stay.busy)
      throw new AuthHttpError(
        409,
        'ENCOUNTER_ADMITTED',
        'Discharge the patient from the bed before completing this encounter.',
      );
    await tx.$executeRaw`UPDATE "PatientCareAssignment" SET "endsAt"=GREATEST(clock_timestamp(),"startsAt"+interval '1 millisecond'),"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${recordId}::uuid AND "patientId"=${patientId}::uuid AND "staffId"=${actor.id}::uuid AND "endsAt" IS NULL`;
    // Clinical release and consultation billing belong to sections 2.4 and 2.8 respectively.
  }
  const updated =
    await tx.$executeRaw`UPDATE "Appointment" SET "status"=${status}::"AppointmentStatus","version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "id"=${id}::uuid AND "doctorId"=${doctorId}::uuid AND "patientId"=${patientId}::uuid AND "deletedAt" IS NULL AND "status"=${current.status}::"AppointmentStatus" AND "version"=${current.version}`;
  if (updated !== 1) changed();
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId","metadata","createdAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,${status === 'IN_PROGRESS' ? 'APPOINTMENT_STARTED' : 'APPOINTMENT_COMPLETED'},'Appointment',${id},${context.ip},${context.requestId},${JSON.stringify({ version: current.version + 1, status })}::jsonb,clock_timestamp())`;
  return readAppointment(tx, actor, id);
}
