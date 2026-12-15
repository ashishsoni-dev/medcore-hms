const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const C = require('../dist/auth/auth-config.js');
const S = require('../dist/auth/auth-secrets.js');

function environment() {
  return {
    AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
    AUTH_CHALLENGE_SECRET: randomBytes(32).toString('hex'),
    AUTH_CSRF_SECRET: randomBytes(32).toString('hex'),
    AUTH_REDIS_URL: `redis://:${randomBytes(32).toString('hex')}@127.0.0.1:56380/0`,
    AUTH_ALLOWED_ORIGIN: 'http://127.0.0.1:3000',
  };
}

test('approved bcrypt, access/refresh lifetimes and both rate-limit policies', () => {
  assert.equal(C.BCRYPT_COST, 12);
  assert.equal(C.ACCESS_TOKEN_SECONDS, 900);
  assert.equal(C.REFRESH_TOKEN_SECONDS, 604800);
  assert.deepEqual(C.RATE_LIMITS, {
    auth: { limit: 100, windowSeconds: 900 },
    api: { limit: 1000, windowSeconds: 60 },
  });
  assert.equal(C.OTP_MAX_ATTEMPTS, 5);
});

test('valid configuration accepts independent 256-bit keys and the configured loopback origin', () => {
  const env = environment();
  const c = C.parseAuthConfig('development', env);
  assert.equal(c.jwtSecret.length, 32);
  assert.equal(c.challengeSecret.length, 32);
  assert.equal(c.csrfSecret.length, 32);
  assert.equal(c.allowedOrigin, env.AUTH_ALLOWED_ORIGIN);
  assert.equal(c.redisUrl, env.AUTH_REDIS_URL);
});

test('all missing settings, weak placeholders and reused secrets fail closed', () => {
  const env = environment();
  for (const key of C.AUTH_ENV_KEYS) {
    assert.throws(
      () => C.parseAuthConfig('development', { ...env, [key]: undefined }),
      /Missing or invalid/,
    );
  }
  assert.throws(
    () =>
      C.parseAuthConfig('development', {
        ...env,
        AUTH_JWT_SECRET: '0'.repeat(64),
      }),
    /AUTH_JWT_SECRET/,
  );
  assert.throws(
    () =>
      C.parseAuthConfig('development', {
        ...env,
        AUTH_CSRF_SECRET: env.AUTH_JWT_SECRET,
      }),
    /independent secrets/,
  );
  assert.throws(() => C.parseAuthConfig('invalid', env), /mode/);
});

test('unsafe development origins and Redis addresses are rejected without leaking credentials', () => {
  const env = environment();
  for (const origin of [
    'http://localhost:3000',
    '*',
    'http://127.0.0.1:3000/',
    'https://example.invalid',
    'http://127.0.0.1:3000/path',
  ]) {
    assert.throws(
      () =>
        C.parseAuthConfig('development', {
          ...env,
          AUTH_ALLOWED_ORIGIN: origin,
        }),
      /AUTH_ALLOWED_ORIGIN/,
    );
  }
  for (const url of [
    env.AUTH_REDIS_URL.replace('127.0.0.1', 'example.invalid'),
    'redis://127.0.0.1:56380/0',
    env.AUTH_REDIS_URL.replace('/0', '/1'),
    'not-a-url',
  ]) {
    assert.throws(
      () => C.parseAuthConfig('development', { ...env, AUTH_REDIS_URL: url }),
      (e) =>
        e.message ===
        'Missing or invalid authentication setting: AUTH_REDIS_URL',
    );
  }
});

test('production requires an HTTPS browser origin and authenticated TLS Redis', () => {
  const env = environment();
  assert.throws(() => C.parseAuthConfig('production', env));
  const secure = {
    ...env,
    AUTH_REDIS_URL: env.AUTH_REDIS_URL.replace('redis:', 'rediss:'),
    AUTH_ALLOWED_ORIGIN: 'https://hms.example.invalid',
  };
  assert.equal(
    C.parseAuthConfig('production', secure).allowedOrigin,
    secure.AUTH_ALLOWED_ORIGIN,
  );
  assert.throws(() =>
    C.parseAuthConfig('production', {
      ...secure,
      AUTH_ALLOWED_ORIGIN: 'http://hms.example.invalid',
    }),
  );
});

test('password policy preserves exact input and rejects weak, truncated or NUL-containing values', () => {
  assert.equal(S.passwordIssue('Fictional!123'), null);
  assert.equal(S.passwordIssue('A1!' + 'a'.repeat(69)), null);
  for (const password of [
    undefined,
    '',
    'abc',
    'LettersOnly!',
    '12345678!',
    'Fictional1',
    'Fictional!123\0',
    'A1!' + 'a'.repeat(70),
    'A1!' + '🙂'.repeat(18),
  ]) {
    assert.notEqual(S.passwordIssue(password), null);
  }
  assert.equal(S.isPasswordInput('legacy'), true);
  assert.equal(S.isPasswordInput(''), false);
});

test('generated OTPs preserve leading zeroes and opaque secrets have canonical 256-bit encoding', () => {
  for (let i = 0; i < 200; i++) assert.match(S.newOtp(), /^[0-9]{6}$/);
  const secrets = Array.from({ length: 32 }, S.newOpaqueSecret);
  assert.equal(new Set(secrets).size, 32);
  for (const secret of secrets) {
    assert.equal(S.isOpaqueSecret(secret), true);
    assert.equal(Buffer.from(secret, 'base64url').length, 32);
  }
  assert.equal(S.isOpaqueSecret('A'.repeat(42) + 'B'), false);
});

