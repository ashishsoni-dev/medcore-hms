const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  staffInput,
  staffUpdate,
  staffQuery,
  staffScope,
  STAFF_ROLES,
} = require('../dist/staff/staff-policy.js');
const {
  listStaff,
  provisionStaff,
  updateStaff,
} = require('../dist/staff/staff-service.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const { AccountChallenges } = require('../dist/auth/account-challenges.js');
const {
  newOpaqueSecret,
  challengeDigest,
} = require('../dist/auth/auth-secrets.js');
const { contactDigest } = require('../dist/auth/challenge-policy.js');
const hospitalId = randomUUID(),
  other = randomUUID(),
  actorId = randomUUID(),
  id = randomUUID(),
  depId = randomUUID();
const ctx = { ip: '127.0.0.1', requestId: randomUUID() },
  now = new Date('2026-12-11T00:00:00Z'),
  email = 'staff@example.invalid',
  key = randomBytes(32),
  encoded = '$2b$12$' + 'A'.repeat(53);
const department = { id: depId, name: 'Fictional Cardiology', active: true };
const input = {
  name: 'Fictional Staff',
  email,
  role: 'NURSE',
  departmentIds: [depId],
  labApprovalAllowed: false,
};
const row = {
  id,
  hospitalId,
  name: input.name,
  email,
  phone: null,
  role: 'NURSE',
  active: false,
  emailVerifiedAt: null,
  passwordChangedAt: null,
  labApprovalAllowed: false,
  departmentIds: [depId],
  departments: [department],
};
const actor = (role = 'HOSPITAL_ADMIN') => ({
  id: actorId,
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
});
const verified = [{ status: 'VERIFIED' }],
  locked = [{ locked: 1 }];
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
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
function deps() {
  const calls = [];
  const delivery = {
    challengeId: randomUUID(),
    purpose: 'STAFF_INVITATION',
    contact: email,
    secret: newOpaqueSecret(),
    expiresAt: new Date(+now + 1800000),
  };
  return {
    calls,
    delivery,
    ensureDelivery() {
      calls.push('delivery');
    },
    async hashPassword(p) {
      assert.match(p, /^Aa7![A-Za-z0-9_-]{43}$/);
      calls.push('hash');
      return encoded;
    },
    async issueInvitation(_tx, user) {
      calls.push(user);
      return delivery;
    },
  };
}
test('staff provisioning whitelists six non-admin roles, valid identities, distinct departments and senior lab grant', () => {
  for (const role of STAFF_ROLES)
    assert.equal(staffInput({ ...input, role }).role, role);
  for (const bad of [
    { role: 'SUPER_ADMIN' },
    { role: 'PATIENT' },
    { role: 'HOSPITAL_ADMIN' },
    { role: 'NURSE', labApprovalAllowed: true },
    { departmentIds: [depId, depId] },
    { departmentIds: [null] },
    { departmentIds: depId },
    { hospitalId },
    { password: 'x' },
    { active: true },
    { email: 'bad' },
  ])
    assert.equal(staffInput({ ...input, ...bad }), null);
  assert.deepEqual(
    staffInput({ ...input, role: 'LAB_TECHNICIAN', labApprovalAllowed: true }),
    { ...input, role: 'LAB_TECHNICIAN', labApprovalAllowed: true },
  );
  for (const bad of [
    {},
    { active: true, role: 'NURSE' },
    { active: 'false' },
    { email },
    { role: 'HOSPITAL_ADMIN' },
    { labApprovalAllowed: 'true' },
    { departmentIds: [depId, depId] },
  ])
    assert.equal(staffUpdate(bad), null);
  assert.deepEqual(staffUpdate({ active: false }), { active: false });
  assert.deepEqual(staffUpdate({ departmentIds: [] }), { departmentIds: [] });
});
test('staff query bounds and exact tenant scope enforce all nine role permissions', async () => {
  const q = staffQuery(
    Object.assign(Object.create(null), {
      page: '2',
      limit: '10',
      role: 'NURSE',
      hospitalId,
      search: ' Test ',
    }),
  );
  assert.deepEqual(q, {
    page: 2,
    limit: 10,
    role: 'NURSE',
    hospitalId,
    search: 'Test',
  });
  for (const bad of [
    { page: '0' },
    { limit: '101' },
    { role: 'PATIENT' },
    { hospitalId: 'wrong' },
    { page: ['1', '2'] },
    { search: '\0' },
    { password: 'no' },
  ])
    assert.equal(staffQuery(bad), null);
  for (const role of ROLES) {
    const a = actor(role);
    assert.equal(
      !!staffScope(a, 'GET /staff', hospitalId),
      ['HOSPITAL_ADMIN', 'SUPER_ADMIN'].includes(role),
    );
    assert.equal(
      !!staffScope(a, 'POST /staff', null),
      role === 'HOSPITAL_ADMIN',
    );
    assert.equal(!!staffScope(a, 'PATCH /staff/:id', other), false);
  }
  const { tx, calls } = fake();
  await assert.rejects(
    listStaff(tx, actor(), staffQuery({ hospitalId: other })),
    (e) => e.status === 404,
  );
  await assert.rejects(
    provisionStaff(tx, actor('SUPER_ADMIN'), input, ctx, deps()),
    (e) => e.status === 404,
  );
  assert.equal(calls.length, 0);
});
test('staff listing is parameterized, paginated and excludes administrator, patient and credential fields', async () => {
  const summary = {
    id,
    hospitalId,
    name: row.name,
    email,
    phone: null,
    role: 'NURSE',
    active: false,
    activation: 'UNACTIVATED',
    departmentIds: [depId],
    departments: [department],
    labApprovalAllowed: false,
  };
  const { tx, calls } = fake([[{ total: 21, items: [summary] }]]);
  assert.deepEqual(
    await listStaff(tx, actor(), staffQuery({ page: '2', search: "';--" })),
    {
      success: true,
      data: [summary],
      meta: { page: 2, limit: 20, total: 21, totalPages: 2 },
    },
  );
  assert.ok(calls[0].params.includes(hospitalId));
  assert.ok(calls[0].params.includes("';--"));
  assert.ok(!calls[0].sql.includes('passwordHash'));
  assert.ok(!calls[0].sql.includes("';--"));
});
test('provisioning locks verified hospital and department, validates assignments, inserts inactive identity and issues private invitation atomically', async () => {
  const { tx, calls } = fake([verified, locked, [department], [{ id }]]),
    d = deps();
  const out = await provisionStaff(tx, actor(), input, ctx, d);
  assert.equal(out.user.role, 'NURSE');
  assert.equal(out.user.hospitalId, hospitalId);
  assert.equal(out.user.activation, 'UNACTIVATED');
  assert.deepEqual(out.user.departments, [department]);
  assert.equal(out.delivery, d.delivery);
  assert.ok(!JSON.stringify(out.user).includes(encoded));
  assert.ok(calls[1].sql.includes('pg_advisory_xact_lock'));
  assert.ok(calls[2].sql.includes('FOR SHARE'));
  assert.ok(
    calls.some((c) => c.sql.includes('INSERT INTO "HospitalMembership"')),
  );
  assert.ok(calls.some((c) => c.sql.includes('INSERT INTO "StaffDepartment"')));
  assert.ok(calls.at(-1).params.includes('STAFF_PROVISIONED'));
  const denied = fake([verified, locked, []]);
  await assert.rejects(
    provisionStaff(denied.tx, actor(), input, ctx, deps()),
    (e) => e.code === 'STAFF_DEPARTMENT_UNAVAILABLE',
  );
  assert.equal(denied.calls.length, 3);
  const duplicate = fake([verified, locked, [department], []]);
  await assert.rejects(
    provisionStaff(duplicate.tx, actor(), input, ctx, deps()),
    (e) => e.code === 'STAFF_EMAIL_UNAVAILABLE',
  );
  assert.equal(duplicate.calls.length, 4);
});
test('status actions lock target before namespace and revoke sessions and challenges; reissue never directly enables unactivated staff', async () => {
  const base = [[{ id }], verified, locked, [row]];
  const off = fake([...base]);
  const result = await updateStaff(
    off.tx,
    actor(),
    id,
    { active: false },
    ctx,
    deps(),
  );
  assert.equal(result.user.active, false);
  assert.ok(off.calls[0].sql.includes('FOR UPDATE OF u'));
  assert.ok(off.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  assert.ok(off.calls.some((c) => c.sql.includes('UPDATE "AuthChallenge"')));
  assert.ok(off.calls.at(-1).params.includes('STAFF_INVITATION_CANCELLED'));
  const again = fake([...base, [department]]),
    d = deps();
  assert.equal(
    (await updateStaff(again.tx, actor(), id, { active: true }, ctx, d)).user
      .active,
    false,
  );
  assert.deepEqual(d.calls, ['delivery', id]);
  const disabled = { ...row, emailVerifiedAt: now, passwordChangedAt: now };
  const enable = fake([[{ id }], verified, locked, [disabled], [department]]);
  assert.equal(
    (await updateStaff(enable.tx, actor(), id, { active: true }, ctx, deps()))
      .user.active,
    true,
  );
  assert.ok(enable.calls.at(-1).params.includes('STAFF_ENABLED'));
  const invalid = fake([...base, []]);
  await assert.rejects(
    updateStaff(invalid.tx, actor(), id, { active: true }, ctx, deps()),
    (e) => e.code === 'STAFF_DEPARTMENT_UNAVAILABLE',
  );
});
test('staff role changes require disabled account and no linked profile/open assignment; lab grant and all sessions are updated together', async () => {
  const active = {
    ...row,
    active: true,
    emailVerifiedAt: now,
    passwordChangedAt: now,
  };
  const deny = fake([[{ id }], verified, locked, [active]]);
  await assert.rejects(
    updateStaff(deny.tx, actor(), id, { role: 'ACCOUNTANT' }, ctx, deps()),
    (e) => e.code === 'STAFF_DISABLE_BEFORE_ROLE_CHANGE',
  );
  const used = fake([[{ id }], verified, locked, [row], [{ used: true }]]);
  await assert.rejects(
    updateStaff(used.tx, actor(), id, { role: 'ACCOUNTANT' }, ctx, deps()),
    (e) => e.code === 'STAFF_ROLE_IN_USE',
  );
  const edit = fake([[{ id }], verified, locked, [row], [{ used: false }]]);
  const updated = await updateStaff(
    edit.tx,
    actor(),
    id,
    { role: 'LAB_TECHNICIAN', labApprovalAllowed: true },
    ctx,
    deps(),
  );
  assert.equal(updated.user.role, 'LAB_TECHNICIAN');
  assert.equal(updated.user.labApprovalAllowed, true);
  assert.ok(edit.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  assert.ok(edit.calls.some((c) => c.sql.includes('UPDATE "AuthChallenge"')));
  assert.ok(edit.calls.at(-1).params.includes('STAFF_ACCESS_UPDATED'));
  const invalid = fake([[{ id }], verified, locked, [row]]);
  await assert.rejects(
    updateStaff(
      invalid.tx,
      actor(),
      id,
      { labApprovalAllowed: true },
      ctx,
      deps(),
    ),
    (e) => e.code === 'LAB_APPROVAL_ROLE_REQUIRED',
  );
});
test('department reassignment replaces only this staff member assignments and rejects foreign/inactive departments', async () => {
  const edit = fake([[{ id }], verified, locked, [row]]);
  const result = await updateStaff(
    edit.tx,
    actor(),
    id,
    { departmentIds: [] },
    ctx,
    deps(),
  );
  assert.deepEqual(result.user.departmentIds, []);
  assert.ok(
    edit.calls.some(
      (c) =>
        c.sql.includes('DELETE FROM "StaffDepartment"') &&
        c.params.includes(id) &&
        c.params.includes(hospitalId),
    ),
  );
  assert.ok(edit.calls.some((c) => c.sql.includes('UPDATE "AuthSession"')));
  const wrong = fake([[{ id }], verified, locked, [row], []]);
  await assert.rejects(
    updateStaff(wrong.tx, actor(), id, { departmentIds: [other] }, ctx, deps()),
    (e) => e.code === 'STAFF_DEPARTMENT_UNAVAILABLE',
  );
  assert.ok(!wrong.calls.some((c) => c.sql.includes('DELETE FROM')));
});
test('staff activation checks current department state under the same namespace lock and never activates patients or previously activated accounts', async () => {
  const challengeId = randomUUID(),
    secret = newOpaqueSecret(),
    purpose = 'STAFF_INVITATION';
  const account = {
    id,
    email,
    phone: null,
    roleCode: 'NURSE',
    active: false,
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
    passwordChangedAt: null,
    passwordHash: encoded,
  };
  const challenge = {
    id: challengeId,
    userId: id,
    purpose,
    secretDigest: challengeDigest(key, purpose, challengeId, secret),
    contactDigest: contactDigest(key, id, purpose, email),
    expiresAt: new Date(+now + 1800000),
    consumedAt: null,
    attempts: 0,
    createdAt: now,
  };
  function service(answers) {
    const f = fake(answers);
    const revoked = [];
    return {
      ...f,
      revoked,
      service: new AccountChallenges(
        { $transaction: (w) => w(f.tx) },
        key,
        async () => encoded,
        {
          async revokeAll(u) {
            revoked.push(u);
          },
        },
        ctx,
      ),
    };
  }
  const ok = service([
    [],
    [{ userId: id }],
    [account],
    [{ hospitalId }],
    verified,
    locked,
    [{ unavailable: false }],
    [challenge],
    [{ now }],
    [{ count: 1, attempts: 0, latestAt: now }],
  ]);
  assert.equal(
    await ok.service.resetPassword(challengeId, secret, 'Fictional9!'),
    true,
  );
  assert.deepEqual(ok.revoked, [id]);
  assert.ok(ok.calls.some((c) => c.params.includes('STAFF_ACTIVATED')));
  const bad = service([
    [],
    [{ userId: id }],
    [account],
    [{ hospitalId }],
    verified,
    locked,
    [{ unavailable: true }],
  ]);
  assert.equal(
    await bad.service.resetPassword(challengeId, secret, 'Fictional9!'),
    false,
  );
  assert.deepEqual(bad.revoked, []);
  for (const user of [
    { ...account, roleCode: 'PATIENT' },
    { ...account, roleCode: 'SUPER_ADMIN' },
    { ...account, passwordChangedAt: now },
  ]) {
    const denied = service([[], [{ userId: id }], [user]]);
    assert.equal(
      await denied.service.resetPassword(challengeId, secret, 'Fictional9!'),
      false,
    );
    assert.equal(denied.revoked.length, 0);
  }
});
