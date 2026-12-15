const assert = require('node:assert/strict');
const test = require('./unit-runner.cjs');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { authBrevoMailer, brevoMailer } = require('../dist/notifications/brevo-email.js');
const { deliveryTransports } = require('../dist/notifications/delivery-providers.js');
const { LocalDelivery } = require('../dist/auth/local-delivery.js');
const { notificationSubject, notificationText, receiptSubject, receiptText } = require('../dist/notifications/delivery-templates.js');
// Fictional values and injected fetch only. No test contacts a provider.
const email = 'approved@example.com', sender = 'sender@example.com', key = 'fixture-not-a-real-api-key-123456789';
const env = { AUTH_EMAIL_PROVIDER: 'brevo', AUTH_EXTERNAL_ACTIVATION: 'approved-demo', NOTIFICATION_EMAIL_PROVIDER: 'brevo', NOTIFICATION_EXTERNAL_ACTIVATION: 'approved-demo', BREVO_API_KEY: key, BREVO_FROM_EMAIL: sender, BREVO_ALLOWED_RECIPIENTS: email };
const messageId = '<202612151204.35780259851@relay.example.com>';
const ref = 'brevo-' + createHash('sha256').update(messageId).digest('hex');
const reply = (status = 201, value = { messageId }, contentType = 'application/json') => new Response(JSON.stringify(value), { status, headers: { 'content-type': contentType } });
const noNetwork = () => assert.fail('unexpected provider request');
function fixture(handler = () => reply()) {
  const calls = [];
  const request = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
  const mailer = brevoMailer(env, request);
  return { mailer, request, calls };
}
function config(mode = 'production', hostedDemoDelivery = true) {
  return { mode, hostedDemoDelivery, challengeSecret: randomBytes(32), jwtSecret: randomBytes(32), csrfSecret: randomBytes(32), redisUrl: 'unused', allowedOrigin: 'https://example.com' };
}
function redisFixture() {
  const stored = new Map();
  return { stored, redis: { get: async key => stored.get(key) ?? null, eval: async (_script, { keys, arguments: args }) => { stored.set(keys[0], args[1]); return 1; } } };
}
const envelope = (purpose = 'EMAIL_VERIFICATION', contact = email) => ({ challengeId: randomUUID(), purpose, contact, secret: ['PASSWORD_RESET','STAFF_INVITATION'].includes(purpose) ? randomBytes(32).toString('base64url') : '012345', expiresAt: new Date(Date.now() + 300000) });

test('Brevo defaults offline and only activates explicitly in production with valid exact recipient configuration', () => {
  assert.equal(authBrevoMailer('development', { BREVO_API_KEY: key }, noNetwork), undefined);
  assert.equal(authBrevoMailer('production', {}, noNetwork), undefined);
  assert.throws(() => authBrevoMailer('development', env, noNetwork));
  assert.throws(() => authBrevoMailer('test', env, noNetwork));
  assert.throws(() => authBrevoMailer('production', { ...env, AUTH_EXTERNAL_ACTIVATION: undefined }, noNetwork));
  assert.throws(() => authBrevoMailer('production', { ...env, AUTH_EMAIL_PROVIDER: 'unknown' }, noNetwork));
  for (const override of [{ BREVO_API_KEY: undefined }, { BREVO_API_KEY: 'bad\r\nkey' }, { BREVO_FROM_EMAIL: 'a@example.invalid' }, { BREVO_FROM_EMAIL: 'Sender <sender@example.com>' }, { BREVO_ALLOWED_RECIPIENTS: '' }, { BREVO_ALLOWED_RECIPIENTS: '*@example.com' }, { BREVO_ALLOWED_RECIPIENTS: 'a@example.invalid' }, { BREVO_ALLOWED_RECIPIENTS: email + ',' + email }, { BREVO_ALLOWED_RECIPIENTS: 'APPROVED@example.com' }, { BREVO_ALLOWED_RECIPIENTS: Array.from({ length: 21 }, (_, i) => `demo${i}@example.com`).join(',') }]) {
    assert.throws(() => brevoMailer({ ...env, ...override }, noNetwork), { message: 'Invalid Brevo email configuration' });
  }
  assert.throws(() => deliveryTransports('development', env, noNetwork));
  assert.throws(() => deliveryTransports('production', { ...env, NOTIFICATION_EXTERNAL_ACTIVATION: undefined }, noNetwork));
  assert.deepEqual(deliveryTransports('production', { BREVO_API_KEY: key }, noNetwork), {});
});

test('Brevo uses fixed HTTPS endpoint, exact one-recipient plain-text payload and hashed acceptance reference', async () => {
  const f = fixture();
  assert.equal(await f.mailer.send(email, notificationSubject, notificationText), ref);
  assert.equal(f.calls.length, 1);
  const [{ url, init }] = f.calls;
  assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers['api-key'], key);
  assert.deepEqual(JSON.parse(init.body), { sender: { name: 'MedCore HMS', email: sender }, to: [{ email }], subject: notificationSubject, textContent: notificationText });
  assert.ok(!JSON.stringify(JSON.parse(init.body)).includes(key));
  assert.equal(await f.mailer.send('other@example.com', notificationSubject, notificationText), null);
  assert.equal(await f.mailer.send(email, 'Invalid\nsubject', notificationText), null);
  assert.equal(await f.mailer.send(email, notificationSubject, 'x'.repeat(2001)), null);
  assert.equal(await f.mailer.send(email, notificationSubject, 'x\u0000'), null);
  assert.equal(f.calls.length, 1);
});

