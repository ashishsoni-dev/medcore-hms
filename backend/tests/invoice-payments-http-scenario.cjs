const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { assertPublished, assertInbox } = require('./notification-publisher-http.cjs');

async function cashPaymentsScenario({db,clients,request,mutate,csrf,invoice,draft,setAuditFailure,setNotificationFailure}) {
  const {accountant,reception,patient1,patient2,foreign,foreignPatient,admin,doctor1,platform} = clients;
  const h = accountant.tenant, id = invoice.id, path = '/invoices/'+id, cash = path+'/cash-payments', history = path+'/payments';
  const input = {amount:'100.01',idempotencyKey:randomUUID()};
  assert.equal(invoice.total,'979.00');
  assert.equal((await request(accountant,history)).meta.total,0);
  assert.equal((await request(patient1,history)).meta.total,0);
  await request(patient2,history,{expected:404});
  await request(foreignPatient,history,{expected:404});
  await request(foreign,history,{expected:404});
  await request(admin,history,{expected:403});
  await request(accountant,history+'?hospitalId='+h,{expected:400});
  await request(patient1,'/invoices/'+draft.id+'/payments',{expected:404});
  for(const c of [patient1,doctor1,admin,platform]) await mutate(c,cash,'POST',input,403);
  await mutate(foreign,cash,'POST',input,404);
  await mutate(accountant,'/invoices/'+draft.id+'/cash-payments','POST',input,409);
  await mutate(accountant,cash,'POST',{...input,amount:'979.01'},409);
  await mutate(accountant,cash,'POST',{...input,amount:'0.00'},400);
  await mutate(accountant,cash,'POST',{...input,status:'SUCCEEDED'},400);
  await request(accountant,cash,{method:'POST',body:input,csrf:false,expected:403});
  await mutate(accountant,path+'/items/'+invoice.items.find(i=>i.source==='ROOM').id,'DELETE',{},409);
  setAuditFailure(true);
  try { await mutate(accountant,cash,'POST',input,503); } finally {setAuditFailure(false);}
  assert.equal((await request(accountant,history)).meta.total,0);
  assert.deepEqual((await request(accountant,path)).data,invoice);
  setNotificationFailure(true);
  try { await mutate(accountant,cash,'POST',input,503); } finally {setNotificationFailure(false);}
  assert.equal((await request(accountant,history)).meta.total,0);
  assert.deepEqual((await request(accountant,path)).data,invoice);
  const [beforeNotice]=await db.$queryRaw`SELECT count(*)::int AS total FROM "Notification" WHERE "hospitalId"=${h}::uuid AND "type"='PAYMENT_RECEIVED'`;
  assert.equal(beforeNotice.total,0);
  const payment=(await mutate(accountant,cash,'POST',input,201)).data;
  assert.equal(payment.invoiceId,id);
  assert.equal(payment.hospitalId,h);
  assert.equal(payment.amount,'100.01');
  assert.equal(payment.method,'CASH');
  assert.equal(payment.status,'SUCCEEDED');
  assert.equal(payment.confirmedAt,payment.createdAt);
  assert.ok(!('idempotencyKey' in payment) && !('recordedById' in payment) && !('providerReference' in payment));
  assert.deepEqual((await mutate(accountant,cash,'POST',input,201)).data,payment);
  await mutate(accountant,cash,'POST',{...input,amount:'100.02'},409);
  await mutate(reception,cash,'POST',input,409);
  const partial=(await request(patient1,path)).data;
  assert.equal(partial.status,'PARTIALLY_PAID');
  assert.equal(partial.outstanding,'878.99');
  // Failed electronic attempts must not affect the balance. Pending attempts
  // reserve the balance until provider state is resolved; no new cash may race them.
  const pendingId=randomUUID();
  await db.$executeRaw`INSERT INTO "Payment" ("id","hospitalId","invoiceId","method","status","amount","idempotencyKey","updatedAt") VALUES (${pendingId}::uuid,${h}::uuid,${id}::uuid,'STRIPE','PENDING',878.99,${randomUUID()},clock_timestamp())`;
  const finish={amount:'878.99',idempotencyKey:randomUUID()};
  await mutate(accountant,cash,'POST',finish,409);
  await db.$executeRaw`UPDATE "Payment" SET "status"='FAILED',"updatedAt"=clock_timestamp() WHERE "id"=${pendingId}::uuid`;
  assert.equal((await request(patient1,path)).data.outstanding,'878.99');
  await csrf(accountant); await csrf(reception);
  const results=await Promise.all([accountant,reception].map(c=>request(c,cash,{method:'POST',body:{...finish,idempotencyKey:randomUUID()},expected:[201,409]})));
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  const paid=(await request(patient1,path)).data;
  assert.equal(paid.status,'PAID'); assert.equal(paid.outstanding,'0.00'); assert.equal(paid.total,'979.00');
  assert.deepEqual((await mutate(accountant,cash,'POST',input,201)).data,payment);
  await mutate(accountant,cash,'POST',{amount:'0.01',idempotencyKey:randomUUID()},409);
  const all=(await request(patient1,history));
  assert.equal(all.meta.total,3);
  assert.equal(all.data.filter(p=>p.status==='SUCCEEDED').length,2);
  assert.equal(all.data.find(p=>p.id===pendingId).status,'FAILED');
  assert.equal((await request(patient1,history+'?limit=1&page=2')).data.length,1);
  await request(patient2,history,{expected:404});
  const [state]=await db.$queryRaw`SELECT count(*)::int AS payments,sum("amount")::text AS paid,(SELECT count(*)::int FROM "AuditLog" a WHERE a."hospitalId"=${h}::uuid AND a."action"='CASH_PAYMENT_RECORDED') AS audits FROM "Payment" WHERE "hospitalId"=${h}::uuid AND "invoiceId"=${id}::uuid AND "status"='SUCCEEDED'`;
  assert.deepEqual(state,{payments:2,paid:'979.00',audits:2});
  console.log('PASS partial and full cash payments, duplicate-safe recording, pending/failed provider isolation, concurrent balance protection, scoped history and audit rollback');
  for (const p of all.data.filter(p=>p.status==='SUCCEEDED')) {
    await assertPublished(db,'PAYMENT_RECEIVED',h,p.id,[patient1]);
    await assertInbox(request,patient1,'PAYMENT_RECEIVED',p.id);
  }
  await assertPublished(db,'PAYMENT_RECEIVED',h,pendingId,[]);
  const [published]=await db.$queryRaw`SELECT count(*)::int AS total FROM "Notification" WHERE "hospitalId"=${h}::uuid AND "type"='PAYMENT_RECEIVED'`;
  assert.equal(published.total,2);
  console.log('PASS confirmed-payment events only, duplicate-safe external delivery records, no fabricated in-app delivery and transactional rollback');
  return { paymentId: payment.id, failedId: pendingId };
}
module.exports={cashPaymentsScenario};
