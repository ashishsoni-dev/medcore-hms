const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { allocateFifo, confirmed, fulfillPrescription } = require('../dist/pharmacy/dispensing-service.js');
const { roleGrants } = require('../dist/auth/role-grants.js');
const id = randomUUID(), hospitalId = randomUUID(), medicalRecordId = randomUUID(), patientId = randomUUID(), doctorId = randomUUID(), signatureId = randomUUID();
const medicineId = randomUUID(), itemId = randomUUID(), dispenseId = randomUUID(), invoiceId = randomUUID(), appointmentId = randomUUID(), chargeId = randomUUID();
const issuedAt = '2026-12-12T09:00:00.000Z', key = randomBytes(32).toString('hex');
const context = { ip: '127.0.0.1', requestId: randomUUID() }, body = { confirm: true };
const item = { medicineId, form: 'TABLET', dosage: 'Demo', frequency: 'BD', durationDays: 2, authorizedQuantity: 5, medicineName: 'Fictional product' };
const { authorizedQuantity: _qty, medicineName: _name, ...fields } = item;
const saved = { id: itemId, ...fields };
const document = { version: 1, id, hospitalId, medicalRecordId, patientId, doctorId, signatureId, signatureDigest: 'a'.repeat(64), hospitalName: 'Demo hospital', hospitalAddress: null, timeZone: 'Asia/Kolkata', patientName: 'Demo patient', patientNumber: 'P-DEMO', doctorName: 'Demo doctor', specialisation: 'Demo', licenseNumber: null, issuedAt, signedAt: issuedAt, items: [item] };
const row = (status, doc = document) => ({ id, hospitalId, medicalRecordId, patientId, doctorId, signatureId, issuedAt: new Date(issuedAt), signedAt: new Date(issuedAt), status, snapshot: JSON.stringify(doc) });
const record = { id: dispenseId, verifiedAt: new Date(issuedAt), fulfilledAt: null, hasItems: false };
const actor = (role = 'PHARMACIST', extra = {}) => ({ id: randomUUID(), hospitalId, role, active: true, emailVerified: true, permissions: roleGrants(role, false), ...extra });
const first = { id: randomUUID(), quantity: 2, mrp: '2.00' }, second = { id: randomUUID(), quantity: 9, mrp: '3.00' };
function fake(answers = [], writes = []) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: false }); assert.ok(answers.length, 'Unexpected query'); const answer = answers.shift(); return typeof answer === 'function' ? answer(calls) : answer; },
    $executeRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params, write: true }); const result = writes.length ? writes.shift() : 1; if (result instanceof Error) throw result; return result; },
  };
  return { tx, calls, writes: () => calls.filter(c => c.write) };
}
const locks = [[{}], [{}]], verified = [...locks, [row('VERIFIED')], [saved], [record]];
const persistedCharges = calls => calls.filter(w => w.write && w.sql.startsWith('INSERT INTO \"DispenseItem\"')).map(w => ({ appointmentId, patientId, sourceId: w.params[0], quantity: w.params[5], unitPrice: w.params[6] }));
const success = () => [...verified, [first, second], [{}], persistedCharges, [{ patientId, fee: '10.00' }], [{ id: invoiceId, patientId, status: 'DRAFT' }], [{ total: '23.00' }], [{ id, hospitalId, patientId, doctorId: null, readyForPatient: false }], []];
const call = (f, action = 'dispense', user = actor(), raw = body, rx = id, secret = key) => fulfillPrescription(f.tx, user, rx, action, raw, secret, context);
const status = code => e => e.status === code;
test('verification and dispensing accept only explicit confirmation and live pharmacist grants', async () => {
  for (const raw of [null, [], {}, { confirm: false }, { confirm: 'true' }, { confirm: true, quantity: 1 }, { confirm: true, price: '0.01' }, { confirm: true, hospitalId }]) assert.equal(confirmed(raw), false);
  assert.equal(confirmed(body), true);
  const f = fake();
  for (const action of ['verify', 'dispense']) {
    for (const user of [actor('DOCTOR'), actor('HOSPITAL_ADMIN'), actor('PATIENT'), actor('PHARMACIST', { active: false }), actor('PHARMACIST', { permissions: [] })]) await assert.rejects(call(f, action, user), status(403));
    await assert.rejects(call(f, action, actor(), { confirm: true, quantity: 1 }), status(400));
    await assert.rejects(call(f, action, actor(), body, 'bad'), status(400));
    await assert.rejects(call(f, action, actor(), body, id, 'bad'), status(503));
  }
  assert.equal(f.calls.length, 0);
});
test('FIFO consumes oldest eligible stock, freezes each batch MRP and rejects invalid or insufficient inputs', () => {
  assert.deepEqual(allocateFifo(5, [first, second]), [{ batchId: first.id, quantity: 2, unitPrice: '2.00' }, { batchId: second.id, quantity: 3, unitPrice: '3.00' }]);
  assert.equal(allocateFifo(12, [first, second]), null);
  for (const qty of [0, -1, 1.5, 100001, NaN]) assert.equal(allocateFifo(qty, [first, second]), null);
  for (const batch of [{ ...first, quantity: 0 }, { ...first, mrp: '-2.00' }, { ...first, mrp: '2.001' }, { ...first, id: 'bad' }]) assert.equal(allocateFifo(1, [batch, second]), null);
  assert.equal(allocateFifo(5, [first, first, second]), null);
});
test('verification locks scoped signed state and inserts a single verified record and audit without stock changes', async () => {
  const f = fake([...locks, [row('PENDING')], [saved], []]);
  const result = await call(f, 'verify');
  assert.equal(result.id, id);
  assert.equal(result.fulfillmentStatus, 'VERIFIED');
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[2].sql, /p\."hospitalId"=\?::uuid/);
  assert.match(f.calls[2].sql, /FOR UPDATE OF p,a,t/);
  assert.deepEqual(f.calls[2].params, [key, hospitalId, id]);
  assert.equal(f.writes().length, 3);
  assert.match(f.writes()[0].sql, /INSERT INTO "Dispense"/);
  assert.ok(f.writes()[0].params.includes(result.dispenseId));
  assert.match(f.writes()[1].sql, /'VERIFIED'/);
  assert.ok(f.writes()[2].params.includes('PRESCRIPTION_VERIFIED'));
  assert.ok(!f.writes().some(w => w.sql.includes('MedicineBatch') || w.sql.includes('Invoice')));
});
test('foreign, already fulfilled, unsigned-quantity legacy and mismatched signed records cannot be processed', async () => {
  const legacy = { ...document, items: [{ ...item, authorizedQuantity: undefined }] };
  for (const [answers, code] of [
    [[...locks, []], 404],
    [[...locks, [row('FULFILLED')]], 409],
    [[...locks, [row('PENDING')]], 409],
    [[...locks, [row('VERIFIED', legacy)]], 409],
    [[...locks, [row('VERIFIED', { ...document, patientId: randomUUID() })]], 409],
    [[...locks, [row('VERIFIED')], [{ ...saved, durationDays: 99 }]], 409],
    [[...locks, [row('VERIFIED')], [saved], []], 409],
    [[...locks, [row('VERIFIED')], [saved], [{ ...record, hasItems: true }]], 409],
  ]) {
    const f = fake(answers); await assert.rejects(call(f), status(code)); assert.equal(f.writes().length, 0);
  }
  const f = fake([...locks, [row('PENDING')], [saved], [record]]);
  await assert.rejects(call(f, 'verify'), status(409));
  assert.equal(f.writes().length, 0);
});
test('insufficient eligible stock, overflow and a stale batch update fail before fulfillment or billing', async () => {
  const f = fake([...verified, [first]]);
  await assert.rejects(call(f), status(409));
  assert.equal(f.writes().length, 0);
  assert.match(f.calls.at(-1).sql, /NOT b\."quarantined"/);
  assert.match(f.calls.at(-1).sql, /b\."expiresOn">=/);
  assert.match(f.calls.at(-1).sql, /ORDER BY b\."receivedAt",b\."id" FOR UPDATE OF b/);
  const overflow = fake([...verified, [{ ...first, quantity: 5, mrp: '999999999999.99' }]]);
  await assert.rejects(call(overflow), status(409)); assert.equal(overflow.writes().length, 0);
  const stale = fake([...verified, [first, second]], [0]);
  await assert.rejects(call(stale), status(409)); assert.equal(stale.writes().length, 1);
});
test('fulfillment writes exact signed stock deductions, immutable ledger and billing in one transaction', async () => {
  const f = fake(success());
  assert.deepEqual(await call(f), { id, dispenseId, fulfillmentStatus: 'FULFILLED', invoiceId });
  const writes = f.writes();
  const stock = writes.filter(w => w.sql.startsWith('UPDATE "MedicineBatch"'));
  assert.deepEqual(stock.map(w => w.params[0]), [2, 3]);
  assert.ok(stock.every(w => w.sql.includes('b."quantity">=') && w.sql.includes('b."expiresOn">=')));
  const lines = writes.filter(w => w.sql.startsWith('INSERT INTO "DispenseItem"'));
  assert.deepEqual(lines.map(w => w.params.slice(3)), [[itemId, first.id, 2, '2.00'], [itemId, second.id, 3, '3.00']]);
  const movements = writes.filter(w => w.sql.startsWith('INSERT INTO "StockMovement"'));
  assert.deepEqual(movements.map(w => w.params[5]), [-2, -3]);
  assert.ok(movements.every(w => w.sql.includes("'DISPENSE'")));
  assert.match(writes[6].sql, /UPDATE "Dispense"/);
  assert.match(writes[7].sql, /'FULFILLED'/);
  const billed = writes.filter(w => w.sql.includes('INSERT INTO "InvoiceItem"'));
  assert.equal(billed.length, 2);
  for (let n = 0; n < lines.length; n++) {
    assert.ok(billed[n].params.includes(lines[n].params[0]));
    assert.ok(billed[n].params.includes('PHARMACY'));
    assert.ok(billed[n].params.includes(n === 0 ? '4.00' : '9.00'));
  }
  assert.ok(writes.at(-1).params.includes('PRESCRIPTION_FULFILLED'));
});
test('failed invoice or ledger writes propagate and cannot report fulfillment success', async () => {
  const f = fake([...verified, [first, second], [{}], [{ appointmentId, patientId, sourceId: chargeId, quantity: 5, unitPrice: '2.60' }], [{ patientId, fee: '10.00' }], [{ id: invoiceId, patientId, status: 'ISSUED' }]]);
  await assert.rejects(call(f), status(409));
  assert.ok(!f.writes().some(w => w.params.includes('PRESCRIPTION_FULFILLED')));
  const failure = fake([...verified, [first, second]], [1, 1, new Error('audit failure')]);
  await assert.rejects(call(failure), /audit failure/);
  assert.equal(failure.writes().length, 3);
});

test('a fulfilled prescription creates a visit draft when one does not exist, with consultation and all persisted batch charges', async () => {
  const f = fake([...verified, [first, second], [{}], persistedCharges, [{ patientId, fee: '10.00' }], [], [], [{ total: '23.00' }], [{ id, hospitalId, patientId, doctorId: null, readyForPatient: false }], []]);
  const result = await call(f);
  const writes = f.writes();
  const invoice = writes.find(w => w.sql.startsWith('INSERT INTO \"Invoice\"'));
  assert.ok(invoice.params.includes(result.invoiceId));
  const billed = writes.filter(w => w.sql.startsWith('INSERT INTO \"InvoiceItem\"'));
  assert.equal(billed.length, 3);
  assert.ok(billed[0].params.includes('CONSULTATION'));
  assert.ok(billed.slice(1).every(w => w.params.includes('PHARMACY')));
  assert.ok(writes.some(w => w.params.includes('INVOICE_DRAFT_CREATED')));
});
