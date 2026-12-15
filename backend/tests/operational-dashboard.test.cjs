const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const { readCoreDashboard } = require('../dist/dashboard/care-dashboard.js');
const { operationalDashboardRole, readOperationalDashboard } = require('../dist/dashboard/operational-dashboard.js');
const roles = ['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT'];
const hospitalId = randomUUID(), id = randomUUID();
const actor = role => ({ id, role, hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId, active: true, emailVerified: true, permissions: roleGrants(role, false) });
const snapshot = role => ({ hospitalId: actor(role).hospitalId, hospitalName: 'Fictional hospital', timeZone: 'Asia/Kolkata', today: '2026-12-12', asOf: '2026-12-12T06:00:00.000Z', counts: {}, amounts: {}, groups: {}, trend: [] });
function fake(rows) {
  const calls = [];
  return { calls, tx: { $queryRaw: async (parts, ...params) => { calls.push({ sql: parts.join('?'), params }); return rows; }, $executeRaw: async () => assert.fail('Dashboard may not write') } };
}
test('operational dashboards use the existing role matrix and fail closed before SQL on invalid actors or missing grants', async () => {
  for (const role of ROLES) {
    const user = actor(role);
    assert.equal(operationalDashboardRole(user), roles.includes(role) ? role : null);
    const denied = [{ ...user, active: false }, { ...user, emailVerified: false }, { ...user, permissions: ['GET /dashboard'] }, { ...user, hospitalId: role === 'SUPER_ADMIN' ? hospitalId : null }];
    if (!roles.includes(role)) denied.push(user);
    for (const a of denied) {
      const f = fake([]);
      assert.equal(await readOperationalDashboard(f.tx, a), null);
      assert.equal(f.calls.length, 0);
    }
  }
});
test('five operational models use one bounded snapshot, tenant parameters, exact projections and no private fields', async () => {
  for (const role of roles) {
    const data = snapshot(role), f = fake([{ ...data, private: 'discard' }]);
    assert.deepEqual(await readCoreDashboard(f.tx, actor(role)), { ...data, role });
    assert.equal(f.calls.length, 1);
    const {sql, params} = f.calls[0];
    assert.match(sql, /statement_timestamp\(\)/);
    assert.match(sql, /LIMIT 8/);
    assert.doesNotMatch(sql, /pgp_sym_decrypt|"passwordHash"|"email"|"phone"|"metadata"|"snapshotCiphertext"|"providerReference"|"policyNumber"/);
    if (role === 'SUPER_ADMIN') {
      assert.deepEqual(params, []);
      assert.doesNotMatch(sql, /FROM "(?:Patient|Payment|Invoice|MedicalRecord)"/);
      assert.match(sql, /FROM "HospitalSubscription"/);
    } else {
      assert.equal(params[0], hospitalId);
      assert.match(sql, /h\."id"=\?::uuid AND h\."status"='VERIFIED'/);
    }
    for (const invalid of [[], [{...data, hospitalId: randomUUID()}], [data, data]]) {
      await assert.rejects(readOperationalDashboard(fake(invalid).tx, actor(role)), e => e.status === 404);
    }
  }
});
test('snapshot queries retain actual ward, lab, stock, signed prescription and confirmed-ledger rules', async () => {
  const sql = {};
  for (const role of roles) {
    const f = fake([snapshot(role)]);
    await readOperationalDashboard(f.tx, actor(role));
    sql[role] = f.calls[0].sql;
  }
  assert.match(sql.HOSPITAL_ADMIN, /generate_series\(0,6\)/);
  assert.match(sql.HOSPITAL_ADMIN, /JOIN "Ward" w ON w\."hospitalId"=r\."hospitalId"/);
  assert.match(sql.HOSPITAL_ADMIN, /a\."dischargedAt" IS NULL/);
  assert.match(sql.HOSPITAL_ADMIN, /jsonb_to_recordset/);
  assert.match(sql.LAB_TECHNICIAN, /a\."patientId"=r\."patientId" AND a\."doctorId"=r\."doctorId"/);
  assert.match(sql.PHARMACIST, /s\."signedAt" IS NOT NULL AND s\."signatureAttachmentId" IS NOT NULL/);
  assert.match(sql.PHARMACIST, /NOT b\.quarantined AND b\."expiresOn">=c\.today/);
  assert.match(sql.PHARMACIST, /eligible<"reorderLevel"/);
  for (const role of ['ACCOUNTANT','HOSPITAL_ADMIN']) {
    assert.match(sql[role], /p\.status='SUCCEEDED' AND p\."confirmedAt" IS NOT NULL/);
    assert.match(sql[role], /'online:demo:v1:%'/);
    assert.match(sql[role], /'cashToday'.*'simulatedToday'.*'providerTestToday'/);
  }
  assert.match(sql.ACCOUNTANT, /i\.total-coalesce\(\(SELECT sum\(p\.amount\) FROM confirmed/);
});
