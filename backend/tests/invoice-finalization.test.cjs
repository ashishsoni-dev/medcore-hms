const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { invoiceFinalizeInput } = require('../dist/billing/invoice-policy.js');
const { finalizeInvoice, verifiedTotal } = require('../dist/billing/invoice-finalization.js');
const h = randomUUID(), id = randomUUID(), appointmentId = randomUUID(), patientId = randomUUID(), recordId = randomUUID(), roomId = randomUUID(), labId = randomUUID(), pharmacyId = randomUUID();
const actor = role => ({ id: randomUUID(), hospitalId: h, role, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const line = (source, sourceId, quantity, unitPrice, amount) => ({ source, sourceId, description: source, quantity, unitPrice, amount });
const consultation = line('CONSULTATION', appointmentId, 1, '500.00', '500.00');
const room = line('ROOM', roomId, 2, '450.50', '901.00');
const lab = line('LAB', labId, 1, '120.50', '120.50');
const pharmacy = line('PHARMACY', pharmacyId, 3, '12.34', '37.02');
const lines = [consultation, room, lab, pharmacy];
const total = '1558.52';
const input = { confirmed: true, expectedTotal: total };
const locked = { appointmentId, patientId, recordId, status: 'DRAFT', visitStatus: 'COMPLETED', issuedAt: null, currency: 'INR', total };
const state = { roomPending: false, labPending: false, pharmacyPending: false, hasPayment: false };
const stays = [{ id: roomId, admittedAt: new Date('2026-12-10T05:00:00Z'), dischargedAt: new Date('2026-12-11T05:00:00.001Z'), rate: '450.50' }];
const receipt = { id, hospitalId: h, status: 'ISSUED', currency: 'INR', total, outstanding: total, createdAt: '2026-12-12T06:00:00.000Z', invoiceNumber: 'INV-' + id, patientId, patientName: 'Fictional Patient', patientNumber: 'DEMO-1', appointmentId, items: lines.map(l => ({ ...l, id: randomUUID() })) };
const page = [{ total: 1, items: [receipt] }];
function fake(answers = [], writes = []) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => { calls.push({ kind: 'query', sql: parts.join('?'), params }); assert.ok(answers.length, 'unexpected query'); return answers.shift(); },
    $executeRaw: async (parts, ...params) => { calls.push({ kind: 'write', sql: parts.join('?'), params }); const next = writes.length ? writes.shift() : 1; if (next instanceof Error) throw next; return next; },
  };
  return { tx, calls, writes: () => calls.filter(c => c.kind === 'write') };
}
const answers = () => [[{}], [locked], [state], stays, [lab, pharmacy], lines, page, [{ id, hospitalId: h, patientId, doctorId: null }], []];
const status = n => e => e.status === n;
test('explicit finalization confirmation accepts only exact bounded decimal total and no identity or price overrides', () => {
  assert.deepEqual(invoiceFinalizeInput(input), input);
  assert.deepEqual(invoiceFinalizeInput({ confirmed: true, expectedTotal: '0.00' }), { confirmed: true, expectedTotal: '0.00' });
  for (const bad of [null, [], {}, { ...input, confirmed: false }, { ...input, expectedTotal: 100 }, { ...input, expectedTotal: '01.00' }, { ...input, expectedTotal: '-1.00' }, { ...input, expectedTotal: '1.001' }, { ...input, expectedTotal: '1000000000000.00' }, { ...input, hospitalId: h }, { ...input, total: '0.00' }]) assert.equal(invoiceFinalizeInput(bad), null);
});
test('source validation uses exact saved consultation and other frozen rates, rejects missing, duplicate, foreign and tampered charges', () => {
  assert.equal(verifiedTotal(appointmentId, lines, [room, lab, pharmacy]), total);
  assert.equal(verifiedTotal(appointmentId, [line('CONSULTATION', appointmentId, 1, '0.00', '0.00')], []), '0.00');
  for (const bad of [[], lines.slice(1), lines.slice(0, 3), [...lines, lab], [...lines, consultation], [consultation, room, lab, { ...pharmacy, sourceId: randomUUID() }], [consultation, room, lab, { ...pharmacy, amount: '37.01' }], [consultation, room, lab, { ...pharmacy, unitPrice: '12.00', amount: '36.00' }], [consultation, { ...room, quantity: 1, amount: '450.50' }, lab, pharmacy], [{ ...consultation, quantity: 2, amount: '1000.00' }, room, lab, pharmacy], [{ ...consultation, unitPrice: '999999999999.99', amount: '999999999999.99' }, room, lab, pharmacy]]) assert.throws(() => verifiedTotal(appointmentId, bad, [room, lab, pharmacy]), status(409));
  assert.throws(() => verifiedTotal(appointmentId, lines, [room, lab, lab, pharmacy]), status(409));
});
test('all unauthorized roles and revoked grants fail before database access', async () => {
  for (const user of [...ROLES.filter(r => !['ACCOUNTANT','RECEPTIONIST'].includes(r)).map(actor), { ...actor('ACCOUNTANT'), permissions: [] }, { ...actor('RECEPTIONIST'), active: false }, { ...actor('ACCOUNTANT'), hospitalId: null }, { ...actor('ACCOUNTANT'), permissions: ['POST /invoices/:id/finalize'] }]) {
    const f = fake(); await assert.rejects(finalizeInvoice(f.tx, user, id, input, context), status(403)); assert.equal(f.calls.length, 0);
  }
  const f = fake(); await assert.rejects(finalizeInvoice(f.tx, actor('ACCOUNTANT'), id, { ...input, confirmed: false }, context), status(400)); assert.equal(f.calls.length, 0);
});
test('finalization locks shared tenant namespace and invoice, verifies source charges and updates status and audit once without payment', async () => {
  for (const role of ['ACCOUNTANT', 'RECEPTIONIST']) {
    const f = fake(answers());
    assert.deepEqual(await finalizeInvoice(f.tx, actor(role), id, input, context), receipt);
    assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
    assert.match(f.calls[1].sql, /FOR UPDATE OF i,a/);
    assert.deepEqual(f.calls[1].params, [h,id]);
    assert.match(f.calls[2].sql, /"status"<>'APPROVED'/);
    assert.match(f.calls[2].sql, /"fulfillmentStatus"<>'FULFILLED'/);
    assert.match(f.calls[3].sql, /"dischargedAt" IS NOT NULL/);
    assert.match(f.calls[4].sql, /di\."unitPrice"::text/);
    assert.match(f.calls[4].sql, /t\."charge"::text/);
    assert.deepEqual(f.calls[5].params, [h,id]);
    assert.equal(f.writes().length, 2);
    assert.match(f.writes()[0].sql, /SET "status"='ISSUED',"issuedAt"=clock_timestamp\(\)/);
    assert.deepEqual(f.writes()[0].params, [h,id,total]);
    assert.ok(f.writes()[1].params.includes('INVOICE_FINALIZED'));
    assert.match(f.calls.at(-1).sql, /JOIN "PatientAccount"/);
  }
});
test('foreign, issued, incomplete encounter, stale total, pending services, preexisting payment and missing source fail without writes', async () => {
  for (const [a, code] of [
    [[[{}], []],404],
    [[[{}], [{ ...locked,status:'ISSUED' }]],409],
    [[[{}], [{ ...locked,visitStatus:'IN_PROGRESS' }]],409],
    [[[{}], [{ ...locked,total:'100.00' }]],409],
    ...['roomPending','labPending','pharmacyPending','hasPayment'].map(k => [[[{}],[locked],[{ ...state,[k]:true }]],409]),
    [[[{}],[locked],[state],stays,[lab,pharmacy],lines.slice(0,3)],409],
    [[[{}],[locked],[state],stays,[lab,pharmacy],[consultation,room,lab,{ ...pharmacy, amount:'0.00' }]],409],
  ]) {
    const f = fake(a); await assert.rejects(finalizeInvoice(f.tx, actor('ACCOUNTANT'), id, input, context), status(code)); assert.equal(f.writes().length, 0);
  }
});
test('conditional issuance conflict and audit failure cannot report committed success', async () => {
  for (const [writes, message] of [[[0], /invoice/i], [[1,0], /audit/i], [[1,new Error('Simulated audit failure')], /Simulated audit failure/]]) {
    const f = fake(answers(), writes); await assert.rejects(finalizeInvoice(f.tx, actor('ACCOUNTANT'), id, input, context), message); assert.ok(f.writes().length >= 1); assert.ok(!f.calls.some(c => c.sql.includes('WITH visible AS')));
  }
});
