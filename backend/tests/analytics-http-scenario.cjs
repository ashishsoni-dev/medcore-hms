const assert = require('node:assert/strict');

/** Compare HTTP aggregates to independent queries in the disposable clinical DB. */
async function analyticsScenario({ db, clients, request, dept, foreignDept }) {
  const [clock] = await db.$queryRaw`SELECT to_char(statement_timestamp() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS today`;
  const today=clock.today;
  const route = (report, extra={}) => `/analytics/${['revenue','invoices','services'].includes(report)?'revenue':'operations'}?${new URLSearchParams({report,from:today,to:today,...extra})}`;
  async function load(client,report,extra={}) {
    const {data}=await request(client,route(report,extra));
    assert.equal(data.report,report);assert.equal(data.hospitalId,client.role==='SUPER_ADMIN'?(extra.hospitalId??null):client.tenant);
    assert.equal(data.from,today);assert.equal(data.to,today);assert.equal(data.departmentId,extra.departmentId??null);
    assert.deepEqual(Object.keys(data).sort(),['report','hospitalId','departmentId','from','to','today','asOf','hospitals','departments','rows'].sort());
    for (const row of data.rows) assert.deepEqual(Object.keys(row).sort(),['key','label','values']);
    return data;
  }
  const admin=clients.admin, h=admin.tenant;
  const accountant=clients.accountant;
  const revenue=await load(accountant,'revenue');
  const [receipt]=await db.$queryRaw`SELECT coalesce(sum(p.amount) FILTER(WHERE p.method='CASH'),0)::text AS cash,coalesce(sum(p.amount) FILTER(WHERE p.method<>'CASH' AND p."idempotencyKey" LIKE 'online:demo:v1:%'),0)::text AS simulated,coalesce(sum(p.amount) FILTER(WHERE p.method<>'CASH' AND p."idempotencyKey" NOT LIKE 'online:demo:v1:%'),0)::text AS provider FROM "Payment" p JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" WHERE p."hospitalId"=${h}::uuid AND p.status='SUCCEEDED' AND p."confirmedAt">=i."issuedAt" AND p."confirmedAt"<${revenue.asOf}::timestamptz AND (p."confirmedAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date AND i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i.currency='INR'`;
  const paise=s=>Math.round(Number(s)*100);
  assert.deepEqual(revenue.rows[0].values.slice(0,3),[paise(receipt.cash),paise(receipt.simulated),paise(receipt.provider)]);
  const invoices=await load(accountant,'invoices');
  const cohort=await db.$queryRaw`SELECT i.total::text AS total,coalesce((SELECT sum(p.amount) FROM "Payment" p WHERE p."hospitalId"=i."hospitalId" AND p."invoiceId"=i.id AND p.status='SUCCEEDED' AND p."confirmedAt">=i."issuedAt" AND p."confirmedAt"<${revenue.asOf}::timestamptz),0)::text AS paid FROM "Invoice" i WHERE i."hospitalId"=${h}::uuid AND i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i.currency='INR' AND i."issuedAt"<${revenue.asOf}::timestamptz AND (i."issuedAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date`;
  assert.deepEqual(revenue.rows[0].values.slice(3),[cohort.reduce((n,r)=>n+paise(r.total),0),cohort.reduce((n,r)=>n+paise(r.total)-paise(r.paid),0),cohort.length]);
  const invoiceCounts=[0,0,0];for(const r of cohort){const total=paise(r.total),paid=paise(r.paid);invoiceCounts[paid===total?2:paid===0?0:1]++;}
  assert.deepEqual(invoices.rows[0].values.slice(0,3),invoiceCounts);
  const [drafts]=await db.$queryRaw`SELECT count(*)::int AS count FROM "Invoice" WHERE "hospitalId"=${h}::uuid AND status='DRAFT' AND currency='INR' AND "createdAt"<${invoices.asOf}::timestamptz AND ("createdAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date`;
  assert.equal(invoices.rows[0].values[3],drafts.count);
  const services=await load(accountant,'services');
  const charges=await db.$queryRaw`SELECT l.source::text AS source,sum(l.amount)::text AS total FROM "InvoiceItem" l JOIN "Invoice" i ON i."hospitalId"=l."hospitalId" AND i.id=l."invoiceId" WHERE i."hospitalId"=${h}::uuid AND i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i.currency='INR' AND i."issuedAt"<${services.asOf}::timestamptz AND (i."issuedAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date GROUP BY l.source`;
  for(const r of services.rows) assert.equal(r.values[0],paise(charges.find(c=>c.source===r.key)?.total??0));
  const appointments=await load(admin,'appointments',{departmentId:dept});
  const [activity]=await db.$queryRaw`SELECT count(*)::int AS total,(count(*) FILTER(WHERE status='COMPLETED'))::int AS completed,(count(*) FILTER(WHERE status='CANCELLED'))::int AS cancelled,(count(*) FILTER(WHERE status='NO_SHOW'))::int AS no_show,count(DISTINCT "doctorId")::int AS doctors FROM "Appointment" WHERE "hospitalId"=${h}::uuid AND "departmentId"=${dept}::uuid AND "deletedAt" IS NULL AND ("startsAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date`;
  assert.deepEqual(appointments.rows[0].values,[activity.total,activity.completed,activity.cancelled,activity.no_show]);
  const doctors=await load(admin,'doctors',{departmentId:dept});assert.deepEqual(doctors.rows[0].values.slice(0,2),[activity.total,activity.doctors]);
  const windows=await db.$queryRaw`SELECT v."startMinute",v."endMinute",v."slotMinutes",v."doctorId" FROM "DoctorAvailability" v JOIN "Doctor" d ON d."hospitalId"=v."hospitalId" AND d.id=v."doctorId" JOIN "Department" dep ON dep."hospitalId"=v."hospitalId" AND dep.id=v."departmentId" JOIN "HospitalMembership" m ON m."hospitalId"=d."hospitalId" AND m."userId"=d."userId" JOIN "User" u ON u.id=m."userId" WHERE v."hospitalId"=${h}::uuid AND v."departmentId"=${dept}::uuid AND v.weekday=${new Date(today+'T00:00:00Z').getUTCDay()}::int AND v.active AND dep.active AND d.active AND d."deletedAt" IS NULL AND u.active AND u."emailVerifiedAt" IS NOT NULL AND u."roleCode"='DOCTOR'`;
  const exceptions=await db.$queryRaw`SELECT "doctorId","startMinute","endMinute" FROM "AvailabilityException" WHERE "hospitalId"=${h}::uuid AND date=${today}::date AND unavailable`;
  let slots=0;for(const w of windows)for(let n=w.startMinute;n+w.slotMinutes<=w.endMinute;n+=w.slotMinutes)if(!exceptions.some(e=>e.doctorId===w.doctorId&&(e.startMinute??0)<n+w.slotMinutes&&(e.endMinute??1440)>n))slots++;
  assert.equal(doctors.rows[0].values[2],slots);
  const growth=await load(admin,'patients');
  const [patients]=await db.$queryRaw`SELECT count(*)::int AS count FROM "Patient" WHERE "hospitalId"=${h}::uuid AND "deletedAt" IS NULL AND "createdAt"<${growth.asOf}::timestamptz AND ("createdAt" AT TIME ZONE 'Asia/Kolkata')::date=${today}::date`;
  assert.equal(growth.rows[0].values[0],patients.count);
  const occupancy=await load(admin,'occupancy'), beds=await load(admin,'beds');
  const inventory=await db.$queryRaw`SELECT b.id,(b.active AND r.active AND w.active) AS active,EXISTS(SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b.id AND a."dischargedAt" IS NULL AND a."admittedAt"<=${beds.asOf}::timestamptz) AS occupied FROM "Bed" b JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r.id=b."roomId" JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w.id=r."wardId" WHERE b."hospitalId"=${h}::uuid`;
  const bedCounts=[0,0,0];for(const b of inventory)bedCounts[b.occupied?0:b.active?1:2]++;
  assert.deepEqual(beds.rows[0].values,bedCounts);assert.deepEqual([0,1,2].map(i=>occupancy.rows.reduce((n,r)=>n+r.values[i],0)),bedCounts);
  const platform=await load(clients.platform,'revenue',{hospitalId:h,departmentId:dept});
  const scoped=await load(accountant,'revenue',{departmentId:dept});assert.deepEqual(platform.rows,scoped.rows);assert.ok(platform.hospitals.some(x=>x.id===h));assert.ok(platform.departments.some(x=>x.id===dept));assert.deepEqual(scoped.hospitals,[]);
  const all=await load(clients.platform,'patients');const other=await load(clients.platform,'patients',{hospitalId:clients.foreignPatient.tenant});assert.ok(all.rows[0].values[0]>=growth.rows[0].values[0]+other.rows[0].values[0]);
  await request(accountant,route('patients'),{expected:403});await request(clients.patient1,route('revenue'),{expected:403});await request(admin,route('revenue',{hospitalId:clients.foreignPatient.tenant}),{expected:400});await request(admin,route('revenue',{departmentId:foreignDept}),{expected:404});await request(clients.platform,route('revenue',{departmentId:dept}),{expected:400});await request(admin,route('beds',{departmentId:dept}),{expected:400});await request(admin,route('revenue')+'&from='+today,{expected:400});
  console.log('PASS eight live aggregate reports, exact financial and capacity totals, department and platform scope, forbidden roles and filters');
}
module.exports={analyticsScenario};
