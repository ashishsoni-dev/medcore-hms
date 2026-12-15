const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { AccountAuth } = require('../dist/auth/account-auth.js');
const { SessionService } = require('../dist/auth/session-service.js');
const { AccessTokens } = require('../dist/auth/access-token.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const { sessionKey, sessionEpochKey } = require('../dist/auth/session-store.js');
const { REFRESH_TOKEN_SECONDS } = require('../dist/auth/auth-config.js');
const { hashPassword } = require('../dist/auth/password.js');
const { takeRateLimit, rateKey } = require('../dist/auth/auth-redis.js');

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const hospitalId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const patientId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const context = { ip: '127.0.0.1', requestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' };
const email = 'runtime-test@example.invalid';
const password = 'Fictional!123';
function setup() {
  const config = { mode: 'test', jwtSecret: randomBytes(32), challengeSecret: randomBytes(32), csrfSecret: randomBytes(32), allowedOrigin: 'http://127.0.0.1:3000' };
  const created = Date.now(), expires = created + REFRESH_TOKEN_SECONDS * 1000;
  const reply = (generation = 1) => ['ok', String(created), String(expires), String(created), String(generation)];
  const queue = [], redisCalls = [];
  const redis = { async eval(_script, args) {
    redisCalls.push(args);
    assert.ok(queue.length, 'Unexpected Redis command');
    const [op, result] = queue.shift();
    assert.equal(args.arguments[0], op);
    if (result instanceof Error) throw result;
    return result;
  } };
  const sessions = new SessionService(redis, config);
  const codec = new RefreshCredentials(config.challengeSecret);
  const access = new AccessTokens(config.jwtSecret);
  return { config, sessions, codec, access, queue, redisCalls, reply, expires };
}

// A tagged-SQL fixture, not a simulated claim that PostgreSQL committed.
// Every query is identified by its actual account/session table and checked
// for bound identities. No database client, network or live data is used.
function databaseFixture(f, overrides = {}) {
  const state = {
    row: { id: userId, name: 'Fictional Account', email, phone: null, role: 'PATIENT', active: true, emailVerifiedAt: new Date('2025-01-01T00:00:00Z'), phoneVerifiedAt: null, passwordHash: null },
    member: { hospitalId, labApprovalAllowed: false }, hospital: { status: 'VERIFIED' }, patient: { id: patientId }, doctor: { id: patientId }, durable: true,
    ...overrides,
  };
  const reads = [], writes = [];
  const tx = {
    async $queryRaw(parts, ...values) {
      const sql = parts.join('?'); reads.push({ sql, values });
      if (sql.includes('FROM "AuthSession"')) {
        assert.equal(values[1], userId); assert.equal(values[2].getTime(), f.expires);
        return state.durable ? [{ id: values[0] }] : [];
      }
      if (sql.includes('FROM "User" WHERE "email"')) { assert.deepEqual(values, [email]); return state.row ? [{ id: userId }] : []; }
      if (sql.includes('FROM "User" WHERE "id"')) { assert.deepEqual(values, [userId]); assert.match(sql, /FOR NO KEY UPDATE/); return state.row ? [state.row] : []; }
      if (sql.includes('FROM "HospitalMembership"')) { assert.deepEqual(values, [userId]); return state.member ? [state.member] : []; }
      if (sql.includes('FROM "Hospital"')) { assert.deepEqual(values, [hospitalId]); return state.hospital ? [state.hospital] : []; }
      if (sql.includes('FROM "PatientAccount"')) { assert.deepEqual(values, [userId, hospitalId]); return state.patient ? [state.patient] : []; }
      if (sql.includes('FROM "Doctor"')) { assert.deepEqual(values, [userId, hospitalId]); return state.doctor ? [state.doctor] : []; }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async $executeRaw(parts, ...values) {
      const sql = parts.join('?'); writes.push({ sql, values });
      if (state.failWrite) throw new Error('Fictional transaction write failed');
      return 1;
    },
  };
  let transactions = 0;
  const db = { async $transaction(work) { transactions++; return work(tx); } };
  return { db, state, reads, writes, transactions: () => transactions };
}

function actions(writes) {
  return writes.filter(w => w.sql.includes('INSERT INTO "AuditLog"')).map(w => w.values[3]);
}

test('session service issues real JWTs, rotates authenticated refresh credentials and requires a live Redis session', async () => {
  const f = setup();
  f.queue.push(['create', f.reply()]);
  const first = await f.sessions.create(userId);
  assert.equal((await f.access.verify(first.accessToken)).sub, userId);
  const parsed = f.codec.parse(first.refreshToken);
  assert.equal(parsed.sessionId, first.session.sessionId);
  assert.equal(parsed.generation, 1);
  assert.deepEqual(f.redisCalls[0].keys, [sessionEpochKey(userId), sessionKey(userId, first.session.sessionId)]);
  assert.ok(!JSON.stringify(f.redisCalls).includes(first.refreshToken));
  assert.equal(await f.sessions.verifyAccess('invalid'), null);
  f.queue.push(['inspect', f.reply()]);
  assert.equal((await f.sessions.verifyAccess(first.accessToken)).session.sessionId, first.session.sessionId);
  f.queue.push(['rotate', f.reply(2)]);
  const rotated = await f.sessions.rotate(first.refreshToken);
  assert.equal(rotated.status, 'rotated');
  assert.equal(rotated.grant.session.expiresAtMs, first.session.expiresAtMs);
  assert.notEqual(rotated.grant.refreshToken, first.refreshToken);
  assert.equal(f.codec.parse(rotated.grant.refreshToken).generation, 2);
  f.queue.push(['rotate', ['reuse-detected']], ['inspect', ['invalid']], ['revoke_token', ['invalid']], ['revoke', ['ok']], ['revoke_all', ['ok']]);
  assert.deepEqual(await f.sessions.rotate(first.refreshToken), { status: 'reuse-detected', userId, sessionId: first.session.sessionId });
  assert.equal(await f.sessions.verifyAccess(rotated.grant.accessToken), null);
  assert.equal(await f.sessions.revokeByRefresh(first.refreshToken), false);
  assert.equal(await f.sessions.revokeSession(userId, first.session.sessionId), true);
  await f.sessions.revokeAll(userId);
  assert.deepEqual(await f.sessions.rotate('invalid'), { status: 'invalid' });
  assert.equal(f.queue.length, 0);
});

test('account authorization requires a verified tenant, linked patient, live Redis session and matching durable session', async () => {
  const f = setup(), db = databaseFixture(f);
  const accounts = new AccountAuth(db.db, f.sessions, f.config, 'unused');
  const token = await f.access.issue(userId, sessionId);
  assert.equal(await accounts.me('invalid'), null);
  assert.equal(db.transactions(), 0);
  f.queue.push(['inspect', f.reply()]);
  const profile = await accounts.me(token);
  assert.equal(profile.id, userId); assert.equal(profile.hospitalId, hospitalId); assert.equal(profile.patientId, patientId);
  assert.ok(!Object.hasOwn(profile, 'passwordHash'));
  const cases = [
    () => { db.state.row.active = false; },
    () => { db.state.row.emailVerifiedAt = null; },
    () => { db.state.member = null; },
    () => { db.state.hospital = { status: 'SUSPENDED' }; },
    () => { db.state.patient = null; },
  ];
  const original = { ...db.state, row: { ...db.state.row } };
  for (const change of cases) {
    change();
    assert.equal(await accounts.authorized(token, async () => { throw new Error('Unauthorized work executed'); }), null);
    Object.assign(db.state, original, { row: { ...original.row } });
  }
  f.queue.push(['inspect', ['invalid']]);
  assert.equal(await accounts.me(token), null);
  db.state.durable = false;
  f.queue.push(['inspect', f.reply()]);
  assert.equal(await accounts.me(token), null);
  assert.equal(db.writes.length, 0);
  assert.equal(f.queue.length, 0);
});

test('real password login creates a scoped session, writes durable metadata and denies unknown or incorrect credentials', async () => {
  const f = setup(), db = databaseFixture(f);
  const hashed = await hashPassword(password);
  db.state.row.passwordHash = hashed;
  const accounts = new AccountAuth(db.db, f.sessions, f.config, hashed);
  const noChallenge = () => { throw new Error('Unexpected challenge'); };
  assert.deepEqual(await accounts.login('not-an-email', password, context, noChallenge), { status: 'invalid' });
  assert.equal(db.transactions(), 0);
  assert.deepEqual(await accounts.login(email, password + 'x', context, noChallenge), { status: 'invalid' });
  const row = db.state.row;
  db.state.row = null;
  assert.deepEqual(await accounts.login(email, password, context, noChallenge), { status: 'invalid' });
  db.state.row = row;
  assert.equal(db.writes.length, 0);
  f.queue.push(['create', f.reply()]);
  const loggedIn = await accounts.login(email, password, context, noChallenge);
  assert.equal(loggedIn.status, 'authenticated');
  assert.equal(loggedIn.user.patientId, patientId);
  assert.equal((await f.access.verify(loggedIn.grant.accessToken)).sub, userId);
  assert.ok(db.writes.some(w => w.sql.includes('INSERT INTO "AuthSession"') && w.values[1] === userId));
  assert.deepEqual(actions(db.writes), ['AUTH_LOGIN']);
  assert.ok(!JSON.stringify(db.writes).includes(loggedIn.grant.refreshToken));
  assert.equal(f.queue.length, 0);
});

test('failed durable session write compensates by revoking the newly created Redis grant', async () => {
  const f = setup(), db = databaseFixture(f);
  const hashed = await hashPassword(password);
  db.state.row.passwordHash = hashed; db.state.failWrite = true;
  const accounts = new AccountAuth(db.db, f.sessions, f.config, hashed);
  f.queue.push(['create', f.reply()], ['revoke', ['ok']]);
  await assert.rejects(accounts.login(email, password, context, () => {}), /Fictional transaction write failed/);
  assert.deepEqual(f.redisCalls[0].keys, f.redisCalls[1].keys);
  assert.equal(f.queue.length, 0);
});

test('account refresh and logout preserve durable session binding, audit reuse and fail closed on missing durable state', async () => {
  const f = setup(), db = databaseFixture(f);
  const accounts = new AccountAuth(db.db, f.sessions, f.config, 'unused');
  const old = f.codec.issue(userId, sessionId, 1).token;
  assert.equal(await accounts.refresh('invalid', context), null);
  assert.equal(db.transactions(), 0);
  f.queue.push(['rotate', f.reply(2)]);
  const rotated = await accounts.refresh(old, context);
  assert.equal(rotated.user.id, userId);
  assert.equal(f.codec.parse(rotated.grant.refreshToken).sessionId, sessionId);
  assert.deepEqual(actions(db.writes), ['AUTH_REFRESH']);
  f.queue.push(['rotate', ['reuse-detected']]);
  assert.equal(await accounts.refresh(old, context), null);
  assert.deepEqual(actions(db.writes), ['AUTH_REFRESH', 'AUTH_REFRESH_REUSE']);
  assert.ok(db.writes.some(w => w.sql.includes('"reuseDetectedAt"')));
  db.state.durable = false;
  f.queue.push(['rotate', f.reply(3)], ['revoke', ['ok']]);
  assert.equal(await accounts.refresh(rotated.grant.refreshToken, context), null);
  f.queue.push(['revoke_token', ['ok']]);
  await accounts.logout(rotated.grant.refreshToken, null, context);
  f.queue.push(['revoke', ['ok']]);
  await accounts.logout(null, rotated.grant.accessToken, context);
  assert.deepEqual(actions(db.writes), ['AUTH_REFRESH', 'AUTH_REFRESH_REUSE', 'AUTH_SESSION_REVOKED', 'AUTH_SESSION_REVOKED']);
  const before = db.transactions();
  await accounts.logout('invalid', 'invalid', context);
  assert.equal(db.transactions(), before);
  assert.equal(f.queue.length, 0);
});

test('Redis rate decisions enforce bounded replies, isolate buckets and sanitize failures', async () => {
  const f = setup();
  const subject = 'fictional-test-subject';
  const auth = rateKey(f.config, 'auth', subject), api = rateKey(f.config, 'api', subject);
  assert.notEqual(auth, api);
  assert.ok(!auth.includes(subject));
  assert.throws(() => rateKey(f.config, 'unknown', subject));
  assert.throws(() => rateKey(f.config, 'auth', ''));
  for (const [reply, expected] of [
    [[1, 900], { allowed: true, remaining: 99, retryAfterSeconds: 900 }],
    [[100, 0], { allowed: true, remaining: 0, retryAfterSeconds: 1 }],
    [[101, 12], { allowed: false, remaining: 0, retryAfterSeconds: 12 }],
  ]) {
    const redis = { async eval(_script, options) { assert.deepEqual(options.keys, [auth]); assert.deepEqual(options.arguments, ['100', '900']); return reply; } };
    assert.deepEqual(await takeRateLimit(redis, f.config, 'auth', subject), expected);
  }
  for (const invalid of [null, [0, 1], ['1', 1], [1, -1], [1, 901]]) {
    await assert.rejects(takeRateLimit({ eval: async () => invalid }, f.config, 'auth', subject), /^Error: Authentication rate-limit service unavailable$/);
  }
  await assert.rejects(takeRateLimit({ eval: async () => { throw new Error('fictional-private-diagnostic'); } }, f.config, 'api', subject), /^Error: Authentication rate-limit service unavailable$/);
});
