import type {
  AppointmentStatus,
  LabStatus,
  AppointmentSummary,
  CurrentUser,
  SchedulingDashboard,
  DashboardRegistration,
  DashboardPrescription,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { appointmentScope } from '../appointments/appointment-policy';

/** Opt-in only; never accept an actor, tenant or date from the caller. */
export function schedulingDashboardRequested(raw: unknown): boolean | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return null;
  const query = raw as Record<string, unknown>;
  const keys = Object.keys(query);
  return keys.length === 0
    ? false
    : keys.length === 1 && keys[0] === 'core' && query.core === 'true'
      ? true
      : null;
}

export function schedulingDashboardScope(actor: CurrentUser) {
  if (!permits(actor, 'GET /dashboard') || !permits(actor, 'GET /patients'))
    return null;
  if (actor.role !== 'DOCTOR' && actor.role !== 'RECEPTIONIST') return null;
  if (actor.role === 'RECEPTIONIST' && !permits(actor, 'GET /invoices'))
    return null;
  const scope = appointmentScope(actor, 'GET /appointments');
  if (!scope) return null;
  if (
    actor.role === 'DOCTOR' &&
    (!permits(actor, 'GET /prescriptions') ||
      !permits(actor, 'GET /bed-allocations') ||
      !permits(actor, 'GET /lab-orders'))
  )
    return null;
  return scope;
}

interface ScheduleRow {
  hospitalName: string;
  timeZone: string;
  today: string;
  asOf: string;
  statusCounts: Record<AppointmentStatus, number>;
  appointments: AppointmentSummary[];
  upcomingDates: { date: string; count: number }[];
  admittedPatients: number;
  labStatusCounts: Record<LabStatus, number>;
  recentPrescriptions: DashboardPrescription[];
  registrationsToday: number;
  draftInvoices: number;
  recentRegistrations: DashboardRegistration[];
}

/** One statement provides a coherent hospital-local snapshot. No clinical note,
 * medication instructions, contact, emergency reason or signature is selected. */
