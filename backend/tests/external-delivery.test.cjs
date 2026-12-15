const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { randomUUID } = require('node:crypto');
const { deliveryPage, processExternalDelivery, runExternalDeliveryJob } = require('../dist/notifications/external-delivery.js');
const { eventId } = require('../dist/notifications/notification-publisher.js');
const { reminderNotificationId } = require('../dist/notifications/scheduled-alerts.js');
const id = randomUUID(), hospitalId = randomUUID(), userId = randomUUID(), entityId = randomUUID(), patientId = randomUUID();
const now = new Date('2026-12-13T06:00:00.000Z');
const row = { id, hospitalId, userId, entityId, entityType:'Invoice', type:'INVOICE_GENERATED', notificationId:eventId('INVOICE_GENERATED',hospitalId,entityId,userId), channel:'EMAIL', status:'PENDING', attempts:0, createdAt:new Date(now-600000), updatedAt:new Date(now-600000), now, sentAt:null, providerReference:null };
const source = { id:entityId,hospitalId,patientId,doctorId:null };
const recipient = {id:userId,hospitalId,role:'PATIENT'};
const email = {...recipient,address:'fixture@example.test'};
function fixture(answers, outcomes = []) {
  const queries = [], writes = []; let transactions=0, inTx=false;
  const db = {$transaction: async work => {
    assert.equal(inTx,false); inTx=true; transactions++;
    try { return await work({
      $queryRaw: async (parts,...params) => {queries.push({sql:parts.join('?'),params});assert.ok(answers.length,'unexpected query');const value=answers.shift();if(value instanceof Error)throw value;return value;},
      $executeRaw: async (parts,...params) => {writes.push({sql:parts.join('?'),params});return outcomes.length?outcomes.shift():1;},
    }); } finally { inTx=false; }
  }};
  return {db,queries,writes, get transactions(){return transactions},get inTx(){return inTx}};
}
const run = (f,send,channel='EMAIL') => processExternalDelivery(f.db,channel,id,send);
const send = async () => ({status:'accepted',reference:'fictional-ref'});
function writes(f) {return f.writes.map(w=>w.params.slice(0,3));}
function ready(overrides={}) {return [[{...row,...overrides}],[source],[recipient],[email]];}

