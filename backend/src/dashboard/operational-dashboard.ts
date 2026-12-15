import type { CurrentUser, OperationalDashboard, OperationalDashboardRole } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { auditActions } from '../audit/audit-policy';

const required: Record<OperationalDashboardRole, readonly string[]> = {
  "SUPER_ADMIN": [
    "GET /hospitals",
    "GET /hospitals/:id/subscriptions",
    "GET /audit-logs"
  ],
  "HOSPITAL_ADMIN": [
    "GET /patients",
    "GET /appointments",
    "GET /doctors",
    "GET /wards",
    "GET /rooms",
    "GET /beds",
    "GET /bed-allocations",
    "GET /invoices",
    "GET /analytics/revenue",
    "GET /analytics/operations",
    "GET /audit-logs"
  ],
  "LAB_TECHNICIAN": [
    "GET /lab-orders",
    "GET /lab-tests"
  ],
  "PHARMACIST": [
    "GET /prescriptions",
    "GET /medicines",
    "GET /medicine-batches"
  ],
  "ACCOUNTANT": [
    "GET /invoices",
    "GET /payments/reconciliation",
    "GET /insurance-claims"
  ]
};
const auditPairs = JSON.stringify(Object.entries(auditActions).map(([action, entityType]) => ({ action, entityType })));

export function operationalDashboardRole(actor: CurrentUser): OperationalDashboardRole | null {
  if (!Object.prototype.hasOwnProperty.call(required, actor.role) || !permits(actor, 'GET /dashboard')) return null;
  const role = actor.role as OperationalDashboardRole;
  return required[role].every(permission => permits(actor, permission)) ? role : null;
}
type Snapshot = Omit<OperationalDashboard, 'role'>;