test('provider failures and ambiguous or oversized responses never retry and never expose provider diagnostics', async () => {
  for (const handler of [() => reply(429), () => reply(500), () => reply(401), () => reply(200), () => reply(201, {}), () => reply(201, { messageId: 'unsafe\nvalue' }), () => reply(201, { messageId, data: 'x'.repeat(17000) }), () => reply(201, { messageId }, 'text/html'), () => new Response('not json', { status: 201, headers: { 'content-type': 'application/json' } }), () => { throw new Error(key); }]) {
    const f = fixture(handler);
    assert.equal(await f.mailer.send(email, notificationSubject, notificationText), null);
    assert.equal(f.calls.length, 1);
  }
});

test('auth OTP, recovery and invitation use only approved addresses, exact secrets and UTC expiration without writing provider secrets to the local inbox', async () => {
  const f = fixture(), { redis, stored } = redisFixture();
  const delivery = new LocalDelivery(config(), redis, f.mailer);
  for (const purpose of ['EMAIL_VERIFICATION','PASSWORD_RESET','STAFF_INVITATION']) {
    const e = envelope(purpose);
    assert.equal(delivery.method(purpose, email), 'QUEUED');
    await delivery.send(e);
    const body = JSON.parse(f.calls.at(-1).init.body);
    assert.ok(body.textContent.includes(e.expiresAt.toISOString()));
    assert.ok(body.textContent.includes(purpose === 'EMAIL_VERIFICATION' ? `Verification code: ${e.secret}` : `${e.challengeId}.${e.secret}`));
    assert.deepEqual(body.to, [{ email }]);
    await assert.rejects(delivery.read(purpose, email));
  }
  assert.equal(stored.size, 0);
  assert.equal(delivery.method('EMAIL_VERIFICATION','other@example.com'), null);
  await assert.rejects(delivery.send(envelope('EMAIL_VERIFICATION','other@example.com')));
  await assert.rejects(delivery.send({ ...envelope(), secret: 'bad' }));
  await assert.rejects(delivery.send({ ...envelope(), purpose: 'UNKNOWN' }));
  await assert.rejects(delivery.send({ ...envelope(), expiresAt: new Date(0) }));
  assert.equal(f.calls.length, 3);
});

test('offline and explicit hosted fictional challenges retain encrypted local delivery, with no network or external fallback', async () => {
  const f = fixture(() => reply(500)), { redis, stored } = redisFixture();
  const delivery = new LocalDelivery(config(), redis, f.mailer);
  for (const e of [envelope('EMAIL_VERIFICATION','demo@example.invalid'), envelope('PHONE_VERIFICATION','+12025550123')]) {
    assert.equal(delivery.method(e.purpose,e.contact), 'LOCAL_RESTRICTED');
    await delivery.send(e);
    assert.deepEqual(await delivery.read(e.purpose,e.contact), e);
    assert.ok(![...stored.values()].join('').includes(e.secret));
  }
  assert.equal(f.calls.length,0);
  await assert.rejects(delivery.send(envelope()), { message: 'Email delivery unavailable' });
  assert.equal(f.calls.length,1);
  assert.equal(stored.size,2);
  const offline = new LocalDelivery(config('development'),redis);
  const e = envelope(); await offline.send(e); assert.deepEqual(await offline.read(e.purpose,e.contact),e);
  assert.throws(() => new LocalDelivery(config('development'),redis,f.mailer));
  const disabled = new LocalDelivery(config('production',false),redis,f.mailer);
  assert.equal(disabled.method('PHONE_VERIFICATION'),null);
  assert.equal(disabled.method('EMAIL_VERIFICATION','demo@example.invalid'),null);
});

test('notification adapter keeps existing template boundaries and treats rejected Brevo sends as terminal', async () => {
  const f = fixture(), { EMAIL } = deliveryTransports('production', env, f.request);
  const e = { id: randomUUID(), channel: 'EMAIL', to: email, subject: notificationSubject, text: notificationText };
  assert.deepEqual(await EMAIL(e), { status: 'accepted', reference: ref });
  assert.deepEqual(await EMAIL({ ...e, subject: receiptSubject, text: receiptText('INV-demo','100.00','CASH','2026-12-15T12:00:00.000Z') }), { status: 'accepted', reference: ref });
  for (const invalid of [{ ...e, to: 'other@example.com' }, { ...e, to: 'demo@example.invalid' }, { ...e, channel: 'SMS' }, { ...e, id: 'invalid' }, { ...e, text: 'raw clinical content' }, { ...e, patientId: 'private' }]) assert.deepEqual(await EMAIL(invalid),{ status: 'rejected' });
  assert.equal(f.calls.length,2);
  const failed = fixture(() => reply(429));
  assert.deepEqual(await deliveryTransports('production',env,failed.request).EMAIL(e),{status:'rejected'});
  assert.equal(failed.calls.length,1);
});
