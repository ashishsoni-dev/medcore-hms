const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  schedulingDashboardRequested,
  schedulingDashboardScope,
  readSchedulingDashboard,
} = require('../dist/dashboard/scheduling-dashboard.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const id = randomUUID(),
  hospitalId = randomUUID(),
  doctorId = randomUUID();
const actor = (role) => ({
  id,
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR' ? { doctorId } : {}),
});
const counts = {
  PENDING: 0,
  CONFIRMED: 1,
  IN_PROGRESS: 0,
  COMPLETED: 0,
  CANCELLED: 0,
  NO_SHOW: 0,
};
const row = {
  hospitalName: 'Fictional hospital',
  timeZone: 'Asia/Kolkata',
  today: '2026-12-12',
  asOf: '2026-12-12T06:00:00.000Z',
  statusCounts: counts,
  appointments: [],
  upcomingDates: [],
  admittedPatients: 1,
  labStatusCounts: { ORDERED: 1, SAMPLE_COLLECTED: 0, PROCESSING: 2, PENDING_APPROVAL: 3, APPROVED: 4, REJECTED: 0 },
  recentPrescriptions: [],
  registrationsToday: 2,
  draftInvoices: 3,
  recentRegistrations: [],
};
function fake(result = [row]) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        return result;
      },
      $executeRaw: async () => assert.fail('Read model must not write'),
    },
  };
}
test('core dashboard query is an explicit opt-in and cannot override identity or date', () => {
  assert.equal(schedulingDashboardRequested({}), false);
  assert.equal(
    schedulingDashboardRequested(
      Object.assign(Object.create(null), { core: 'true' }),
    ),
    true,
  );
  for (const raw of [
    null,
    [],
    { core: true },
    { core: 'false' },
    { core: ['true', 'true'] },
    { core: 'true', hospitalId },
    { today: '2026-12-12' },
    { role: 'DOCTOR' },
  ])
    assert.equal(schedulingDashboardRequested(raw), null);
});
test('dashboard scope checks all roles, live doctor profile and constituent permissions before any SQL', async () => {
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(
      !!schedulingDashboardScope(a),
      ['DOCTOR', 'RECEPTIONIST'].includes(role),
    );
    if (!['DOCTOR', 'RECEPTIONIST'].includes(role)) {
      const f = fake();
      assert.equal(await readSchedulingDashboard(f.tx, a), null);
      assert.equal(f.calls.length, 0);
    }
  }
  for (const a of [
    { ...actor('DOCTOR'), doctorId: undefined },
    { ...actor('DOCTOR'), permissions: actor('DOCTOR').permissions.filter(p => p !== 'GET /lab-orders') },
    { ...actor('DOCTOR'), permissions: ['GET /dashboard'] },
    { ...actor('RECEPTIONIST'), active: false },
    { ...actor('RECEPTIONIST'), emailVerified: false },
    { ...actor('RECEPTIONIST'), hospitalId: null },
  ]) {
    const f = fake();
    assert.equal(await readSchedulingDashboard(f.tx, a), null);
    assert.equal(f.calls.length, 0);
  }
});
test('one snapshot scopes before daily counts, timeline limits, admission and signed-prescription summaries', async () => {
  const f = fake();
  const data = await readSchedulingDashboard(f.tx, actor('DOCTOR'));
  assert.deepEqual(data, {
    role: 'DOCTOR',
    hospitalId,
    hospitalName: row.hospitalName,
    timeZone: row.timeZone,
    today: row.today,
    asOf: row.asOf,
    statusCounts: counts,
    appointments: [],
    upcomingDates: [],
    admittedPatients: 1,
    labStatusCounts: row.labStatusCounts,
    recentPrescriptions: [],
  });
  assert.equal(f.calls.length, 1);
  const { sql, params } = f.calls[0];
  assert.ok(
    params.includes(id) &&
      params.includes(hospitalId) &&
      params.includes(doctorId),
  );
  assert.match(sql, /a\."hospitalId"/);
  assert.match(sql, /a\."doctorId"=\?::uuid/);
  assert.match(sql, /a\."deletedAt" IS NULL/);
  assert.match(sql, /AT TIME ZONE c\."timeZone"/);
  assert.match(sql, /ORDER BY a\."startsAt",a\."id" LIMIT 12/);
  assert.match(sql, /FROM daily\)/);
  assert.match(sql, /s\."signedAt" IS NOT NULL/);
  assert.match(sql, /r\."doctorId"=\?::uuid/);
  assert.match(sql, /ca\."staffId"=\?::uuid/);
  assert.match(sql, /FROM "LabOrder" o JOIN context/);
  assert.match(sql, /d\."userId"=\?::uuid/);
  assert.match(sql, /FROM doctor_lab/);
  assert.match(sql, /status='PENDING_APPROVAL'/);
  assert.doesNotMatch(
    sql,
    /pgp_sym_decrypt|"email"|"phone"|emergencyReasonCiphertext|instructionsCiphertext|"snapshotCiphertext"/,
  );
  const g = fake();
  const rec = await readSchedulingDashboard(g.tx, actor('RECEPTIONIST'));
  assert.equal(rec.role, 'RECEPTIONIST');
  assert.equal(rec.registrationsToday, 2);
  assert.equal(rec.draftInvoices, 3);
  assert.match(g.calls[0].sql, /i\."status"='DRAFT'/);
  assert.ok(!('admittedPatients' in rec) && !('recentPrescriptions' in rec) && !('labStatusCounts' in rec));
  assert.ok(g.calls[0].params.includes(null));
  const missing = fake([]);
  await assert.rejects(
    readSchedulingDashboard(missing.tx, actor('DOCTOR')),
    (e) => e.status === 404,
  );
});
