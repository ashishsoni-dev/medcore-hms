const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  provisionInput,
  adminUpdateInput,
  administratorPage,
  isPlatformAdmin,
  activationState,
} = require('../dist/hospitals/admin-policy.js');
const {
  provisionHospitalAdmin,
  updateHospitalAdmin,
  listHospitalAdmins,
} = require('../dist/hospitals/admin-service.js');
const { AccountChallenges } = require('../dist/auth/account-challenges.js');
const {
  newOpaqueSecret,
  challengeDigest,
} = require('../dist/auth/auth-secrets.js');
const {
  challengeLifetime,
  contactDigest,
  decideChallenge,
} = require('../dist/auth/challenge-policy.js');
const { LocalDelivery } = require('../dist/auth/local-delivery.js');
const hospitalId = randomUUID(),
  id = randomUUID(),
  actorId = randomUUID();
const actor = {
  id: actorId,
  role: 'SUPER_ADMIN',
  active: true,
  emailVerified: true,
  hospitalId: null,
};
const now = new Date('2026-12-10T12:00:00.000Z'),
  key = randomBytes(32),
  email = 'admin@example.invalid';
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const input = {
  name: 'Fictional Hospital Admin',
  email,
  phone: '+919876543210',
};
const row = {
  id,
  hospitalId,
  ...input,
  active: false,
  emailVerifiedAt: null,
  passwordChangedAt: null,
};
const encoded = '$2b$12$' + 'A'.repeat(53);
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, kind: 'query' });
        assert.ok(answers.length, 'Unexpected query');
        return answers.shift();
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ sql: parts.join('?'), params, kind: 'execute' });
        return 1;
      },
    },
  };
}
function deps(
  delivery = {
    challengeId: randomUUID(),
    purpose: 'STAFF_INVITATION',
    contact: email,
    secret: newOpaqueSecret(),
    expiresAt: new Date(+now + 1800000),
  },
) {
  const calls = [];
  return {
    calls,
    delivery,
    ensureDelivery() {
      calls.push('delivery');
    },
    async hashPassword(password) {
      assert.match(password, /^Aa7![A-Za-z0-9_-]{43}$/);
      calls.push('hash');
      return encoded;
    },
    async issueInvitation(_tx, id) {
      calls.push(id);
      return delivery;
    },
  };
}

