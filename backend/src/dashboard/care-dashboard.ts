import type {
  CurrentUser,
  NurseDashboard,
  PatientDashboard,
} from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { isAuthId } from '../auth/auth-secrets';
import { appointmentScope } from '../appointments/appointment-policy';
import { recordActor } from '../medical-records/record-policy';
import { readSchedulingDashboard } from './scheduling-dashboard';
import { readOperationalDashboard } from './operational-dashboard';

export function careDashboardScope(actor: CurrentUser) {
  if (
    !permits(actor, 'GET /dashboard') ||
    !isAuthId(actor.hospitalId) ||
    !recordActor(actor, 'GET /medical-records/:patientId')
  )
    return null;
  if (
    actor.role === 'NURSE' &&
    [
      'GET /patients',
      'GET /wards',
      'GET /rooms',
      'GET /beds',
      'GET /bed-allocations',
    ].every((p) => permits(actor, p))
  )
    return { hospitalId: actor.hospitalId, role: actor.role };
  if (
    actor.role === 'PATIENT' &&
    appointmentScope(actor, 'GET /appointments') &&
    permits(actor, 'GET /prescriptions') &&
    permits(actor, 'GET /lab-orders') &&
    permits(actor, 'GET /invoices') &&
    isAuthId(actor.patientId)
  )
    return {
      hospitalId: actor.hospitalId,
      role: actor.role,
      patientId: actor.patientId,
    };
  return null;
}
function missing(): never {
  throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
}

