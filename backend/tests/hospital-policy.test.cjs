const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  hospitalInput,
  hospitalQuery,
  statusInput,
  mayChangeStatus,
  hospitalScope,
} = require('../dist/hospitals/hospital-policy.js');
const {
  createHospital,
  editHospital,
  listHospitals,
  getHospital,
  changeHospitalStatus,
} = require('../dist/hospitals/hospital-service.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const id = randomUUID(),
  other = randomUUID(),
  actorId = randomUUID();
const input = {
  name: 'Fictional Hospital',
  address: {
    line1: 'Demo lane',
    city: 'Demo City',
    state: 'Demo State',
    postalCode: '000000',
    country: 'India',
  },
};
const record = { id, ...input, city: input.address.city, status: 'PENDING' };
const context = { ip: '127.0.0.1', requestId: randomUUID() };
const actor = (role) => ({
  id: actorId,
  role,
  hospitalId: role === 'SUPER_ADMIN' ? null : id,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
});
const fake = (answers = []) => {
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
};
test('strict hospital create and edit fields; nested addresses cannot accept tenant or status overrides', () => {
  assert.deepEqual(hospitalInput(input, false), input);
  assert.deepEqual(hospitalInput({ name: ' Fictional Hospital ' }, true), {
    name: input.name,
  });
  assert.deepEqual(
    hospitalInput({ address: { ...input.address, line2: '  ' } }, true),
    { address: input.address },
  );
  for (const invalid of [
    null,
    [],
    {},
    { name: 'x' },
    { ...input, status: 'VERIFIED' },
    { ...input, hospitalId: id },
    { ...input, address: { ...input.address, id } },
    { ...input, address: { city: 'x' } },
    { ...input, address: { ...input.address, line2: null } },
    { ...input, name: '\nInjected' },
    { ...input, name: ' '.repeat(3) },
    { ...input, address: { ...input.address, postalCode: 123 } },
    JSON.parse('{"__proto__":{},"name":"x"}'),
  ])
    assert.equal(hospitalInput(invalid, false), null);
  for (const invalid of [
    {},
    { name: null },
    { address: null },
    { status: 'VERIFIED' },
    { address: { city: 'x' } },
    { name: undefined },
  ])
    assert.equal(hospitalInput(invalid, true), null);
});
test('query pagination handles Express null-prototype objects and rejects duplicates and unrecognized fields', () => {
  assert.deepEqual(hospitalQuery({}), {
    page: 1,
    limit: 20,
    search: '',
    status: null,
  });
  assert.deepEqual(
    hospitalQuery(
      Object.assign(Object.create(null), {
        page: '2',
        limit: '100',
        search: ' Demo ',
        status: 'VERIFIED',
      }),
    ),
    { page: 2, limit: 100, search: 'Demo', status: 'VERIFIED' },
  );
  for (const query of [
    { page: '0' },
    { limit: '101' },
    { page: '100001' },
    { page: ['1', '2'] },
    { status: ['PENDING'] },
    { status: 'ACTIVE' },
    { search: '\0' },
    { hospitalId: id },
    { limit: 20 },
    JSON.parse('{"__proto__":"x"}'),
  ])
    assert.equal(hospitalQuery(query), null);
});
test('verification state machine permits only reviewed transitions and idempotent repeats', () => {
  for (const from of ['PENDING', 'VERIFIED', 'SUSPENDED']) {
    assert.ok(mayChangeStatus(from, 'VERIFIED'));
    assert.equal(mayChangeStatus(from, 'SUSPENDED'), from !== 'PENDING');
  }
  assert.equal(statusInput({ status: 'PENDING' }), null);
  assert.equal(statusInput({ status: 'VERIFIED', role: 'SUPER_ADMIN' }), null);
  assert.equal(statusInput({ status: 'VERIFIED' }), 'VERIFIED');
});
test('only platform and own hospital administrators can read or edit, only platform can list or create', async () => {
  const { tx, calls } = fake();
  for (const role of ROLES) {
    assert.equal(
      hospitalScope(actor(role), id),
      ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(role),
    );
    assert.equal(hospitalScope(actor(role), other), role === 'SUPER_ADMIN');
    if (role !== 'SUPER_ADMIN') {
      await assert.rejects(
        listHospitals(tx, actor(role), hospitalQuery({})),
        (e) => e.status === 403,
      );
      await assert.rejects(
        createHospital(tx, actor(role), input, context),
        (e) => e.status === 403,
      );
      await assert.rejects(
        changeHospitalStatus(tx, actor(role), id, 'VERIFIED', context),
        (e) => e.status === 403,
      );
    }
    if (role !== 'SUPER_ADMIN') {
      await assert.rejects(
        getHospital(tx, actor(role), other),
        (e) => e.status === 404,
      );
      await assert.rejects(
        editHospital(tx, actor(role), other, input, context),
        (e) => e.status === 404,
      );
    }
  }
  assert.equal(calls.length, 0);
  assert.equal(
    hospitalScope({ ...actor('SUPER_ADMIN'), active: false }, id),
    false,
  );
});
test('directory filters and counts in a single parameterized query, uses deterministic ordering and safe projection', async () => {
  const { tx, calls } = fake([[{ total: 1, items: [record] }]]);
  const query = hospitalQuery({ status: 'PENDING', search: "';--" });
  assert.deepEqual(await listHospitals(tx, actor('SUPER_ADMIN'), query), {
    success: true,
    data: [record],
    meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].params.includes("';--"));
  assert.ok(calls[0].sql.includes('ORDER BY name,id'));
  assert.ok(!calls[0].sql.includes('"User"'));
  assert.ok(!calls[0].sql.includes("';--"));
});
test('creation forces pending status and binds address and audit to server-assigned hospital', async () => {
  const { tx, calls } = fake([[], [record]]);
  await createHospital(tx, actor('SUPER_ADMIN'), input, context);
  const [created, lookup, address, audit, read] = calls;
  const newId = created.params[0];
  assert.notEqual(newId, id);
  assert.ok(created.sql.includes("'PENDING'"));
  assert.ok(lookup.params.includes(newId));
  assert.ok(address.params.includes(newId));
  assert.ok(audit.params.includes(newId));
  assert.ok(audit.params.includes(actorId));
  assert.ok(audit.params.includes('HOSPITAL_CREATED'));
  assert.ok(read.params.includes(newId));
});
test('editing locks the scoped hospital, updates the existing address and never changes verification', async () => {
  const { tx, calls } = fake([
    [{ status: 'VERIFIED' }],
    [{ id: other }],
    [{ ...record, status: 'VERIFIED' }],
  ]);
  const result = await editHospital(
    tx,
    actor('HOSPITAL_ADMIN'),
    id,
    input,
    context,
  );
  assert.equal(result.status, 'VERIFIED');
  assert.ok(calls[0].sql.includes('FOR UPDATE'));
  assert.ok(!calls[1].sql.includes('"status"'));
  const update = calls.find((c) => c.sql.startsWith('UPDATE "Address"'));
  assert.ok(update.params.includes(id));
  assert.ok(update.params.includes(other));
  assert.ok(calls.some((c) => c.params.includes('HOSPITAL_UPDATED')));
});
test('verification stamps actor, requires complete address and idempotent repeats do not write', async () => {
  const verified = { ...record, status: 'VERIFIED' };
  const { tx, calls } = fake([[{ status: 'PENDING' }], [record], [verified]]);
  assert.equal(
    (
      await changeHospitalStatus(
        tx,
        actor('SUPER_ADMIN'),
        id,
        'VERIFIED',
        context,
      )
    ).status,
    'VERIFIED',
  );
  assert.ok(
    calls.some(
      (c) => c.sql.includes('"verifiedById"') && c.params.includes(actorId),
    ),
  );
  assert.ok(calls.some((c) => c.params.includes('HOSPITAL_VERIFIED')));
  const repeat = fake([[{ status: 'VERIFIED' }], [verified]]);
  await changeHospitalStatus(
    repeat.tx,
    actor('SUPER_ADMIN'),
    id,
    'VERIFIED',
    context,
  );
  assert.ok(repeat.calls.every((c) => c.kind === 'query'));
  const missing = fake([[{ status: 'PENDING' }], [{ ...record, address: {} }]]);
  await assert.rejects(
    changeHospitalStatus(
      missing.tx,
      actor('SUPER_ADMIN'),
      id,
      'VERIFIED',
      context,
    ),
    (e) => e.code === 'HOSPITAL_ADDRESS_REQUIRED',
  );
  assert.ok(missing.calls.every((c) => c.kind === 'query'));
});
test('suspension durably revokes only sessions of the locked hospital before committing audit', async () => {
  const { tx, calls } = fake([
    [{ status: 'VERIFIED' }],
    [{ ...record, status: 'SUSPENDED' }],
  ]);
  await changeHospitalStatus(
    tx,
    actor('SUPER_ADMIN'),
    id,
    'SUSPENDED',
    context,
  );
  assert.ok(calls[0].sql.includes('FOR UPDATE'));
  assert.ok(calls[1].sql.includes("'SUSPENDED'"));
  assert.ok(calls[2].sql.includes('UPDATE "AuthSession"'));
  assert.ok(calls[2].sql.includes('FROM "HospitalMembership"'));
  assert.deepEqual(calls[2].params, [id]);
  assert.ok(calls[3].sql.includes("'STAFF_INVITATION'"));
  assert.deepEqual(calls[3].params, [id]);
  assert.ok(calls[4].params.includes('HOSPITAL_SUSPENDED'));
  const invalid = fake([[{ status: 'PENDING' }]]);
  await assert.rejects(
    changeHospitalStatus(
      invalid.tx,
      actor('SUPER_ADMIN'),
      id,
      'SUSPENDED',
      context,
    ),
    (e) => e.status === 409,
  );
  assert.equal(invalid.calls.length, 1);
});
