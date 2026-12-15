import { randomUUID } from 'node:crypto';
import type {
  ApiPage,
  BookableSlots,
  CurrentUser,
  Department,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import type { AuditContext } from '../auth/auth-audit';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { getBookableSchedule } from './availability-service';
import { cachedWindows, type SlotCache } from './slot-cache';
import { localDate, withinHorizon, type SlotQuery } from './slot-policy';
import { departmentQuery } from '../departments/department-policy';

export function bookableDepartmentQuery(raw: unknown) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Object.keys(raw).some((k) => !['page', 'limit'].includes(k))
  )
    return null;
  return departmentQuery(raw);
}
export async function bookableDepartments(
  tx: AuthTransaction,
  actor: CurrentUser,
  query: { page: number; limit: number },
): Promise<ApiPage<Pick<Department, 'id' | 'name'>>> {
  if (!actor.hospitalId || !permits(actor, 'GET /departments/bookable'))
    throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const { page, limit } = query;
  const [row] = await tx.$queryRaw<
    { total: number; items: Pick<Department, 'id' | 'name'>[] }[]
  >`
    WITH found AS (
      SELECT p."id",p."name" FROM "Department" p JOIN "Hospital" h ON h."id"=p."hospitalId"
      WHERE p."hospitalId"=${actor.hospitalId}::uuid AND p."active" AND h."status"='VERIFIED'
      AND EXISTS(SELECT 1 FROM "DoctorDepartment" dd JOIN "Doctor" d ON d."hospitalId"=dd."hospitalId" AND d."id"=dd."doctorId"
      JOIN "User" u ON u."id"=d."userId" JOIN "HospitalMembership" m ON m."userId"=u."id" AND m."hospitalId"=d."hospitalId"
      JOIN "StaffDepartment" sd ON sd."hospitalId"=dd."hospitalId" AND sd."departmentId"=dd."departmentId" AND sd."userId"=d."userId"
      WHERE dd."hospitalId"=p."hospitalId" AND dd."departmentId"=p."id" AND d."active" AND d."deletedAt" IS NULL AND u."roleCode"='DOCTOR' AND u."active" AND u."emailVerifiedAt" IS NOT NULL)
    ), selected AS (SELECT * FROM found ORDER BY lower(name),id OFFSET ${(page - 1) * limit} LIMIT ${limit})
    SELECT (SELECT count(*)::int FROM found) AS total, coalesce(jsonb_agg(to_jsonb(selected) ORDER BY lower(name),id),'[]'::jsonb) AS items FROM selected`;
  return {
    success: true,
    data: row.items.map(({ id, name }) => ({ id, name })),
    meta: {
      page,
      limit,
      total: row.total,
      totalPages: Math.ceil(row.total / limit),
    },
  };
}

