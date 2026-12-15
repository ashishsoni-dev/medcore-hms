require('reflect-metadata');
const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  loginDto,
  registerDto,
  forgotDto,
  resetDto,
  verificationDto,
  emptyDto,
} = require('../dist/auth/auth-dto.js');
const { registrationInput } = require('../dist/auth/account-input.js');
const login = { email: 'fixture@example.invalid', password: 'Fictional1!' };
test('DTOs forbid unknown keys, conversion and prototype-shaped inputs', () => {
  assert.equal(loginDto(login).email, login.email);
  for (const value of [
    null,
    [],
    { ...login, role: 'SUPER_ADMIN' },
    { ...login, email: 1 },
    { ...login, password: true },
    JSON.parse('{"email":"a","password":"b","__proto__":{}}'),
    { ...login, constructor: 'fake' },
    Object.create(login),
  ])
    assert.throws(() => loginDto(value));
});
test('registration DTO remains compatible with existing strict patient policy', () => {
  const input = {
    ...login,
    hospitalId: randomUUID(),
    name: 'Fictional Patient',
    dateOfBirth: '2000-01-01',
    sex: 'unknown',
    consent: true,
  };
  assert.ok(registrationInput(registerDto(input)));
  assert.throws(() => registerDto({ ...input, roleCode: 'DOCTOR' }));
  assert.throws(() => registerDto({ ...input, consent: 'true' }));
  assert.equal(
    registrationInput(registerDto({ ...input, consent: false })),
    null,
  );
});
test('verification discriminator, reset and empty requests reject foreign fields', () => {
  const id = randomUUID();
  assert.equal(
    verificationDto({ action: 'verify', challengeId: id, otp: '001234' }, false)
      .otp,
    '001234',
  );
  assert.throws(() =>
    verificationDto({ action: 'verify', challengeId: id, otp: 1234 }, false),
  );
  assert.throws(() =>
    verificationDto({ action: 'request', phone: '+12025550100' }, false),
  );
  assert.throws(() =>
    verificationDto({ action: 'resend', challengeId: id, otp: '001234' }, true),
  );
  assert.throws(() => forgotDto({ ...login }));
  assert.throws(() => resetDto({ token: 'x', password: 'y', challengeId: id }));
  assert.throws(() => emptyDto({ refreshToken: 'x' }));
  assert.doesNotThrow(() => emptyDto({}));
});