/** Each branch is one parameterized, bounded, read-only snapshot. */
export async function readOperationalDashboard(tx: AuthTransaction, actor: CurrentUser): Promise<OperationalDashboard | null> {
  const role = operationalDashboardRole(actor);
  if (!role) return null;
  const h = actor.hospitalId;
  let rows: Snapshot[];
  switch (role) {
    case 'SUPER_ADMIN':
      rows = await tx.$queryRaw<Snapshot[]>`
    WITH context AS (
 SELECT NULL::uuid AS "hospitalId",'Platform workspace'::text AS "hospitalName",'Asia/Kolkata'::text AS "timeZone",statement_timestamp()::timestamptz(3) AS now,
 (statement_timestamp()::timestamptz(3) AT TIME ZONE 'Asia/Kolkata')::date AS today
),
    hospitals AS (SELECT h."id",h."name",h."status"::text AS status,h."createdAt",h."verifiedAt",h."updatedAt",h."timeZone" FROM "Hospital" h CROSS JOIN context c WHERE h."createdAt"<=c.now),
    subscriptions AS (SELECT s."id",s."hospitalId",h."name",s."amount",s."periodStart",s."periodEnd",s."updatedAt",CASE WHEN s."status"='EXPIRED' OR (c.now AT TIME ZONE h."timeZone")::date>s."periodEnd" THEN 'EXPIRED' WHEN s."status"='ACTIVE' AND s."periodStart"<=(c.now AT TIME ZONE h."timeZone")::date THEN 'ACTIVE' ELSE 'INACTIVE' END AS status FROM "HospitalSubscription" s JOIN hospitals h ON h.id=s."hospitalId" CROSS JOIN context c WHERE s."createdAt"<=c.now AND s."currency"='INR'),
    hospital_rows AS (SELECT id AS id,id AS "hospitalId",name AS label,CASE WHEN "verifiedAt" IS NULL THEN 'Not yet verified' ELSE 'Verified '||to_char("verifiedAt" AT TIME ZONE "timeZone",'YYYY-MM-DD') END AS detail,status AS status,to_char("updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM hospitals),
    subscription_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId",name AS label,to_char("periodStart",'YYYY-MM-DD')||' to '||to_char("periodEnd",'YYYY-MM-DD') AS detail,status AS status,to_char("updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,amount::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM subscriptions),
    platform_activity AS (SELECT a.id AS id,a."hospitalId" AS "hospitalId",a.action AS label,h.name AS detail,'RECORDED' AS status,to_char(a."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM "AuditLog" a JOIN hospitals h ON h.id=a."hospitalId" CROSS JOIN context c WHERE a."createdAt"<=c.now AND ((a."entityType"='Hospital' AND a.action IN ('HOSPITAL_CREATED','HOSPITAL_UPDATED','HOSPITAL_VERIFIED','HOSPITAL_SUSPENDED')) OR (a."entityType"='HospitalSubscription' AND a.action IN ('SUBSCRIPTION_CREATED','SUBSCRIPTION_STATUS_CHANGED'))))
    SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      jsonb_build_object('verifiedHospitals',(SELECT count(*)::int FROM hospitals WHERE status='VERIFIED'),'pendingHospitals',(SELECT count(*)::int FROM hospitals WHERE status='PENDING'),'suspendedHospitals',(SELECT count(*)::int FROM hospitals WHERE status='SUSPENDED'),'registeredHospitals',(SELECT count(*)::int FROM hospitals),'activeSubscriptions',(SELECT count(*)::int FROM subscriptions WHERE status='ACTIVE')) AS counts,
      '{}'::jsonb AS amounts,
      jsonb_build_object('hospitals',jsonb_build_object('total',(SELECT count(*)::int FROM hospital_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM hospital_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'subscriptions',jsonb_build_object('total',(SELECT count(*)::int FROM subscription_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM subscription_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'activity',jsonb_build_object('total',(SELECT count(*)::int FROM platform_activity),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM platform_activity ORDER BY at DESC NULLS LAST,id LIMIT 8) v))) AS "groups",
      '[]'::jsonb AS trend
    FROM context c`;
      break;
    case 'HOSPITAL_ADMIN':
      rows = await tx.$queryRaw<Snapshot[]>`
    WITH context AS (
 SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",statement_timestamp()::timestamptz(3) AS now,
 (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
 FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
),
    daily_appointments AS (SELECT a.id,a."hospitalId",a.status::text AS status,a."startsAt",p."patientNumber",d.name AS department FROM "Appointment" a JOIN context c ON c."hospitalId"=a."hospitalId" JOIN "Patient" p ON p."hospitalId"=a."hospitalId" AND p.id=a."patientId" JOIN "Department" d ON d."hospitalId"=a."hospitalId" AND d.id=a."departmentId" WHERE a."deletedAt" IS NULL AND (a."startsAt" AT TIME ZONE c."timeZone")::date=c.today),
    week_dates AS (SELECT c.today-days.n AS day FROM context c CROSS JOIN generate_series(0,6) AS days(n)),
    week_appointments AS (SELECT (a."startsAt" AT TIME ZONE c."timeZone")::date AS day,count(*)::int AS count FROM "Appointment" a JOIN context c ON c."hospitalId"=a."hospitalId" WHERE a."deletedAt" IS NULL AND a."startsAt">=((c.today-6)::timestamp AT TIME ZONE c."timeZone") AND a."startsAt"<((c.today+1)::timestamp AT TIME ZONE c."timeZone") GROUP BY 1),
    beds AS (SELECT b.id,b."hospitalId",w.id AS "wardId",w.name AS "wardName",EXISTS(SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b.id AND a."admittedAt"<=c.now AND a."dischargedAt" IS NULL) AS occupied FROM "Bed" b JOIN context c ON c."hospitalId"=b."hospitalId" JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r.id=b."roomId" AND r.active JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w.id=r."wardId" AND w.active WHERE b.active),
    ward_counts AS (SELECT w.id,w."hospitalId",w.name,count(b.id)::int AS capacity,(count(b.id) FILTER (WHERE b.occupied))::int AS occupied FROM "Ward" w JOIN context c ON c."hospitalId"=w."hospitalId" LEFT JOIN beds b ON b."hospitalId"=w."hospitalId" AND b."wardId"=w.id WHERE w.active GROUP BY w.id,w."hospitalId",w.name),
    registrations AS (SELECT p.id FROM "Patient" p JOIN context c ON c."hospitalId"=p."hospitalId" WHERE p."deletedAt" IS NULL AND (p."createdAt" AT TIME ZONE c."timeZone")::date=c.today AND p."createdAt"<=c.now),
    active_doctors AS (SELECT d.id FROM "Doctor" d JOIN context c ON c."hospitalId"=d."hospitalId" JOIN "HospitalMembership" m ON m."hospitalId"=d."hospitalId" AND m."userId"=d."userId" JOIN "User" u ON u.id=m."userId" WHERE d.active AND d."deletedAt" IS NULL AND u.active AND u."emailVerifiedAt" IS NOT NULL AND u."roleCode"='DOCTOR'),
    lab_tests_today AS (SELECT t.id FROM "LabOrderTest" t JOIN context c ON c."hospitalId"=t."hospitalId" JOIN "LabOrder" o ON o."hospitalId"=t."hospitalId" AND o.id=t."orderId" JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r.id=o."medicalRecordId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a.id=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p.id=r."patientId" WHERE a."deletedAt" IS NULL AND a.status IN ('IN_PROGRESS','COMPLETED') AND p."deletedAt" IS NULL AND (o."createdAt" AT TIME ZONE c."timeZone")::date=c.today AND o."createdAt"<=c.now),
    stock AS (SELECT m.id,m."hospitalId",m.name,m."reorderLevel",coalesce(sum(b.quantity) FILTER (WHERE NOT b.quarantined AND b."expiresOn">=c.today AND b.quantity>0),0) AS eligible FROM "Medicine" m JOIN context c ON c."hospitalId"=m."hospitalId" LEFT JOIN "MedicineBatch" b ON b."hospitalId"=m."hospitalId" AND b."medicineId"=m.id WHERE m.active GROUP BY m.id,m."hospitalId",m.name,m."reorderLevel"),
    low_stock AS (SELECT id AS id,"hospitalId" AS "hospitalId",name AS label,'' AS detail,'LOW_STOCK' AS status,NULL::text AS at,NULL::text AS amount,NULL::text AS balance,eligible::int AS quantity,"reorderLevel" AS capacity FROM stock WHERE eligible<"reorderLevel"),
    issued AS (SELECT i.id,i."hospitalId",i."invoiceNumber",i.total,i.status::text AS status,i."createdAt",i."issuedAt",i."patientId" FROM "Invoice" i JOIN context c ON c."hospitalId"=i."hospitalId" WHERE i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i."issuedAt" IS NOT NULL AND i."issuedAt"<=c.now AND i.currency='INR'),
    confirmed AS (SELECT p.id,p."hospitalId",p."invoiceId",i."invoiceNumber",p.amount,p.method::text AS method,p."confirmedAt",p."reconciledAt",(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated FROM "Payment" p JOIN issued i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" JOIN context c ON c."hospitalId"=p."hospitalId" WHERE p.status='SUCCEEDED' AND p."confirmedAt" IS NOT NULL AND p."confirmedAt"<=c.now),
    today_collections AS (SELECT p.* FROM confirmed p CROSS JOIN context c WHERE (p."confirmedAt" AT TIME ZONE c."timeZone")::date=c.today),
    appointment_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId","patientNumber" AS label,department AS detail,status AS status,to_char("startsAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM daily_appointments),
    ward_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId",name AS label,'' AS detail,CASE WHEN capacity=0 THEN 'NO_BEDS' WHEN occupied=capacity THEN 'FULL' ELSE 'AVAILABLE' END AS status,NULL::text AS at,NULL::text AS amount,NULL::text AS balance,occupied AS quantity,capacity AS capacity FROM ward_counts),
    admin_activity AS (SELECT a.id AS id,a."hospitalId" AS "hospitalId",a.action AS label,a."entityType" AS detail,'RECORDED' AS status,to_char(a."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM "AuditLog" a JOIN context c ON c."hospitalId"=a."hospitalId" JOIN jsonb_to_recordset(${auditPairs}::jsonb) AS allowed(action text,"entityType" text) ON allowed.action=a.action AND allowed."entityType"=a."entityType" WHERE a."createdAt"<=c.now AND a."actorId" IS NOT NULL)
    SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      jsonb_build_object('registrationsToday',(SELECT count(*)::int FROM registrations),'appointmentsToday',(SELECT count(*)::int FROM daily_appointments),'activeBeds',(SELECT count(*)::int FROM beds),'occupiedBeds',(SELECT count(*)::int FROM beds WHERE occupied),'activeDoctors',(SELECT count(*)::int FROM active_doctors),'labTestsToday',(SELECT count(*)::int FROM lab_tests_today)) AS counts,
      jsonb_build_object('cashToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method='CASH'),'simulatedToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method<>'CASH' AND simulated),'providerTestToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method<>'CASH' AND NOT simulated)) AS amounts,
      jsonb_build_object('appointments',jsonb_build_object('total',(SELECT count(*)::int FROM appointment_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM appointment_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'wards',jsonb_build_object('total',(SELECT count(*)::int FROM ward_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM ward_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'lowStock',jsonb_build_object('total',(SELECT count(*)::int FROM low_stock),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM low_stock ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'activity',jsonb_build_object('total',(SELECT count(*)::int FROM admin_activity),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM admin_activity ORDER BY at DESC NULLS LAST,id LIMIT 8) v))) AS "groups",
      (SELECT jsonb_agg(jsonb_build_object('date',to_char(d.day,'YYYY-MM-DD'),'count',coalesce(w.count,0)) ORDER BY d.day) FROM week_dates d LEFT JOIN week_appointments w USING(day)) AS trend
    FROM context c`;
      break;
    case 'LAB_TECHNICIAN':
      rows = await tx.$queryRaw<Snapshot[]>`
    WITH context AS (
 SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",statement_timestamp()::timestamptz(3) AS now,
 (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
 FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
),
    orders AS (SELECT o.id,o."hospitalId",o.status::text AS status,o."createdAt",o."updatedAt",p.name AS "patientName",p."patientNumber",(SELECT count(*)::int FROM "LabOrderTest" t WHERE t."hospitalId"=o."hospitalId" AND t."orderId"=o.id) AS tests FROM "LabOrder" o JOIN context c ON c."hospitalId"=o."hospitalId" JOIN "MedicalRecord" r ON r."hospitalId"=o."hospitalId" AND r.id=o."medicalRecordId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a.id=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p.id=r."patientId" WHERE a."deletedAt" IS NULL AND a.status IN ('IN_PROGRESS','COMPLETED') AND p."deletedAt" IS NULL AND o."createdAt"<=c.now),
    lab_queue AS (SELECT id AS id,"hospitalId" AS "hospitalId","patientName" AS label,"patientNumber"||' / '||tests::text||' test(s)' AS detail,status AS status,to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM orders WHERE status NOT IN ('APPROVED','REJECTED')),
    lab_reviewed AS (SELECT id AS id,"hospitalId" AS "hospitalId","patientName" AS label,"patientNumber"||' / '||tests::text||' test(s)' AS detail,status AS status,to_char("updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM orders WHERE status IN ('APPROVED','REJECTED'))
    SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      jsonb_build_object('ordered',(SELECT count(*)::int FROM orders WHERE status='ORDERED'),'sampleCollected',(SELECT count(*)::int FROM orders WHERE status='SAMPLE_COLLECTED'),'processing',(SELECT count(*)::int FROM orders WHERE status='PROCESSING'),'pendingApproval',(SELECT count(*)::int FROM orders WHERE status='PENDING_APPROVAL'),'approved',(SELECT count(*)::int FROM orders WHERE status='APPROVED'),'rejected',(SELECT count(*)::int FROM orders WHERE status='REJECTED')) AS counts,
      '{}'::jsonb AS amounts,
      jsonb_build_object('queue',jsonb_build_object('total',(SELECT count(*)::int FROM lab_queue),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM lab_queue ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'reviewed',jsonb_build_object('total',(SELECT count(*)::int FROM lab_reviewed),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM lab_reviewed ORDER BY at DESC NULLS LAST,id LIMIT 8) v))) AS "groups",
      '[]'::jsonb AS trend
    FROM context c`;
      break;
    case 'PHARMACIST':
      rows = await tx.$queryRaw<Snapshot[]>`
    WITH context AS (
 SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",statement_timestamp()::timestamptz(3) AS now,
 (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
 FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
),
    stock AS (SELECT m.id,m."hospitalId",m.name,m."reorderLevel",coalesce(sum(b.quantity) FILTER (WHERE NOT b.quarantined AND b."expiresOn">=c.today AND b.quantity>0),0) AS eligible FROM "Medicine" m JOIN context c ON c."hospitalId"=m."hospitalId" LEFT JOIN "MedicineBatch" b ON b."hospitalId"=m."hospitalId" AND b."medicineId"=m.id WHERE m.active GROUP BY m.id,m."hospitalId",m.name,m."reorderLevel"),
    low_stock AS (SELECT id AS id,"hospitalId" AS "hospitalId",name AS label,'' AS detail,'LOW_STOCK' AS status,NULL::text AS at,NULL::text AS amount,NULL::text AS balance,eligible::int AS quantity,"reorderLevel" AS capacity FROM stock WHERE eligible<"reorderLevel"),
    prescriptions AS (SELECT s.id,s."hospitalId",s."fulfillmentStatus"::text AS status,s."issuedAt",p.name AS "patientName",p."patientNumber",(SELECT count(*)::int FROM "PrescriptionItem" pi WHERE pi."hospitalId"=s."hospitalId" AND pi."prescriptionId"=s.id) AS items FROM "Prescription" s JOIN context c ON c."hospitalId"=s."hospitalId" JOIN "MedicalRecord" r ON r."hospitalId"=s."hospitalId" AND r.id=s."medicalRecordId" JOIN "Appointment" a ON a."hospitalId"=r."hospitalId" AND a.id=r."appointmentId" AND a."patientId"=r."patientId" AND a."doctorId"=r."doctorId" JOIN "Patient" p ON p."hospitalId"=r."hospitalId" AND p.id=r."patientId" WHERE a."deletedAt" IS NULL AND a.status IN ('IN_PROGRESS','COMPLETED') AND s."signedAt" IS NOT NULL AND s."signatureAttachmentId" IS NOT NULL AND s."issuedAt"<=c.now),
    batch_alerts AS (SELECT b.id,b."hospitalId",m.name,b."batchNumber",b."expiresOn",b.quantity,b.quarantined,b."expiresOn"<c.today AS expired,(m.active AND NOT b.quarantined AND b."expiresOn" BETWEEN c.today AND c.today+30) AS expiring FROM "MedicineBatch" b JOIN context c ON c."hospitalId"=b."hospitalId" JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m.id=b."medicineId" WHERE b.quantity>0),
    fulfilled_today AS (SELECT DISTINCT s.id FROM prescriptions s JOIN "Dispense" d ON d."hospitalId"=s."hospitalId" AND d."prescriptionId"=s.id CROSS JOIN context c WHERE s.status='FULFILLED' AND d."fulfilledAt" IS NOT NULL AND d."fulfilledAt"<=c.now AND (d."fulfilledAt" AT TIME ZONE c."timeZone")::date=c.today),
    pharmacy_queue AS (SELECT id AS id,"hospitalId" AS "hospitalId","patientName" AS label,"patientNumber"||' / '||items::text||' item(s)' AS detail,status AS status,to_char("issuedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,NULL::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM prescriptions WHERE status IN ('PENDING','VERIFIED')),
    expiry_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId",name AS label,'Batch '||"batchNumber"||' / expires '||to_char("expiresOn",'YYYY-MM-DD') AS detail,CASE WHEN expired THEN 'EXPIRED' WHEN quarantined THEN 'QUARANTINED' ELSE 'EXPIRING' END AS status,NULL::text AS at,NULL::text AS amount,NULL::text AS balance,quantity AS quantity,NULL::int AS capacity FROM batch_alerts WHERE expired OR quarantined OR expiring)
    SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      jsonb_build_object('pending',(SELECT count(*)::int FROM prescriptions WHERE status='PENDING'),'verified',(SELECT count(*)::int FROM prescriptions WHERE status='VERIFIED'),'fulfilledToday',(SELECT count(*)::int FROM fulfilled_today),'activeMedicines',(SELECT count(*)::int FROM stock),'expiringBatches',(SELECT count(*)::int FROM batch_alerts WHERE expiring),'expiredBatches',(SELECT count(*)::int FROM batch_alerts WHERE expired),'quarantinedBatches',(SELECT count(*)::int FROM batch_alerts WHERE quarantined)) AS counts,
      '{}'::jsonb AS amounts,
      jsonb_build_object('queue',jsonb_build_object('total',(SELECT count(*)::int FROM pharmacy_queue),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM pharmacy_queue ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'lowStock',jsonb_build_object('total',(SELECT count(*)::int FROM low_stock),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM low_stock ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'expiry',jsonb_build_object('total',(SELECT count(*)::int FROM expiry_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM expiry_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v))) AS "groups",
      '[]'::jsonb AS trend
    FROM context c`;
      break;
    case 'ACCOUNTANT':
      rows = await tx.$queryRaw<Snapshot[]>`
    WITH context AS (
 SELECT h."id" AS "hospitalId",h."name" AS "hospitalName",h."timeZone",statement_timestamp()::timestamptz(3) AS now,
 (statement_timestamp()::timestamptz(3) AT TIME ZONE h."timeZone")::date AS today
 FROM "Hospital" h WHERE h."id"=${h}::uuid AND h."status"='VERIFIED'
),
    issued AS (SELECT i.id,i."hospitalId",i."invoiceNumber",i.total,i.status::text AS status,i."createdAt",i."issuedAt",i."patientId" FROM "Invoice" i JOIN context c ON c."hospitalId"=i."hospitalId" WHERE i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i."issuedAt" IS NOT NULL AND i."issuedAt"<=c.now AND i.currency='INR'),
    confirmed AS (SELECT p.id,p."hospitalId",p."invoiceId",i."invoiceNumber",p.amount,p.method::text AS method,p."confirmedAt",p."reconciledAt",(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated FROM "Payment" p JOIN issued i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" JOIN context c ON c."hospitalId"=p."hospitalId" WHERE p.status='SUCCEEDED' AND p."confirmedAt" IS NOT NULL AND p."confirmedAt"<=c.now),
    today_collections AS (SELECT p.* FROM confirmed p CROSS JOIN context c WHERE (p."confirmedAt" AT TIME ZONE c."timeZone")::date=c.today),
    ledger AS (SELECT i.*,i.total-coalesce((SELECT sum(p.amount) FROM confirmed p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i.id),0) AS outstanding FROM issued i),
    invoice_directory AS (SELECT i.id,i."hospitalId",i."invoiceNumber",i.total,i.status::text AS status,i."createdAt",p."patientNumber",l.outstanding FROM "Invoice" i JOIN context c ON c."hospitalId"=i."hospitalId" JOIN "Patient" p ON p."hospitalId"=i."hospitalId" AND p.id=i."patientId" LEFT JOIN ledger l ON l."hospitalId"=i."hospitalId" AND l.id=i.id WHERE i.currency='INR' AND i."createdAt"<=c.now AND (i.status='DRAFT' OR l.id IS NOT NULL)),
    claims AS (SELECT a.id,a."hospitalId",a.status::text AS status,i."invoiceNumber",a."requestedAmount",a."createdAt" FROM "InsuranceClaim" a JOIN issued i ON i."hospitalId"=a."hospitalId" AND i.id=a."invoiceId" CROSS JOIN context c WHERE a."createdAt"<=c.now),
    invoice_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId","invoiceNumber" AS label,"patientNumber" AS detail,status AS status,to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,total::text AS amount,outstanding::numeric(24,2)::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM invoice_directory),
    payment_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId","invoiceNumber" AS label,method||CASE WHEN "reconciledAt" IS NULL THEN ' / Awaiting reconciliation' ELSE ' / Reconciled' END AS detail,CASE WHEN method='CASH' THEN 'CASH' WHEN simulated THEN 'SIMULATED' ELSE 'TEST_PROVIDER' END AS status,to_char("confirmedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,amount::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM confirmed),
    claim_rows AS (SELECT id AS id,"hospitalId" AS "hospitalId","invoiceNumber" AS label,'Requested amount' AS detail,status AS status,to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,"requestedAmount"::text AS amount,NULL::text AS balance,NULL::int AS quantity,NULL::int AS capacity FROM claims)
    SELECT c."hospitalId",c."hospitalName",c."timeZone",to_char(c.today,'YYYY-MM-DD') AS today,to_char(c.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
      jsonb_build_object('draftInvoices',(SELECT count(*)::int FROM invoice_directory WHERE status='DRAFT'),'outstandingInvoices',(SELECT count(*)::int FROM ledger WHERE status IN ('ISSUED','PARTIALLY_PAID')),'pendingClaims',(SELECT count(*)::int FROM claims WHERE status IN ('DRAFT','SUBMITTED')),'unreconciledPayments',(SELECT count(*)::int FROM confirmed WHERE "reconciledAt" IS NULL)) AS counts,
      jsonb_build_object('cashToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method='CASH'),'simulatedToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method<>'CASH' AND simulated),'providerTestToday',(SELECT coalesce(sum(amount),0)::numeric(24,2)::text FROM today_collections WHERE method<>'CASH' AND NOT simulated),'outstanding',(SELECT coalesce(sum(outstanding),0)::numeric(24,2)::text FROM ledger WHERE status IN ('ISSUED','PARTIALLY_PAID'))) AS amounts,
      jsonb_build_object('invoices',jsonb_build_object('total',(SELECT count(*)::int FROM invoice_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM invoice_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'payments',jsonb_build_object('total',(SELECT count(*)::int FROM payment_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM payment_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v)),'claims',jsonb_build_object('total',(SELECT count(*)::int FROM claim_rows),'rows',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY at DESC NULLS LAST,id),'[]'::jsonb) FROM (SELECT * FROM claim_rows ORDER BY at DESC NULLS LAST,id LIMIT 8) v))) AS "groups",
      '[]'::jsonb AS trend
    FROM context c`;
      break;
  }
  const row = rows[0];
  if (!row || rows.length !== 1 || row.hospitalId !== h)
    throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
  // Only the explicitly selected snapshot fields are projected.
  return { role, hospitalId: h, hospitalName: row.hospitalName, timeZone: row.timeZone, today: row.today, asOf: row.asOf, counts: row.counts, amounts: row.amounts, groups: row.groups, trend: row.trend };
}
