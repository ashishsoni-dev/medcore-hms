const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const {
  CsrfPolicy,
  readCookie,
  authCookie,
  cookieNames,
  bearer,
  isJson,
  CSRF_SECONDS,
} = require('../dist/auth/http-policy.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const { LocalDelivery } = require('../dist/auth/local-delivery.js');
const { roleGrants, ROLES } = require('../dist/auth/role-grants.js');
const cfg = () => ({
  mode: 'development',
  csrfSecret: randomBytes(32),
  challengeSecret: randomBytes(32),
  jwtSecret: randomBytes(32),
  allowedOrigin: 'http://127.0.0.1:3000',
  redisUrl: 'unused',
});
const cookie = (value) => value.split(';')[0];

test('CSRF is signed, bound to flow, exact origin and expiry', () => {
  const config = cfg(),
    policy = new CsrfPolicy(config),
    issued = policy.issue({}, 100000);
  const headers = {
    cookie: cookie(issued.cookie),
    origin: config.allowedOrigin,
    'x-csrf-token': issued.token,
  };
  assert.equal(policy.valid(headers, 100000), true);
  assert.equal(policy.valid(headers, 100000 + CSRF_SECONDS), false);
  assert.equal(policy.valid(headers, 99999), false);
  assert.equal(
    policy.valid({ ...headers, origin: 'http://localhost:3000' }, 100000),
    false,
  );
  assert.equal(policy.valid({ ...headers, origin: undefined }, 100000), false);
  assert.equal(
    policy.valid(
      { ...headers, cookie: cookie(policy.issue({}, 100000).cookie) },
      100000,
    ),
    false,
  );
  assert.equal(
    policy.valid(
      { ...headers, 'x-csrf-token': issued.token.slice(0, -2) + 'aa' },
      100000,
    ),
    false,
  );
  assert.equal(
    policy.valid({ ...headers, 'x-csrf-token': [issued.token] }, 100000),
    false,
  );
  assert.equal(new CsrfPolicy(cfg()).valid(headers, 100000), false);
});
test('CSRF binds to authenticated refresh family and survives rotation only within that family', () => {
  const config = cfg(),
    policy = new CsrfPolicy(config),
    creds = new RefreshCredentials(config.challengeSecret),
    user = randomUUID(),
    sid = randomUUID();
  const names = cookieNames(config);
  const a = creds.issue(user, sid, 1).token,
    b = creds.issue(user, sid, 2).token,
    c = creds.issue(user, randomUUID(), 1).token;
  const anonymous = policy.issue({}, 100000),
    base = {
      origin: config.allowedOrigin,
      cookie: cookie(anonymous.cookie),
      'x-csrf-token': anonymous.token,
    };
  const withToken = (t) => `${base.cookie}; ${names.refresh}=${t}`;
  assert.equal(policy.valid({ ...base, cookie: withToken(a) }, 100000), false);
  const bound = policy.issue({ cookie: withToken(a) }, 100000);
  const headers = {
    ...base,
    cookie: withToken(a),
    'x-csrf-token': bound.token,
  };
  assert.equal(policy.valid(headers, 100000), true);
  assert.equal(
    policy.valid({ ...headers, cookie: withToken(b) }, 100000),
    true,
  );
  assert.equal(
    policy.valid({ ...headers, cookie: withToken(c) }, 100000),
    false,
  );
  assert.equal(
    policy.valid({ ...headers, cookie: base.cookie }, 100000),
    false,
  );
});
test('cookies are host-only, HttpOnly, Strict, with production Secure prefix and safe clearing', () => {
  const config = cfg(),
    prod = { ...config, mode: 'production' };
  const dev = authCookie(config, cookieNames(config).refresh, 'abc', 42);
  assert.match(dev, /Path=\/; Max-Age=42; HttpOnly; SameSite=Strict$/);
  assert.doesNotMatch(dev, /Domain=|Secure/);
  const secure = authCookie(prod, cookieNames(prod).refresh, 'abc', 42);
  assert.match(
    secure,
    /^__Host-medcore_refresh=abc;.*SameSite=Strict; Secure$/,
  );
  assert.match(authCookie(prod, cookieNames(prod).refresh, '', 0), /Max-Age=0/);
  assert.throws(() =>
    authCookie(config, cookieNames(config).refresh, 'a; Secure', 42),
  );
  assert.throws(() => authCookie(config, 'other', 'abc', 42));
});
test('ambiguous cookies, bearer and content types fail closed', () => {
  assert.equal(readCookie({ cookie: 'a=1; a=2' }, 'a'), null);
  assert.equal(readCookie({ cookie: ['a=1'] }, 'a'), null);
  assert.equal(readCookie({ cookie: 'a=%20' }, 'a'), null);
  assert.equal(readCookie({ cookie: 'b=2; a=one.two' }, 'a'), 'one.two');
  assert.equal(bearer({ authorization: 'Bearer a.b.c' }), 'a.b.c');
  for (const x of [
    'Bearer a.b.c, Bearer d.e.f',
    'Bearer a.b.c\n',
    'Basic a.b.c',
  ])
    assert.equal(bearer({ authorization: x }), null);
  assert.equal(
    isJson({ 'content-type': 'application/json; charset=utf-8' }),
    true,
  );
  assert.equal(isJson({ 'content-type': 'text/plain' }), false);
});
function fakeRedis() {
  const values = new Map();
  return {
    values,
    async get(k) {
      return values.get(k) ?? null;
    },
    async eval(_script, { keys, arguments: args }) {
      const old = values.get(keys[0]);
      if (!old || Number(old.slice(0, 13)) <= Number(args[0]))
        values.set(keys[0], args[1]);
      return 1;
    },
  };
}
test('development inbox encrypts secrets, binds address/purpose and rejects altered ciphertext', async () => {
  const config = cfg(),
    redis = fakeRedis(),
    mail = new LocalDelivery(config, redis),
    e = {
      challengeId: randomUUID(),
      purpose: 'EMAIL_VERIFICATION',
      contact: 'test@example.invalid',
      secret: '001234',
      expiresAt: new Date(Date.now() + 600000),
    };
  await mail.send(e);
  const key = mail.mailbox(e.purpose, e.contact),
    value = redis.values.get(key);
  assert.doesNotMatch(key, /test@example/);
  assert.ok(
    !value.includes(e.contact) &&
      !value.includes(e.secret) &&
      !value.includes(e.challengeId),
  );
  assert.deepEqual(await mail.read(e.purpose, e.contact), e);
  assert.equal(await mail.read('PASSWORD_RESET', e.contact), null);
  assert.equal(await mail.read(e.purpose, 'other@example.invalid'), null);
  const parts = value.split('.');
  parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  redis.values.set(key, parts.join('.'));
  assert.equal(await mail.read(e.purpose, e.contact), null);
  for (const mode of ['test', 'production'])
    await assert.rejects(new LocalDelivery({ ...config, mode }, redis).send(e));
});
test('expired inbox and delayed older delivery do not replace valid latest envelope', async () => {
  const redis = fakeRedis(),
    mail = new LocalDelivery(cfg(), redis),
    e = {
      challengeId: randomUUID(),
      purpose: 'PHONE_VERIFICATION',
      contact: '+12025550100',
      secret: '112233',
      expiresAt: new Date(Date.now() + 500000),
    };
  await mail.send(e);
  await mail.send({
    ...e,
    challengeId: randomUUID(),
    secret: '332211',
    expiresAt: new Date(e.expiresAt.getTime() - 1000),
  });
  assert.deepEqual(await mail.read(e.purpose, e.contact), e);
  await assert.rejects(
    mail.send({ ...e, expiresAt: new Date(Date.now() - 1000) }),
  );
});
test('nine role grants remain distinct and lab approval requires explicit grant', () => {
  assert.equal(ROLES.length, 9);
  for (const role of ROLES) {
    const grants = roleGrants(role, false);
    assert.ok(grants.includes('GET /auth/me'));
    assert.equal(new Set(grants).size, grants.length);
    assert.ok(!grants.includes('lab:approve'));
  }
  assert.ok(!roleGrants('SUPER_ADMIN', true).includes('POST /medical-records'));
  assert.ok(!roleGrants('PATIENT', true).includes('GET /staff'));
  assert.ok(
    !roleGrants('LAB_TECHNICIAN', false).includes(
      'POST /lab-orders/:id/review',
    ),
  );
  assert.ok(
    roleGrants('LAB_TECHNICIAN', true).includes('POST /lab-orders/:id/review'),
  );
  assert.ok(roleGrants('LAB_TECHNICIAN', true).includes('lab:approve'));
});

test('hosted demo OTP and recovery remain encrypted in the private operator inbox and cannot be enabled in test mode',async()=>{
  const redis=fakeRedis(), config={...cfg(),mode:'production',hostedDemoDelivery:true};
  const mail=new LocalDelivery(config,redis);
  const e={challengeId:randomUUID(),purpose:'EMAIL_VERIFICATION',contact:'fixture@example.invalid',secret:'103927',expiresAt:new Date(Date.now()+500000)};
  await mail.send(e);assert.deepEqual(await mail.read(e.purpose,e.contact),e);
  assert.equal(await mail.read(e.purpose,'other@example.invalid'),null);
  assert.ok(![...redis.values.values()].some(value=>value.includes(e.secret)||value.includes(e.contact)));
  await assert.rejects(new LocalDelivery({...config,hostedDemoDelivery:undefined},redis).read(e.purpose,e.contact));
  await assert.rejects(new LocalDelivery({...config,mode:'test'},redis).send(e));
});