/** Idempotent technical materialization, under the same lock as schedule/profile writes. No booking is created here. */
export async function getBookableSlots(
  tx: AuthTransaction,
  actor: CurrentUser,
  id: string,
  query: SlotQuery,
  cache: SlotCache,
  secret: Buffer,
  context: AuditContext,
): Promise<BookableSlots> {
  const schedule = await getBookableSchedule(tx, actor, id);
  const hospitalId = schedule.hospitalId;
  if (
    query.departmentId &&
    !schedule.departments.some((d) => d.id === query.departmentId && d.active)
  )
    throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
  const [clock] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  if (
    !clock ||
    !withinHorizon(query, localDate(schedule.timeZone, clock.now.getTime()))
  )
    invalidRequest();
  const candidates = (
    await cachedWindows(cache, secret, schedule, query)
  ).filter(
    (w) =>
      (!query.departmentId || w.departmentId === query.departmentId) &&
      Date.parse(w.startsAt) > clock.now.getTime(),
  );
  const scope = {
    hospitalId,
    doctorId: id,
    timeZone: schedule.timeZone,
    from: query.from,
    to: query.to,
    departmentId: query.departmentId,
  };
  if (!candidates.length) return { ...scope, slots: [], occupied: [] };
  const patientId = actor.role === 'PATIENT' ? actor.patientId! : null;
  const payload = JSON.stringify(candidates);
  // Cache never contains occupancy. Materialize only schedule-derived future intervals without conflicting appointments.
  const changed = await tx.$executeRaw`
    WITH candidates AS (SELECT * FROM jsonb_to_recordset(${payload}::jsonb) AS c("departmentId" uuid,"startsAt" timestamptz,"endsAt" timestamptz))
    INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","active","updatedAt")
    SELECT gen_random_uuid(),${hospitalId}::uuid,${id}::uuid,c."departmentId",c."startsAt",c."endsAt",true,clock_timestamp()
    FROM candidates c WHERE c."startsAt">clock_timestamp()
    AND NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND (a."doctorId"=${id}::uuid OR a."patientId"=${patientId}::uuid) AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND a."startsAt"<c."endsAt" AND a."endsAt">c."startsAt")
    ON CONFLICT ("hospitalId","doctorId","startsAt","endsAt") DO UPDATE SET "active"=true,"departmentId"=EXCLUDED."departmentId","version"="AppointmentSlot"."version"+1,"updatedAt"=clock_timestamp()
    WHERE (NOT "AppointmentSlot"."active" OR "AppointmentSlot"."departmentId"<>EXCLUDED."departmentId")
    AND ("AppointmentSlot"."departmentId"=EXCLUDED."departmentId" OR NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"="AppointmentSlot"."hospitalId" AND a."slotId"="AppointmentSlot"."id"))`;
  if (changed)
    await tx.$executeRaw`INSERT INTO "AuditLog" ("id","hospitalId","actorId","action","entityType","entityId","ipAddress","requestId") VALUES (${randomUUID()}::uuid,${hospitalId}::uuid,${actor.id}::uuid,'DOCTOR_SLOTS_MATERIALIZED','Doctor',${id},${context.ip},${context.requestId})`;
  const rows = await tx.$queryRaw<
    {
      id: string;
      doctorId: string;
      departmentId: string;
      startsAt: Date;
      endsAt: Date;
    }[]
  >`
    SELECT s."id",s."doctorId",s."departmentId",s."startsAt",s."endsAt" FROM "AppointmentSlot" s
    JOIN jsonb_to_recordset(${payload}::jsonb) AS c("departmentId" uuid,"startsAt" timestamptz,"endsAt" timestamptz) ON c."departmentId"=s."departmentId" AND c."startsAt"=s."startsAt" AND c."endsAt"=s."endsAt"
    WHERE s."hospitalId"=${hospitalId}::uuid AND s."doctorId"=${id}::uuid AND s."active" AND s."startsAt">clock_timestamp()
    AND NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=s."hospitalId" AND (a."doctorId"=s."doctorId" OR a."patientId"=${patientId}::uuid) AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND a."startsAt"<s."endsAt" AND a."endsAt">s."startsAt")
    ORDER BY s."startsAt",s."id" LIMIT 2016`;
  const occupied =
    actor.role === 'HOSPITAL_ADMIN' ||
    (actor.role === 'DOCTOR' && actor.doctorId === id)
      ? await tx.$queryRaw<
          { departmentId: string; startsAt: Date; endsAt: Date }[]
        >`
    SELECT c."departmentId",c."startsAt",c."endsAt" FROM jsonb_to_recordset(${payload}::jsonb) AS c("departmentId" uuid,"startsAt" timestamptz,"endsAt" timestamptz)
    WHERE c."startsAt">clock_timestamp() AND EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${hospitalId}::uuid AND a."doctorId"=${id}::uuid AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW') AND a."startsAt"<c."endsAt" AND a."endsAt">c."startsAt") ORDER BY c."startsAt" LIMIT 2016`
      : [];
  return {
    ...scope,
    slots: rows.map((r) => ({
      id: r.id,
      doctorId: r.doctorId,
      departmentId: r.departmentId,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
    })),
    occupied: occupied.map((r) => ({
      departmentId: r.departmentId,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
    })),
  };
}