test('administrator DTO policy accepts only canonical identity and separate status fields', () => {
  assert.deepEqual(
    provisionInput({
      name: ' Fictional Hospital Admin ',
      email: ' Admin@EXAMPLE.INVALID ',
      phone: '98765 43210',
    }),
    input,
  );
  assert.deepEqual(provisionInput({ name: 'A', email }), { name: 'A', email });
  for (const invalid of [
    { ...input, role: 'SUPER_ADMIN' },
    { ...input, active: true },
    { ...input, hospitalId },
    { ...input, password: 'x' },
    { ...input, phone: null },
    { ...input, name: '\nA' },
    { ...input, email: 'no' },
    JSON.parse('{"__proto__":{},"name":"A","email":"a@b.invalid"}'),
  ])
    assert.equal(provisionInput(invalid), null);
  assert.deepEqual(adminUpdateInput({ phone: '' }), { phone: '' });
  assert.deepEqual(adminUpdateInput({ active: false }), { active: false });
  for (const invalid of [
    {},
    { name: null },
    { active: 'true' },
    { active: true, name: 'A' },
    { email },
    { role: 'PATIENT' },
    { phone: 'invalid' },
  ])
    assert.equal(adminUpdateInput(invalid), null);
  assert.equal(administratorPage({}), undefined);
  assert.equal(
    administratorPage(Object.assign(Object.create(null), { adminPage: '2' })),
    2,
  );
  for (const q of [
    { adminPage: '0' },
    { adminPage: ['1', '2'] },
    { adminPage: 2 },
    { adminPage: '100001' },
    { hospitalId },
  ])
    assert.equal(administratorPage(q), null);
});
test('platform-only scope, status and tenant checks occur before any provisioning write', async () => {
  for (const unauthorized of [
    { ...actor, role: 'HOSPITAL_ADMIN', hospitalId },
    { ...actor, active: false },
    { ...actor, emailVerified: false },
    { ...actor, hospitalId },
  ]) {
    const { tx, calls } = fake();
    assert.equal(isPlatformAdmin(unauthorized), false);
    await assert.rejects(
      provisionHospitalAdmin(
        tx,
        unauthorized,
        hospitalId,
        input,
        context,
        deps(),
      ),
      (e) => e.status === 403,
    );
    await assert.rejects(
      listHospitalAdmins(tx, unauthorized, hospitalId, 1),
      (e) => e.status === 403,
    );
    await assert.rejects(
      updateHospitalAdmin(
        tx,
        unauthorized,
        hospitalId,
        id,
        { active: true },
        context,
        deps(),
      ),
      (e) => e.status === 403,
    );
    assert.equal(calls.length, 0);
  }
  for (const status of ['PENDING', 'SUSPENDED']) {
    const { tx, calls } = fake([[{ status }]]);
    const d = deps();
    await assert.rejects(
      provisionHospitalAdmin(tx, actor, hospitalId, input, context, d),
      (e) => e.code === 'HOSPITAL_NOT_VERIFIED',
    );
    assert.equal(calls.length, 1);
    assert.equal(d.calls.length, 0);
  }
  const wrong = fake([[]]);
  await assert.rejects(
    updateHospitalAdmin(
      wrong.tx,
      actor,
      hospitalId,
      id,
      { active: false },
      context,
      deps(),
    ),
    (e) => e.status === 404,
  );
  assert.ok(wrong.calls[0].params.includes(hospitalId));
  assert.ok(wrong.calls[0].sql.includes('FOR UPDATE OF u'));
});
test('provisioning forces inactive hospital role, hashes a discarded credential, assigns membership and audits before returning a safe user', async () => {
  const { tx, calls } = fake([[{ status: 'VERIFIED' }], [{ id }]]),
    d = deps();
  const result = await provisionHospitalAdmin(
    tx,
    actor,
    hospitalId,
    input,
    context,
    d,
  );
  const newId = result.user.id;
  assert.notEqual(newId, id);
  assert.equal(result.user.active, false);
  assert.equal(result.user.activation, 'UNACTIVATED');
  assert.equal(result.user.role, 'HOSPITAL_ADMIN');
  assert.equal(result.user.hospitalId, hospitalId);
  assert.equal(result.delivery, d.delivery);
  assert.deepEqual(d.calls, ['delivery', 'hash', newId]);
  assert.ok(calls[1].sql.includes("'HOSPITAL_ADMIN',false"));
  assert.ok(calls[1].params.includes(encoded));
  assert.ok(calls[2].params.includes(hospitalId));
  assert.ok(calls[3].params.includes('HOSPITAL_ADMIN_PROVISIONED'));
  assert.ok(!JSON.stringify(result.user).includes(encoded));
  assert.ok(!JSON.stringify(result.user).includes(d.delivery.secret));
  const conflict = fake([[{ status: 'VERIFIED' }], []]);
  await assert.rejects(
    provisionHospitalAdmin(
      conflict.tx,
      actor,
      hospitalId,
      input,
      context,
      deps(),
    ),
    (e) => e.code === 'ADMIN_EMAIL_UNAVAILABLE',
  );
  assert.equal(conflict.calls.length, 2);
});
test('admin directory is scoped, paginated, and omits credentials', async () => {
  const item = {
    ...input,
    id,
    hospitalId,
    role: 'HOSPITAL_ADMIN',
    active: false,
    activation: 'UNACTIVATED',
  };
  const { tx, calls } = fake([
    [{ status: 'VERIFIED' }],
    [{ total: 21, items: [item] }],
  ]);
  assert.deepEqual(await listHospitalAdmins(tx, actor, hospitalId, 2), {
    success: true,
    data: [item],
    meta: { page: 2, limit: 20, total: 21, totalPages: 2 },
  });
  assert.deepEqual(calls[1].params, [hospitalId, 20]);
  assert.ok(calls[1].sql.includes('u."roleCode"=\'HOSPITAL_ADMIN\''));
  assert.ok(!calls[1].sql.includes('passwordHash'));
});
test('reissue never enables unactivated account, verified disabled account may be enabled, suspended hospital cannot enable', async () => {
  const pending = fake([[row], [{ status: 'VERIFIED' }]]),
    d = deps();
  const result = await updateHospitalAdmin(
    pending.tx,
    actor,
    hospitalId,
    id,
    { active: true },
    context,
    d,
  );
  assert.equal(result.user.active, false);
  assert.equal(result.delivery, d.delivery);
  assert.ok(pending.calls.every((c) => !c.sql.includes('SET "active"=true')));
  const activated = { ...row, emailVerifiedAt: now, passwordChangedAt: now };
  assert.equal(activationState(activated), 'DISABLED');
  const disabled = fake([[activated], [{ status: 'VERIFIED' }]]);
  assert.equal(
    (
      await updateHospitalAdmin(
        disabled.tx,
        actor,
        hospitalId,
        id,
        { active: true },
        context,
        deps(),
      )
    ).user.activation,
    'ACTIVE',
  );
  assert.ok(disabled.calls.some((c) => c.sql.includes('SET "active"=true')));
  const suspended = fake([[activated], [{ status: 'SUSPENDED' }]]);
  await assert.rejects(
    updateHospitalAdmin(
      suspended.tx,
      actor,
      hospitalId,
      id,
      { active: true },
      context,
      deps(),
    ),
    (e) => e.status === 409,
  );
  assert.equal(suspended.calls.length, 2);
});
test('disable and cancel lock the target account, invalidate all sessions and outstanding challenges, and audit in transaction', async () => {
  const active = {
    ...row,
    active: true,
    emailVerifiedAt: now,
    passwordChangedAt: now,
  };
  for (const account of [active, row]) {
    const { tx, calls } = fake([[account], [{ status: 'VERIFIED' }]]);
    const result = await updateHospitalAdmin(
      tx,
      actor,
      hospitalId,
      id,
      { active: false },
      context,
      deps(),
    );
    assert.equal(result.user.active, false);
    assert.ok(calls[0].sql.includes('FOR UPDATE OF u'));
    assert.ok(calls[1].sql.includes('FOR SHARE'));
    assert.ok(calls[2].sql.includes('SET "active"=false'));
    assert.ok(calls[3].sql.includes('UPDATE "AuthSession"'));
    assert.ok(calls[4].sql.includes('UPDATE "AuthChallenge"'));
    assert.ok(
      calls[5].params.includes(
        account.active
          ? 'HOSPITAL_ADMIN_DISABLED'
          : 'HOSPITAL_ADMIN_INVITATION_CANCELLED',
      ),
    );
    assert.deepEqual(calls[3].params, [id]);
    assert.deepEqual(calls[4].params, [id]);
  }
});
test('editing phone clears its verification and outstanding phone challenges, never changes role or email', async () => {
  const { tx, calls } = fake([[row], [{ status: 'VERIFIED' }]]);
  const result = await updateHospitalAdmin(
    tx,
    actor,
    hospitalId,
    id,
    { name: 'Updated', phone: '' },
    context,
    deps(),
  );
  assert.equal(result.user.name, 'Updated');
  assert.equal(result.user.phone, null);
  assert.equal(result.user.email, email);
  assert.equal(result.user.activation, 'UNACTIVATED');
  assert.ok(calls[2].sql.includes('"phoneVerifiedAt"=CASE'));
  assert.ok(calls[3].sql.includes("'PHONE_VERIFICATION'"));
  assert.ok(calls[4].params.includes('HOSPITAL_ADMIN_UPDATED'));
});
test('staff activation secrets are purpose-bound, opaque, expire after 30 minutes and cannot act as OTPs', () => {
  const secret = newOpaqueSecret(),
    challengeId = randomUUID(),
    purpose = 'STAFF_INVITATION';
  assert.equal(challengeLifetime(purpose), 1800);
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
  assert.equal(
    decideChallenge(challenge, key, id, purpose, email, secret, now, 0),
    'consume',
  );
  assert.equal(
    decideChallenge(
      challenge,
      key,
      id,
      'PASSWORD_RESET',
      email,
      secret,
      now,
      0,
    ),
    'reject',
  );
  assert.equal(
    decideChallenge(challenge, key, id, purpose, email, '123456', now, 0),
    'reject',
  );
  assert.equal(
    decideChallenge(
      challenge,
      key,
      id,
      purpose,
      email,
      secret,
      new Date(+now + 1800000),
      0,
    ),
    'reject',
  );
  assert.notEqual(
    challenge.secretDigest,
    challengeDigest(key, 'PASSWORD_RESET', challengeId, secret),
  );
});
test('activation consumes only explicit invitation for an inactive never-activated administrator; normal recovery remains disabled', async () => {
  const secret = newOpaqueSecret(),
    challengeId = randomUUID(),
    purpose = 'STAFF_INVITATION';
  const pending = {
    id,
    email,
    phone: null,
    roleCode: 'HOSPITAL_ADMIN',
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
  function harness(answers) {
    const { tx, calls } = fake(answers);
    const revocations = [];
    const service = new AccountChallenges(
      { $transaction: (work) => work(tx) },
      key,
      async () => encoded,
      {
        async revokeAll(user) {
          revocations.push(user);
        },
      },
      context,
    );
    return { service, calls, revocations };
  }
  const normal = harness([[{ id }], [pending]]);
  assert.equal((await normal.service.forgotPassword(email)).delivery, null);
  assert.equal(normal.calls.length, 2);
  const h = harness([
    [],
    [{ userId: id }],
    [pending],
    [{ hospitalId }],
    [{ status: 'VERIFIED' }],
    [challenge],
    [{ now }],
    [{ count: 1, attempts: 0, latestAt: now }],
  ]);
  assert.equal(
    await h.service.resetPassword(challengeId, secret, 'Fictional9!'),
    true,
  );
  assert.deepEqual(h.revocations, [id]);
  assert.ok(
    h.calls.some(
      (c) =>
        c.sql.includes('"emailVerifiedAt" = ?') &&
        c.sql.includes('"active" = true'),
    ),
  );
  assert.ok(h.calls.some((c) => c.params.includes('HOSPITAL_ADMIN_ACTIVATED')));
  for (const bad of [
    { ...pending, roleCode: 'PATIENT' },
    { ...pending, passwordChangedAt: now },
    { ...pending, active: true },
    { ...pending, emailVerifiedAt: now },
  ]) {
    const denied = harness([[], [{ userId: id }], [bad]]);
    assert.equal(
      await denied.service.resetPassword(challengeId, secret, 'Fictional9!'),
      false,
    );
    assert.equal(denied.revocations.length, 0);
  }
  const suspended = harness([
    [],
    [{ userId: id }],
    [pending],
    [{ hospitalId }],
    [{ status: 'SUSPENDED' }],
  ]);
  assert.equal(
    await suspended.service.resetPassword(challengeId, secret, 'Fictional9!'),
    false,
  );
});
test('private invitation delivery is encrypted and distinct from normal reset inbox', async () => {
  const values = new Map(),
    redis = {
      async get(k) {
        return values.get(k) ?? null;
      },
      async eval(_, { keys, arguments: args }) {
        values.set(keys[0], args[1]);
        return 1;
      },
    };
  const cfg = { mode: 'development', challengeSecret: key };
  const mail = new LocalDelivery(cfg, redis);
  const e = {
    challengeId: randomUUID(),
    purpose: 'STAFF_INVITATION',
    contact: email,
    secret: newOpaqueSecret(),
    expiresAt: new Date(Date.now() + 1800000),
  };
  await mail.send(e);
  assert.deepEqual(await mail.read(e.purpose, email), e);
  assert.equal(await mail.read('PASSWORD_RESET', email), null);
  assert.ok(![...values.values()][0].includes(e.secret));
  assert.notEqual(
    mail.mailbox(e.purpose, email),
    mail.mailbox('PASSWORD_RESET', email),
  );
  await assert.rejects(
    new LocalDelivery({ ...cfg, mode: 'production' }, redis).send(e),
  );
});