test('delivery discovery is bounded, channel-specific and selects only unattempted, abandoned or explicitly retryable rows',async()=>{
  const f=fixture([[{id}]]);assert.deepEqual(await f.db.$transaction(tx=>deliveryPage(tx,'EMAIL',true)),[id]);
  assert.match(f.queries[0].sql,/d\."channel"=\?::"DeliveryChannel"/);assert.match(f.queries[0].sql,/d\."attempts"=0/);assert.match(f.queries[0].sql,/interval '5 minutes'/);assert.match(f.queries[0].sql,/d\."status"='UNAVAILABLE' AND d\."attempts" BETWEEN 1 AND 2/);
  const bad=fixture([[{id},{id}]]);await assert.rejects(bad.db.$transaction(tx=>deliveryPage(tx,'EMAIL',false)));
  const invalid=fixture([]);await assert.rejects(invalid.db.$transaction(tx=>deliveryPage(tx,'IN_APP',false)));assert.equal(invalid.queries.length,0);
});
test('offline delivery records unavailability with zero attempts, never looks up contact or changes in-app state',async()=>{
  const f=fixture([[row]]);await run(f,undefined);assert.deepEqual(writes(f),[['UNAVAILABLE',0,null]]);assert.equal(f.queries.length,1);assert.equal(f.transactions,1);
  for(const status of ['SENT','FAILED','UNAVAILABLE']){const g=fixture([[{...row,status}]]);await run(g,undefined);assert.equal(g.writes.length,0);}
  assert.match(f.writes[0].sql,/"notificationId"=\?::uuid AND "channel"=\?::"DeliveryChannel"/);
});
test('live source, recipient, event, exact channel and verified contact are rechecked before a committed reservation and sanitized send',async()=>{
  const f=fixture(ready());let calls=0;
  await run(f,async envelope=>{calls++;assert.equal(f.inTx,false);assert.equal(f.transactions,1);assert.deepEqual(writes(f),[['PENDING',1,null]]);assert.deepEqual(envelope,{id,channel:'EMAIL',to:email.address,subject:'MedCore HMS notification',text:'MedCore HMS: An update is available in your account. Sign in to review it.'});assert.ok(Object.isFrozen(envelope));return send();});
  assert.equal(calls,1);assert.equal(f.transactions,2);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,'fictional-ref']]);assert.match(f.queries[0].sql,/FOR UPDATE OF d/);assert.match(f.queries.at(-1).sql,/"phoneVerifiedAt" IS NOT NULL/);assert.match(f.queries.at(-1).sql,/h\."status"='VERIFIED'/);
  for(const answers of [[[{...row,notificationId:randomUUID()}]],[[{...row,entityType:'Patient'}]],[[{...row,createdAt:new Date(now-86400000)}]],[[row],[]],[[row],[source],[]],[[row],[source],[recipient],[]],[[row],[source],[recipient],[{...email,address:'Invalid'}]],[[row],[source],[recipient],[{...email,role:'DOCTOR'}]]]){
    const g=fixture(answers);await run(g,async()=>{throw new Error('must not send')});assert.deepEqual(writes(g),[['UNAVAILABLE',0,null]]);
  }
  const foreign=fixture([[row],[source],[recipient],[{...email,hospitalId:randomUUID()}]]);await assert.rejects(run(foreign,send));assert.equal(foreign.writes.length,0);
});
test('reminders bind the current generation and due window, and SMS requires canonical verified phone',async()=>{
  const intent={hospitalId,appointmentId:entityId,leadMinutes:60,scheduleVersion:2,dueAt:new Date(now-30000).toISOString()};
  const reminder={...row,type:'APPOINTMENT_REMINDER_1H',entityType:'Appointment',channel:'SMS',notificationId:reminderNotificationId(intent,userId)};
  const due={scheduleVersion:2,dueAt:new Date(intent.dueAt)};const phone={...recipient,address:'+919876543210'};
  const g=fixture([[reminder],[due],[phone]]);await run(g,async e=>{assert.equal(e.to,phone.address);assert.equal(e.channel,'SMS');assert.match(e.text,/appointment is approaching/);return send();},'SMS');assert.deepEqual(writes(g),[['PENDING',1,null],['SENT',1,'fictional-ref']]);assert.match(g.queries[1].sql,/r\."dueAt"=a\."startsAt"-r\."leadMinutes"/);assert.match(g.queries[1].sql,/a\."status" IN \('PENDING','CONFIRMED'\)/);
  for(const answers of [[[reminder],[]],[[reminder],[{...due,scheduleVersion:3}]],[[reminder],[due],[{...phone,address:null}]]]){const f=fixture(answers);await run(f,async()=>assert.fail('obsolete or unverified reminder'), 'SMS');assert.deepEqual(writes(f),[['UNAVAILABLE',0,null]]);}
});
test('stock delivery rechecks the exact local occurrence, eligible stock and current staff role',async()=>{
  const low={...row,type:'LOW_STOCK',entityType:'Medicine',notificationId:eventId('LOW_STOCK',hospitalId,entityId,userId,'day:2026-12-13')};
  const staff={...email,role:'PHARMACIST'};
  const f=fixture([[low],[{occurrence:'day:2026-12-13'}],[staff]]);await run(f,send);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,'fictional-ref']]);assert.match(f.queries[1].sql,/NOT b\."quarantined"/);assert.match(f.queries[1].sql,/h\."timeZone"/);
  const g=fixture([[low],[{occurrence:'day:2026-12-14'}]]);await run(g,async()=>assert.fail('obsolete stock'));assert.deepEqual(writes(g),[['UNAVAILABLE',0,null]]);
  const h=fixture([[low],[{occurrence:'day:2026-12-13'}],[email]]);await run(h,async()=>assert.fail('non-staff'));assert.deepEqual(writes(h),[['UNAVAILABLE',0,null]]);
});
test('only known unaccepted retryable outcomes can retry, bounded to three attempts; permanent or ambiguous outcomes fail closed',async()=>{
  for(const [transport,expected] of [[async()=>({status:'retryable'}),'UNAVAILABLE'],[async()=>({status:'rejected'}),'FAILED'],[async()=>{throw new Error('private-provider-detail')},'FAILED'],[async()=>({status:'accepted',reference:'bad @ reference'}),'FAILED']]){
    const f=fixture(ready());await run(f,transport);assert.deepEqual(writes(f),[['PENDING',1,null],[expected,1,null]]);assert.ok(!JSON.stringify(f.writes).includes('private-provider-detail'));
  }
  const f=fixture(ready({status:'UNAVAILABLE',attempts:2}));await run(f,async()=>({status:'retryable'}));assert.deepEqual(writes(f),[['PENDING',3,null],['FAILED',3,null]]);
  const early=fixture([[{...row,status:'UNAVAILABLE',attempts:1,updatedAt:new Date(now-1000)}]]);await run(early,send);assert.equal(early.writes.length,0);
  const terminal=fixture([[{...row,status:'UNAVAILABLE',attempts:0}]]);await run(terminal,send);assert.equal(terminal.writes.length,0);
});
test('reserved attempts are not replayed; stale reservations become failed without inventing a provider response',async()=>{
  const live=fixture([[{...row,attempts:1,updatedAt:new Date(now-1000)}]]);await run(live,async()=>assert.fail('duplicate send'));assert.equal(live.writes.length,0);
  const stale=fixture([[{...row,attempts:1}]]);await run(stale,async()=>assert.fail('ambiguous replay'));assert.deepEqual(writes(stale),[['FAILED',1,null]]);
  const failedReservation=fixture(ready(),[0]);await assert.rejects(run(failedReservation,async()=>assert.fail('uncommitted attempt')));
  const failedReceipt=fixture(ready(),[1,0]);await assert.rejects(run(failedReceipt,send));assert.equal(failedReceipt.writes.length,2);
});
test('queue payloads contain only a version and scan errors are sanitized',async()=>{
  const bad=fixture([]);await assert.rejects(runExternalDeliveryJob(bad.db,'EMAIL','email',{version:1,hospitalId}),/Invalid external notification job/);assert.equal(bad.transactions,0);
  const f=fixture([[{id}],[row]]);assert.equal(await runExternalDeliveryJob(f.db,'EMAIL','email',{version:1}),1);assert.deepEqual(writes(f),[['UNAVAILABLE',0,null]]);
  const g=fixture([new Error('private SQL diagnostics')]);await assert.rejects(runExternalDeliveryJob(g.db,'SMS','sms',{version:1}),{message:'External notification scan failed'});
});

