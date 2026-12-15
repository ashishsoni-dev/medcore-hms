const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  auditActions,
  auditQuery,
  auditScope,
} = require('../dist/audit/audit-policy.js');
const { listAuditEntries } = require('../dist/audit/audit-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  other = randomUUID();
const actor = (role = 'HOSPITAL_ADMIN', extra = {}) => ({
  id: randomUUID(),
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...extra,
});
const row = {
  id: randomUUID(),
  hospitalId,
  actorId: randomUUID(),
  actorName: 'Fictional Admin',
  action: 'DEPARTMENT_CREATED',
  entityType: 'Department',
  entityId: randomUUID(),
  timestamp: '2026-12-11T00:00:00.000Z',
};
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async () => {
        assert.fail('Audit history must never write');
      },
    },
  };
}
test('audit query accepts only canonical calendar days, explicit tenant and bounded pagination', () => {
  assert.deepEqual(auditQuery({}), {
    hospitalId: null,
    page: 1,
    limit: 20,
    from: null,
    to: null,
  });
  assert.deepEqual(
    auditQuery(
      Object.assign(Object.create(null), {
        hospitalId,
        page: '2',
        limit: '100',
        from: '2024-02-29',
        to: '2024-03-01',
      }),
    ),
    { hospitalId, page: 2, limit: 100, from: '2024-02-29', to: '2024-03-01' },
  );
  for (const bad of [
    null,
    [],
    { page: ['1', '2'] },
    { page: '0' },
    { page: '100001' },
    { page: 1 },
    { limit: '101' },
    { hospitalId: 'bad' },
    { from: '' },
    { from: '2026-02-29' },
    { to: '2026-04-31' },
    { to: '2026-12-11T00:00:00Z' },
    { from: '2026-12-12', to: '2026-12-11' },
    { role: 'SUPER_ADMIN' },
    { metadata: 'true' },
    { from: ['2026-01-01'] },
  ])
    assert.equal(auditQuery(bad), null);
});
test('only platform administrators selecting a hospital and own-hospital administrators may read activity', async () => {
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(
      auditScope(a, hospitalId),
      ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(role) ? hospitalId : null,
    );
    assert.equal(auditScope(a, other), role === 'SUPER_ADMIN' ? other : null);
    assert.equal(
      auditScope(a, null),
      role === 'HOSPITAL_ADMIN' ? hospitalId : null,
    );
  }
  const denied = fake();
  for (const a of [
    actor('NURSE', { permissions: ['GET /audit-logs'] }),
    actor('HOSPITAL_ADMIN', { active: false }),
    actor('HOSPITAL_ADMIN', { emailVerified: false }),
    actor('HOSPITAL_ADMIN', { permissions: [] }),
    actor('HOSPITAL_ADMIN', { hospitalId: other }),
  ])
    await assert.rejects(
      listAuditEntries(denied.tx, a, auditQuery({ hospitalId })),
      (e) => e.status === 404,
    );
  await assert.rejects(
    listAuditEntries(denied.tx, actor('SUPER_ADMIN'), auditQuery({})),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
  const missing = fake([[]]);
  await assert.rejects(
    listAuditEntries(
      missing.tx,
      actor('SUPER_ADMIN'),
      auditQuery({ hospitalId }),
    ),
    (e) => e.status === 404,
  );
  assert.equal(missing.calls.length, 1);
});
test('audit read binds tenant, exact action/entity pairs, inclusive UTC dates and stable pagination in SQL', async () => {
  const q = auditQuery({
    from: '2026-12-01',
    to: '2026-12-11',
    page: '2',
    limit: '1',
  });
  const f = fake([
    [{ id: hospitalId }],
    [
      {
        total: 2,
        items: [
          {
            ...row,
            metadata: { private: 'not exposed' },
            ipAddress: '127.0.0.1',
            requestId: randomUUID(),
            token: 'not exposed',
          },
        ],
      },
    ],
  ]);
  const result = await listAuditEntries(f.tx, actor(), q);
  assert.deepEqual(result, {
    success: true,
    data: [row],
    meta: { page: 2, limit: 1, total: 2, totalPages: 2 },
  });
  assert.deepEqual(f.calls[0].params, [hospitalId]);
  const { sql, params } = f.calls[1];
  assert.deepEqual(
    JSON.parse(params[0]),
    Object.entries(auditActions).map(([action, entityType]) => ({
      action,
      entityType,
    })),
  );
  assert.deepEqual(params.slice(1), [
    hospitalId,
    q.from,
    q.from,
    q.to,
    q.to,
    1,
    1,
  ]);
  assert.match(
    sql,
    /allowed\.action=a\."action" AND allowed\."entityType"=a\."entityType"/,
  );
  assert.match(sql, /a\."hospitalId"=\?::uuid/);
  assert.match(sql, /AT TIME ZONE 'UTC'/);
  assert.match(sql, /ORDER BY "timestamp" DESC, "id" DESC/);
  assert.match(sql, /m\."hospitalId"=f\."hospitalId"/);
  assert.doesNotMatch(
    sql,
    /"metadata"|"ipAddress"|"requestId"|"passwordHash"|"email"|"phone"/,
  );
});
test('allowlist includes the administrative writers and excludes session, challenge, clinical and arbitrary events', () => {
  assert.equal(Object.keys(auditActions).length, 41);
  for (const action of [
    'HOSPITAL_VERIFIED',
    'HOSPITAL_ADMIN_ACTIVATED',
    'DEPARTMENT_DEACTIVATED',
    'STAFF_ACCESS_UPDATED',
    'STAFF_ACTIVATED',
    'DOCTOR_PROFILE_DISABLED',
    'WARD_NURSE_ASSIGNED',
    'BED_DEACTIVATED',
  ])
    assert.ok(Object.hasOwn(auditActions, action));
  for (const action of [
    'AUTH_LOGIN',
    'AUTH_REFRESH',
    'AUTH_STAFF_INVITATION_CONSUMED',
    'AUTH_REGISTERED',
    'PATIENT_CREATED',
    'MEDICAL_RECORD_UPDATED',
    '__proto__',
  ])
    assert.equal(Object.hasOwn(auditActions, action), false);
});
test('empty activity remains an empty paginated response; actor name may be unavailable', async () => {
  const empty = fake([[{ id: hospitalId }], [{ total: 0, items: [] }]]);
  assert.deepEqual(await listAuditEntries(empty.tx, actor(), auditQuery({})), {
    success: true,
    data: [],
    meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
  });
  const unnamed = fake([
    [{ id: hospitalId }],
    [{ total: 1, items: [{ ...row, actorName: null }] }],
  ]);
  assert.equal(
    (await listAuditEntries(unnamed.tx, actor(), auditQuery({}))).data[0]
      .actorName,
    null,
  );
});
