const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { REFRESH_TOKEN_SECONDS } = require('../dist/auth/auth-config.js');
const {
  RefreshCredentials,
  MAX_REFRESH_GENERATION,
} = require('../dist/auth/refresh-credential.js');
const {
  SessionStore,
  sessionKey,
  sessionEpochKey,
} = require('../dist/auth/session-store.js');

const fixedTime = 1_800_000_000_000;
const key = randomBytes(32);
const user = randomUUID();
const sid = randomUUID();
const lifetime = REFRESH_TOKEN_SECONDS * 1000;
const validReply = (generation = 1) => [
  'ok',
  String(fixedTime),
  String(fixedTime + lifetime),
  String(fixedTime + 10),
  String(generation),
];

function recorder(replies) {
  const calls = [];
  const client = {
    async eval(script, options) {
      calls.push({ script, ...options });
      if (!replies.length) throw new Error('Unexpected call');
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { store: new SessionStore(client, { challengeSecret: key }), calls };
}

test('refresh credentials use a fresh nonce, canonical authenticated generation and full-token digest', () => {
  const codec = new RefreshCredentials(key);
  const a = codec.issue(user, sid, 1);
  const b = codec.issue(user, sid, 1);
  assert.notEqual(a.token, b.token);
  assert.notEqual(a.reference.digest, b.reference.digest);
  assert.deepEqual(codec.parse(a.token), a.reference);
  assert.equal(
    a.reference.digest,
    createHash('sha256').update(a.token).digest('hex'),
  );
  assert.equal(
    codec.parse(codec.issue(user, sid, MAX_REFRESH_GENERATION).token)
      .generation,
    MAX_REFRESH_GENERATION,
  );
  assert.deepEqual(Object.keys(a.reference).sort(), [
    'digest',
    'generation',
    'sessionId',
    'userId',
  ]);
});

test('malformed, tampered, wrong-key, non-canonical and out-of-range credentials are rejected', () => {
  const codec = new RefreshCredentials(key);
  const { token } = codec.issue(user, sid, 1);
  const parts = token.split('.');
  for (const [index, replacement] of [
    [0, 'r2'],
    [1, randomUUID()],
    [2, randomUUID()],
    [3, '2'],
    [3, '01'],
    [3, '0'],
    [3, '2147483648'],
    [3, '1e0'],
    [4, randomBytes(32).toString('base64url')],
    [5, randomBytes(32).toString('base64url')],
  ]) {
    const modified = [...parts];
    modified[index] = replacement;
    assert.equal(codec.parse(modified.join('.')), null);
  }
  for (const input of [
    undefined,
    null,
    {},
    token + '=',
    ' ' + token,
    token + '.x',
    'x'.repeat(201),
  ])
    assert.equal(codec.parse(input), null);
  assert.equal(new RefreshCredentials(randomBytes(32)).parse(token), null);
  for (const version of [0, -1, 1.5, Infinity, MAX_REFRESH_GENERATION + 1])
    assert.throws(() => codec.issue(user, sid, version));
  assert.throws(() => codec.issue('bad', sid, 1));
  assert.throws(() => new RefreshCredentials(Buffer.alloc(31)));
});

test('session keys are strictly identity-bound and share the user hash tag', () => {
  assert.equal(sessionEpochKey(user), `medcore:auth:epoch:{${user}}`);
  assert.equal(sessionKey(user, sid), `medcore:auth:rt:{${user}}:${sid}`);
  assert.notEqual(sessionKey(randomUUID(), sid), sessionKey(user, sid));
  assert.throws(() => sessionKey('injected:*', sid));
  assert.throws(() => sessionEpochKey('bad'));
});

test('creation sends only a credential digest and random epoch, with fixed seven-day expiry', async () => {
  const { store, calls } = recorder([validReply()]);
  const grant = await store.create(user);
  const metadata = grant.session;
  assert.equal(metadata.userId, user);
  assert.equal(metadata.deviceId, metadata.sessionId);
  assert.equal(metadata.familyId, metadata.sessionId);
  assert.equal(metadata.expiresAtMs - metadata.createdAtMs, lifetime);
  assert.equal(metadata.generation, 1);
  const parsed = new RefreshCredentials(key).parse(grant.refreshToken);
  assert.deepEqual(calls[0].keys, [
    sessionEpochKey(user),
    sessionKey(user, metadata.sessionId),
  ]);
  assert.deepEqual(calls[0].arguments.slice(0, 3), [
    'create',
    String(lifetime),
    String(MAX_REFRESH_GENERATION),
  ]);
  assert.equal(calls[0].arguments[4], parsed.digest);
  assert.ok(!JSON.stringify(calls[0].arguments).includes(grant.refreshToken));
  assert.ok(!JSON.stringify(metadata).includes(parsed.digest));
});

test('rotation preserves the family and sends current and next digests, not credentials', async () => {
  const { store, calls } = recorder([
    validReply(2),
    ['reuse-detected'],
    ['invalid'],
  ]);
  const old = new RefreshCredentials(key).issue(user, sid, 1);
  const result = await store.rotate(old.token);
  assert.equal(result.status, 'rotated');
  assert.equal(result.grant.session.sessionId, sid);
  assert.equal(result.grant.session.generation, 2);
  assert.equal(result.grant.session.expiresAtMs, fixedTime + lifetime);
  assert.notEqual(result.grant.refreshToken, old.token);
  const next = new RefreshCredentials(key).parse(result.grant.refreshToken);
  assert.deepEqual(calls[0].arguments.slice(3), [
    '1',
    old.reference.digest,
    next.digest,
  ]);
  assert.deepEqual(await store.rotate(old.token), {
    status: 'reuse-detected',
    userId: user,
    sessionId: sid,
  });
  assert.deepEqual(await store.rotate(result.grant.refreshToken), {
    status: 'invalid',
  });
});

test('invalid credentials and malformed references never invoke a Redis write', async () => {
  const { store, calls } = recorder([]);
  assert.deepEqual(await store.rotate('invalid'), { status: 'invalid' });
  assert.equal(await store.revokeByRefresh('invalid'), false);
  assert.equal(await store.findActive('invalid', sid), null);
  assert.equal(await store.revokeSession(user, 'invalid'), false);
  await assert.rejects(store.create('invalid'));
  await assert.rejects(store.revokeAll('invalid'));
  assert.equal(calls.length, 0);
});

test('session inspection and revocation use the scoped key and reject missing state', async () => {
  const { store, calls } = recorder([
    validReply(),
    ['invalid'],
    ['ok'],
    ['invalid'],
    ['ok'],
    ['ok'],
  ]);
  assert.equal((await store.findActive(user, sid)).sessionId, sid);
  assert.equal(await store.findActive(user, sid), null);
  assert.equal(await store.revokeSession(user, sid), true);
  assert.equal(await store.revokeSession(user, sid), false);
  const token = new RefreshCredentials(key).issue(user, sid, 1).token;
  assert.equal(await store.revokeByRefresh(token), true);
  await store.revokeAll(user);
  assert.deepEqual(
    calls.map((c) => c.arguments[0]),
    ['inspect', 'inspect', 'revoke', 'revoke', 'revoke_token', 'revoke_all'],
  );
  assert.deepEqual(calls.at(-1).keys, [sessionEpochKey(user)]);
});

test('dependency errors and unexpected replies fail closed without leaking diagnostics', async () => {
  for (const reply of [
    null,
    [],
    ['ok'],
    ['ok', 1],
    ['ok', '0', '1', '0', '1'],
    [
      'ok',
      String(fixedTime),
      String(fixedTime + lifetime + 1),
      String(fixedTime),
      '1',
    ],
    [
      'ok',
      String(fixedTime),
      String(fixedTime + lifetime),
      String(fixedTime),
      '0',
    ],
    new Error('credential-bearing metadata'),
  ]) {
    const { store } = recorder([reply]);
    await assert.rejects(store.findActive(user, sid), {
      message: 'Authentication session service unavailable',
    });
  }
  const { store } = recorder([new Error('secret')]);
  await assert.rejects(
    store.rotate(new RefreshCredentials(key).issue(user, sid, 1).token),
    { message: 'Authentication session service unavailable' },
  );
});