test('confirmed-payment email reconstructs an exact receipt from the live patient and payment, never using stored message text',async()=>{
  const payment={...row,type:'PAYMENT_RECEIVED',entityType:'Payment',notificationId:eventId('PAYMENT_RECEIVED',hospitalId,entityId,userId)};
  const receipt={id:entityId,hospitalId,invoiceNumber:'INV-fictional',currency:'INR',amount:'100.01',method:'CASH',confirmedAt:new Date(now-610000),createdAt:new Date(now-610000),issuedAt:new Date(now-620000)};
  const f=fixture([[payment],[source],[recipient],[email],[receipt]]);let calls=0;
  await run(f,async e=>{calls++;assert.equal(e.subject,'MedCore HMS payment receipt');assert.match(e.text,/Invoice: INV-fictional\nConfirmed amount: INR 100\.01\nMethod: CASH\nConfirmed at \(UTC\):/);assert.ok(!e.text.includes(patientId));assert.ok(!e.text.includes(userId));assert.equal(f.inTx,false);return send();});
  assert.equal(calls,1);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,'fictional-ref']]);assert.match(f.queries.at(-1).sql,/pay\."status"='SUCCEEDED'/);assert.match(f.queries.at(-1).sql,/JOIN "PatientAccount"/);assert.ok(f.queries.at(-1).params.includes(email.address));
  for(const bad of [[],[{...receipt,amount:'0.00'}],[{...receipt,invoiceNumber:'INV\nclinical data'}]]){const g=fixture([[payment],[source],[recipient],[email],bad]);await run(g,async()=>assert.fail('invalid receipt'));assert.deepEqual(writes(g),[['UNAVAILABLE',0,null]]);}
  for(const bad of [{...receipt,hospitalId:randomUUID()},{...receipt,confirmedAt:new Date(now.getTime()+1000)},{...receipt,id:randomUUID()}]){const g=fixture([[payment],[source],[recipient],[email],[bad]]);await assert.rejects(run(g,async()=>assert.fail('invalid receipt')));assert.equal(g.writes.length,0);}
});
test('confirmed-payment SMS contains only confirmation and authenticated receipt instructions, without querying or exposing receipt amounts',async()=>{
  const payment={...row,type:'PAYMENT_RECEIVED',entityType:'Payment',channel:'SMS',notificationId:eventId('PAYMENT_RECEIVED',hospitalId,entityId,userId)};
  const f=fixture([[payment],[source],[recipient],[{...email,address:'+12025550123'}]]);let calls=0;
  await run(f,async e=>{calls++;assert.equal(e.subject,'MedCore HMS payment receipt');assert.equal(e.text,'MedCore HMS: Your payment has been confirmed. Sign in to view your receipt.');return send();},'SMS');
  assert.equal(calls,1);assert.equal(f.queries.length,4);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,'fictional-ref']]);
});

