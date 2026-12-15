import type { CurrentUser, LiveReport, LiveReportQuery } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { analyticsScope, checkedReport } from './analytics-policy';

/** One statement: authorization scope, filter options and report share a snapshot.
 * Only approved aggregate columns are selected; no identity or clinical content.
 * Financial and daily activity dates use IST for consistent platform aggregation. */
export async function readAnalytics(tx: AuthTransaction, actor: CurrentUser, q: LiveReportQuery): Promise<LiveReport> {
  const scope = analyticsScope(actor, q);
  const [result] = await tx.$queryRaw<unknown[]>`
WITH args AS (
 SELECT ${scope}::uuid AS hospital_id, ${q.departmentId ?? null}::uuid AS department_id,
        ${q.report}::text AS report, ${q.from}::date AS from_day, ${q.to}::date AS to_day,
        ${actor.role === 'SUPER_ADMIN'}::boolean AS platform,
        statement_timestamp()::timestamptz(3) AS now,
        (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS today
), bounds AS (
 SELECT *, from_day::timestamp AT TIME ZONE 'Asia/Kolkata' AS start_at,
        least((to_day+1)::timestamp AT TIME ZONE 'Asia/Kolkata',now) AS end_at FROM args
), hospitals AS (
 SELECT h.id,h.name FROM "Hospital" h CROSS JOIN args a
 WHERE h.status='VERIFIED' AND (a.hospital_id IS NULL OR h.id=a.hospital_id)
), departments AS (
 SELECT d.id,d.name,d."hospitalId" FROM "Department" d JOIN hospitals h ON h.id=d."hospitalId"
), context AS (
 SELECT b.* FROM bounds b WHERE b.to_day<=b.today AND (b.hospital_id IS NULL OR EXISTS(SELECT 1 FROM hospitals))
 AND (b.department_id IS NULL OR EXISTS(SELECT 1 FROM departments d WHERE d.id=b.department_id))
), days AS (
 SELECT c.from_day+n AS day FROM context c CROSS JOIN LATERAL generate_series(0,c.to_day-c.from_day) n
), issued AS (
 SELECT i.id,i."hospitalId",i.total,i."issuedAt",(i."issuedAt" AT TIME ZONE 'Asia/Kolkata')::date AS day
 FROM "Invoice" i JOIN hospitals h ON h.id=i."hospitalId" JOIN "Appointment" a ON a."hospitalId"=i."hospitalId" AND a.id=i."appointmentId" AND a."patientId"=i."patientId" CROSS JOIN context c
 WHERE c.report IN ('revenue','invoices','services') AND i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i.currency='INR' AND i."issuedAt"<c.end_at
 AND (c.department_id IS NULL OR a."departmentId"=c.department_id)
 AND (c.report='revenue' OR i."issuedAt">=c.start_at)
), payments AS (
 SELECT p."hospitalId",p."invoiceId",p.amount,p.method::text AS method,(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated,
        (p."confirmedAt" AT TIME ZONE 'Asia/Kolkata')::date AS day
 FROM "Payment" p JOIN issued i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" CROSS JOIN context c
 WHERE c.report IN ('revenue','invoices') AND p.status='SUCCEEDED' AND p."confirmedAt">=i."issuedAt" AND p."confirmedAt"<c.end_at
 AND (c.report='invoices' OR i."issuedAt">=c.start_at OR p."confirmedAt">=c.start_at)
), revenue AS (
 SELECT day,coalesce(sum(amount) FILTER (WHERE method='CASH'),0)*100 AS cash,
 coalesce(sum(amount) FILTER (WHERE method<>'CASH' AND simulated),0)*100 AS simulated,
 coalesce(sum(amount) FILTER (WHERE method<>'CASH' AND NOT simulated),0)*100 AS provider FROM payments GROUP BY day
), ledger AS (
 SELECT i.day,i.total,coalesce(sum(p.amount),0) AS paid FROM issued i CROSS JOIN context c LEFT JOIN payments p ON p."hospitalId"=i."hospitalId" AND p."invoiceId"=i.id WHERE c.report IN ('revenue','invoices') AND i."issuedAt">=c.start_at GROUP BY i.id,i."hospitalId",i.day,i.total
), invoice_counts AS (
 SELECT day,count(*) FILTER (WHERE paid=0 AND total>0) AS pending,
 count(*) FILTER (WHERE paid>0 AND paid<total) AS partial,
 count(*) FILTER (WHERE paid=total) AS paid,
 count(*) FILTER (WHERE paid<0 OR paid>total) AS invalid, sum(total)*100 AS issued_value, sum(total-paid)*100 AS outstanding, count(*) AS issued_count FROM ledger GROUP BY day
), drafts AS (
 SELECT (i."createdAt" AT TIME ZONE 'Asia/Kolkata')::date AS day,count(*) AS count FROM "Invoice" i JOIN hospitals h ON h.id=i."hospitalId" JOIN "Appointment" a ON a."hospitalId"=i."hospitalId" AND a.id=i."appointmentId" AND a."patientId"=i."patientId" CROSS JOIN context c
 WHERE c.report='invoices' AND i.status='DRAFT' AND i.currency='INR' AND i."createdAt">=c.start_at AND i."createdAt"<c.end_at AND (c.department_id IS NULL OR a."departmentId"=c.department_id) GROUP BY 1
), sources AS (
 SELECT source FROM (VALUES ('CONSULTATION'),('LAB'),('PHARMACY'),('ROOM')) AS s(source)
), services AS (
 SELECT l.source::text AS source,sum(l.amount)*100 AS total FROM "InvoiceItem" l JOIN issued i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" CROSS JOIN context c WHERE c.report='services' GROUP BY 1
), appointments AS (
 SELECT (a."startsAt" AT TIME ZONE 'Asia/Kolkata')::date AS day,count(*) AS total,count(*) FILTER (WHERE a.status='COMPLETED') AS completed,
 count(*) FILTER (WHERE a.status='CANCELLED') AS cancelled,count(*) FILTER (WHERE a.status='NO_SHOW') AS no_show,count(DISTINCT a."doctorId") AS doctors
 FROM "Appointment" a JOIN hospitals h ON h.id=a."hospitalId" CROSS JOIN context c
 WHERE c.report IN ('appointments','doctors') AND a."deletedAt" IS NULL AND a."startsAt">=c.start_at AND a."startsAt"<((c.to_day+1)::timestamp AT TIME ZONE 'Asia/Kolkata') AND (c.department_id IS NULL OR a."departmentId"=c.department_id) GROUP BY 1
), capacity AS (
 SELECT days.day,count(*) AS slots FROM days CROSS JOIN context c
 JOIN "DoctorAvailability" v ON v.active AND v.weekday=extract(dow FROM days.day)
 JOIN departments dep ON dep."hospitalId"=v."hospitalId" AND dep.id=v."departmentId"
 JOIN "Department" live_dep ON live_dep."hospitalId"=v."hospitalId" AND live_dep.id=v."departmentId" AND live_dep.active
 JOIN "Doctor" d ON d."hospitalId"=v."hospitalId" AND d.id=v."doctorId" AND d.active AND d."deletedAt" IS NULL
 JOIN "HospitalMembership" m ON m."hospitalId"=d."hospitalId" AND m."userId"=d."userId" JOIN "User" u ON u.id=m."userId" AND u.active AND u."emailVerifiedAt" IS NOT NULL AND u."roleCode"='DOCTOR'
 CROSS JOIN LATERAL generate_series(v."startMinute",v."endMinute"-v."slotMinutes",nullif(v."slotMinutes",0)) AS slot(slot_start)
 WHERE c.report='doctors' AND (c.department_id IS NULL OR v."departmentId"=c.department_id)
 AND NOT EXISTS(SELECT 1 FROM "AvailabilityException" e WHERE e."hospitalId"=v."hospitalId" AND e."doctorId"=v."doctorId" AND e.date=days.day AND e.unavailable AND coalesce(e."startMinute",0)<slot.slot_start+v."slotMinutes" AND coalesce(e."endMinute",1440)>slot.slot_start)
 GROUP BY days.day
), registrations AS (
 SELECT (p."createdAt" AT TIME ZONE 'Asia/Kolkata')::date AS day,count(*) AS count FROM "Patient" p JOIN hospitals h ON h.id=p."hospitalId" CROSS JOIN context c WHERE c.report='patients' AND p."deletedAt" IS NULL AND p."createdAt">=c.start_at AND p."createdAt"<c.end_at GROUP BY 1
), bed_inventory AS (
 SELECT w.id AS ward_id,CASE WHEN c.hospital_id IS NULL THEN h.name||' / '||w.name ELSE w.name END AS label,
 EXISTS(SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b.id AND a."dischargedAt" IS NULL AND a."admittedAt"<=c.now) AS occupied,
 (w.active AND r.active AND b.active) AS active
 FROM "Bed" b JOIN hospitals h ON h.id=b."hospitalId" JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r.id=b."roomId" JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w.id=r."wardId" CROSS JOIN context c WHERE c.report IN ('beds','occupancy')
), ward_counts AS (
 SELECT ward_id,label,count(*) FILTER (WHERE occupied) AS occupied,count(*) FILTER (WHERE active AND NOT occupied) AS available,count(*) FILTER (WHERE NOT active AND NOT occupied) AS unavailable FROM bed_inventory GROUP BY ward_id,label
), report_rows AS (
 SELECT to_char(d.day,'YYYY-MM-DD') AS key,to_char(d.day,'YYYY-MM-DD') AS label,
 CASE c.report
 WHEN 'revenue' THEN jsonb_build_array(coalesce(r.cash,0),coalesce(r.simulated,0),coalesce(r.provider,0),coalesce(i.issued_value,0),coalesce(i.outstanding,0),coalesce(i.issued_count,0))
 WHEN 'invoices' THEN jsonb_build_array(coalesce(i.pending,0),coalesce(i.partial,0),coalesce(i.paid,0),coalesce(dr.count,0))
 WHEN 'appointments' THEN jsonb_build_array(coalesce(a.total,0),coalesce(a.completed,0),coalesce(a.cancelled,0),coalesce(a.no_show,0))
 WHEN 'doctors' THEN jsonb_build_array(coalesce(a.total,0),coalesce(a.doctors,0),coalesce(cap.slots,0))
 WHEN 'patients' THEN jsonb_build_array(coalesce(p.count,0)) END AS values
 FROM days d CROSS JOIN context c LEFT JOIN revenue r ON r.day=d.day LEFT JOIN invoice_counts i ON i.day=d.day LEFT JOIN drafts dr ON dr.day=d.day LEFT JOIN appointments a ON a.day=d.day LEFT JOIN capacity cap ON cap.day=d.day LEFT JOIN registrations p ON p.day=d.day
 WHERE c.report IN ('revenue','invoices','appointments','doctors','patients')
 UNION ALL SELECT s.source,s.source,jsonb_build_array(coalesce(v.total,0)) FROM sources s LEFT JOIN services v USING(source) CROSS JOIN context c WHERE c.report='services'
 UNION ALL SELECT w.ward_id::text,w.label,jsonb_build_array(w.occupied,w.available,w.unavailable) FROM ward_counts w CROSS JOIN context c WHERE c.report='occupancy'
 UNION ALL SELECT 'all','All beds',jsonb_build_array(coalesce(sum(w.occupied),0),coalesce(sum(w.available),0),coalesce(sum(w.unavailable),0)) FROM context c LEFT JOIN ward_counts w ON true WHERE c.report='beds' GROUP BY c.report
)
SELECT a.report,a.hospital_id AS "hospitalId",a.department_id AS "departmentId",to_char(a.from_day,'YYYY-MM-DD') AS "from",to_char(a.to_day,'YYYY-MM-DD') AS "to",
 to_char(a.today,'YYYY-MM-DD') AS today,to_char(a.now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "asOf",
 EXISTS(SELECT 1 FROM context) AND NOT EXISTS(SELECT 1 FROM invoice_counts WHERE invalid>0) AS "scopeValid",
 CASE WHEN a.platform THEN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY label,id),'[]'::jsonb) FROM (SELECT h.id,h.name AS label FROM "Hospital" h WHERE h.status='VERIFIED' ORDER BY h.name,h.id LIMIT 201) x) ELSE '[]'::jsonb END AS hospitals,
 CASE WHEN a.hospital_id IS NOT NULL AND EXISTS(SELECT 1 FROM context) THEN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY label,id),'[]'::jsonb) FROM (SELECT id,name AS label FROM departments ORDER BY name,id LIMIT 201) x) ELSE '[]'::jsonb END AS departments,
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY key),'[]'::jsonb) FROM (SELECT * FROM report_rows ORDER BY key LIMIT 201) x) AS rows
FROM args a`;
  return checkedReport(result, q, scope);
}
