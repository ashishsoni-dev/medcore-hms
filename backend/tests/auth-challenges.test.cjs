const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const {
  registrationInput,
  normalizeEmail,
  normalizePhone,
  validDateOfBirth,
} = require('../dist/auth/account-input.js');
const {
  challengeDigest,
  newOpaqueSecret,
} = require('../dist/auth/auth-secrets.js');
const {
  challengeLifetime,
  contactDigest,
  canIssueChallenge,
  decideChallenge,
  RECOVERY_RESPONSE,
} = require('../dist/auth/challenge-policy.js');
const { AccountChallenges } = require('../dist/auth/account-challenges.js');

const key = randomBytes(32);
const user = randomUUID();
const challengeId = randomUUID();
const now = new Date('2026-12-10T12:00:00.000Z');
const email = 'patient@example.invalid';
const otp = '012345';
const base = {
  id: challengeId,
  userId: user,
  purpose: 'EMAIL_VERIFICATION',
  secretDigest: challengeDigest(key, 'EMAIL_VERIFICATION', challengeId, otp),
  contactDigest: contactDigest(key, user, 'EMAIL_VERIFICATION', email),
  createdAt: new Date(now.getTime() - 1000),
  expiresAt: new Date(now.getTime() + 599000),
  attempts: 0,
  consumedAt: null,
};
const input = {
  name: ' Fictional Patient ',
  email: ' Patient@Example.Invalid ',
  phone: '98765 43210',
  dateOfBirth: '2000-02-29',
  sex: 'unknown',
  hospitalId: randomUUID(),
  password: 'Example-test9!',
  consent: true,
};
const decide = (row = base, secret = otp, attempts = 0) =>
  decideChallenge(
    row,
    key,
    user,
    'EMAIL_VERIFICATION',
    email,
    secret,
    now,
    attempts,
  );

test('registration only accepts the patient fields, canonical contact data and explicit consent', () => {
  const parsed = registrationInput(input, now);
  assert.ok(parsed);
  assert.equal(parsed.name, 'Fictional Patient');
  assert.equal(parsed.email, email);
  assert.equal(parsed.phone, '+919876543210');
  assert.ok(parsed.password === input.password);
  for (const extra of [
    { role: 'SUPER_ADMIN' },
    { roleCode: 'HOSPITAL_ADMIN' },
    { patientId: randomUUID() },
    { active: true },
    { emailVerifiedAt: now },
  ])
    assert.equal(registrationInput({ ...input, ...extra }, now), null);
  for (const change of [
    { consent: false },
    { name: '\n' },
    { hospitalId: 'bad' },
    { password: 'short' },
    { sex: 'bad' },
    { phone: 'abc' },
    { dateOfBirth: '2027-01-01' },
  ])
    assert.equal(registrationInput({ ...input, ...change }, now), null);
  assert.equal(registrationInput({ ...input, phone: '' }, now).phone, null);
});

test('email, phone and calendar validation reject invalid and ambiguous input', () => {
  assert.equal(
    normalizeEmail(' A.B+test@Example.Invalid '),
    'a.b+test@example.invalid',
  );
  for (const value of [
    'x..y@a.invalid',
    'x@-a.invalid',
    'x@a',
    'x@y.invalid\nhello',
    'x@a..invalid',
    'x'.repeat(65) + '@a.invalid',
  ])
    assert.equal(normalizeEmail(value), null);
  assert.equal(normalizePhone('+1 (202) 555-0100'), '+12025550100');
  assert.equal(normalizePhone('1234567890'), null);
  assert.ok(validDateOfBirth('2000-02-29', '2026-12-10'));
  assert.equal(validDateOfBirth('2001-02-29', '2026-12-10'), false);
  assert.equal(validDateOfBirth('2026-12-11', '2026-12-10'), false);
});

