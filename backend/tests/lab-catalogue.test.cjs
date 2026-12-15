const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { permits, knownPermission } = require('../dist/auth/rbac-policy.js');
const { labTestInput, labTestUpdate, labCatalogueQuery } = require('../dist/laboratory/catalogue-policy.js');
const { createLabTest, updateLabTest, listLabTests } = require('../dist/laboratory/catalogue-service.js');
const hospitalId = randomUUID(), id = randomUUID();
const actor = (role = 'LAB_TECHNICIAN', senior = true) => ({ id: randomUUID(), role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, senior) });
const ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const range = { unit: 'fictional units', lower: '-1.1', upper: '2.2', sex: 'female', minAgeYears: 18, maxAgeYears: null };
const maleRange = { ...range, sex: 'male' };
const input = { name: 'Fictional Lab Test A', category: 'Fictional lab', charge: '125.5', referenceRanges: [range, maleRange] };
const update = { category: 'Fictional edited', charge: '99.25', active: false };
const status = code => e => e.status === code;
function fake(answers = []) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: false }); assert.ok(answers.length, 'Unexpected read'); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); return 1; },
  };
  return { calls, tx, writes: () => calls.filter(c => c.write) };
}
test('catalogue input is exact, bounded and never accepts caller identity or floating-point charges', () => {
  assert.deepEqual(labTestInput(input), { ...input, charge: '125.50', referenceRanges: [range, maleRange].map(r => ({ ...r, lower: '-1.1000', upper: '2.2000' })) });
  for (const bad of [{ hospitalId }, { name: 'a\n' }, { category: '' }, { charge: 10 }, { charge: '1e3' }, { charge: '-1' }, { charge: '1000000000000.00' }, { charge: '1.001' }, { referenceRanges: Array(31).fill(range) }]) assert.equal(labTestInput({ ...input, ...bad }), null);
  assert.deepEqual(labTestInput({ ...input, charge: '0', referenceRanges: [] }).referenceRanges, []);
  assert.deepEqual(labTestUpdate(update), update);
  for (const bad of [{ name: 'Renamed' }, { hospitalId }, { active: 'false' }]) assert.equal(labTestUpdate({ ...update, ...bad }), null);
});
test('reference ranges use exact decimal bounds and disjoint applicable demographics', () => {
  const parse = (...referenceRanges) => labTestInput({ ...input, referenceRanges });
  for (const bad of [{ lower: '1.00001' }, { upper: '100000000.0' }, { lower: '2.2001' }, { sex: 'MALE' }, { minAgeYears: -1 }, { maxAgeYears: 17 }, { maxAgeYears: 151 }, { minAgeYears: 1.5 }, { unit: 'x\u0000' }, { testId: id }]) assert.equal(parse({ ...range, ...bad }), null);
  assert.equal(parse(range, { ...range, sex: null }), null);
  assert.equal(parse(range, { ...range, minAgeYears: 0, maxAgeYears: 18 }), null);
  assert.equal(parse(range, { ...maleRange, unit: 'different units' }), null);
  assert.ok(parse(range, { ...range, minAgeYears: 0, maxAgeYears: 17 }, maleRange));
  assert.ok(parse({ ...range, lower: null, upper: null, sex: null, minAgeYears: null }));
  assert.equal(parse({ ...range, lower: '-0.0', upper: '0' }).referenceRanges[0].lower, '0.0000');
});
test('only senior lab technicians have the two live catalogue write grants; read access is doctor or lab technician', async () => {
  const permissions = ['POST /lab-tests', 'PATCH /lab-tests/:id'];
  for (const p of permissions) {
    assert.ok(knownPermission(p));
    for (const role of ROLES) for (const senior of [true, false]) assert.equal(permits(actor(role, senior), p), role === 'LAB_TECHNICIAN' && senior);
    const forged = { ...actor('LAB_TECHNICIAN', false), permissions: [p] };
    assert.equal(permits(forged, p), false);
  }
  for (const user of [actor('DOCTOR'), actor('LAB_TECHNICIAN', false), { ...actor(), active: false }, { ...actor(), permissions: [] }]) {
    const f = fake();
    await assert.rejects(createLabTest(f.tx, user, input, ctx), status(403));
    await assert.rejects(updateLabTest(f.tx, user, id, update, ctx), status(403));
    assert.equal(f.calls.length, 0);
  }
  for (const role of ROLES.filter(r => !['DOCTOR', 'LAB_TECHNICIAN'].includes(r))) {
    const f = fake(); await assert.rejects(listLabTests(f.tx, actor(role), {}), status(403)); assert.equal(f.calls.length, 0);
  }
});
test('catalogue creation serializes tenant duplicate checks and inserts validated ranges with audit', async () => {
  const f = fake([[{}], []]);
  const result = await createLabTest(f.tx, actor(), input, ctx);
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /"hospitalId"=\?::uuid AND lower\("name"\)=lower/);
  assert.equal(f.writes().length, 4);
  assert.ok(f.writes().every(w => w.params.includes(hospitalId) && w.params.includes(result.id)));
  assert.ok(f.writes()[0].params.includes('125.50'));
  assert.ok(f.writes()[1].params.includes('-1.1000'));
  assert.ok(f.writes()[3].params.includes('LAB_TEST_CREATED'));
  const dup = fake([[{}], [{ id }]]);
  await assert.rejects(createLabTest(dup.tx, actor(), input, ctx), status(409)); assert.equal(dup.writes().length, 0);
});
test('catalogue updates are scoped and range replacement is allowed only before ordering', async () => {
  const f = fake([[{}], [{ id }], []]);
  assert.deepEqual(await updateLabTest(f.tx, actor(), id, { ...update, referenceRanges: [range] }, ctx), { id });
  assert.match(f.calls[1].sql, /FOR UPDATE/);
  assert.equal(f.writes().length, 4);
  assert.match(f.writes()[0].sql, /DELETE FROM "LabReferenceRange" WHERE "hospitalId"=\?::uuid AND "testId"=\?::uuid/);
  const used = fake([[{}], [{ id }], [{ id }]]);
  await assert.rejects(updateLabTest(used.tx, actor(), id, { ...update, referenceRanges: [] }, ctx), status(409)); assert.equal(used.writes().length, 0);
  const priceOnly = fake([[{}], [{ id }]]);
  await updateLabTest(priceOnly.tx, actor(), id, update, ctx); assert.equal(priceOnly.writes().length, 2);
  const foreign = fake([[{}], []]); await assert.rejects(updateLabTest(foreign.tx, actor(), id, update, ctx), status(404)); assert.equal(foreign.writes().length, 0);
});
test('catalogue search and status filters are literal, tenant scoped and applied before pagination', async () => {
  assert.deepEqual(labCatalogueQuery({ search: '%_', page: '2', limit: '1', status: 'ACTIVE' }), { page: 2, limit: 1, search: '%_', status: 'ACTIVE' });
  for (const bad of [{ page: ['1'] }, { limit: '101' }, { status: 'UNKNOWN' }, { hospitalId }, { search: 'a\n' }]) assert.equal(labCatalogueQuery(bad), null);
  const f = fake([[{ total: 2, items: [{ id, hospitalId, charge: '2.00', referenceRanges: [] }] }]]);
  const result = await listLabTests(f.tx, actor('DOCTOR'), { search: '%_', page: '2', limit: '1' });
  assert.deepEqual(result.meta, { page: 2, limit: 1, total: 2, totalPages: 2 });
  assert.match(f.calls[0].sql, /WHERE t\."hospitalId"=\?::uuid/);
  assert.match(f.calls[0].sql, /strpos\(lower\(t\."name"\),lower\(\?\)\)/);
  assert.ok(f.calls[0].params.includes('ACTIVE') && f.calls[0].params.includes('%_'));
  const denied = fake(); await assert.rejects(listLabTests(denied.tx, actor('DOCTOR'), { status: 'ALL' }), status(403)); assert.equal(denied.calls.length, 0);
});