export async function readCareDashboard(
  tx: AuthTransaction,
  actor: CurrentUser,
): Promise<NurseDashboard | PatientDashboard | null> {
  const scope = careDashboardScope(actor);
  if (!scope) return null;
  const h = scope.hospitalId;
  if (scope.role === 'NURSE') {
    const [row] = await tx.$queryRaw<Omit<NurseDashboard, 'role'>[]>`
      WITH context AS (
        SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",statement_timestamp()::timestamptz(3) AS now,
          (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
        FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
      ), wards AS (
        SELECT w."id",w."hospitalId",w."name" FROM "Ward" w JOIN context c ON c."hospitalId"=w."hospitalId"
        JOIN "WardNurseAssignment" na ON na."hospitalId"=w."hospitalId" AND na."wardId"=w."id" AND na."nurseId"=${actor.id}::uuid WHERE w."active"
      ), beds AS (
        SELECT b."id",b."hospitalId",w."id" AS "wardId",w."name" AS "wardName",r."name" AS "roomName",b."name" AS "bedName",a."patientId"
        FROM wards w JOIN "Room" r ON r."hospitalId"=w."hospitalId" AND r."wardId"=w."id" AND r."active"
        JOIN "Bed" b ON b."hospitalId"=r."hospitalId" AND b."roomId"=r."id" AND b."active"
        JOIN context c ON c."hospitalId"=b."hospitalId"
        LEFT JOIN "BedAllocation" a ON a."hospitalId"=b."hospitalId" AND a."bedId"=b."id" AND a."dischargedAt" IS NULL AND a."admittedAt"<=c.now
      ), ward_counts AS (
        SELECT w."id",w."hospitalId",w."name",count(b."id")::int AS "activeBeds",count(b."patientId")::int AS "occupiedBeds"
        FROM wards w LEFT JOIN beds b ON b."hospitalId"=w."hospitalId" AND b."wardId"=w."id" GROUP BY w."id",w."hospitalId",w."name"
      ), assigned AS (
        SELECT p."id",p."hospitalId",p."name" AS "patientName",p."patientNumber"
        FROM "Patient" p JOIN context c ON c."hospitalId"=p."hospitalId"
        WHERE p."deletedAt" IS NULL AND (EXISTS(SELECT 1 FROM "PatientCareAssignment" ca WHERE ca."hospitalId"=p."hospitalId" AND ca."patientId"=p."id" AND ca."staffId"=${actor.id}::uuid AND ca."startsAt"<=c.now AND (ca."endsAt" IS NULL OR ca."endsAt">c.now)) OR medcore_has_ward_care(p."hospitalId",p."id",${actor.id}::uuid))
      ), patients AS (
        SELECT p.*,CASE WHEN b."id" IS NULL THEN NULL ELSE jsonb_build_object('wardId',b."wardId",'wardName',b."wardName",'roomName',b."roomName",'bedName',b."bedName") END AS bed
        FROM assigned p LEFT JOIN beds b ON b."hospitalId"=p."hospitalId" AND b."patientId"=p."id" ORDER BY p."patientName",p."id" LIMIT 12
      ), records AS (
        SELECT m."id",m."hospitalId",m."patientId",p."patientName",p."patientNumber"
        FROM "MedicalRecord" m JOIN assigned p ON p."hospitalId"=m."hospitalId" AND p."id"=m."patientId"
        JOIN "Appointment" a ON a."hospitalId"=m."hospitalId" AND a."id"=m."appointmentId" AND a."patientId"=m."patientId" AND a."doctorId"=m."doctorId"
        WHERE a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED')
      ), recent_vitals AS (
        SELECT v."id",m."hospitalId",m."patientId",m."patientName",m."patientNumber",m."id" AS "medicalRecordId",
          to_char(v."recordedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at",
          jsonb_strip_nulls(jsonb_build_object('systolic',v."systolic",'diastolic',v."diastolic",'pulse',v."pulse",'temperatureC',v."temperatureC",'spo2',v."spo2",'heightCm',v."heightCm",'weightKg',v."weightKg",'bmi',v."bmi")) AS measurements
        FROM "Vitals" v JOIN records m ON m."hospitalId"=v."hospitalId" AND m."id"=v."medicalRecordId"
        JOIN context c ON c."hospitalId"=m."hospitalId" WHERE v."recordedAt"<=c.now ORDER BY v."recordedAt" DESC,v."id" LIMIT 6
      ), recent_care AS (
        SELECT n."id",m."hospitalId",m."patientId",m."patientName",m."patientNumber",m."id" AS "medicalRecordId",
          to_char(n."administeredAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at"
        FROM "MedicationAdministration" n JOIN records m ON m."hospitalId"=n."hospitalId" AND m."id"=n."medicalRecordId"
        JOIN context c ON c."hospitalId"=m."hospitalId" WHERE n."administeredAt"<=c.now AND n."createdAt"<=c.now ORDER BY n."administeredAt" DESC,n."id" LIMIT 6
      )
      SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
        (SELECT count(*)::int FROM assigned) AS "assignedPatients",(SELECT count(*)::int FROM wards) AS "assignedWards",
        (SELECT count(*)::int FROM beds) AS "activeBeds",(SELECT count("patientId")::int FROM beds) AS "occupiedBeds",
        (SELECT coalesce(jsonb_agg(to_jsonb(patients) ORDER BY "patientName",id),'[]'::jsonb) FROM patients) AS patients,
        (SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY name,id),'[]'::jsonb) FROM (SELECT * FROM ward_counts ORDER BY name,id LIMIT 12) w) AS wards,
        (SELECT coalesce(jsonb_agg(to_jsonb(recent_vitals) ORDER BY "at" DESC,id),'[]'::jsonb) FROM recent_vitals) AS "recentVitals",
        (SELECT coalesce(jsonb_agg(to_jsonb(recent_care) ORDER BY "at" DESC,id),'[]'::jsonb) FROM recent_care) AS "recentCareNotes"
      FROM context c`;
    if (!row) missing();
    return { ...row, role: 'NURSE' };
  }
  const [row] = await tx.$queryRaw<Omit<PatientDashboard, 'role'>[]>`
    WITH context AS (
      SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",p."id" AS "patientId",p."name" AS "patientName",p."patientNumber",statement_timestamp()::timestamptz(3) AS now,
        (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
      FROM "Hospital" h JOIN "Patient" p ON p."hospitalId"=h."id" AND p."id"=${scope.patientId}::uuid AND p."deletedAt" IS NULL
      JOIN "PatientAccount" pa ON pa."hospitalId"=p."hospitalId" AND pa."patientId"=p."id" AND pa."userId"=${actor.id}::uuid
      WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
    ), upcoming AS (
      SELECT a."id",a."hospitalId",a."patientId",a."doctorId",a."departmentId",a."status"::text AS status,a."emergency",a."version",
        to_char(a."startsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt",to_char(a."endsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "endsAt",
        c."patientName",c."patientNumber",u."name" AS "doctorName",d."name" AS "departmentName",c."hospitalName",c."timeZone"
      FROM "Appointment" a JOIN context c ON c."hospitalId"=a."hospitalId" AND c."patientId"=a."patientId"
      JOIN "Doctor" doc ON doc."hospitalId"=a."hospitalId" AND doc."id"=a."doctorId" JOIN "User" u ON u."id"=doc."userId"
      JOIN "Department" d ON d."hospitalId"=a."hospitalId" AND d."id"=a."departmentId"
      WHERE a."deletedAt" IS NULL AND a."status" IN ('PENDING','CONFIRMED') AND a."startsAt">c.now
    ), released AS (
      SELECT r."id",r."hospitalId",r."patientId",r."doctorId",r."appointmentId",u."name" AS "doctorName",
        to_char(r."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        to_char(r."releasedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "releasedAt"
      FROM "MedicalRecord" r JOIN context c ON c."hospitalId"=r."hospitalId" AND c."patientId"=r."patientId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      JOIN "Doctor" d ON d."hospitalId"=r."hospitalId" AND d."id"=r."doctorId" JOIN "User" u ON u."id"=d."userId"
      WHERE a."deletedAt" IS NULL AND a."status"='COMPLETED' AND r."releasedAt" IS NOT NULL AND r."releasedAt"<=c.now
    ), prescriptions AS (
      SELECT s."id",s."hospitalId",r."patientId",r."doctorId",r."doctorName",r."id" AS "medicalRecordId",r."releasedAt",
        to_char(s."issuedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "issuedAt",s."snapshotCiphertext" IS NOT NULL AS "pdfAvailable"
      FROM "Prescription" s JOIN released r ON r."hospitalId"=s."hospitalId" AND r."id"=s."medicalRecordId"
      WHERE s."signedAt" IS NOT NULL AND s."signatureAttachmentId" IS NOT NULL AND s."signedAt"<=r."releasedAt"::timestamptz AND s."issuedAt"<=r."releasedAt"::timestamptz
    ), approved_lab AS (
      SELECT o."id" FROM "LabOrder" o JOIN context c ON c."hospitalId"=o."hospitalId"
      JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r."id"=o."medicalRecordId" AND r."patientId"=c."patientId"
      JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a."id"=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId"
      WHERE a."deletedAt" IS NULL AND a."status" IN ('IN_PROGRESS','COMPLETED') AND o."status"='APPROVED' AND o."approvedAt" IS NOT NULL
    ), own_invoices AS (
      SELECT i."id",GREATEST(i."total"-coalesce((SELECT sum(p."amount") FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i."id" AND p."status"='SUCCEEDED'),0),0) AS outstanding
      FROM "Invoice" i JOIN context c ON c."hospitalId"=i."hospitalId" AND c."patientId"=i."patientId"
      WHERE i."issuedAt" IS NOT NULL AND i."status" IN ('ISSUED','PARTIALLY_PAID','PAID') AND i."currency"='INR'
    )
    SELECT c."hospitalId",c."hospitalName",c."timeZone",c."patientId",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      (SELECT count(*)::int FROM upcoming) AS "upcomingAppointments",(SELECT count(*)::int FROM released) AS "releasedRecords",(SELECT count(*)::int FROM prescriptions) AS "releasedPrescriptions",
      (SELECT count(*)::int FROM approved_lab) AS "approvedLabReports",
      (SELECT count(*)::int FROM own_invoices) AS "issuedInvoices",
      (SELECT coalesce(sum(outstanding),0)::numeric(24,2)::text FROM own_invoices) AS "outstandingBalance",
      (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY "startsAt",id),'[]'::jsonb) FROM (SELECT * FROM upcoming ORDER BY "startsAt",id LIMIT 12) a) AS appointments,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY "releasedAt" DESC,id),'[]'::jsonb) FROM (SELECT * FROM released ORDER BY "releasedAt" DESC,id LIMIT 6) r) AS "recentRecords",
      (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY "issuedAt" DESC,id),'[]'::jsonb) FROM (SELECT * FROM prescriptions ORDER BY "issuedAt" DESC,id LIMIT 6) s) AS "recentPrescriptions"
    FROM context c`;
  if (!row) missing();
  return { ...row, role: 'PATIENT' };
}

export async function readCoreDashboard(
  tx: AuthTransaction,
  actor: CurrentUser,
) {
  if (actor.role === 'NURSE' || actor.role === 'PATIENT')
    return readCareDashboard(tx, actor);
  if (actor.role === 'DOCTOR' || actor.role === 'RECEPTIONIST')
    return readSchedulingDashboard(tx, actor);
  return readOperationalDashboard(tx, actor);
}
