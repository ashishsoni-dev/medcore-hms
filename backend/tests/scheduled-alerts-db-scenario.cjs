const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { dueReminderPage, processReminder, reminderNotificationId, stockAlertPage, processStockAlert } = require('../dist/notifications/scheduled-alerts.js');
const { assertPublished, assertInbox } = require('./notification-publisher-http.cjs');
const { localDate, addDays } = require('../dist/availability/slot-policy.js');

async function scheduledAlertsScenario({ db, database, clients, departmentId, request, zone, setNotificationFailure, setStage }) {
  const { patient1: patient, doctor1: doctor, foreignPatient: foreign, pharmacist, secondPharmacist, admin } = clients;
  const h = patient.tenant;
  // Only in the disposable test database: model an existing appointment whose
  // deadline passed while the scheduler was offline. No clock manipulation,
  // disabled constraints, real accounts or retrospective production scheduling.
  async function slot(tx, firstMinute, lastMinute) {
    const id = randomUUID();
    const [result] = await tx.$queryRaw`
      WITH options AS (
        SELECT date_trunc('milliseconds',statement_timestamp())+n*interval '1 minute' AS starts
        FROM generate_series(${firstMinute}::int,${lastMinute}::int,1) n
      ), chosen AS (
        SELECT starts FROM options t
        WHERE NOT EXISTS(SELECT 1 FROM "Appointment" a WHERE a."hospitalId"=${h}::uuid
          AND (a."doctorId"=${doctor.doctorId}::uuid OR a."patientId"=${patient.patientId}::uuid)
          AND a."deletedAt" IS NULL AND a."status" NOT IN ('CANCELLED','NO_SHOW')
          AND a."startsAt"<t.starts+interval '1 minute' AND a."endsAt">t.starts)
        AND NOT EXISTS(SELECT 1 FROM "AppointmentSlot" s WHERE s."hospitalId"=${h}::uuid AND s."doctorId"=${doctor.doctorId}::uuid AND s."startsAt"=t.starts AND s."endsAt"=t.starts+interval '1 minute')
        ORDER BY starts LIMIT 1
      ) INSERT INTO "AppointmentSlot" ("id","hospitalId","doctorId","departmentId","startsAt","endsAt","updatedAt")
      SELECT ${id}::uuid,${h}::uuid,${doctor.doctorId}::uuid,${departmentId}::uuid,starts,starts+interval '1 minute',clock_timestamp() FROM chosen
      RETURNING "id","startsAt","endsAt"`;
    assert.ok(result,'Free fictional fixture slot required');
    return result;
  }
  async function reminderFixture(leadMinutes, firstMinute, lastMinute) {
    return db.$transaction(async tx => {
      const s=await slot(tx,firstMinute,lastMinute), appointmentId=randomUUID();
      await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") VALUES (${appointmentId}::uuid,${h}::uuid,${patient.patientId}::uuid,${doctor.doctorId}::uuid,${departmentId}::uuid,${s.id}::uuid,${s.startsAt},${s.endsAt},'PENDING',clock_timestamp())`;
      const dueAt=new Date(s.startsAt.getTime()-leadMinutes*60000).toISOString();
      await tx.$executeRaw`INSERT INTO "AppointmentReminder" ("hospitalId","appointmentId","leadMinutes","scheduleVersion","dueAt") VALUES (${h}::uuid,${appointmentId}::uuid,${leadMinutes},0,${dueAt}::timestamptz)`;
      return {hospitalId:h,appointmentId,leadMinutes,scheduleVersion:0,dueAt};
    });
  }
  const day = await reminderFixture(1440,1320,1410);
  const hour = await reminderFixture(60,20,50);
  const future = await db.$transaction(async tx => {
    const s=await slot(tx,1560,1640), id=randomUUID();
    await tx.$executeRaw`INSERT INTO "Appointment" ("id","hospitalId","patientId","doctorId","departmentId","slotId","startsAt","endsAt","status","updatedAt") VALUES (${id}::uuid,${h}::uuid,${patient.patientId}::uuid,${doctor.doctorId}::uuid,${departmentId}::uuid,${s.id}::uuid,${s.startsAt},${s.endsAt},'PENDING',clock_timestamp())`;
    return {hospitalId:h,appointmentId:id,leadMinutes:1440,scheduleVersion:0,dueAt:new Date(s.startsAt.getTime()-86400000).toISOString()};
  });
  const pages=[];
  for(let cursor=null;;){
    const rows=await database.$transaction(tx=>dueReminderPage(tx,cursor,2));
    pages.push(...rows);if(rows.length<2)break;cursor=rows.at(-1);
  }
  assert.ok(pages.some(r=>JSON.stringify(r)===JSON.stringify(day)));
  assert.ok(pages.some(r=>JSON.stringify(r)===JSON.stringify(hour)));
  assert.ok(!pages.some(r=>r.appointmentId===future.appointmentId));
  const process=intent=>database.$transaction(tx=>processReminder(tx,intent));
  assert.equal(await process(future),false);
  assert.equal(await process({...day,hospitalId:foreign.tenant}),false);
  assert.equal(await process({...day,scheduleVersion:1}),false);
  // Actual confirmation preserves the schedule generation; use a database-only
  // fixture transition here so the test is focused on the worker.
  await db.$executeRaw`UPDATE "Appointment" SET "status"='CONFIRMED',"version"=1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${day.appointmentId}::uuid`;
  setNotificationFailure(true);
  try{await assert.rejects(process(day));}finally{setNotificationFailure(false);}
  await assertPublished(db,'APPOINTMENT_REMINDER_24H',h,day.appointmentId,[]);
  assert.deepEqual(await Promise.all([process(day),process(day)]),[true,true]);
  const dayIds=await assertPublished(db,'APPOINTMENT_REMINDER_24H',h,day.appointmentId,[patient]);
  assert.equal(dayIds.get(patient.id),reminderNotificationId(day,patient.id));
  assert.equal(await process(hour),true);
  const hourIds=await assertPublished(db,'APPOINTMENT_REMINDER_1H',h,hour.appointmentId,[patient]);
  assert.equal(hourIds.get(patient.id),reminderNotificationId(hour,patient.id));
  await assertInbox(request,patient,'APPOINTMENT_REMINDER_24H',day.appointmentId);
  await assertInbox(request,foreign,'APPOINTMENT_REMINDER_1H',hour.appointmentId);
  // Old queue payloads cannot publish again after cancellation or rescheduling.
  await db.$executeRaw`UPDATE "Appointment" SET "status"='CANCELLED',"version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${hour.appointmentId}::uuid`;
  assert.equal(await process(hour),false);
  await db.$transaction(async tx=>{
    const s=await slot(tx,1700,1780);
    await tx.$executeRaw`UPDATE "Appointment" SET "slotId"=${s.id}::uuid,"startsAt"=${s.startsAt},"endsAt"=${s.endsAt},"version"="version"+1,"updatedAt"=clock_timestamp() WHERE "hospitalId"=${h}::uuid AND "id"=${day.appointmentId}::uuid`;
  });
  assert.equal(await process(day),false);
  await assertPublished(db,'APPOINTMENT_REMINDER_24H',h,day.appointmentId,[patient]);
  await assertPublished(db,'APPOINTMENT_REMINDER_1H',h,hour.appointmentId,[patient]);
  console.log('PASS due reminder discovery, exact schedule generation, patient-only email/SMS records, simultaneous duplicate protection, rollback and obsolete-job rejection');

  setStage('scheduled stock fixture setup');
  const today=localDate(zone,Date.now()), medicineId=randomUUID(), batchId=randomUUID();
  await db.$transaction(async tx=>{
    await tx.$executeRaw`INSERT INTO "Medicine" ("id","hospitalId","name","form","category","reorderLevel","active","updatedAt") VALUES (${medicineId}::uuid,${h}::uuid,${'Fictional scheduled stock '+medicineId},'TABLET','Demo',5,true,clock_timestamp())`;
    await tx.$executeRaw`INSERT INTO "MedicineBatch" ("id","hospitalId","medicineId","batchNumber","manufacturedOn","expiresOn","quantity","unitCost","mrp","receivedAt","updatedAt") VALUES (${batchId}::uuid,${h}::uuid,${medicineId}::uuid,'DEMO-SCHEDULED',${addDays(today,-30)}::date,${addDays(today,31)}::date,5,1,2,clock_timestamp(),clock_timestamp())`;
  });
  async function candidates(kind){
    const items=[];for(let cursor=null;;){const rows=await database.$transaction(tx=>stockAlertPage(tx,kind,cursor,2));items.push(...rows);if(rows.length<2)break;cursor=rows.at(-1);}return items;
  }
  const batch={hospitalId:h,id:batchId}, medicine={hospitalId:h,id:medicineId};
  const scan=(kind,candidate)=>database.$transaction(tx=>processStockAlert(tx,kind,candidate));
  setStage('scheduled stock discovery outside alert thresholds');
  assert.ok(!(await candidates('LOW_STOCK')).some(r=>r.id===medicineId));
  assert.ok(!(await candidates('STOCK_EXPIRY_ALERT')).some(r=>r.id===batchId));
  setStage('scheduled stock 30-day expiry discovery');
  await db.$executeRaw`UPDATE "MedicineBatch" SET "expiresOn"=${addDays(today,30)}::date WHERE "hospitalId"=${h}::uuid AND "id"=${batchId}::uuid`;
  assert.ok((await candidates('STOCK_EXPIRY_ALERT')).some(r=>r.id===batchId&&r.hospitalId===h));
  setStage('scheduled stock notification rollback');
  setNotificationFailure(true);
  try{await assert.rejects(scan('STOCK_EXPIRY_ALERT',batch));}finally{setNotificationFailure(false);}
  await assertPublished(db,'STOCK_EXPIRY_ALERT',h,batchId,[]);
  setStage('scheduled stock expiry fan-out and deduplication');
  await scan('STOCK_EXPIRY_ALERT',batch);
  const recipients=[pharmacist,secondPharmacist,admin];
  const first=await assertPublished(db,'STOCK_EXPIRY_ALERT',h,batchId,recipients);
  await scan('STOCK_EXPIRY_ALERT',batch);
  assert.deepEqual(await assertPublished(db,'STOCK_EXPIRY_ALERT',h,batchId,recipients),first);
  // Stock can become unavailable solely by the passage of time; no inventory
  // receipt/adjustment is needed for the nightly scan to detect this state.
  setStage('scheduled stock expired-batch discovery and low-stock publication');
  await db.$executeRaw`UPDATE "MedicineBatch" SET "expiresOn"=${addDays(today,-1)}::date WHERE "hospitalId"=${h}::uuid AND "id"=${batchId}::uuid`;
  assert.ok((await candidates('LOW_STOCK')).some(r=>r.id===medicineId&&r.hospitalId===h));
  await scan('LOW_STOCK',medicine);
  await assertPublished(db,'LOW_STOCK',h,medicineId,recipients);
  setStage('scheduled stock expired-batch publication');
  await scan('STOCK_EXPIRY_ALERT',batch);
  // DeliveryChannel is a PostgreSQL enum (IN_APP, EMAIL, SMS), not text.
  // Sort its textual labels to match the exact channel/status assertion below.
  const expired=await db.$queryRaw`SELECT n."userId",d."channel"::text AS channel,d."status"::text AS status FROM "Notification" n JOIN "NotificationDelivery" d ON d."notificationId"=n."id" WHERE n."hospitalId"=${h}::uuid AND n."linkedEntityId"=${batchId}::uuid AND n."title"='Expired medicine batch' ORDER BY n."userId",d."channel"::text`;
  assert.equal(expired.length,6);for(const c of recipients)assert.deepEqual(expired.filter(r=>r.userId===c.id).map(r=>[r.channel,r.status]),[['EMAIL','PENDING'],['IN_APP','SENT']]);
  setStage('scheduled stock physical quantity and movement preservation');
  const [unchanged]=await db.$queryRaw`SELECT b."quantity",b."quarantined",(SELECT count(*)::int FROM "StockMovement" s WHERE s."hospitalId"=b."hospitalId" AND s."batchId"=b."id") AS movements FROM "MedicineBatch" b WHERE b."hospitalId"=${h}::uuid AND b."id"=${batchId}::uuid`;
  assert.deepEqual(unchanged,{quantity:5,quarantined:false,movements:0});
  console.log('PASS scheduled stock discovery, local-date expiry transitions, duplicate-safe staff fan-out, failed-publication rollback and unchanged physical stock');
  setStage('external delivery fresh reminder fixture');
  const fresh=await reminderFixture(60,30,59);
  assert.equal(await process(fresh),true);
  const freshIds=await assertPublished(db,'APPOINTMENT_REMINDER_1H',h,fresh.appointmentId,[patient]);
  await require('./external-delivery-db-scenario.cjs').externalDeliveryScenario({
    db,database,clients,medicineId,dayNotification:dayIds.get(patient.id),hourNotification:hourIds.get(patient.id),freshNotification:freshIds.get(patient.id),setStage,
  });
}
module.exports={scheduledAlertsScenario};