const { notificationDemoMode, demoDeliveryPrefix } = require('../dist/notifications/demo-delivery.js');
test('notification simulation defaults to local development, requires hosted opt-in and cannot coexist with external transport', () => {
  assert.equal(notificationDemoMode('development',undefined,false),true);
  assert.equal(notificationDemoMode('production',undefined,false),false);
  assert.equal(notificationDemoMode('production','true',false),true);
  assert.equal(notificationDemoMode('development','false',false),false);
  assert.throws(()=>notificationDemoMode('production','true',true));
  assert.throws(()=>notificationDemoMode('production','yes',false));
  assert.throws(()=>notificationDemoMode('test','true',false));
});
test('demo delivery reuses source and recipient validation and commits a distinct marker atomically without provider IO',async()=>{
  const f=fixture(ready());await processExternalDelivery(f.db,'EMAIL',id,undefined,true);
  assert.equal(f.transactions,1);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,demoDeliveryPrefix+id]]);
  for(const answers of [[[row],[]],[[row],[source],[]],[[row],[source],[recipient],[{...email,address:'invalid'}]]]){
    const g=fixture(answers);await processExternalDelivery(g.db,'EMAIL',id,undefined,true);assert.deepEqual(writes(g),[['UNAVAILABLE',0,null]]);
  }
  const denied=fixture([]);await assert.rejects(processExternalDelivery(denied.db,'EMAIL',id,send,true));assert.equal(denied.transactions,0);
  const rollback=fixture(ready(),[1,0]);await assert.rejects(processExternalDelivery(rollback.db,'EMAIL',id,undefined,true));assert.equal(rollback.transactions,1);
});
test('simulation cannot replay prior external attempts or impersonate provider acceptance and queue input stays exact',async()=>{
  for(const state of [{status:'SENT',attempts:1},{status:'FAILED',attempts:1},{status:'UNAVAILABLE',attempts:1},{status:'UNAVAILABLE',attempts:0}]){
    const f=fixture([[{...row,...state}]]);await processExternalDelivery(f.db,'EMAIL',id,undefined,true);assert.equal(f.writes.length,0);
  }
  const real=fixture(ready());await run(real,async()=>({status:'accepted',reference:demoDeliveryPrefix+id}));assert.deepEqual(writes(real),[['PENDING',1,null],['FAILED',1,null]]);
  const job=fixture([[{id}],...ready()]);assert.equal(await runExternalDeliveryJob(job.db,'EMAIL','email',{version:1},undefined,true),1);
  assert.deepEqual(writes(job),[['PENDING',1,null],['SENT',1,demoDeliveryPrefix+id]]);
  const bad=fixture([]);await assert.rejects(runExternalDeliveryJob(bad.db,'EMAIL','email',{version:1,simulate:true},undefined,true));assert.equal(bad.transactions,0);
});


test('hybrid Brevo demo is explicit and cannot mix with another live SMS provider or global simulation', () => {
  const { brevoDemoFallback } = require('../dist/notifications/demo-delivery.js');
  assert.equal(brevoDemoFallback('production',undefined,'brevo','offline',false),false);
  assert.equal(brevoDemoFallback('production','true','brevo','offline',false),true);
  for(const args of [['development','true','brevo','offline',false],['production','true','resend','offline',false],['production','true','brevo','twilio',false],['production','true','brevo','offline',true],['production','yes','brevo','offline',false]]) assert.throws(()=>brevoDemoFallback(...args));
});
test('hybrid notification delivery labels fresh fictional emails atomically and never substitutes simulation for real provider failure',async()=>{
  const fictional={...email,address:'demo@example.invalid'};
  const f=fixture([[row],[source],[recipient],[fictional]]);
  await processExternalDelivery(f.db,'EMAIL',id,async()=>assert.fail('fictional contact must not send'),false,true);
  assert.equal(f.transactions,1);assert.deepEqual(writes(f),[['PENDING',1,null],['SENT',1,demoDeliveryPrefix+id]]);
  const g=fixture(ready());await processExternalDelivery(g.db,'EMAIL',id,async()=>({status:'rejected'}),false,true);
  assert.deepEqual(writes(g),[['PENDING',1,null],['FAILED',1,null]]);
  const h=fixture([[{...row,status:'UNAVAILABLE',attempts:1}],[source],[recipient],[fictional]]);
  await processExternalDelivery(h.db,'EMAIL',id,async()=>({status:'rejected'}),false,true);
  assert.deepEqual(writes(h),[['PENDING',2,null],['FAILED',2,null]]);
  const bad=fixture([]);await assert.rejects(processExternalDelivery(bad.db,'SMS',id,send,false,true));assert.equal(bad.transactions,0);
});