export async function readSchedulingDashboard(
  tx: AuthTransaction,
  actor: CurrentUser,
): Promise<SchedulingDashboard | null> {
  const scope = schedulingDashboardScope(actor);
  if (!scope) return null;
  const h = scope.hospitalId,
    doctorId = scope.doctorId,
    doctor = actor.role === 'DOCTOR';
  const [row] = await tx.$queryRaw<ScheduleRow[]>`
    WITH context AS (
      SELECT h."id" AS "hospitalId", h."name" AS "hospitalName", h."timeZone",
        statement_timestamp()::timestamptz(3) AS now,
        (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
      FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
    ), scoped AS (
      SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."departmentId",a."status",a."emergency",a."version",a."startsAt",a."endsAt"
      FROM "Appointment" a JOIN context c ON c."hospitalId"=a."hospitalId"
      WHERE a."deletedAt" IS NULL AND (${doctorId}::uuid IS NULL OR a."doctorId"=${doctorId}::uuid)
        AND a."startsAt">=(c.today::timestamp AT TIME ZONE c."timeZone")
        AND a."startsAt"<((CASE WHEN ${doctor}::boolean THEN (date_trunc('month', c.today::timestamp)+interval '1 month') ELSE (c.today+1)::timestamp END) AT TIME ZONE c."timeZone")
    ), daily AS (
      SELECT a.* FROM scoped a CROSS JOIN context c WHERE a."startsAt"<((c.today+1)::timestamp AT TIME ZONE c."timeZone")
    ), timeline AS (
      SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."departmentId",a."status"::text AS status,a."emergency",a."version",
        to_char(a."startsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt",
        to_char(a."endsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endsAt",
        p."name" AS "patientName",p."patientNumber",u."name" AS "doctorName",d."name" AS "departmentName",c."hospitalName",c."timeZone"
      FROM daily a JOIN context c ON c."hospitalId"=a."hospitalId"
      JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
      JOIN "Doctor" doc ON doc."hospitalId"=a."hospitalId" AND doc."id"=a."doctorId"
      JOIN "User" u ON u."id"=doc."userId"
      JOIN "Department" d ON d."hospitalId"=a."hospitalId" AND d."id"=a."departmentId"
      ORDER BY a."startsAt",a."id" LIMIT 12
    ), upcoming AS (
      SELECT to_char(a."startsAt" AT TIME ZONE c."timeZone",'YYYY-MM-DD') AS date,count(*)::int AS count
      FROM scoped a CROSS JOIN context c
      WHERE ${doctor}::boolean AND a."startsAt">c.now AND a."status" IN ('PENDING','CONFIRMED')
      GROUP BY 1
    ), registrations AS (
      SELECT p."id",p."hospitalId",p."patientNumber",p."name",to_char(p."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "registeredAt"
      FROM "Patient" p JOIN context c ON c."hospitalId"=p."hospitalId"
      WHERE NOT ${doctor}::boolean AND p."deletedAt" IS NULL
        AND p."createdAt">=(c.today::timestamp AT TIME ZONE c."timeZone") AND p."createdAt"<=c.now AND p."createdAt"<((c.today+1)::timestamp AT TIME ZONE c."timeZone")
    ), recent_registrations AS (SELECT * FROM registrations ORDER BY "registeredAt" DESC,id LIMIT 6),
    recent_rx AS (
      SELECT s."id",s."hospitalId",r."doctorId",r."patientId",r."id" AS "medicalRecordId",p."name" AS "patientName",p."patientNumber",
        to_char(s."issuedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "issuedAt"
      FROM "Prescription" s JOIN context c ON c."hospitalId"=s."hospitalId"
      JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r."id"=s."medicalRecordId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."doctorId"=r."doctorId" AND a."patientId"=r."patientId"
      JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId"
      WHERE ${doctor}::boolean AND r."doctorId"=${doctorId}::uuid AND s."signedAt" IS NOT NULL AND s."issuedAt"<=c.now AND s."signatureAttachmentId" IS NOT NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
      ORDER BY s."issuedAt" DESC,s."id" LIMIT 6
    ), doctor_lab AS (
      SELECT o."status" FROM "LabOrder" o JOIN context c ON c."hospitalId"=o."hospitalId"
      JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p."id"=r."patientId"
      JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId"
      WHERE ${doctor}::boolean AND r."doctorId"=${doctorId}::uuid AND d."userId"=${actor.id}::uuid
        AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
    ), admitted AS (
      SELECT count(DISTINCT a."patientId")::int AS total FROM "BedAllocation" a JOIN context c ON c."hospitalId"=a."hospitalId"
      JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p."id"=a."patientId"
      JOIN "Bed" b ON b."hospitalId"=a."hospitalId" AND b."id"=a."bedId"
      JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r."id"=b."roomId"
      JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w."id"=r."wardId"
      WHERE ${doctor}::boolean AND p."deletedAt" IS NULL AND b."active" AND r."active" AND w."active" AND a."dischargedAt" IS NULL AND a."admittedAt"<=c.now
        AND EXISTS(SELECT 1 FROM "PatientCareAssignment" ca WHERE ca."hospitalId"=a."hospitalId" AND ca."patientId"=a."patientId" AND ca."staffId"=${actor.id}::uuid AND ca."startsAt"<=c.now AND (ca."endsAt" IS NULL OR ca."endsAt">c.now))
    )
    SELECT c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      (SELECT jsonb_build_object('PENDING',count(*) FILTER (WHERE status='PENDING')::int,'CONFIRMED',count(*) FILTER (WHERE status='CONFIRMED')::int,'IN_PROGRESS',count(*) FILTER (WHERE status='IN_PROGRESS')::int,'COMPLETED',count(*) FILTER (WHERE status='COMPLETED')::int,'CANCELLED',count(*) FILTER (WHERE status='CANCELLED')::int,'NO_SHOW',count(*) FILTER (WHERE status='NO_SHOW')::int) FROM daily) AS "statusCounts",
      (SELECT coalesce(jsonb_agg(to_jsonb(timeline) ORDER BY "startsAt",id),'[]'::jsonb) FROM timeline) AS appointments,
      (SELECT coalesce(jsonb_agg(to_jsonb(upcoming) ORDER BY date),'[]'::jsonb) FROM upcoming) AS "upcomingDates",
      (SELECT total FROM admitted) AS "admittedPatients",
      (SELECT jsonb_build_object('ORDERED',count(*) FILTER (WHERE status='ORDERED')::int,'SAMPLE_COLLECTED',count(*) FILTER (WHERE status='SAMPLE_COLLECTED')::int,'PROCESSING',count(*) FILTER (WHERE status='PROCESSING')::int,'PENDING_APPROVAL',count(*) FILTER (WHERE status='PENDING_APPROVAL')::int,'APPROVED',count(*) FILTER (WHERE status='APPROVED')::int,'REJECTED',count(*) FILTER (WHERE status='REJECTED')::int) FROM doctor_lab) AS "labStatusCounts",
      (SELECT coalesce(jsonb_agg(to_jsonb(recent_rx) ORDER BY "issuedAt" DESC,id),'[]'::jsonb) FROM recent_rx) AS "recentPrescriptions",
      (SELECT count(*)::int FROM registrations) AS "registrationsToday",
      (SELECT count(*)::int FROM "Invoice" i WHERE NOT ${doctor}::boolean AND i."hospitalId"=c."hospitalId" AND i."status"='DRAFT') AS "draftInvoices",
      (SELECT coalesce(jsonb_agg(to_jsonb(recent_registrations) ORDER BY "registeredAt" DESC,id),'[]'::jsonb) FROM recent_registrations) AS "recentRegistrations"
    FROM context c`;
  if (!row) throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
  const common = {
    hospitalId: h,
    hospitalName: row.hospitalName,
    timeZone: row.timeZone,
    today: row.today,
    asOf: row.asOf,
    statusCounts: row.statusCounts,
    appointments: row.appointments,
  };
  return doctor
    ? {
        ...common,
        role: 'DOCTOR',
        upcomingDates: row.upcomingDates,
        admittedPatients: row.admittedPatients,
        labStatusCounts: row.labStatusCounts,
        recentPrescriptions: row.recentPrescriptions,
      }
    : {
        ...common,
        role: 'RECEPTIONIST',
        registrationsToday: row.registrationsToday,
        draftInvoices: row.draftInvoices,
        recentRegistrations: row.recentRegistrations,
      };
}