test('challenge HMAC is bound to key, challenge ID, purpose and exact secret', () => {
  const key = randomBytes(32),
    id = randomUUID();
  const digest = S.challengeDigest(key, 'EMAIL_VERIFICATION', id, '001234');
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(
    S.matchesChallenge(key, 'EMAIL_VERIFICATION', id, '001234', digest),
    true,
  );
  assert.equal(
    S.matchesChallenge(key, 'PHONE_VERIFICATION', id, '001234', digest),
    false,
  );
  assert.equal(
    S.matchesChallenge(
      key,
      'EMAIL_VERIFICATION',
      randomUUID(),
      '001234',
      digest,
    ),
    false,
  );
  assert.equal(
    S.matchesChallenge(
      randomBytes(32),
      'EMAIL_VERIFICATION',
      id,
      '001234',
      digest,
    ),
    false,
  );
  assert.equal(
    S.matchesChallenge(key, 'EMAIL_VERIFICATION', id, '001235', digest),
    false,
  );
  assert.equal(
    S.matchesChallenge(key, 'EMAIL_VERIFICATION', id, '1234', digest),
    false,
  );
  assert.equal(
    S.matchesChallenge(key, 'EMAIL_VERIFICATION', id, '001234', 'bad'),
    false,
  );
  const reset = S.newOpaqueSecret();
  const resetDigest = S.challengeDigest(key, 'PASSWORD_RESET', id, reset);
  assert.equal(
    S.matchesChallenge(key, 'PASSWORD_RESET', id, reset, resetDigest),
    true,
  );
  assert.throws(() => S.challengeDigest(key, 'PASSWORD_RESET', id, '123456'));
});

test('local configuration is generated once, follows actual Redis port, preserves database secrets and rejects conflicts', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const { parseEnv } = require('node:util');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'medcore-auth-test-'));
  try {
    const backend = path.join(dir, 'backend');
    const infra = path.join(dir, 'infra');
    const scripts = path.join(backend, 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(infra);
    const script = path.join(scripts, 'configure-auth.cjs');
    fs.copyFileSync(
      path.join(__dirname, '../scripts/configure-auth.cjs'),
      script,
    );
    const dbPath = path.join(backend, '.env');
    fs.writeFileSync(
      dbPath,
      'DATABASE_URL=fictional-placeholder\nAPP_DATABASE_URL=fictional-placeholder\n',
    );
    const before = fs.readFileSync(dbPath);
    const redisPassword = randomBytes(32).toString('hex');
    const infraPath = path.join(infra, '.env');
    fs.writeFileSync(
      infraPath,
      `MEDCORE_REDIS_PORT=56380\nMEDCORE_REDIS_PASSWORD=${redisPassword}\n`,
    );
    const infraBefore = fs.readFileSync(infraPath);
    const env = { ...process.env, NODE_ENV: 'development' };
    for (const key of C.AUTH_ENV_KEYS) delete env[key];
    const run = (changes = {}) =>
      spawnSync(process.execPath, [script], {
        env: { ...env, ...changes },
        encoding: 'utf8',
      });
    const file = path.join(backend, '.env.auth');
    const first = run();
    assert.equal(first.status, 0);
    const initial = fs.readFileSync(file);
    const parsed = parseEnv(initial.toString());
    assert.equal(
      C.parseAuthConfig('development', parsed).redisUrl,
      `redis://:${redisPassword}@127.0.0.1:56380/0`,
    );
    assert.equal(first.stdout.includes(redisPassword), false);
    for (const key of C.AUTH_ENV_KEYS)
      assert.equal(first.stdout.includes(parsed[key]), false);
    assert.equal(run().status, 0);
    assert.ok(initial.equals(fs.readFileSync(file)));
    assert.notEqual(
      run({ AUTH_JWT_SECRET: randomBytes(32).toString('hex') }).status,
      0,
    );
    assert.notEqual(run({ NODE_ENV: 'production' }).status, 0);
    assert.ok(before.equals(fs.readFileSync(dbPath)));
    assert.ok(infraBefore.equals(fs.readFileSync(infraPath)));
    fs.writeFileSync(
      infraPath,
      infraBefore.toString().replace('56380', '56381'),
    );
    assert.notEqual(run().status, 0);
    assert.ok(initial.equals(fs.readFileSync(file)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hosted authentication demonstration delivery is explicit and retains production transport requirements',()=>{
  const env=environment(), secure={...env,AUTH_REDIS_URL:env.AUTH_REDIS_URL.replace('redis:','rediss:'),AUTH_ALLOWED_ORIGIN:'https://hms.example.invalid'};
  assert.equal(C.parseAuthConfig('production',secure).hostedDemoDelivery,undefined);
  assert.equal(C.parseAuthConfig('production',{...secure,AUTH_DEMO_MODE:'true'}).hostedDemoDelivery,true);
  assert.equal(C.parseAuthConfig('production',{...secure,AUTH_DEMO_MODE:'false'}).hostedDemoDelivery,undefined);
  assert.throws(()=>C.parseAuthConfig('production',{...secure,AUTH_DEMO_MODE:'yes'}),/AUTH_DEMO_MODE/);
  assert.throws(()=>C.parseAuthConfig('production',{...env,AUTH_DEMO_MODE:'true'}));
  assert.throws(()=>C.parseAuthConfig('test',{...env,AUTH_DEMO_MODE:'true'}),/AUTH_DEMO_MODE/);
});
