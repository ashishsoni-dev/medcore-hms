const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const { notificationRecordKind, readNotificationRecord } = require('../dist/notifications/notification-record.js');
const h = randomUUID(), uid = randomUUID(), id = randomUUID(), source = randomUUID(), patientId = randomUUID(), doctorId = randomUUID();
const createdAt = '2026-12-13T01:00:00.000Z', later = '2026-12-13T01:30:00.000Z';
const actor = role => ({ id: uid, role, hospitalId: role === 'SUPER_ADMIN' ? null : h, patientId, doctorId, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const cases = [ ['APPOINTMENT_CONFIRMED','Appointment',['PATIENT']], ['EMERGENCY_APPOINTMENT','Appointment',['DOCTOR']], ['LAB_REPORT_APPROVED','LabOrder',['PATIENT','DOCTOR']], ['PRESCRIPTION_READY','Prescription',['PATIENT']], ['INVOICE_GENERATED','Invoice',['PATIENT']], ['LOW_STOCK','Medicine',['PHARMACIST']], ['STOCK_EXPIRY_ALERT','MedicineBatch',['PHARMACIST']], ['PAYMENT_RECEIVED','Payment',[]], ['APPOINTMENT_REMINDER_1H','Appointment',[]], ['UNKNOWN','Appointment',[]] ];
const notice = (type, kind) => ({ id, type, linkedEntity: { id: source, type: kind }, title: 'Fictional notice', message: 'Review your record.', createdAt });
function inbox(type, kind, changes = {}) { return [{ id, userId: uid, hospitalId: h, type, title: 'Fictional notice', message: 'Review your record.', linkedEntityType: kind, linkedEntityId: source, createdAt, readAt: null, deliveries: [{ notificationId: id, hospitalId: h, channel: 'IN_APP', status: 'SENT', attempts: 1, sentAt: createdAt }], ...changes }]; }
function fake(answers = []) { const calls = []; return { calls, tx: { $queryRaw: async (parts, ...params) => { calls.push({sql: parts.join('?'), params}); assert.ok(answers.length,'Unexpected query'); return answers.shift(); }, $executeRaw: async () => { throw new Error('Unexpected mutation'); } } }; }
const status = n => e => e.status === n;
test('record routing permits only the exact in-app event/entity and intended role with live domain and inbox grants', () => {
  for (const [type, kind, allowed] of cases) for (const role of ROLES) {
    assert.equal(notificationRecordKind(actor(role), notice(type, kind)), allowed.includes(role) ? kind : null, `${type}:${role}`);
    assert.equal(notificationRecordKind(actor(role), notice(type, 'Wrong')), null);
  }
  for (const permission of ['GET /notifications/:id/record','GET /notifications/:id','GET /appointments/:id']) {
    const a = actor('PATIENT'); a.permissions = a.permissions.filter(p => p !== permission); assert.equal(notificationRecordKind(a, notice('APPOINTMENT_CONFIRMED','Appointment')),null);
  }
  assert.equal(notificationRecordKind({...actor('PATIENT'),patientId:undefined},notice('APPOINTMENT_CONFIRMED','Appointment')),null);
  assert.equal(notificationRecordKind({...actor('DOCTOR'),doctorId:undefined},notice('EMERGENCY_APPOINTMENT','Appointment')),null);
});
test('missing, foreign, malformed, external-only and unauthorized notifications cannot query a resource', async () => {
  let f = fake();
  await assert.rejects(readNotificationRecord(f.tx, actor('HOSPITAL_ADMIN'),id,{}),status(403));
  await assert.rejects(readNotificationRecord(f.tx, actor('PATIENT'),id,{hospitalId:h}),status(400));
  await assert.rejects(readNotificationRecord(f.tx, actor('PATIENT'),'bad',{}),status(400));
  assert.equal(f.calls.length,0);
  for (const rows of [[],inbox('APPOINTMENT_CONFIRMED','Appointment',{userId:randomUUID()}),inbox('APPOINTMENT_CONFIRMED','Appointment',{hospitalId:randomUUID()}),inbox('LAB_REPORT_APPROVED','Appointment'),inbox('PAYMENT_RECEIVED','Payment'),inbox('EMERGENCY_APPOINTMENT','Appointment')]) {
    f=fake([rows]); await assert.rejects(readNotificationRecord(f.tx,actor('PATIENT'),id,{}),status(404)); assert.equal(f.calls.length,1);
    assert.match(f.calls[0].sql,/n\."userId"=\?::uuid AND n\."hospitalId" IS NOT DISTINCT FROM \?::uuid/); assert.match(f.calls[0].sql,/d\."channel"='IN_APP' AND d\."status"='SENT'/);
  }
});
test('exact appointment resolves live own identity, current status and dates without clinical or contact data', async () => {
  const appt={id:source,hospitalId:h,patientId,doctorId,startsAt:createdAt,endsAt:later,status:'CANCELLED',emergency:false,doctorName:'Fictional doctor',departmentName:'Medicine',timeZone:'Asia/Kolkata',patientName:'Private patient',patientNumber:'Private number'};
  const f=fake([inbox('APPOINTMENT_CONFIRMED','Appointment'),[{total:1,items:[appt]}]]);
  const result=await readNotificationRecord(f.tx,actor('PATIENT'),id,{});
  assert.deepEqual(result.record,{kind:'Appointment',id:source,status:'CANCELLED',startsAt:createdAt,endsAt:later,timeZone:'Asia/Kolkata',doctorName:'Fictional doctor',departmentName:'Medicine',emergency:false});
  assert.equal(result.hospitalId,h); assert.equal(result.notification.id,id); assert.ok(f.calls[1].params.includes(patientId)&&f.calls[1].params.includes(source)&&f.calls[1].params.includes(h));
  for (const bad of [{...appt,patientId:randomUUID()},{...appt,hospitalId:randomUUID()},{...appt,id:randomUUID()}]) await assert.rejects(readNotificationRecord(fake([inbox('APPOINTMENT_CONFIRMED','Appointment'),[{total:1,items:[bad]}]]).tx,actor('PATIENT'),id,{}),status(404));
  await assert.rejects(readNotificationRecord(fake([inbox('EMERGENCY_APPOINTMENT','Appointment'),[{total:1,items:[appt]}]]).tx,actor('DOCTOR'),id,{}),status(404));
});
test('approved report and released prescription reuse existing domain authorization without exposing clinical or signature storage fields', async () => {
  const row={id:source,hospitalId:h,patientId,doctorId,status:'APPROVED',approvedAt:new Date(later),doctorName:'Fictional doctor',patientNumber:'DEMO',privateResult:'private'};
  const f=fake([inbox('LAB_REPORT_APPROVED','LabOrder'),[],[row]]);
  const r=await readNotificationRecord(f.tx,actor('DOCTOR'),id,{}); assert.deepEqual(r.record,{kind:'LabOrder',id:source,status:'APPROVED',approvedAt:later,doctorName:row.doctorName,patientNumber:'DEMO'});
  assert.match(f.calls[2].sql,/o\."status"='APPROVED'/); assert.ok(f.calls[2].params.includes(doctorId));
  const unapproved=fake([inbox('LAB_REPORT_APPROVED','LabOrder'),[],[{...row,status:'REJECTED'}]]); await assert.rejects(readNotificationRecord(unapproved.tx,actor('PATIENT'),id,{}),status(404));
  const rx={id:source,hospitalId:h,patientId,doctorId,issuedAt:createdAt,signedAt:later,pdfAvailable:true,signatureId:randomUUID()};
  const g=fake([inbox('PRESCRIPTION_READY','Prescription'),[rx]]); assert.deepEqual((await readNotificationRecord(g.tx,actor('PATIENT'),id,{})).record,{kind:'Prescription',id:source,issuedAt:createdAt,signedAt:later});
  assert.match(g.calls[1].sql,/r\."releasedAt" IS NOT NULL/); assert.match(g.calls[1].sql,/s\."signedAt"<=r\."releasedAt"/);
  await assert.rejects(readNotificationRecord(fake([inbox('PRESCRIPTION_READY','Prescription'),[]]).tx,actor('PATIENT'),id,{}),status(404));
});
test('issued invoice uses exact patient and invoice with live ledger amounts; draft is denied',async()=>{
  const invoice={id:source,hospitalId:h,patientId,appointmentId:randomUUID(),invoiceNumber:'DEMO-123',patientName:'Fictional',patientNumber:'DEMO',status:'PARTIALLY_PAID',currency:'INR',total:'200.00',outstanding:'75.00',createdAt,items:[]};
  const f=fake([inbox('INVOICE_GENERATED','Invoice'),[{total:1,items:[invoice]}]]);
  assert.deepEqual((await readNotificationRecord(f.tx,actor('PATIENT'),id,{})).record,{kind:'Invoice',id:source,status:invoice.status,number:invoice.invoiceNumber,total:'200.00',outstanding:'75.00',currency:'INR',createdAt});
  assert.match(f.calls[1].sql,/i\."issuedAt" IS NOT NULL/); assert.ok(f.calls[1].params.includes(source)&&f.calls[1].params.includes(patientId));
  await assert.rejects(readNotificationRecord(fake([inbox('INVOICE_GENERATED','Invoice'),[{total:1,items:[{...invoice,status:'DRAFT'}]}]]).tx,actor('PATIENT'),id,{}),status(404));
});
test('pharmacy record views use exact tenant and ID, current eligible quantity, local expiry state and safe projections',async()=>{
  const medicine={id:source,hospitalId:h,name:'Fictional stock',availableQuantity:'8',reorderLevel:5,unitCost:'private'};
  const f=fake([inbox('LOW_STOCK','Medicine'),[medicine]]);
  assert.deepEqual((await readNotificationRecord(f.tx,actor('PHARMACIST'),id,{})).record,{kind:'Medicine',id:source,name:medicine.name,availableQuantity:'8',reorderLevel:5});
  assert.deepEqual(f.calls[1].params,[h,source]); assert.match(f.calls[1].sql,/NOT b\."quarantined" AND b\."manufacturedOn"<=d.today AND b\."expiresOn">=d.today/);
  const batch={id:source,hospitalId:h,name:medicine.name,batchNumber:'DEMO-01',expiresOn:'2026-12-12',quantity:0,quarantined:true,expired:true,expiringSoon:false,unitCost:'private'};
  const g=fake([inbox('STOCK_EXPIRY_ALERT','MedicineBatch'),[batch]]); const r=await readNotificationRecord(g.tx,actor('PHARMACIST'),id,{});
  assert.deepEqual(r.record,{kind:'MedicineBatch',id:source,name:batch.name,batchNumber:batch.batchNumber,expiresOn:batch.expiresOn,quantity:0,quarantined:true,expired:true,expiringSoon:false}); assert.deepEqual(g.calls[1].params,[h,source]); assert.match(g.calls[1].sql,/AT TIME ZONE h\."timeZone"/);
  for (const bad of [[],[{...batch,hospitalId:randomUUID()}],[{...batch,id:randomUUID()}]]) await assert.rejects(readNotificationRecord(fake([inbox('STOCK_EXPIRY_ALERT','MedicineBatch'),bad]).tx,actor('PHARMACIST'),id,{}),status(404));
  await assert.rejects(readNotificationRecord(fake([inbox('STOCK_EXPIRY_ALERT','MedicineBatch'),[{...batch,expired:true,expiringSoon:true}]]).tx,actor('PHARMACIST'),id,{}),status(503));
});
