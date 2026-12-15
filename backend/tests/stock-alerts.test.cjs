const assert = require('node:assert/strict');
const { test } = require('./unit-runner.cjs');
const { randomUUID } = require('node:crypto');
const { publishLowStock, publishBatchExpiry } = require('../dist/notifications/stock-alerts.js');
const h = randomUUID(), medicineId = randomUUID(), batchId = randomUUID();
const pharma = { id: randomUUID(), hospitalId: h, role: 'PHARMACIST' };
const admin = { id: randomUUID(), hospitalId: h, role: 'HOSPITAL_ADMIN' };
const low = { id: medicineId, hospitalId: h, name: 'Fictional stock', today: '2026-12-13', available: '2', reorderLevel: 3 };
const expiry = { id: batchId, hospitalId: h, name: 'Fictional stock', batchNumber: 'DEMO-01', today: low.today, expiresOn: '2027-01-12', quantity: 4 };
function fake(answers = [], writes = []) {
  const calls = [];
  return { calls, mutations: () => calls.filter(c => c.write), tx: {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); assert.ok(answers.length, 'Unexpected query'); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); const result = writes.length ? writes.shift() : 1; if (result instanceof Error) throw result; return result; },
  } };
}
const lowCall = f => publishLowStock(f.tx, h, medicineId);
const expiryCall = f => publishBatchExpiry(f.tx, h, batchId);
test('low stock rechecks exact tenant, active medicine and eligible quantities strictly below reorder level', async () => {
  const empty = fake([[]]); await lowCall(empty);
  assert.deepEqual(empty.calls[0].params, [h, medicineId]);
  for (const pattern of [/b\."hospitalId"=m\."hospitalId"/, /b\."medicineId"=m\."id"/, /NOT b\."quarantined"/, /b\."manufacturedOn"<=d\.today/, /b\."expiresOn">=d\.today/, /b\."quantity">0/, /m\."active"/, /available<"reorderLevel"/, /statement_timestamp\(\) AT TIME ZONE h\."timeZone"/, /h\."status"='VERIFIED'/]) assert.match(empty.calls[0].sql, pattern);
  assert.equal(empty.mutations().length, 0);
  const invalid = fake(); await assert.rejects(publishLowStock(invalid.tx, h, 'bad')); await assert.rejects(publishBatchExpiry(invalid.tx, 'bad', batchId)); assert.equal(invalid.calls.length, 0);
  for (const patch of [{ available: '3' }, { available: '-1' }, { available: '2.0' }, { reorderLevel: 0 }, { reorderLevel: 1.5 }, { today: '2026-02-30' }, { hospitalId: randomUUID() }, { id: randomUUID() }]) {
    const f = fake([[{ ...low, ...patch }]]); await assert.rejects(lowCall(f)); assert.equal(f.mutations().length, 0);
  }
});
test('only verified active pharmacists and hospital administrators in the same tenant receive stock alerts', async () => {
  const f = fake([[low], [pharma, admin]]); await lowCall(f);
  assert.deepEqual(f.calls[1].params, [h]);
  for (const pattern of [/JOIN "User"/, /h\."status"='VERIFIED'/, /u\."active"/, /u\."emailVerifiedAt" IS NOT NULL/, /IN \('PHARMACIST','HOSPITAL_ADMIN'\)/]) assert.match(f.calls[1].sql, pattern);
  const writes = f.mutations(); assert.equal(writes.length, 6);
  for (const [i, recipient] of [pharma, admin].entries()) {
    const [n, email, inApp] = writes.slice(i*3,i*3+3);
    assert.deepEqual(n.params.slice(1,4), [h, recipient.id, 'LOW_STOCK']);
    assert.deepEqual(n.params.slice(-2), ['Medicine', medicineId]);
    assert.match(n.params[5], /2 eligible units at check time, below reorder level 3/);
    assert.deepEqual(email.params.slice(1), [h,n.params[0],'EMAIL','PENDING',0,false]);
    assert.deepEqual(inApp.params.slice(1), [h,n.params[0],'IN_APP','SENT',1,true]);
  }
  for (const recipients of [[{...pharma,role:'DOCTOR'}],[{...admin,hospitalId:randomUUID()}],[{...admin,id:'bad'}],[admin,admin]]) {
    const denied = fake([[low],recipients]); await assert.rejects(lowCall(denied)); assert.equal(denied.mutations().length,0);
  }
});
test('low-stock deduplication preserves the existing read state and can alert again on a different local day', async () => {
  const first = fake([[low],[pharma]]); await lowCall(first); const id = first.mutations()[0].params[0];
  const repeat = fake([[{...low,available:'0'}],[pharma],[{matches:true}]],[0]); await lowCall(repeat);
  assert.equal(repeat.mutations().length,1); assert.equal(repeat.mutations()[0].params[0],id);
  const tomorrow = fake([[{...low,today:'2026-12-14'}],[pharma]]); await lowCall(tomorrow);
  assert.notEqual(tomorrow.mutations()[0].params[0],id);
  const other = fake([[low],[admin]]); await lowCall(other); assert.notEqual(other.mutations()[0].params[0],id);
  const none = fake([[low],[]]); await lowCall(none); assert.equal(none.mutations().length,0);
});
test('expiry check warns at 30 days including the expiry date and separately when expired; excludes empty and quarantined batches', async () => {
  const first = fake([[expiry],[admin]]); await expiryCall(first);
  assert.deepEqual(first.calls[0].params,[h,batchId]);
  for (const pattern of [/b\."hospitalId"=\?::uuid/, /b\."quantity">0/, /NOT b\."quarantined"/, /b\."expiresOn"<=d\.today\+30/, /AT TIME ZONE h\."timeZone"/]) assert.match(first.calls[0].sql,pattern);
  const n = first.mutations()[0].params; assert.deepEqual(n.slice(1,5),[h,admin.id,'STOCK_EXPIRY_ALERT','Medicine batch expiring soon']); assert.deepEqual(n.slice(-2),['MedicineBatch',batchId]);
  const lastDay = fake([[{...expiry,today:expiry.expiresOn}],[admin],[{matches:true}]],[0]); await expiryCall(lastDay); assert.equal(lastDay.mutations()[0].params[0],n[0]);
  const expired = fake([[{...expiry,today:'2027-01-13'}],[admin]]); await expiryCall(expired); assert.notEqual(expired.mutations()[0].params[0],n[0]); assert.match(expired.mutations()[0].params[5],/Do not dispense; quarantine expired stock/);
  const none = fake([[]]); await expiryCall(none); assert.equal(none.mutations().length,0);
  for (const patch of [{ expiresOn:'2027-01-13' },{ quantity:0 },{ quantity:1.5 },{ hospitalId:randomUUID() },{ id:randomUUID() },{ today:'bad' }]) {
    const f = fake([[{...expiry,...patch}]]); await assert.rejects(expiryCall(f)); assert.equal(f.mutations().length,0);
  }
});
test('stock label projection is safe and bounded, and failed persistence propagates for transaction rollback', async () => {
  const f = fake([[{...low,name:'Demo\u0085\n'+ 'x'.repeat(200)+'\ud800'}],[admin]]); await lowCall(f);
  assert.equal(Array.from(f.mutations()[0].params[5]).some(c => c.codePointAt(0)<32 || (c.codePointAt(0)>=127&&c.codePointAt(0)<=159)),false);
  assert.ok(f.mutations()[0].params[5].length<250);
  for (const [answers,writes] of [[[[low],[admin],[{matches:false}]],[0]],[[[low],[admin]],[1,0]],[[[low],[admin]],[1,1,new Error('fictional failure')]]]) {
    const failure = fake(answers,writes); await assert.rejects(lowCall(failure));
  }
});
