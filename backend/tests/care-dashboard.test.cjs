const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  careDashboardScope,
  readCareDashboard,
  readCoreDashboard,
} = require('../dist/dashboard/care-dashboard.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const id = randomUUID(),
  hospitalId = randomUUID(),
  patientId = randomUUID();
const actor = (role) => ({
  id,
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'PATIENT' ? { patientId } : {}),
});
const context = {
  hospitalId,
  hospitalName: 'Fictional hospital',
  timeZone: 'Asia/Kolkata',
  today: '2026-12-12',
  asOf: '2026-12-12T06:00:00.000Z',
};
const nurse = {
  ...context,
  assignedPatients: 0,
  assignedWards: 0,
  activeBeds: 0,
  occupiedBeds: 0,
  patients: [],
  wards: [],
  recentVitals: [],
  recentCareNotes: [],
};
const patient = {
  ...context,
  patientId,
  upcomingAppointments: 0,
  releasedRecords: 0,
  releasedPrescriptions: 0,
  approvedLabReports: 2,
  issuedInvoices: 3,
  outstandingBalance: '1250.50',
  appointments: [],
  recentRecords: [],
  recentPrescriptions: [],
};
function fake(result) {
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
test('nurse and patient dashboard scope is explicit for all nine roles and requires live constituent permissions', async () => {
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(!!careDashboardScope(a), ['NURSE', 'PATIENT'].includes(role));
    if (!['NURSE', 'PATIENT'].includes(role)) {
      const f = fake([]);
      assert.equal(await readCareDashboard(f.tx, a), null);
      assert.equal(f.calls.length, 0);
    }
  }
  for (const a of [
    { ...actor('PATIENT'), patientId: undefined },
    ...['GET /lab-orders','GET /invoices'].map(grant => ({ ...actor('PATIENT'), permissions: actor('PATIENT').permissions.filter(p => p !== grant) })),
    { ...actor('PATIENT'), permissions: ['GET /dashboard'] },
    { ...actor('NURSE'), active: false },
    { ...actor('NURSE'), emailVerified: false },
    { ...actor('NURSE'), hospitalId: null },
    {
      ...actor('NURSE'),
      permissions: actor('NURSE').permissions.filter((p) => p !== 'GET /wards'),
    },
  ]) {
    const f = fake([]);
    assert.equal(await readCareDashboard(f.tx, a), null);
    assert.equal(f.calls.length, 0);
  }
});
test('nurse snapshot derives assigned wards and current care before counts and observations; no medication or note contents are queried', async () => {
  const f = fake([nurse]);
  assert.deepEqual(await readCoreDashboard(f.tx, actor('NURSE')), {
    ...nurse,
    role: 'NURSE',
  });
  assert.equal(f.calls.length, 1);
  const { sql, params } = f.calls[0];
  assert.ok(params.includes(hospitalId) && params.includes(id));
  assert.match(sql, /na\."nurseId"=\?::uuid/);
  assert.match(sql, /a\."dischargedAt" IS NULL/);
  assert.match(sql, /p\."deletedAt" IS NULL/);
  assert.match(sql, /ca\."staffId"=\?::uuid/);
  assert.match(
    sql,
    /medcore_has_ward_care\(p\."hospitalId",p\."id",\?::uuid\)/,
  );
  assert.match(sql, /JOIN assigned p ON p\."hospitalId"=m\."hospitalId"/);
  assert.match(sql, /FROM "Vitals" v JOIN records m/);
  assert.match(sql, /FROM "MedicationAdministration" n JOIN records m/);
  assert.match(sql, /ORDER BY v\."recordedAt" DESC,v\."id" LIMIT 6/);
  assert.doesNotMatch(
    sql,
    /pgp_sym_decrypt|"email"|"phone"|"noteCiphertext"|"medicineName"|"dose"/,
  );
  const missing = fake([]);
  await assert.rejects(
    readCareDashboard(missing.tx, actor('NURSE')),
    (e) => e.status === 404,
  );
});
test('patient dashboard binds the account, upcoming own bookings, completed released records and signed prescription cutoff before counts', async () => {
  const f = fake([patient]);
  assert.deepEqual(await readCoreDashboard(f.tx, actor('PATIENT')), {
    ...patient,
    role: 'PATIENT',
  });
  assert.equal(f.calls.length, 1);
  const { sql, params } = f.calls[0];
  assert.ok(
    params.includes(hospitalId) &&
      params.includes(patientId) &&
      params.includes(id),
  );
  assert.match(sql, /pa\."userId"=\?::uuid/);
  assert.match(sql, /c\."patientId"=a\."patientId"/);
  assert.match(
    sql,
    /a\."status" IN \('PENDING','CONFIRMED'\) AND a\."startsAt">c.now/,
  );
  assert.match(sql, /a\."status"='COMPLETED' AND r\."releasedAt" IS NOT NULL/);
  assert.match(sql, /FROM "Prescription" s JOIN released r/);
  assert.match(sql, /s\."signedAt"<=r\."releasedAt"::timestamptz/);
  assert.match(sql, /r\."patientId"=c\."patientId"/);
  assert.match(sql, /o\."status"='APPROVED' AND o\."approvedAt" IS NOT NULL/);
  assert.match(sql, /c\."patientId"=i\."patientId"/);
  assert.match(sql, /p\."status"='SUCCEEDED'/);
  assert.match(sql, /i\."status" IN \('ISSUED','PARTIALLY_PAID','PAID'\)/);
  assert.match(sql, /sum\(outstanding\)/);
  assert.doesNotMatch(
    sql,
    /pgp_sym_decrypt|"email"|"phone"|"instructionsCiphertext"|"signatureDigest"/,
  );
  const missing = fake([]);
  await assert.rejects(
    readCareDashboard(missing.tx, actor('PATIENT')),
    (e) => e.status === 404,
  );
});
