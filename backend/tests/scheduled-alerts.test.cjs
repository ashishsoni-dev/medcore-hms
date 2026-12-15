const assert = require('node:assert/strict');
const { test } = require('./unit-runner.cjs');
const { randomUUID } = require('node:crypto');
const { dueReminderPage, processReminder, reminderNotificationId, stockAlertPage, processStockAlert, runReminderPage, runStockPage } = require('../dist/notifications/scheduled-alerts.js');
const h = randomUUID(), a = randomUUID(), u = randomUUID(), m = randomUUID();
const intent = { hospitalId:h, appointmentId:a, leadMinutes:1440, scheduleVersion:2, dueAt:'2026-12-13T04:30:00.000Z' };
const row = { ...intent, dueAt:new Date(intent.dueAt), userId:u, startsAt:new Date('2026-12-14T04:30:00.000Z'), version:3, now:new Date('2026-12-13T04:31:00.000Z') };
const stock = { hospitalId:h, id:m };
function fake(answers=[], writes=[]) {
  const calls=[];
  return { calls, mutations:()=>calls.filter(c=>c.write), tx:{
    $queryRaw:async (parts,...params)=>{calls.push({sql:parts.join('?'),params}); assert.ok(answers.length,'Unexpected query'); return answers.shift();},
    $executeRaw:async(parts,...params)=>{calls.push({sql:parts.join('?'),params,write:true}); const result=writes.length?writes.shift():1; if(result instanceof Error)throw result; return result;}
  }};
}
const hospital = [{id:h}], locked=[{locked:1}];
const pending = f => processReminder(f.tx,intent);
test('due reminder discovery validates bounded keyset pages and exact versions; excludes future, terminal, emergency, elapsed and obsolete windows',async()=>{
  const f=fake([[row]]); assert.deepEqual(await dueReminderPage(f.tx,null,1),[intent]);
  for(const p of [/JOIN "Appointment"/,/h\."status"='VERIFIED'/,/r\."dueAt"<=statement_timestamp\(\)/,/NOT a\."emergency"/,/a\."deletedAt" IS NULL/,/IN \('PENDING','CONFIRMED'\)/,/a\."version">=r\."scheduleVersion"/,/r\."dueAt"=a\."startsAt"-r\."leadMinutes"/,/interval '1 hour'/,/ORDER BY r\."dueAt",r\."hospitalId",r\."appointmentId",r\."leadMinutes" LIMIT/])assert.match(f.calls[0].sql,p);
  assert.equal(f.calls[0].params.at(-1),1); assert.equal(f.mutations().length,0);
  const next=fake([[]]); await dueReminderPage(next.tx,intent,5); assert.deepEqual(next.calls[0].params,[intent.dueAt,intent.dueAt,h,a,1440,5]);
  for(const bad of [{...intent,leadMinutes:30},{...intent,scheduleVersion:-1},{...intent,dueAt:'2026-02-30T00:00:00.000Z'},{...intent,hospitalId:'bad'}]){
    const denied=fake();await assert.rejects(dueReminderPage(denied.tx,bad)); await assert.rejects(processReminder(denied.tx,bad)); assert.equal(denied.calls.length,0);
  }
  for(const size of [0,101,1.5]){const denied=fake();await assert.rejects(dueReminderPage(denied.tx,null,size)); assert.equal(denied.calls.length,0);}
  await assert.rejects(dueReminderPage(fake([[row,row]]).tx));
  await assert.rejects(dueReminderPage(fake([[row]]).tx,intent));
  await assert.rejects(dueReminderPage(fake([[{...row,dueAt:new Date(NaN)}]]).tx));
});
test('due publication takes hospital and patient locks, rechecks exact schedule and linked live patient, and queues only email and SMS',async()=>{
  const f=fake([hospital,locked,[row]]); assert.equal(await pending(f),true);
  assert.match(f.calls[0].sql,/"status"='VERIFIED' FOR SHARE/); assert.match(f.calls[1].sql,/94672778/);
  const q=f.calls[2];assert.deepEqual(q.params,[h,a,1440,2,intent.dueAt]);
  for(const p of [/JOIN "PatientAccount"/,/p\."deletedAt" IS NULL/,/JOIN "HospitalMembership"/,/u\."roleCode"='PATIENT'/,/u\."active"/,/u\."emailVerifiedAt" IS NOT NULL/,/r\."scheduleVersion"=\?/,/r\."dueAt"=\?::timestamptz/,/FOR SHARE OF a,r/])assert.match(q.sql,p);
  const [n,email,sms]=f.mutations();assert.equal(n.params[0],reminderNotificationId(intent,u));
  assert.deepEqual(n.params.slice(1,5),[h,u,'APPOINTMENT_REMINDER_24H','Appointment reminder (24 hours)']);
  assert.deepEqual(n.params.slice(-2),['Appointment',a]);
  assert.deepEqual(email.params.slice(1),[h,n.params[0],'EMAIL','PENDING',0,false]);
  assert.deepEqual(sms.params.slice(1),[h,n.params[0],'SMS','PENDING',0,false]);
  const hour={...intent,leadMinutes:60,dueAt:'2026-12-14T03:30:00.000Z'};
  const hourly=fake([hospital,locked,[{...row,leadMinutes:60,dueAt:new Date(hour.dueAt),now:new Date('2026-12-14T03:31:00.000Z')}]]);
  assert.equal(await processReminder(hourly.tx,hour),true);assert.equal(hourly.mutations()[0].params[0],reminderNotificationId(hour,u));assert.notEqual(hourly.mutations()[0].params[0],n.params[0]);
});
test('cancelled, moved, unlinked or suspended intents are no-ops; invalid stored projections fail closed',async()=>{
  for(const answers of [[[]],[hospital,locked,[]]]){const f=fake(answers);assert.equal(await pending(f),false);assert.equal(f.mutations().length,0);}
  for(const patch of [{hospitalId:randomUUID()},{appointmentId:randomUUID()},{scheduleVersion:3},{version:1},{userId:'bad'},{leadMinutes:60},{dueAt:new Date('2026-12-13T04:31:00.000Z')},{startsAt:new Date('2026-12-14T04:31:00.000Z')},{now:new Date('2026-12-13T04:29:00.000Z')},{now:new Date('2026-12-14T03:30:00.000Z')}]){
    const f=fake([hospital,locked,[{...row,...patch}]]);await assert.rejects(pending(f));assert.equal(f.mutations().length,0);
  }
});
test('reminder retries preserve existing delivery and schedule generation distinguishes reschedules without changing on confirmation',async()=>{
  const first=fake([hospital,locked,[row]]);await pending(first);const id=first.mutations()[0].params[0];
  const duplicate=fake([hospital,locked,[{...row,version:4}],[{matches:true}]],[0]);await pending(duplicate);assert.equal(duplicate.mutations().length,1);assert.equal(duplicate.mutations()[0].params[0],id);
  for(const i of [{...intent,scheduleVersion:3},{...intent,dueAt:'2026-12-13T05:30:00.000Z'},{...intent,hospitalId:randomUUID()},{...intent,appointmentId:randomUUID()}])assert.notEqual(reminderNotificationId(i,u),id);
  assert.notEqual(reminderNotificationId(intent,randomUUID()),id);
  const failed=fake([hospital,locked,[row]],[1,1,new Error('fictional delivery failure')]);await assert.rejects(pending(failed),/fictional delivery failure/);
});
test('stock discovery uses verified tenant scope, hospital-local dates, eligible quantities and ordered bounded pages',async()=>{
  for(const kind of ['LOW_STOCK','STOCK_EXPIRY_ALERT']){
    const f=fake([[stock]]);assert.deepEqual(await stockAlertPage(f.tx,kind,null,1),[stock]);assert.match(f.calls[0].sql,/h\."status"='VERIFIED'/);assert.match(f.calls[0].sql,/AT TIME ZONE h\."timeZone"/);assert.match(f.calls[0].sql,/NOT b\."quarantined"/);assert.match(f.calls[0].sql,/b\."quantity">0/);
    if(kind==='LOW_STOCK'){assert.match(f.calls[0].sql,/b\."manufacturedOn"<=d\.today/);assert.match(f.calls[0].sql,/b\."expiresOn">=d\.today/);assert.match(f.calls[0].sql,/<m\."reorderLevel"/);}else assert.match(f.calls[0].sql,/::date\+30/);
    const repeat=fake([[]]);await stockAlertPage(repeat.tx,kind,stock,4);assert.deepEqual(repeat.calls[0].params,[h,h,m,4]);
    await assert.rejects(stockAlertPage(fake([[stock,stock]]).tx,kind));
    await assert.rejects(stockAlertPage(fake([[stock]]).tx,kind,stock));
    await assert.rejects(stockAlertPage(fake([[{...stock,id:'bad'}]]).tx,kind));
  }
});
test('scheduled stock processing acquires the existing inventory lock and rechecks every candidate, without changing physical stock',async()=>{
  for(const kind of ['LOW_STOCK','STOCK_EXPIRY_ALERT']){
    const f=fake([hospital,locked,[]]);await processStockAlert(f.tx,kind,stock);assert.match(f.calls[0].sql,/FOR SHARE/);assert.match(f.calls[1].sql,/94672783/);assert.deepEqual(f.calls[2].params,[h,m]);assert.equal(f.mutations().length,0);
    const suspended=fake([[]]);await processStockAlert(suspended.tx,kind,stock);assert.equal(suspended.calls.length,1);
  }
  const invalid=fake();await assert.rejects(processStockAlert(invalid.tx,'OTHER',stock));await assert.rejects(processStockAlert(invalid.tx,'LOW_STOCK',{...stock,id:'bad'}));assert.equal(invalid.calls.length,0);
});
test('page runners use individual transactions and propagate persistence failure without advancing the cursor',async()=>{
  const empty=fake([[]]);let count=0;assert.deepEqual(await runReminderPage({$transaction:async work=>{count++;return work(empty.tx);}}),{examined:0,next:null});assert.equal(count,1);
  const fakes=[fake([[row]]),fake([hospital,locked,[row]])];count=0;
  assert.deepEqual(await runReminderPage({$transaction:async work=>work(fakes[count++].tx)}),{examined:1,next:null});assert.equal(count,2);
  const failure=[fake([[stock]]),fake([hospital,locked,[{...stock,name:'Fictional medicine',today:'2026-12-13',available:'0',reorderLevel:1}],[{id:u,hospitalId:h,role:'PHARMACIST'}]],[1,new Error('fictional persistence failure')])];count=0;
  await assert.rejects(runStockPage({$transaction:async work=>work(failure[count++].tx)},'LOW_STOCK'),/fictional persistence failure/);assert.equal(count,2);
  const full=Array.from({length:100},(_,i)=>({hospitalId:h,id:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`}));count=0;const discovery=fake([full]);
  const result=await runStockPage({$transaction:async work=>work((count++===0?discovery:fake([[]])).tx)},'LOW_STOCK');assert.equal(count,101);assert.deepEqual(result,{examined:100,next:full.at(-1)});
});
