const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { roleGrants } = require('../dist/auth/role-grants.js');
const { medicineInput, medicineUpdate, batchInput, adjustmentInput, quarantineInput, inventoryQuery, adjustedQuantity, MAX_STOCK } = require('../dist/pharmacy/inventory-policy.js');
const { createMedicine, updateMedicine, receiveBatch, adjustBatch, quarantineBatch, listBatches, listMovements } = require('../dist/pharmacy/inventory-service.js');
const h = randomUUID(), id = randomUUID(), medicineId = randomUUID();
const actor = (role = 'PHARMACIST') => ({ id: randomUUID(), hospitalId: h, role, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const medicine = { name: 'Fictional medicine', form: 'TABLET', category: 'Demo', strength: 'Demo strength', reorderLevel: 3 };
const batch = { medicineId, batchNumber: 'DEMO-001', manufacturedOn: '2026-01-01', expiresOn: '2027-01-01', quantity: 5, unitCost: '1.2', mrp: '2.50' };
const adjustment = { quantityDelta: -2, reason: 'STOCK_COUNT' };
function fake(answers = [], writeResults = []) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: false }); assert.ok(answers.length, 'Unexpected read'); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); return writeResults.length ? writeResults.shift() : 1; },
  };
  return { tx, calls, writes: () => calls.filter(c => c.write) };
}
const status = code => error => error.status === code;
test('strict catalogue validation rejects scope injection, invalid forms and mutation of formulation identity', () => {
  assert.deepEqual(medicineInput(medicine), medicine);
  assert.equal(medicineInput({ ...medicine, hospitalId: h }), null);
  for (const input of [{ ...medicine, form: 'LIQUID' }, { ...medicine, reorderLevel: -1 }, { ...medicine, strength: ' ' }, { ...medicine, name: 'Bad\nname' }, { ...medicine, reorderLevel: 1.5 }]) assert.equal(medicineInput(input), null);
  assert.deepEqual(medicineUpdate({ category: 'Demo', reorderLevel: 2 }), { category: 'Demo', reorderLevel: 2 });
  assert.equal(medicineUpdate({ category: 'Demo', reorderLevel: 2, name: 'Changed' }), null);
});
test('inventory text rejects every ASCII control character without rejecting printable text', () => {
  for (const code of [...Array.from({ length: 32 }, (_, index) => index), 127]) {
    const invalid = `Demo${String.fromCharCode(code)}text`;
    assert.equal(medicineInput({ ...medicine, name: invalid }), null);
    assert.equal(medicineInput({ ...medicine, category: invalid }), null);
    assert.equal(medicineInput({ ...medicine, strength: invalid }), null);
    assert.equal(batchInput({ ...batch, batchNumber: invalid }), null);
  }
  assert.deepEqual(medicineInput({ ...medicine, name: 'Demo medicine 123' }), { ...medicine, name: 'Demo medicine 123' });
});
test('receipt validation enforces calendar dates, positive integral stock, exact bounded prices and MRP', () => {
  assert.deepEqual(batchInput(batch), { ...batch, unitCost: '1.20' });
  for (const bad of [{ manufacturedOn: '2026-02-30' }, { expiresOn: batch.manufacturedOn }, { quantity: 0 }, { quantity: MAX_STOCK + 1 }, { unitCost: '1e2' }, { unitCost: 1 }, { mrp: '0.99' }, { mrp: '1000000000000.00' }, { quarantined: false }, { hospitalId: h }, { medicineId: 'bad' }]) assert.equal(batchInput({ ...batch, ...bad }), null);
});
test('adjustments and filters reject forged fields, nonzero violations and overflow', () => {
  assert.deepEqual(adjustmentInput(adjustment), adjustment);
  assert.equal(adjustmentInput({ quantityDelta: 0, reason: 'STOCK_COUNT' }), null);
  assert.equal(adjustmentInput({ quantityDelta: 2, reason: 'DAMAGED' }), null);
  assert.equal(adjustmentInput({ ...adjustment, hospitalId: h }), null);
  assert.equal(adjustedQuantity(1, -2, false), null);
  assert.equal(adjustedQuantity(MAX_STOCK, 1, false), null);
  assert.equal(adjustedQuantity(1, 1, true), null);
  assert.equal(adjustedQuantity(2, -2, true), 0);
  assert.equal(quarantineInput({ reason: 'EXPIRED', quarantined: false }), null);
  assert.equal(inventoryQuery({ limit: '101' }), null);
  assert.equal(inventoryQuery({ hospitalId: h }), null);
  assert.equal(inventoryQuery({ status: 'UNKNOWN' }), null);
  assert.equal(inventoryQuery({ page: ['1', '2'] }), null);
  assert.deepEqual(inventoryQuery({ medicineId, search: '%_' }), { page: 1, limit: 20, medicineId, batchId: null, search: '%_', status: null });
  assert.equal(inventoryQuery({ status: 'AVAILABLE' }, true), null);
});
test('all inventory actions deny wrong role, missing permission and inactive actor before database access', async () => {
  for (const user of [actor('DOCTOR'), actor('HOSPITAL_ADMIN'), { ...actor(), active: false }, { ...actor(), permissions: [] }]) {
    const f = fake();
    for (const task of [() => createMedicine(f.tx, user, medicine, ctx), () => updateMedicine(f.tx, user, medicineId, { category: 'Demo', reorderLevel: 2 }, ctx), () => receiveBatch(f.tx, user, batch, ctx), () => adjustBatch(f.tx, user, id, adjustment, ctx), () => quarantineBatch(f.tx, user, id, { reason: 'EXPIRED' }, ctx), () => listBatches(f.tx, user, {}), () => listMovements(f.tx, user, {})]) await assert.rejects(task(), status(403));
    assert.equal(f.calls.length, 0);
  }
});
test('catalogue writes serialize scoped duplicate checks and append audit events', async () => {
  const f = fake([[{}], [], []]);
  const created = await createMedicine(f.tx, actor(), medicine, ctx);
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /"hospitalId"=\?::uuid/);
  assert.equal(f.writes().length, 2);
  assert.ok(f.writes()[0].params.includes(created.id));
  assert.ok(f.writes()[1].params.includes('MEDICINE_CREATED'));
  const duplicate = fake([[{}], [{ id }]]);
  await assert.rejects(createMedicine(duplicate.tx, actor(), medicine, ctx), status(409));
  assert.equal(duplicate.writes().length, 0);
  const update = fake([[{}], []]);
  await updateMedicine(update.tx, actor(), medicineId, { category: 'New', reorderLevel: 2 }, ctx);
  assert.match(update.writes()[0].sql, /WHERE "hospitalId"=\?::uuid AND "id"=\?::uuid/);
  assert.ok(update.writes()[1].params.includes('MEDICINE_UPDATED'));
});
test('receipt atomically inserts a scoped batch, positive stock movement and audit', async () => {
  const f = fake([[{}], [{ today: '2026-12-12' }], [], [], []]);
  const result = await receiveBatch(f.tx, actor(), batch, ctx);
  assert.equal(f.writes().length, 3);
  assert.ok(f.writes()[0].params.includes('1.20'));
  assert.ok(f.writes()[1].params.includes(result.id));
  assert.ok(f.writes()[1].params.includes('RECEIPT'));
  assert.ok(f.writes()[2].params.includes('MEDICINE_BATCH_RECEIVED'));
  for (const [answers, expected] of [[[[{}], []], 404], [[[{}], [{ today: '2027-02-01' }]], 409], [[[{}], [{ today: '2025-12-31' }]], 409], [[[{}], [{ today: '2026-12-12' }], [{ id }]], 409]]) {
    const bad = fake(answers); await assert.rejects(receiveBatch(bad.tx, actor(), batch, ctx), status(expected)); assert.equal(bad.writes().length, 0);
  }
});
test('adjustment locks scoped row and blocks negative stock, expired or quarantined additions', async () => {
  const available = { medicineId, quantity: 5, active: true, expired: false, quarantined: false };
  const f = fake([[{}], [available], [], []]);
  assert.deepEqual(await adjustBatch(f.tx, actor(), id, adjustment, ctx), { id, quantity: 3 });
  assert.match(f.calls[1].sql, /FOR UPDATE OF b/);
  assert.ok(f.writes()[0].params.includes(3));
  assert.ok(f.writes()[1].params.includes(-2));
  assert.ok(f.writes()[2].params.includes('MEDICINE_BATCH_ADJUSTED'));
  for (const state of [{ quantity: 1 }, { expired: true }, { quarantined: true }, { active: false }]) {
    const blocked = fake([[{}], [{ ...available, ...state }]]);
    await assert.rejects(adjustBatch(blocked.tx, actor(), id, state.quantity ? adjustment : { quantityDelta: 1, reason: 'STOCK_COUNT' }, ctx), status(409));
    assert.equal(blocked.writes().length, 0);
  }
});
test('quarantine is irreversible and idempotent without falsifying physical stock movement', async () => {
  const f = fake([[{}], [{ medicineId, quantity: 5, active: true, expired: true, quarantined: false }], []]);
  assert.deepEqual(await quarantineBatch(f.tx, actor(), id, { reason: 'EXPIRED' }, ctx), { id, quarantined: true });
  assert.equal(f.writes().length, 2);
  assert.match(f.writes()[0].sql, /SET "quarantined"=true/);
  assert.ok(!f.writes()[0].sql.includes('"quantity"'));
  assert.ok(f.writes()[1].params.includes('MEDICINE_BATCH_QUARANTINED'));
  const repeat = fake([[{}], [{ quarantined: true }]]);
  await quarantineBatch(repeat.tx, actor(), id, { reason: 'QUALITY_CONCERN' }, ctx);
  assert.equal(repeat.writes().length, 0);
});
test('inventory reads are tenant scoped, literal-filtered and paginated before projection', async () => {
  const f = fake([[{ total: 23, items: [{ id }] }], [{ total: 0, items: [] }]]);
  const result = await listBatches(f.tx, actor(), { search: '%_', status: 'EXPIRING', medicineId });
  assert.equal(result.meta.totalPages, 2);
  assert.match(f.calls[0].sql, /strpos\(lower/);
  assert.match(f.calls[0].sql, /b\."hospitalId"=\?::uuid/);
  assert.ok(f.calls[0].params.includes(h));
  assert.ok(f.calls[0].params.includes('%_'));
  await listMovements(f.tx, actor(), { batchId: id });
  assert.match(f.calls[1].sql, /s\."hospitalId"=\?::uuid/);
  assert.ok(f.calls[1].params.includes(id));
});