test('challenge lifetimes, resend cooldown, and rolling issue and attempt limits', () => {
  assert.equal(challengeLifetime('EMAIL_VERIFICATION'), 600);
  assert.equal(challengeLifetime('PHONE_VERIFICATION'), 600);
  assert.equal(challengeLifetime('PASSWORD_RESET'), 1800);
  assert.ok(canIssueChallenge({ count: 0, attempts: 0, latestAt: null }, now));
  assert.ok(
    canIssueChallenge(
      { count: 4, attempts: 4, latestAt: new Date(+now - 60000) },
      now,
    ),
  );
  for (const budget of [
    { count: 5, attempts: 0, latestAt: null },
    { count: 1, attempts: 5, latestAt: null },
    { count: 1, attempts: 0, latestAt: new Date(+now - 59999) },
  ])
    assert.equal(canIssueChallenge(budget, now), false);
});

test('valid OTPs preserve leading zeroes and wrong valid-format OTPs count as attempts', () => {
  assert.equal(decide(), 'consume');
  assert.equal(decide(base, '654321'), 'wrong');
  assert.equal(decide(base, '12345'), 'reject');
  assert.equal(decide(base, 12345), 'reject');
});

test('consumed, expired, exhausted, cross-purpose, cross-user and changed-contact challenges fail closed', () => {
  for (const row of [
    { ...base, consumedAt: now },
    { ...base, expiresAt: now },
    { ...base, attempts: 5 },
    { ...base, userId: randomUUID() },
    { ...base, purpose: 'PHONE_VERIFICATION' },
    {
      ...base,
      contactDigest: contactDigest(
        key,
        user,
        'EMAIL_VERIFICATION',
        'other@example.invalid',
      ),
    },
  ])
    assert.equal(decide(row), 'reject');
  assert.equal(decide(base, otp, 5), 'reject');
  assert.equal(
    decideChallenge(
      base,
      randomBytes(32),
      user,
      'EMAIL_VERIFICATION',
      email,
      otp,
      now,
      0,
    ),
    'reject',
  );
});

test('reset challenges use opaque 256-bit tokens bound to the exact account and purpose', () => {
  const secret = newOpaqueSecret();
  const purpose = 'PASSWORD_RESET';
  const reset = {
    ...base,
    purpose,
    secretDigest: challengeDigest(key, purpose, challengeId, secret),
    contactDigest: contactDigest(key, user, purpose, email),
  };
  assert.equal(
    decideChallenge(reset, key, user, purpose, email, secret, now, 0),
    'consume',
  );
  assert.equal(
    decideChallenge(
      reset,
      key,
      user,
      purpose,
      email,
      newOpaqueSecret(),
      now,
      0,
    ),
    'wrong',
  );
  assert.equal(
    decideChallenge(reset, key, user, purpose, email, otp, now, 0),
    'reject',
  );
  assert.notEqual(reset.contactDigest, base.contactDigest);
});

test('invalid inputs never access database, bcrypt, or session revocation', async () => {
  let touched = 0;
  const fail = async () => {
    touched++;
    throw new Error('unexpected');
  };
  const service = new AccountChallenges({ $transaction: fail }, key, fail, {
    revokeAll: fail,
  });
  assert.equal(await service.register({ ...input, roleCode: 'DOCTOR' }), null);
  assert.equal(await service.verifyEmail(challengeId, 'bad'), false);
  assert.equal(await service.verifyPhone('bad', challengeId, otp), false);
  assert.equal(await service.resend(challengeId, 'PHONE_VERIFICATION'), null);
  assert.equal(
    await service.resetPassword(challengeId, otp, input.password),
    false,
  );
  assert.deepEqual(await service.forgotPassword('bad'), {
    message: RECOVERY_RESPONSE,
    delivery: null,
  });
  assert.equal(touched, 0);
});

test('unknown accounts receive the same generic recovery message and dependency errors are sanitized', async () => {
  const service = new AccountChallenges(
    {
      async $transaction(work) {
        return work({
          async $queryRaw() {
            return [];
          },
        });
      },
    },
    key,
    async () => '',
    { async revokeAll() {} },
  );
  assert.deepEqual(await service.forgotPassword(email), {
    message: RECOVERY_RESPONSE,
    delivery: null,
  });
  const broken = new AccountChallenges(
    {
      async $transaction() {
        throw new Error('private database details');
      },
    },
    key,
    async () => '',
    { async revokeAll() {} },
  );
  await assert.rejects(broken.forgotPassword(email), {
    message: 'Authentication account operation failed',
  });
});
