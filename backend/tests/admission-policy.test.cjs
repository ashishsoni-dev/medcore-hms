const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  admissionInput,
  candidateQuery,
  dischargeInput,
  stayQuery,
  admissionScope,
  finalRoomCharge,
} = require('../dist/wards/admission-policy.js');
const {
  listStays,
  lookupAdmission,
  admit,
  discharge,
} = require('../dist/wards/admission-service.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const h = randomUUID(),
  uid = randomUUID(),
  wardId = randomUUID(),
  roomId = randomUUID(),
  bedId = randomUUID(),
  patientId = randomUUID(),
  appointmentId = randomUUID(),
  id = randomUUID();
const actor = (role) => ({
  id: uid,
  hospitalId: role === 'SUPER_ADMIN' ? null : h,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR' ? { doctorId: randomUUID() } : {}),
});
const ctx = { ip: '127.0.0.1', requestId: randomUUID() },
  nurse = actor('NURSE'),
  input = { bedId, patientId, appointmentId },
  candidate = {
    ...input,
    hospitalId: h,
    patientName: 'Fictional Patient',
    patientNumber: 'P-' + patientId,
  };
const open = {
  ...candidate,
  id,
  wardId,
  roomId,
  wardName: 'Ward',
  roomName: 'Room',
  bedName: 'Bed',
  admittedAt: '2026-01-01T00:00:00.000Z',
  dischargedAt: null,
  chargePerDay: '450.50',
  canDischarge: true,
};
const closed = {
    ...open,
    dischargedAt: '2026-01-02T00:00:00.001Z',
    canDischarge: false,
  },
  page = (items) => [{ total: items.length, items }],
  locked = [{ locked: 1 }],
  bed = [{ rate: '450.50', busy: false }];
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ kind: 'query', sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        const next = answers.shift();
        return typeof next === 'function' ? next(params) : next;
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ kind: 'execute', sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
test('admission input is visit-bound, lookup exact, and discharge requires explicit confirmation', () => {
  assert.deepEqual(admissionInput(input), input);
  assert.equal(admissionInput({ ...input, chargePerDay: '0.01' }), null);
  assert.equal(admissionInput({ bedId, patientId }), null);
  assert.equal(admissionInput({ ...input, appointmentId: 'bad' }), null);
  assert.deepEqual(candidateQuery({ bedId, patientNumber: ' P-123 ' }), {
    bedId,
    patientNumber: 'P-123',
  });
  assert.equal(candidateQuery({ bedId, patientNumber: '' }), null);
  assert.equal(
    candidateQuery({ bedId, patientNumber: 'x', hospitalId: h }),
    null,
  );
  assert.equal(candidateQuery({ bedId, patientNumber: ['P-123'] }), null);
  assert.equal(dischargeInput({ confirm: true }), true);
  for (const r of [
    {},
    { confirm: 'true' },
    { confirm: true, dischargedAt: 'now' },
  ])
    assert.equal(dischargeInput(r), false);
  assert.deepEqual(stayQuery({ wardId, bedId, page: '2', active: 'false' }), {
    wardId,
    bedId,
    page: 2,
    limit: 20,
    active: false,
  });
  for (const r of [
    { active: true },
    { limit: '101' },
    { wardId: null },
    { patientId },
    { active: ['true'] },
  ])
    assert.equal(stayQuery(r), null);
});
test('all nine roles enforce the admission matrix and cannot forge live grants', () => {
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(
      admissionScope(a, 'GET /bed-allocations'),
      ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(role),
    );
    for (const permission of [
      'GET /bed-allocations/admission-candidate',
      'POST /bed-allocations',
      'POST /bed-allocations/:id/discharge',
    ])
      assert.equal(admissionScope(a, permission), role === 'NURSE');
  }
  assert.equal(
    admissionScope({ ...nurse, active: false }, 'POST /bed-allocations'),
    false,
  );
  assert.equal(
    admissionScope({ ...nurse, permissions: [] }, 'POST /bed-allocations'),
    false,
  );
});
test('room charges are exact elapsed-day amounts, minimum one, independent of current tariff', () => {
  const d = new Date(open.admittedAt);
  assert.deepEqual(finalRoomCharge('450.50', d, new Date(d.getTime() + 1)), {
    billableDays: 1,
    roomChargeTotal: '450.50',
  });
  assert.deepEqual(
    finalRoomCharge('450.50', d, new Date(d.getTime() + 86400000)),
    { billableDays: 1, roomChargeTotal: '450.50' },
  );
  assert.deepEqual(
    finalRoomCharge('450.50', d, new Date(d.getTime() + 86400001)),
    { billableDays: 2, roomChargeTotal: '901.00' },
  );
  assert.deepEqual(
    finalRoomCharge('0.00', d, new Date(d.getTime() + 86400001)),
    { billableDays: 2, roomChargeTotal: '0.00' },
  );
  assert.throws(() => finalRoomCharge('1.00', d, d));
  assert.throws(() => finalRoomCharge('1.001', d, new Date(d.getTime() + 1)));
});
test('stay listing scopes tenant and current assigned patient or ward before pagination and masks admin identity in SQL', async () => {
  const f = fake([page([closed])]);
  const result = await listStays(
    f.tx,
    nurse,
    stayQuery({ bedId, active: 'false' }),
  );
  assert.deepEqual(result.data, [
    { ...closed, billableDays: 2, roomChargeTotal: '901.00' },
  ]);
  assert.match(f.calls[0].sql, /WardNurseAssignment/);
  assert.match(f.calls[0].sql, /PatientCareAssignment/);
  assert.match(f.calls[0].sql, /CASE WHEN NOT \?::boolean THEN a\."patientId"/);
  assert.ok(f.calls[0].params.includes(h) && f.calls[0].params.includes(uid));
  assert.match(f.calls[0].sql, /OFFSET \? LIMIT \?/);
  const denied = fake();
  await assert.rejects(
    listStays(denied.tx, actor('PATIENT'), stayQuery({})),
    (e) => e.status === 403,
  );
  assert.equal(denied.calls.length, 0);
});
test('lookup and admission lock facility then patient, authorize exact ward and open record, snapshot rate and audit atomically', async () => {
  const look = fake([locked, locked, bed, [candidate]]);
  assert.deepEqual(
    await lookupAdmission(look.tx, nurse, {
      bedId,
      patientNumber: candidate.patientNumber,
    }),
    candidate,
  );
  assert.match(look.calls[0].sql, /94672777/);
  assert.match(look.calls[1].sql, /94672778/);
  assert.match(look.calls[2].sql, /WardNurseAssignment/);
  assert.match(look.calls[3].sql, /"status"='IN_PROGRESS'/);
  assert.ok(look.calls[3].params.includes(candidate.patientNumber));
  const f = fake([locked, locked, bed, [candidate], page([open])]);
  assert.equal((await admit(f.tx, nurse, input, ctx)).chargePerDay, '450.50');
  const writes = f.calls.filter((c) => c.kind === 'execute');
  assert.equal(writes.length, 2);
  assert.match(writes[0].sql, /"appointmentId"/);
  assert.ok(
    writes[0].params.includes(appointmentId) &&
      writes[0].params.includes('450.50'),
  );
  assert.ok(writes[1].params.includes('BED_ADMITTED'));
  for (const answers of [
    [locked, locked, []],
    [locked, locked, [{ rate: '1.00', busy: true }]],
    [locked, locked, bed, []],
    [locked, locked, bed, [candidate, candidate]],
  ]) {
    const bad = fake(answers);
    await assert.rejects(admit(bad.tx, nurse, input, ctx));
    assert.equal(bad.calls.filter((c) => c.kind === 'execute').length, 0);
  }
});
test('discharge is scoped, one-way and idempotent, preserving historical rate and visit', async () => {
  const f = fake([locked, locked, page([open]), page([closed])]);
  assert.deepEqual(await discharge(f.tx, nurse, id, ctx), {
    ...closed,
    billableDays: 2,
    roomChargeTotal: '901.00',
  });
  const writes = f.calls.filter((c) => c.kind === 'execute');
  assert.equal(writes.length, 2);
  assert.match(writes[0].sql, /"dischargedAt" IS NULL/);
  assert.doesNotMatch(writes[0].sql, /SET[^]*"chargePerDay"=/);
  assert.ok(writes[1].params.includes('BED_DISCHARGED'));
  const retry = fake([locked, locked, page([closed])]);
  assert.equal((await discharge(retry.tx, nurse, id, ctx)).id, id);
  assert.equal(retry.calls.filter((c) => c.kind === 'execute').length, 0);
  const missing = fake([locked, locked, page([])]);
  await assert.rejects(
    discharge(missing.tx, nurse, id, ctx),
    (e) => e.status === 404,
  );
  assert.equal(missing.calls.filter((c) => c.kind === 'execute').length, 0);
});
