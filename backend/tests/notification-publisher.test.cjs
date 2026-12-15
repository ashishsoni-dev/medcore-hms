const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { publishNotification, publishReleasedPrescriptions } = require('../dist/notifications/notification-publisher.js');
const { notificationEvent } = require('../dist/notifications/notification-events.js');
const h = randomUUID(), id = randomUUID(), patientId = randomUUID(), doctorId = randomUUID();
const patient = { id: randomUUID(), hospitalId: h, role: 'PATIENT' };
const doctor = { id: randomUUID(), hospitalId: h, role: 'DOCTOR' };
const source = (type, patch = {}) => ({ id, hospitalId: h, patientId, doctorId: type === 'LAB_REPORT_APPROVED' ? doctorId : null, ...patch });
function fake(answers = [], outcomes = []) {
  const calls = [];
  return { calls, tx: {
    $queryRaw: async (parts, ...params) => {
      calls.push({ sql: parts.join('?'), params, write: false });
      assert.ok(answers.length, 'Unexpected query'); return answers.shift();
    },
    $executeRaw: async (parts, ...params) => {
      calls.push({ sql: parts.join('?'), params, write: true });
      const v = outcomes.length ? outcomes.shift() : 1;
      if (v instanceof Error) throw v; return v;
    }
  }, writes: () => calls.filter(c => c.write) };
}
const emit = (f, type = 'INVOICE_GENERATED', hospital = h, resource = id) => publishNotification(f.tx, type, hospital, resource);
const types = ['INVOICE_GENERATED', 'PAYMENT_RECEIVED', 'LAB_REPORT_APPROVED'];
test('publisher accepts only wired events and canonical source IDs, and verifies terminal domain state before recipient lookup', async () => {
  for (const [type, hospital, entity] of [['LOW_STOCK', h, id], ['toString', h, id], ['INVOICE_GENERATED', 'bad', id], ['PAYMENT_RECEIVED', h, 'bad']]) {
    const f = fake(); await assert.rejects(emit(f, type, hospital, entity)); assert.equal(f.calls.length, 0);
  }
  for (const type of types) {
    for (const rows of [[], [source(type, { hospitalId: randomUUID() })], [source(type, { id: randomUUID() })], [source(type, { patientId: 'bad' })], [source(type, { doctorId: type === 'LAB_REPORT_APPROVED' ? null : doctorId })], [source(type), source(type)]]) {
      const f = fake([rows]); await assert.rejects(emit(f, type)); assert.equal(f.calls.length, 1); assert.equal(f.writes().length, 0);
    }
    const f = fake([[source(type)], []]); await emit(f, type);
    assert.deepEqual(f.calls[0].params, [h, id]);
    assert.match(f.calls[0].sql, type === 'INVOICE_GENERATED' ? /"issuedAt" IS NOT NULL.*"status" IN/s : type === 'PAYMENT_RECEIVED' ? /"status"='SUCCEEDED'.*"confirmedAt" IS NOT NULL/s : /"status"='APPROVED'.*"approvedAt" IS NOT NULL/s);
    assert.equal(f.writes().length, 0);
  }
});
test('recipient lookup binds the stored patient and treating doctor, live membership, verified hospital and active account; invalid recipients fail before writes', async () => {
  const f = fake([[source('LAB_REPORT_APPROVED')], []]); await emit(f, 'LAB_REPORT_APPROVED');
  assert.deepEqual(f.calls[1].params, [h, patientId, true, doctorId]);
  for (const pattern of [/JOIN "PatientAccount"/, /JOIN "Doctor"/, /"deletedAt" IS NULL/, /JOIN "HospitalMembership"/, /u\."roleCode"::text=c.role/, /h\."status"='VERIFIED'/, /u\."active" AND u\."emailVerifiedAt" IS NOT NULL/]) assert.match(f.calls[1].sql, pattern);
  for (const [type, recipients] of [['INVOICE_GENERATED', [doctor]], ['PAYMENT_RECEIVED', [patient, doctor]], ['LAB_REPORT_APPROVED', [patient, patient]], ['LAB_REPORT_APPROVED', [patient, { ...patient, id: randomUUID() }]], ['LAB_REPORT_APPROVED', [{ ...patient, hospitalId: randomUUID() }]], ['LAB_REPORT_APPROVED', [{ ...patient, id: 'bad' }]], ['LAB_REPORT_APPROVED', [{ ...patient, role: 'NURSE' }]]]) {
    const denied = fake([[source(type)], recipients]); await assert.rejects(emit(denied, type)); assert.equal(denied.writes().length, 0);
  }
});
test('each event fans out to precisely the required channels with only in-app marked sent and no private clinical, payment or contact data', async () => {
  for (const type of types) {
    const recipients = type === 'LAB_REPORT_APPROVED' ? [patient, doctor] : [patient];
    const f = fake([[source(type)], recipients]); await emit(f, type);
    const writes = f.writes(), event = notificationEvent(type, h, id);
    assert.equal(writes.length, recipients.length * (1 + event.channels.length));
    const ids = new Set();
    for (const [index, recipient] of recipients.entries()) {
      const [n, ...deliveries] = writes.slice(index * (1 + event.channels.length), (index + 1) * (1 + event.channels.length));
      const [nid, tenant, uid, eventType, title, message, linkedType, linkedId] = n.params;
      assert.match(nid, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      ids.add(nid); assert.deepEqual([tenant, uid, eventType, linkedType, linkedId], [h, recipient.id, type, event.entityType, id]);
      assert.match(title, /available|recorded|approved/); assert.match(message, /Sign in|Sign in to/); assert.doesNotMatch(JSON.stringify(n.params), /@|Ciphertext|amount|password|providerReference/);
      assert.match(n.sql, /ON CONFLICT \("id"\) DO NOTHING/);
      assert.deepEqual(deliveries.map(d => d.params[3]), event.channels);
      for (const d of deliveries) {
        const inApp = d.params[3] === 'IN_APP';
        assert.deepEqual(d.params.slice(1), [h, nid, d.params[3], inApp ? 'SENT' : 'PENDING', inApp ? 1 : 0, inApp]);
        assert.match(d.sql, /CASE WHEN \?::boolean THEN clock_timestamp\(\) ELSE NULL END/);
      }
    }
    assert.equal(ids.size, recipients.length);
  }
});
test('duplicate event preserves existing notification and delivery state; different event, tenant, source or recipient gets a distinct ID', async () => {
  const f = fake([[source('INVOICE_GENERATED')], [patient]]); await emit(f);
  const nid = f.writes()[0].params[0];
  const duplicate = fake([[source('INVOICE_GENERATED')], [patient], [{ matches: true }]], [0]); await emit(duplicate);
  assert.equal(duplicate.writes().length, 1); assert.equal(duplicate.writes()[0].params[0], nid);
  assert.deepEqual(duplicate.calls.at(-1).params, [nid, h, patient.id, 'INVOICE_GENERATED', 'Invoice', id]);
  const ids = new Set([nid]);
  for (const [type, tenant, resource, recipient] of [['PAYMENT_RECEIVED', h, id, patient], ['INVOICE_GENERATED', h, randomUUID(), patient], ['INVOICE_GENERATED', h, id, { ...patient, id: randomUUID() }], ['INVOICE_GENERATED', randomUUID(), id, patient]]) {
    const next = fake([[source(type, { hospitalId: tenant, id: resource })], [{ ...recipient, hospitalId: tenant }]]); await emit(next, type, tenant, resource); ids.add(next.writes()[0].params[0]);
  }
  assert.equal(ids.size, 5);
});
test('collision, partial insert, or delivery failure propagates to the transaction owner without reporting success', async () => {
  for (const [answers, outcomes] of [
    [[[source('INVOICE_GENERATED')], [patient], [{ matches: false }]], [0]],
    [[[source('INVOICE_GENERATED')], [patient]], [2]],
    [[[source('INVOICE_GENERATED')], [patient]], [1, 0]],
    [[[source('INVOICE_GENERATED')], [patient]], [1, 1, new Error('Fictional delivery failure')]],
  ]) {
    const f = fake(answers, outcomes); await assert.rejects(emit(f)); assert.ok(f.writes().length >= 1);
  }
});

test('appointment confirmation and emergency alerts target only the patient and assigned doctor respectively', async () => {
  for (const [type, row, recipient, forbidden] of [
    ['APPOINTMENT_CONFIRMED', source('INVOICE_GENERATED'), patient, doctor],
    ['EMERGENCY_APPOINTMENT', source('LAB_REPORT_APPROVED'), doctor, patient],
  ]) {
    const f = fake([[row], [recipient]]); await emit(f, type);
    assert.deepEqual(f.calls[1].params, [h, patientId, type !== 'EMERGENCY_APPOINTMENT', row.doctorId]);
    assert.match(f.calls[0].sql, type === 'EMERGENCY_APPOINTMENT' ? /a\."emergency" AND a\."status"='PENDING'/ : /a\."status"='CONFIRMED'/);
    assert.equal(f.writes()[0].params[2], recipient.id);
    assert.deepEqual(f.writes().slice(1).map(w => w.params[3]), notificationEvent(type, h, id).channels);
    assert.doesNotMatch(JSON.stringify(f.writes()), /emergencyReason|Ciphertext|@/);
    const denied = fake([[row], [forbidden]]); await assert.rejects(emit(denied, type)); assert.equal(denied.writes().length, 0);
    const missing = fake([[]]); await assert.rejects(emit(missing, type)); assert.equal(missing.writes().length, 0);
  }
});
test('prescription notification requires actual fulfillment plus release, and publishes SMS and in-app only for the linked patient', async () => {
  const rx = { ...source('INVOICE_GENERATED'), readyForPatient: false };
  const waiting = fake([[rx]]); await emit(waiting, 'PRESCRIPTION_READY'); assert.equal(waiting.calls.length, 1); assert.equal(waiting.writes().length, 0);
  assert.match(waiting.calls[0].sql, /"fulfillmentStatus"='FULFILLED'/);
  assert.match(waiting.calls[0].sql, /"signedAt"<=r\."releasedAt"/);
  assert.match(waiting.calls[0].sql, /"fulfilledAt">=p\."signedAt"/);
  const ready = { ...rx, readyForPatient: true };
  const f = fake([[ready], [patient]]); await emit(f, 'PRESCRIPTION_READY');
  assert.deepEqual(f.writes().slice(1).map(w => w.params[3]), ['SMS','IN_APP']);
  const denied = fake([[ready], [doctor]]); await assert.rejects(emit(denied, 'PRESCRIPTION_READY')); assert.equal(denied.writes().length, 0);
  const invalid = fake([[{ ...rx, readyForPatient: null }]]); await assert.rejects(emit(invalid, 'PRESCRIPTION_READY'));
});
test('release after pharmacy fulfillment resolves only signed fulfilled prescriptions and reuses the same deduplication key', async () => {
  const recordId = randomUUID(), rx = { ...source('INVOICE_GENERATED'), readyForPatient: true };
  const f = fake([[{ id }], [rx], [patient]]); await publishReleasedPrescriptions(f.tx, h, recordId);
  assert.deepEqual(f.calls[0].params, [h, recordId]);
  assert.match(f.calls[0].sql, /"fulfillmentStatus"='FULFILLED'.*"signedAt"<=r\."releasedAt"/s);
  const direct = fake([[rx], [patient]]); await emit(direct, 'PRESCRIPTION_READY');
  assert.equal(direct.writes()[0].params[0], f.writes()[0].params[0]);
  const empty = fake([[]]); await publishReleasedPrescriptions(empty.tx, h, recordId); assert.equal(empty.writes().length, 0);
  const invalid = fake([[{ id }, { id }]]); await assert.rejects(publishReleasedPrescriptions(invalid.tx, h, recordId)); assert.equal(invalid.writes().length, 0);
  const failed = fake([[{ id }], [rx], [patient]], [1,0]); await assert.rejects(publishReleasedPrescriptions(failed.tx, h, recordId));
});
