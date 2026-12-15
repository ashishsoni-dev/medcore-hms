const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const {
  permits,
  knownPermission,
  userReadScope,
  userSummary,
  ADMIN_READ_ROLES,
} = require('../dist/auth/rbac-policy.js');
const { readUser } = require('../dist/auth/user-directory.js');
const { authorizedResource } = require('../dist/auth/authorized-resource.js');
const {
  bootstrapInitialAdmin,
  bootstrapPasswordValid,
  INITIAL_ADMIN_EMAIL,
} = require('../dist/auth/bootstrap-admin.js');
const id = randomUUID(),
  hospital = randomUUID(),
  other = randomUUID();
function profile(role, lab = false) {
  return {
    id,
    hospitalId: role === 'SUPER_ADMIN' ? null : hospital,
    name: 'Fictional',
    email: 'fictional@example.invalid',
    role,
    active: true,
    emailVerified: true,
    phoneVerified: false,
    permissions: roleGrants(role, lab),
  };
}
const allPermissions = [
  ...new Set(ROLES.flatMap((role) => roleGrants(role, true))),
].filter((p) => p !== 'lab:approve');
test('every route permission matches the approved matrix for all nine roles', () => {
  assert.ok(allPermissions.length > 100);
  for (const role of ROLES)
    for (const permission of allPermissions) {
      assert.ok(knownPermission(permission));
      assert.equal(
        permits(profile(role), permission),
        roleGrants(role, false).includes(permission),
      );
    }
  assert.equal(knownPermission('GET /unimplemented'), false);
  assert.equal(knownPermission('lab:approve'), false);
});
test('unknown routes, forged grants, inactive or unverified accounts and invalid tenant fail closed', () => {
  const patient = profile('PATIENT');
  assert.equal(
    permits(
      { ...patient, permissions: [...patient.permissions, 'GET /hospitals'] },
      'GET /hospitals',
    ),
    false,
  );
  for (const p of [
    { ...patient, active: false },
    { ...patient, emailVerified: false },
    { ...patient, hospitalId: null },
    { ...patient, id: 'bad' },
    { ...patient, role: 'UNKNOWN' },
    { ...profile('SUPER_ADMIN'), hospitalId: hospital },
  ])
    assert.equal(permits(p, 'GET /dashboard'), false);
  assert.equal(
    permits({ ...patient, permissions: [] }, 'GET /dashboard'),
    false,
  );
});
test('platform role is not a clinical bypass and lab approval requires the explicit senior grant', () => {
  const platform = profile('SUPER_ADMIN');
  assert.ok(permits(platform, 'GET /hospitals'));
  assert.equal(permits(platform, 'GET /medical-records/:patientId'), false);
  assert.equal(
    permits(profile('LAB_TECHNICIAN'), 'POST /lab-orders/:id/review'),
    false,
  );
  assert.ok(
    permits(profile('LAB_TECHNICIAN', true), 'POST /lab-orders/:id/review'),
  );
  assert.equal(
    permits(
      {
        ...profile('LAB_TECHNICIAN', true),
        permissions: ['POST /lab-orders/:id/review'],
      },
      'POST /lab-orders/:id/review',
    ),
    false,
  );
});
test('self, explicit platform directory and own-tenant staff scopes are distinct', () => {
  for (const role of ROLES) {
    assert.deepEqual(userReadScope(profile(role), id), {
      kind: 'self',
      userId: id,
    });
    const scope = userReadScope(profile(role), other);
    if (role === 'SUPER_ADMIN')
      assert.deepEqual(scope, { kind: 'platform-staff' });
    else if (role === 'HOSPITAL_ADMIN')
      assert.deepEqual(scope, { kind: 'tenant-staff', hospitalId: hospital });
    else assert.equal(scope, null);
  }
  assert.equal(userReadScope(profile('HOSPITAL_ADMIN'), 'bad'), null);
  assert.ok(
    !ADMIN_READ_ROLES.includes('PATIENT') &&
      !ADMIN_READ_ROLES.includes('SUPER_ADMIN'),
  );
});
test('user directory projects only safe fields and performs no query for unauthorized or self reads', async () => {
  let calls = 0;
  const tx = {
    $queryRaw: async () => {
      calls++;
      throw new Error('Unexpected query');
    },
  };
  assert.equal(await readUser(tx, profile('DOCTOR'), other), null);
  const self = await readUser(
    tx,
    { ...profile('PATIENT'), passwordHash: 'never return' },
    id,
  );
  assert.deepEqual(Object.keys(self).sort(), [
    'active',
    'email',
    'hospitalId',
    'id',
    'name',
    'role',
  ]);
  assert.equal(calls, 0);
  assert.equal('permissions' in userSummary(profile('PATIENT')), false);
});
test('administrative read binds the target, allowed roles and actual tenant before projection', async () => {
  const row = { ...profile('DOCTOR'), id: other, passwordHash: 'never return' };
  const queries = [];
  const tx = {
    $queryRaw: async (parts, ...params) => {
      queries.push({ sql: parts.join('?'), params });
      return [row];
    },
  };
  assert.deepEqual(
    await readUser(tx, profile('HOSPITAL_ADMIN'), other),
    userSummary(row),
  );
  assert.equal(queries[0].params[0], other);
  assert.ok(queries[0].params.includes(hospital));
  assert.ok(queries[0].sql.includes('m."hospitalId"='));
  for (const role of ADMIN_READ_ROLES)
    assert.ok(queries[0].sql.includes("'" + role + "'"));
  assert.ok(!queries[0].sql.includes('passwordHash'));
  assert.deepEqual(
    await readUser(tx, profile('SUPER_ADMIN'), other),
    userSummary(row),
  );
  assert.ok(queries[1].params.includes(null));
});
test('transactional resource gate rechecks live permission, distinguishes a missing record from an invalid session', async () => {
  let work = 0;
  const tx = {};
  const accounts = (actor) => ({
    authorized: async (_token, callback) =>
      actor ? callback(tx, { profile: actor }) : null,
  });
  await assert.rejects(
    authorizedResource(
      accounts(null),
      'token',
      'GET /dashboard',
      async () => ++work,
    ),
    (e) => e.status === 401,
  );
  await assert.rejects(
    authorizedResource(
      accounts(profile('PATIENT')),
      'token',
      'GET /hospitals',
      async () => ++work,
    ),
    (e) => e.status === 403,
  );
  assert.equal(work, 0);
  assert.equal(
    await authorizedResource(
      accounts(profile('PATIENT')),
      'token',
      'GET /users/:id',
      async (actual, actor) => {
        assert.equal(actual, tx);
        assert.equal(actor.id, id);
        return null;
      },
    ),
    null,
  );
});
const password = 'FictionalTest-Only!9';
function bootstrapDb({
  existing = false,
  collision = false,
  wrongDatabase = false,
  insertCount = 1,
} = {}) {
  const queries = [],
    writes = [];
  let transactions = 0;
  return {
    queries,
    writes,
    get transactions() {
      return transactions;
    },
    $transaction: async (work) => {
      transactions++;
      return work({
        $queryRaw: async (parts, ...params) => {
          const sql = parts.join('?');
          queries.push({ sql, params });
          if (sql.includes('current_user'))
            return [
              {
                username: wrongDatabase ? 'wrong' : 'medcore_app',
                db: 'medcore',
              },
            ];
          if (sql.includes('pg_advisory_xact_lock')) return [{ locked: 1 }];
          if (sql.includes('SUPER_ADMIN')) return existing ? [{ id }] : [];
          if (sql.includes('"email"=')) return collision ? [{ id }] : [];
          throw Error('Unexpected query');
        },
        $executeRaw: async (parts, ...params) => {
          writes.push({ sql: parts.join('?'), params });
          return writes.length === 1 ? insertCount : 1;
        },
      });
    },
  };
}
test('bootstrap rejects production, missing mode, weak and newline passwords before database access', async () => {
  const db = bootstrapDb();
  for (const [mode, secret] of [
    ['production', password],
    [undefined, password],
    ['development', 'Short1!'],
    ['development', password + '\n'],
    ['development', 'A1!' + 'x'.repeat(73)],
  ])
    await assert.rejects(
      bootstrapInitialAdmin(db, mode, secret, async () => {
        throw Error('Unexpected hash');
      }),
    );
  assert.equal(db.transactions, 0);
  assert.ok(bootstrapPasswordValid(password));
});
test('bootstrap checks database identity, serializes first-account creation and never overwrites existing identities', async () => {
  let hashes = 0;
  const hash = async () => {
    hashes++;
    return 'fake-test-digest';
  };
  await assert.rejects(
    bootstrapInitialAdmin(
      bootstrapDb({ wrongDatabase: true }),
      'development',
      password,
      hash,
    ),
  );
  for (const [options, expected] of [
    [{ existing: true }, 'already-exists'],
    [{ collision: true }, 'email-conflict'],
  ]) {
    const db = bootstrapDb(options);
    assert.equal(
      await bootstrapInitialAdmin(db, 'development', password, hash),
      expected,
    );
    assert.ok(db.queries[1].sql.includes('pg_advisory_xact_lock'));
    assert.equal(db.writes.length, 0);
  }
  assert.equal(hashes, 0);
});
test('first administrator creation is platform-only, stores digest only and writes an audit event in the same transaction', async () => {
  const db = bootstrapDb();
  const digest = 'fake-test-digest';
  assert.equal(
    await bootstrapInitialAdmin(db, 'development', password, async (value) => {
      assert.equal(value, password);
      return digest;
    }),
    'created',
  );
  assert.equal(db.transactions, 1);
  assert.equal(db.writes.length, 2);
  assert.ok(db.writes[0].sql.includes("'SUPER_ADMIN',true"));
  assert.ok(db.writes[0].params.includes(INITIAL_ADMIN_EMAIL));
  assert.ok(db.writes[0].params.includes(digest));
  assert.ok(db.writes[1].sql.includes('AUTH_LOCAL_ADMIN_BOOTSTRAP'));
  assert.ok(!JSON.stringify(db.writes).includes(password));
  assert.ok(!JSON.stringify(db.writes).includes('HospitalMembership'));
  const race = bootstrapDb({ insertCount: 0 });
  assert.equal(
    await bootstrapInitialAdmin(
      race,
      'development',
      password,
      async () => digest,
    ),
    'email-conflict',
  );
  assert.equal(race.writes.length, 1);
});
