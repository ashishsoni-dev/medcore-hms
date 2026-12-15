import { createHash, randomUUID } from 'node:crypto';
import type {
  CurrentUser,
  DoctorSchedule,
  DoctorScheduleUpdate,
  AvailabilityWindow,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { isAuthId } from '../auth/auth-secrets';
import {
  clock,
  minute,
  normalizeSchedule,
  scheduleScope,
  validZone,
} from './availability-policy';

function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}
function conflict(code: string, message: string): never {
  throw new AuthHttpError(409, code, message);
}
interface Target {
  userId: string;
  timeZone: string;
  name: string;
}
/** Lock in the same order as doctor/staff administration; subsequent slot and booking writers must share this namespace. */
async function target(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
  actor: CurrentUser,
  bookable = false,
): Promise<Target> {
  const [account] = await tx.$queryRaw<
    { userId: string }[]
  >`SELECT d."userId" FROM "Doctor" d JOIN "User" u ON u."id"=d."userId" JOIN "HospitalMembership" m ON m."userId"=u."id" AND m."hospitalId"=d."hospitalId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."id"=${id}::uuid AND d."deletedAt" IS NULL AND u."roleCode"='DOCTOR' FOR UPDATE OF u`;
  if (
    !account ||
    (!bookable && actor.role === 'DOCTOR' && account.userId !== actor.id)
  )
    missing();
  const [hospital] = await tx.$queryRaw<
    { timeZone: string }[]
  >`SELECT "timeZone" FROM "Hospital" WHERE "id"=${hospitalId}::uuid AND "status"='VERIFIED' FOR SHARE`;
  if (!hospital || !validZone(hospital.timeZone)) missing();
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${hospitalId}::text,94672777::bigint))`;
  const [doctor] = await tx.$queryRaw<
    { name: string }[]
  >`SELECT u."name" FROM "Doctor" d JOIN "User" u ON u."id"=d."userId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."id"=${id}::uuid AND d."userId"=${account.userId}::uuid AND d."deletedAt" IS NULL AND u."roleCode"='DOCTOR' AND (${!bookable && actor.role === 'HOSPITAL_ADMIN'}::boolean OR (d."active" AND u."active" AND u."emailVerifiedAt" IS NOT NULL))`;
  if (!doctor) missing();
  return {
    userId: account.userId,
    timeZone: hospital.timeZone,
    name: doctor.name,
  };
}
async function read(
  tx: AuthTransaction,
  hospitalId: string,
  id: string,
  doctor: Target,
): Promise<DoctorSchedule> {
  const departments = await tx.$queryRaw<
    { id: string; name: string; active: boolean }[]
  >`SELECT p."id",p."name",(p."active" AND EXISTS(SELECT 1 FROM "StaffDepartment" s WHERE s."hospitalId"=p."hospitalId" AND s."departmentId"=p."id" AND s."userId"=${doctor.userId}::uuid)) AS "active" FROM "DoctorDepartment" d JOIN "Department" p ON p."hospitalId"=d."hospitalId" AND p."id"=d."departmentId" WHERE d."hospitalId"=${hospitalId}::uuid AND d."doctorId"=${id}::uuid ORDER BY p."id" LIMIT 101`;
  const rows = await tx.$queryRaw<
    {
      weekday: AvailabilityWindow['weekday'];
      startMinute: number;
      endMinute: number;
      slotMinutes: number;
      departmentId: string;
    }[]
  >`SELECT "weekday","startMinute","endMinute","slotMinutes","departmentId" FROM "DoctorAvailability" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "active" ORDER BY "weekday","startMinute","departmentId" LIMIT 49`;
  const exceptions = await tx.$queryRaw<
    {
      date: string;
      unavailable: boolean;
      startMinute: number | null;
      endMinute: number | null;
    }[]
  >`SELECT to_char("date",'YYYY-MM-DD') AS date,"unavailable","startMinute","endMinute" FROM "AvailabilityException" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid ORDER BY "date","startMinute" NULLS FIRST LIMIT 49`;
  const normalized = normalizeSchedule(
    rows.map((w) => ({
      weekday: w.weekday,
      startTime: clock(w.startMinute),
      endTime: clock(w.endMinute),
      slotMinutes: w.slotMinutes,
      departmentId: w.departmentId,
    })),
    exceptions.map((e) => ({
      date: e.date,
      unavailable: e.unavailable,
      ...(e.startMinute === null ? {} : { startTime: clock(e.startMinute) }),
      ...(e.endMinute === null ? {} : { endTime: clock(e.endMinute) }),
    })),
  );
  if (
    !normalized ||
    departments.length > 100 ||
    normalized.windows.some(
      (w) => !departments.some((d) => d.id === w.departmentId),
    )
  )
    throw new AuthHttpError(
      503,
      'SCHEDULE_UNAVAILABLE',
      'Schedule data requires review.',
    );
  const data = {
    doctorId: id,
    hospitalId,
    doctorName: doctor.name,
    timeZone: doctor.timeZone,
    departments,
    ...normalized,
  };
  const revision = createHash('sha256')
    .update(JSON.stringify(data))
    .digest('hex');
  return { ...data, revision };
}
export async function getSchedule(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<DoctorSchedule> {
  const hospitalId = scheduleScope(actor, id, 'GET /doctors/:id/availability');
  if (!hospitalId) missing();
  return read(tx, hospitalId, id, await target(tx, hospitalId, id, actor));
}
export async function getBookableSchedule(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
): Promise<DoctorSchedule> {
  if (
    !actor.hospitalId ||
    !isAuthId(id) ||
    !permits(actor, 'GET /doctors/:id/slots') ||
    (actor.role === 'PATIENT' && !isAuthId(actor.patientId))
  )
    missing();
  return read(
    tx,
    actor.hospitalId,
    id,
    await target(tx, actor.hospitalId, id, actor, true),
  );
}
/** Emergency bookings bypass weekly windows and exceptions, not active staff/department checks. */
export async function requireEmergencyDoctor(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  departmentId: string,
): Promise<void> {
  if (
    !actor.hospitalId ||
    actor.role !== 'RECEPTIONIST' ||
    !permits(actor, 'POST /appointments/emergency') ||
    !isAuthId(id) ||
    !isAuthId(departmentId)
  )
    missing();
  const doctor = await target(tx, actor.hospitalId, id, actor, true);
  const [department] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT p."id" FROM "DoctorDepartment" d JOIN "Department" p ON p."hospitalId"=d."hospitalId" AND p."id"=d."departmentId" WHERE d."hospitalId"=${actor.hospitalId}::uuid AND d."doctorId"=${id}::uuid AND p."id"=${departmentId}::uuid AND p."active" AND EXISTS(SELECT 1 FROM "StaffDepartment" s WHERE s."hospitalId"=p."hospitalId" AND s."departmentId"=p."id" AND s."userId"=${doctor.userId}::uuid)`;
  if (!department) missing();
}
export async function saveSchedule(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  input: DoctorScheduleUpdate,
  context: AuditContext,
): Promise<DoctorSchedule> {
  const hospitalId = scheduleScope(actor, id, 'PUT /doctors/:id/availability');
  if (!hospitalId) missing();
  const doctor = await target(tx, hospitalId, id, actor),
    current = await read(tx, hospitalId, id, doctor);
  if (
    input.revision !== current.revision ||
    input.timeZone !== current.timeZone
  )
    conflict('SCHEDULE_CHANGED', 'Schedule changed. Reload before saving.');
  if (
    input.windows.some(
      (w) =>
        !current.departments.some((d) => d.id === w.departmentId && d.active),
    )
  )
    conflict(
      'DOCTOR_DEPARTMENT_UNAVAILABLE',
      'Choose an active assigned department.',
    );
  if (
    JSON.stringify(input.windows) === JSON.stringify(current.windows) &&
    JSON.stringify(input.exceptions) === JSON.stringify(current.exceptions)
  )
    return current;
  // Open appointments are never silently displaced. Unbooked future slots can be retired and rebuilt from the new schedule.
  const [dependency] = await tx.$queryRaw<
    { used: boolean }[]
  >`SELECT EXISTS(SELECT 1 FROM "Appointment" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "deletedAt" IS NULL AND "status" IN ('PENDING','CONFIRMED','IN_PROGRESS')) AS used`;
  if (!dependency || dependency.used)
    conflict(
      'SCHEDULE_IN_USE',
      'Resolve open appointments before changing this schedule.',
    );
  await tx.$executeRaw`UPDATE "AppointmentSlot" SET "active"=false,"version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "active" AND "endsAt">clock_timestamp()`;
  await tx.$executeRaw`DELETE FROM "DoctorAvailability" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid AND "active"`;
  await tx.$executeRaw`DELETE FROM "AvailabilityException" WHERE "hospitalId"=${hospitalId}::uuid AND "doctorId"=${id}::uuid`;
  for (const w of input.windows)
    await tx.$executeRaw`INSERT INTO "DoctorAvailability" ("id","hospitalId","doctorId","departmentId","weekday","startMinute","endMinute","slotMinutes","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${id}::uuid,${w.departmentId}::uuid,${w.weekday},${minute(w.startTime)},${minute(w.endTime, true)},${w.slotMinutes},clock_timestamp())`;
  for (const e of input.exceptions)
    await tx.$executeRaw`INSERT INTO "AvailabilityException" ("id","hospitalId","doctorId","date","unavailable","startMinute","endMinute","updatedAt") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${id}::uuid,${e.date}::date,true,${minute(e.startTime)},${minute(e.endTime, true)},clock_timestamp())`;
  await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,'DOCTOR_SCHEDULE_UPDATED','DoctorAvailability',${id},${context.ip},${context.requestId})`;
  return read(tx, hospitalId, id, doctor);
}
