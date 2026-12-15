const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { cashPaymentInput, paymentPageQuery } = require('../dist/billing/invoice-policy.js');
const { removeDraftItem, recordCashPayment, listInvoicePayments } = require('../dist/billing/invoice-payments.js');
const h = randomUUID(), id = randomUUID(), patientId = randomUUID(), appointmentId = randomUUID(), itemId = randomUUID(), roomId = randomUUID(), uid = randomUUID();
const actor = role => ({ id: uid, role, hospitalId: role === 'SUPER_ADMIN' ? null : h, active: true, emailVerified: true, permissions: roleGrants(role, false), ...(role === 'PATIENT' ? {patientId} : {}) });
const staff = actor('ACCOUNTANT'), context = { ip: '127.0.0.1', requestId: randomUUID() }, input = { amount: '10.01', idempotencyKey: randomUUID() };
const issued = { status: 'ISSUED', issuedAt: new Date('2026-12-12T06:00:00Z'), currency: 'INR', total: '100.00' };
const draft = { status: 'DRAFT', issuedAt: null }, item = { source: 'ROOM', sourceId: roomId, amount: '50.00' };
const ledger = { paid: '0', pending: false, unconfirmed: false };
const receipt = { id: randomUUID(), hospitalId: h, invoiceId: id, method: 'CASH', status: 'SUCCEEDED', amount: input.amount, createdAt: '2026-12-12T07:00:00.000Z', confirmedAt: '2026-12-12T07:00:00.000Z' };
const afterRemoval = { id, hospitalId: h, status: 'DRAFT', currency: 'INR', total: '50.00', outstanding: '0.00', createdAt: '2026-12-12T06:00:00.000Z', invoiceNumber: 'INV-' + id, patientId, patientName: 'Fictional Patient', patientNumber: 'DEMO-1', appointmentId, items: [{id: randomUUID(), source: 'CONSULTATION', sourceId: appointmentId, description: 'Consultation fee', quantity: 1, unitPrice: '50.00', amount: '50.00'}] };
function fake(answers = [], writes = []) {
  const calls = [];
  return { calls, tx: {
    $queryRaw: async (parts, ...params) => { calls.push({ kind: 'query', sql: parts.join('?'), params }); assert.ok(answers.length, 'Unexpected query'); const v = answers.shift(); return typeof v === 'function' ? v(params) : v; },
    $executeRaw: async (parts, ...params) => { calls.push({ kind: 'write', sql: parts.join('?'), params }); const v = writes.length ? writes.shift() : 1; if (v instanceof Error) throw v; return v; },
  }, writes: () => calls.filter(c => c.kind === 'write'), mutations: () => calls.filter(c => c.kind === 'write' || c.sql.includes('INSERT INTO "Payment"')) };
}
const status = n => e => e.status === n;
const insert = params => [{ ...receipt, id: params[0], amount: params[3] }];
const publicationSource = params => [{ id: params[1], hospitalId: h, patientId, doctorId: null }];
const removalAnswers = () => [[{}],[draft],[item],[{total:'50.00'}],[{total:1,items:[afterRemoval]}]];
test('cash and pagination inputs require exact positive decimal and canonical request UUID; no injected scope or status', () => {
  assert.deepEqual(cashPaymentInput(input), input);
  for (const bad of [null, [], {}, {...input,amount:10}, {...input,amount:'0.00'}, {...input,amount:'01.00'}, {...input,amount:'-1.00'}, {...input,amount:'1.001'}, {...input,amount:'1000000000000.00'}, {...input,idempotencyKey:'x'}, {...input,hospitalId:h}, {...input,status:'SUCCEEDED'}, {...input,method:'CASH'}]) assert.equal(cashPaymentInput(bad), null);
  assert.deepEqual(paymentPageQuery({}), {page:1,limit:20});
  assert.deepEqual(paymentPageQuery({page:'2',limit:'5'}), {page:2,limit:5});
  for (const bad of [{page:0},{page:'0'},{limit:'101'},{page:['1']},{search:''},{hospitalId:h},{status:'SUCCEEDED'}]) assert.equal(paymentPageQuery(bad),null);
});
test('only receptionist/accountant may mutate, and only those staff and scoped patients may list payments', async () => {
  for (const role of ROLES.filter(r => !['ACCOUNTANT','RECEPTIONIST'].includes(r))) {
    const f = fake(); await assert.rejects(recordCashPayment(f.tx,actor(role),id,input,context),status(403)); await assert.rejects(removeDraftItem(f.tx,actor(role),id,itemId,context),status(403)); assert.equal(f.calls.length,0);
    if(role !== 'PATIENT') await assert.rejects(listInvoicePayments(f.tx,actor(role),id,{}),status(403));
  }
  for(const a of [{...staff,permissions:[]},{...staff,active:false},{...staff,hospitalId:null},{...actor('PATIENT'),patientId:null}]) {
    const f=fake(); await assert.rejects(listInvoicePayments(f.tx,a,id,{}),status(403)); assert.equal(f.calls.length,0);
  }
  const f=fake(); await assert.rejects(recordCashPayment(f.tx,staff,id,{...input,amount:'0.00'},context),status(400)); assert.equal(f.calls.length,0);
});
test('room draft removal locks the invoice and line, recalculates the total and audits the deleted source', async () => {
  const f=fake(removalAnswers()); assert.deepEqual(await removeDraftItem(f.tx,staff,id,itemId,context),afterRemoval);
  assert.match(f.calls[0].sql,/pg_advisory_xact_lock/); assert.match(f.calls[1].sql,/FOR UPDATE/); assert.deepEqual(f.calls[2].params,[h,id,itemId]);
  assert.equal(f.writes().length,3); assert.match(f.writes()[0].sql,/DELETE FROM "InvoiceItem"/); assert.deepEqual(f.writes()[0].params,[h,id,itemId]); assert.deepEqual(f.writes()[1].params,['50.00',h,id]); assert.ok(f.writes()[2].params.includes('INVOICE_DRAFT_ITEM_REMOVED')); assert.ok(f.writes()[2].params.some(v => typeof v==='string' && v.includes(itemId)));
});
test('room removal rejects foreign, missing, issued or protected lines and does not swallow audit failures', async () => {
  for (const [answers, code] of [[[[{}],[]],404],[[[{}],[issued]],409],[[[{}],[draft],[]],404], ...['CONSULTATION','LAB','PHARMACY'].map(source=>[[[{}],[draft],[{...item,source}]],409])]) {
    const f=fake(answers); await assert.rejects(removeDraftItem(f.tx,staff,id,itemId,context),status(code)); assert.equal(f.writes().length,0);
  }
  const f=fake(removalAnswers(),[1,1,new Error('audit failure')]); await assert.rejects(removeDraftItem(f.tx,staff,id,itemId,context),/audit failure/);
});
test('payment list scopes invoice ownership before pagination and excludes private keys and recorder data', async () => {
  for (const role of ['PATIENT','ACCOUNTANT','RECEPTIONIST']) {
    const f=fake([[{visible:true,total:3,items:[{...receipt,idempotencyKey:'secret',recordedById:uid,providerReference:'private'}]}]]);
    assert.deepEqual(await listInvoicePayments(f.tx,actor(role),id,{page:'2',limit:'1'}),{success:true,data:[receipt],meta:{page:2,limit:1,total:3,totalPages:3}});
    assert.deepEqual(f.calls[0].params,[h,id,role==='PATIENT',role==='PATIENT'?patientId:null,1,1]); assert.match(f.calls[0].sql,/"issuedAt" IS NOT NULL/); assert.match(f.calls[0].sql,/JOIN authorized/); assert.match(f.calls[0].sql,/LIKE 'online:demo:v1:%'\) AS simulated/); assert.doesNotMatch(f.calls[0].sql.replace(`(p."idempotencyKey" LIKE 'online:demo:v1:%') AS simulated`,''),/idempotencyKey|providerReference|recordedById/);
  }
  const f=fake([[{visible:false,total:0,items:[]}]]); await assert.rejects(listInvoicePayments(f.tx,actor('PATIENT'),id,{}),status(404));
});
test('cash payment uses exact ledger balance, locks shared namespace, inserts confirmed record and sets partial or paid status with audit', async () => {
  for(const [current,paid,amount,expected] of [[issued,'0','10.01','PARTIALLY_PAID'],[{...issued,status:'PARTIALLY_PAID'},'89.99','10.01','PAID'],[issued,'0','100.00','PAID']]) {
    const f=fake([[{}],[current],[],[{...ledger,paid}],insert,publicationSource,[]]); const p=await recordCashPayment(f.tx,staff,id,{...input,amount},context);
    assert.equal(p.amount,amount); assert.equal(p.status,'SUCCEEDED'); assert.equal(p.method,'CASH'); assert.equal(p.invoiceId,id); assert.equal(p.hospitalId,h);
    assert.match(f.calls[0].sql,/pg_advisory_xact_lock/); assert.match(f.calls[1].sql,/FOR UPDATE/); assert.deepEqual(f.calls[2].params,[h,`cash:v1:${h}:${input.idempotencyKey}`]);
    assert.match(f.calls[3].sql,/FILTER \(WHERE "status"='SUCCEEDED'\)/); assert.match(f.calls[4].sql,/ON CONFLICT \("idempotencyKey"\) DO NOTHING/); assert.equal(f.calls[4].params[5],uid);
    assert.deepEqual(f.writes()[0].params,[expected,h,id,current.status,current.total]); assert.ok(f.writes()[1].params.includes('CASH_PAYMENT_RECORDED')); assert.match(f.calls.at(-1).sql,/JOIN "PatientAccount"/);
  }
});
test('exact cash replay returns original payment even after full settlement; key reuse with different actor, invoice or amount conflicts', async () => {
  const saved={...receipt,recordedById:uid};
  const f=fake([[{}],[{...issued,status:'PAID'}],[saved]]); assert.deepEqual(await recordCashPayment(f.tx,staff,id,input,context),receipt); assert.equal(f.mutations().length,0);
  for (const patch of [{invoiceId:randomUUID()},{recordedById:randomUUID()},{amount:'10.00'},{status:'PENDING'},{method:'STRIPE'},{confirmedAt:null}]) {
    const f=fake([[{}],[issued],[{...saved,...patch}]]); await assert.rejects(recordCashPayment(f.tx,staff,id,input,context),status(409)); assert.equal(f.mutations().length,0);
  }
});
test('cash denies overpayment, pending online attempts, unconfirmed records, inconsistent state, draft/void/paid and foreign invoices; rollback failures propagate', async () => {
  for(const [answers,code] of [[[[{}],[]],404],...['DRAFT','VOID'].map(s=>[[[{}],[{...issued,status:s}]],409]),[[[{}],[{...issued,status:'PAID'}],[]],409],...([{...ledger,pending:true},{...ledger,unconfirmed:true},{...ledger,paid:'90.00'},{...ledger,paid:'100.00'}].map(l=>[[[{}],[{...issued,status:'PARTIALLY_PAID'}],[],[l]],409])),[[[{}],[issued],[],[{...ledger,paid:'1.00'}]],409]]) {
    const f=fake(answers); await assert.rejects(recordCashPayment(f.tx,staff,id,input,context),status(code)); assert.equal(f.mutations().length,0);
  }
  for (const writes of [[0],[1,0],[1,new Error('audit failure')]]) {
    const f=fake([[{}],[issued],[],[ledger],insert],writes); await assert.rejects(recordCashPayment(f.tx,staff,id,input,context)); assert.ok(f.mutations().length>=2);
  }
  const f=fake([[{}],[issued],[],[ledger],[]]); await assert.rejects(recordCashPayment(f.tx,staff,id,input,context),status(409)); assert.equal(f.writes().length,0);
});
