const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { roleGrants } = require('../dist/auth/role-grants.js');
const { recordDepartmentCharges } = require('../dist/billing/department-charges.js');
const { notificationEvent } = require('../dist/notifications/notification-events.js');
const hospitalId = randomUUID(), appointmentId = randomUUID(), patientId = randomUUID(), sourceId = randomUUID(), itemId = randomUUID(), invoiceId = randomUUID();
const actor = (role, senior = false) => ({
  id: randomUUID(), hospitalId, role, active: true, emailVerified: true,
  permissions: roleGrants(role, senior),
});
const ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const row = { appointmentId, patientId, sourceId: itemId, quantity: 2, unitPrice: '12.34' };
const visit = [{ patientId, fee: '100.00' }];
const draft = [{ id: invoiceId, patientId, status: 'DRAFT' }];
function fake(answers = [], results = []) {
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...params) => {
      calls.push({ kind: 'query', sql: parts.join('?'), params });
      assert.ok(answers.length, 'Unexpected query');
      return answers.shift();
    },
    $executeRaw: async (parts, ...params) => {
      calls.push({ kind: 'write', sql: parts.join('?'), params });
      return results.length ? results.shift() : 1;
    },
  };
  return { tx, calls, writes: () => calls.filter((c) => c.kind === 'write') };
}
test('department charge hook rejects wrong role, revoked permission, malformed IDs and unknown source before touching the database', async () => {
  for (const [user, source, id, status] of [
    [actor('DOCTOR'), 'LAB', sourceId, 403],
    [actor('LAB_TECHNICIAN'), 'LAB', sourceId, 403],
    [actor('LAB_TECHNICIAN', true), 'PHARMACY', sourceId, 403],
    [{ ...actor('PHARMACIST'), permissions: [] }, 'PHARMACY', sourceId, 403],
    [{ ...actor('PHARMACIST'), active: false }, 'PHARMACY', sourceId, 403],
    [actor('PHARMACIST'), 'PHARMACY', 'bad', 404],
    [actor('PHARMACIST'), 'ROOM', sourceId, 403],
  ]) {
    const f = fake();
    await assert.rejects(recordDepartmentCharges(f.tx, user, source, id, ctx), (e) => e.status === status);
    assert.equal(f.calls.length, 0);
  }
});
test('pharmacy charges use the persisted fulfilled dispense line, tenant and visit, exact amount and audit', async () => {
  const f = fake([[{}], [row], visit, draft, [{ total: '124.68' }]]);
  assert.equal(await recordDepartmentCharges(f.tx, actor('PHARMACIST'), 'PHARMACY', sourceId, ctx), invoiceId);
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.match(f.calls[1].sql, /d\."hospitalId"=\?::uuid/);
  assert.match(f.calls[1].sql, /p\."fulfillmentStatus"='FULFILLED'/);
  assert.match(f.calls[1].sql, /pi\."prescriptionId"=p\."id"/);
  assert.match(f.calls[1].sql, /b\."medicineId"=pi\."medicineId"/);
  assert.deepEqual(f.calls[1].params, [hospitalId, sourceId]);
  assert.match(f.calls[3].sql, /"appointmentId"=\?::uuid FOR UPDATE/);
  assert.equal(f.writes().length, 3);
  assert.ok(f.writes()[0].params.includes(itemId));
  assert.ok(f.writes()[0].params.includes('24.68'));
  assert.ok(f.writes()[0].params.includes('PHARMACY'));
  assert.ok(f.writes()[1].params.includes('124.68'));
  assert.ok(f.writes()[2].params.includes('INVOICE_DEPARTMENT_ITEMS_ADDED'));
});
test('approved lab order creates one draft if none exists, including consultation and persisted test charge', async () => {
  const labRow = { ...row, quantity: 1, unitPrice: '125.00' };
  const f = fake([[{}], [labRow], visit, [], [], [{ total: '225.00' }]]);
  const id = await recordDepartmentCharges(f.tx, actor('LAB_TECHNICIAN', true), 'LAB', sourceId, ctx);
  assert.match(f.calls[1].sql, /o\."status"='APPROVED'/);
  assert.match(f.calls[1].sql, /t\."charge"::text/);
  assert.equal(f.writes().length, 5);
  assert.match(f.writes()[0].sql, /ON CONFLICT \("hospitalId","appointmentId"\) DO NOTHING/);
  assert.ok(f.writes()[0].params.includes(id));
  assert.ok(f.writes()[1].params.includes('CONSULTATION'));
  assert.ok(f.writes()[2].params.includes(itemId));
  assert.ok(f.writes()[2].params.includes('125.00'));
  assert.ok(f.writes()[3].params.includes('225.00'));
  assert.ok(f.writes()[4].params.includes('INVOICE_DRAFT_CREATED'));
});
test('foreign/incomplete source, inconsistent visit and issued invoice fail without writes', async () => {
  for (const [answers, status] of [
    [[[{}], []], 404],
    [[[{}], [row], []], 404],
    [[[{}], [row], [{ patientId: randomUUID(), fee: '100.00' }]], 409],
    [[[{}], [row], visit, [{ ...draft[0], status: 'ISSUED' }]], 409],
    [[[{}], [row], visit, [{ ...draft[0], patientId: randomUUID() }]], 409],
    [[[{}], [row, { ...row, appointmentId: randomUUID() }]], 409],
  ]) {
    const f = fake(answers);
    await assert.rejects(recordDepartmentCharges(f.tx, actor('PHARMACIST'), 'PHARMACY', sourceId, ctx), (e) => e.status === status);
    assert.equal(f.writes().length, 0);
  }
});
test('duplicate departmental charge and overflow raise conflicts before audit; transaction caller must roll back', async () => {
  const duplicate = fake([[{}], [row], visit, draft], [0]);
  await assert.rejects(recordDepartmentCharges(duplicate.tx, actor('PHARMACIST'), 'PHARMACY', sourceId, ctx), (e) => e.status === 409);
  assert.equal(duplicate.writes().length, 1);
  const overflow = fake([[{}], [row], visit, draft, [{ total: '1000000000000.00' }]]);
  await assert.rejects(recordDepartmentCharges(overflow.tx, actor('PHARMACIST'), 'PHARMACY', sourceId, ctx), (e) => e.status === 409);
  assert.equal(overflow.writes().length, 1);
});
test('notification routing matches roadmap; payload is immutable, scoped and free of clinical/contact data', () => {
  const expected = {
    APPOINTMENT_CONFIRMED: ['Appointment', ['EMAIL', 'SMS', 'IN_APP']],
    APPOINTMENT_REMINDER_24H: ['Appointment', ['EMAIL', 'SMS']],
    APPOINTMENT_REMINDER_1H: ['Appointment', ['EMAIL', 'SMS']],
    LAB_REPORT_APPROVED: ['LabOrder', ['EMAIL', 'IN_APP']],
    PRESCRIPTION_READY: ['Prescription', ['SMS', 'IN_APP']],
    INVOICE_GENERATED: ['Invoice', ['EMAIL', 'IN_APP']],
    PAYMENT_RECEIVED: ['Payment', ['EMAIL', 'SMS']],
    LOW_STOCK: ['Medicine', ['EMAIL', 'IN_APP']],
    STOCK_EXPIRY_ALERT: ['MedicineBatch', ['EMAIL', 'IN_APP']],
    EMERGENCY_APPOINTMENT: ['Appointment', ['SMS', 'IN_APP']],
  };
  for (const [type, [entityType, channels]] of Object.entries(expected)) {
    const e = notificationEvent(type, hospitalId, sourceId);
    assert.deepEqual(e, { type, hospitalId, entityId: sourceId, entityType, channels });
    assert.ok(Object.isFrozen(e) && Object.isFrozen(e.channels));
  }
  for (const type of ['UNKNOWN', '__proto__', 'constructor'])
    assert.throws(() => notificationEvent(type, hospitalId, sourceId));
  assert.throws(() => notificationEvent('LOW_STOCK', 'bad', sourceId));
  assert.throws(() => notificationEvent('LOW_STOCK', hospitalId, null));
});
