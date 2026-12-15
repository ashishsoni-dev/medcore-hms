const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { labOrderInput, labOrderQuery, labCollectionInput, labProcessingInput } = require('../dist/laboratory/order-policy.js');
const { createLabOrder, listLabOrders, collectLabSample, startLabProcessing } = require('../dist/laboratory/order-service.js');
const hospitalId = randomUUID(), record = randomUUID(), appointmentId = randomUUID(), first = randomUUID(), second = randomUUID(), order = randomUUID(), doctorId = randomUUID(), patientId = randomUUID();
const ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const actor = role => ({ id: randomUUID(), role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, false), ...(role === 'DOCTOR' ? { doctorId } : {}), ...(role === 'PATIENT' ? { patientId } : {}) });
const body = { medicalRecordId: record, testIds: [first, second] };
const status = code => e => e.status === code;
function fake(answers = [], affected = 1) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => { const sql = parts.join('?'); calls.push({ sql, params, write: sql.startsWith('UPDATE') }); assert.ok(answers.length, 'Unexpected read'); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); return affected; },
  };
  return { calls, tx, writes: () => calls.filter(c => c.write) };
}
const visit = { id: record, appointmentId, status: 'IN_PROGRESS', releasedAt: null, assigned: true };
const catalogue = [{ id: first, charge: '120.50' }, { id: second, charge: '19.25' }];
test('order, collection, processing and list contracts accept only exact IDs, bounded unique tests and explicit actions', () => {
  assert.deepEqual(labOrderInput(body), { ...body, testIds: [...body.testIds].sort() });
  for (const bad of [{ hospitalId }, { medicalRecordId: 'bad' }, { testIds: [] }, { testIds: [first, first] }, { testIds: Array.from({ length: 31 }, randomUUID) }, { charge: 100 }]) assert.equal(labOrderInput({ ...body, ...bad }), null);
  assert.ok(labCollectionInput({ confirmed: true }));
  for (const bad of [{}, { confirmed: false }, { confirmed: true, collectedById: first }, { confirmed: true, sampleCollectedAt: new Date().toISOString() }]) assert.equal(labCollectionInput(bad), false);
  assert.ok(labProcessingInput({ status: 'PROCESSING' }));
  assert.equal(labProcessingInput({ status: 'APPROVED' }), false);
  assert.equal(labProcessingInput({ status: 'PROCESSING', hospitalId }), false);
  assert.deepEqual(labOrderQuery({ status: 'ORDERED', id: order, page: '2', limit: '1', search: '%_', medicalRecordId: record }), { status: 'ORDERED', id: order, page: 2, limit: 1, search: '%_', medicalRecordId: record });
  for (const bad of [{ hospitalId }, { status: 'other' }, { status: ['ORDERED'] }, { limit: '101' }, { id: 'bad' }, { search: null }, { search: 'x\n' }]) assert.equal(labOrderQuery(bad), null);
});
test('all nine roles, missing scoped identities and revoked grants fail closed before data access', async () => {
  const operations = [
    [['DOCTOR'], (tx,a) => createLabOrder(tx,a,body,ctx)],
    [['RECEPTIONIST','LAB_TECHNICIAN'], (tx,a) => collectLabSample(tx,a,order,{ confirmed: true },ctx)],
    [['LAB_TECHNICIAN'], (tx,a) => startLabProcessing(tx,a,order,{ status: 'PROCESSING' },ctx)],
    [['DOCTOR','RECEPTIONIST','LAB_TECHNICIAN','PATIENT'], (tx,a) => listLabOrders(tx,a,{})],
  ];
  for (const [allowed, op] of operations) {
    for (const role of ROLES.filter(r => !allowed.includes(r))) { const f = fake(); await assert.rejects(op(f.tx,actor(role)),status(403)); assert.equal(f.calls.length,0); }
    for (const role of allowed) { const f = fake(); await assert.rejects(op(f.tx,{ ...actor(role), permissions: [] }),status(403)); assert.equal(f.calls.length,0); }
  }
  const f = fake(); await assert.rejects(createLabOrder(f.tx,{ ...actor('DOCTOR'), doctorId: undefined },body,ctx),status(403)); await assert.rejects(listLabOrders(f.tx,{ ...actor('PATIENT'), patientId: undefined },{}),status(403)); assert.equal(f.calls.length,0);
});
test('creation locks encounter and catalogue, freezes prices and writes one audit event', async () => {
  const f = fake([[{}], [visit], [], catalogue, []]);
  const created = await createLabOrder(f.tx, actor('DOCTOR'), body, ctx);
  assert.deepEqual(created, { id: created.id, hospitalId, status: 'ORDERED', sampleCollectedAt: null });
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /FOR UPDATE OF p,a,r/);
  assert.match(f.calls[3].sql, /FOR SHARE/);
  assert.equal(f.writes().length, 4);
  assert.ok(f.writes().every(w => w.params.includes(hospitalId) && w.params.includes(created.id)));
  assert.ok(f.writes()[1].params.includes('120.50'));
  assert.ok(f.writes()[2].params.includes('19.25'));
  assert.ok(f.writes()[3].params.includes('LAB_ORDER_CREATED'));
});
test('foreign or inactive tests, released and unassigned encounters, finalized invoices, duplicate orders and overflow reject without writes', async () => {
  for (const [answers, code] of [
    [[[{}], []], 404], [[[{}], [{ ...visit, assigned: false }]], 404], [[[{}], [{ ...visit, status: 'COMPLETED' }]], 409], [[[{}], [{ ...visit, releasedAt: new Date() }]], 409],
    [[[{}], [visit], [{ status: 'ISSUED' }]], 409], [[[{}], [visit], [], [catalogue[0]]], 404], [[[{}], [visit], [], catalogue, [{ id: order }]], 409], [[[{}], [visit], [], [{ id: first, charge: '999999999999.99' }, catalogue[1]]], 409],
  ]) { const f = fake(answers); await assert.rejects(createLabOrder(f.tx,actor('DOCTOR'),body,ctx),status(code)); assert.equal(f.writes().length,0); }
});
test('collection uses server timestamp and current collector, and processing preserves collection timestamp; stale transitions conflict', async () => {
  const at = new Date('2026-12-12T10:00:00Z'), reception = actor('RECEPTIONIST');
  const f = fake([[{}], [{ id: order, status: 'ORDERED', sampleCollectedAt: null }], [{ sampleCollectedAt: at }]]);
  assert.deepEqual(await collectLabSample(f.tx,reception,order,{ confirmed: true },ctx),{ id:order,hospitalId,status:'SAMPLE_COLLECTED',sampleCollectedAt:at.toISOString() });
  assert.match(f.calls[1].sql,/FOR UPDATE OF p,a,r,o/);
  assert.ok(f.writes()[0].params.includes(reception.id));
  assert.match(f.writes()[0].sql,/clock_timestamp\(\)/);
  assert.ok(f.writes()[1].params.includes('LAB_SAMPLE_COLLECTED'));
  const collected = { id: order, status: 'SAMPLE_COLLECTED', sampleCollectedAt: at };
  const g = fake([[{}], [collected]]);
  assert.equal((await startLabProcessing(g.tx,actor('LAB_TECHNICIAN'),order,{status:'PROCESSING'},ctx)).sampleCollectedAt,at.toISOString());
  assert.ok(g.writes()[1].params.includes('LAB_PROCESSING_STARTED'));
  const duplicate = fake([[{}], [collected]]); await assert.rejects(collectLabSample(duplicate.tx,reception,order,{confirmed:true},ctx),status(409)); assert.equal(duplicate.writes().length,0);
  const premature = fake([[{}], [{ ...collected, status:'ORDERED', sampleCollectedAt:null }]]); await assert.rejects(startLabProcessing(premature.tx,actor('LAB_TECHNICIAN'),order,{status:'PROCESSING'},ctx),status(409)); assert.equal(premature.writes().length,0);
  const foreign = fake([[{}], []]); await assert.rejects(collectLabSample(foreign.tx,reception,order,{confirmed:true},ctx),status(404)); assert.equal(foreign.writes().length,0);
  const stale = fake([[{}], [collected]],0); await assert.rejects(startLabProcessing(stale.tx,actor('LAB_TECHNICIAN'),order,{status:'PROCESSING'},ctx),status(409)); assert.equal(stale.writes().length,1);
});
test('order list applies doctor identity, tenant, approved-only patient visibility and filters before pagination without selecting result data', async () => {
  const row = { id:order,hospitalId,medicalRecordId:record,patientId,patientName:'Fictional Patient',patientNumber:'DEMO',doctorId,doctorName:'Fictional Doctor',status:'ORDERED',createdAt:'2026-12-12T10:00:00+00:00',sampleCollectedAt:null,approvedAt:null,tests:[{id:randomUUID(),testId:first,name:'Fictional test',charge:'120.50'}] };
  const f = fake([[{ total: 3, items:[row] }]]), doctor = actor('DOCTOR');
  const result = await listLabOrders(f.tx,doctor,{page:'2',limit:'1',search:'%_',medicalRecordId:record});
  assert.equal(result.data[0].createdAt,'2026-12-12T10:00:00.000Z'); assert.deepEqual(result.data[0].testIds,[first]);
  assert.deepEqual(result.meta,{page:2,limit:1,total:3,totalPages:3});
  assert.match(f.calls[0].sql,/o\."hospitalId"=\?::uuid/);
  assert.match(f.calls[0].sql,/r\."doctorId"=\?::uuid AND d\."userId"=\?::uuid/);
  assert.match(f.calls[0].sql,/r\."patientId"=\?::uuid AND o\."status"='APPROVED' AND o\."approvedAt" IS NOT NULL/);
  assert.match(f.calls[0].sql,/selected AS \(SELECT \* FROM visible ORDER BY/);
  assert.doesNotMatch(f.calls[0].sql,/LabResult|Ciphertext|LabApproval|Attachment/);
  assert.ok(f.calls[0].params.includes(doctor.id) && f.calls[0].params.includes(doctorId) && f.calls[0].params.includes('%_'));
  const denied = fake(); await assert.rejects(listLabOrders(denied.tx,actor('PATIENT'),{status:'PROCESSING'}),status(403)); assert.equal(denied.calls.length,0);
  const own = fake([[{total:0,items:[]}]]); await listLabOrders(own.tx,actor('PATIENT'),{}); assert.ok(own.calls[0].params.includes(patientId));
});
