import test from 'node:test';
import assert from 'node:assert/strict';
import { loginSchema, recoverySchema, registrationSchema, resetSchema, verifySchema, resendSchema, phoneRequestSchema } from '../lib/auth-validation.ts';

const id = '12345678-1234-1234-1234-123456789abc';
const valid = { hospitalId: id, name: 'Fictional Patient', email: 'patient@example.test', dateOfBirth: '2000-02-29', sex: 'unknown', password: 'Sample123!', consent: true };
const registration = registrationSchema(new Date('2026-12-14T00:00:00Z'));

test('login preserves exact existing passwords without imposing new password composition', () => {
  const input = { email: ' Patient@example.test ', password: ' old<&> password ' };
  assert.deepEqual(loginSchema.parse(input), input);
  for (const password of ['', 'x\0x', 'é'.repeat(37), 'x'.repeat(73)]) assert.equal(loginSchema.safeParse({ ...input, password }).success, false);
  assert.equal(loginSchema.safeParse({ ...input, password: 'é'.repeat(36) }).success, true);
});
test('authentication rejects malformed emails and unknown fields without coercion', () => {
  for (const email of ['a..b@example.test', 'a@localhost', '.a@example.test', 'a@example.test\n<script>', 'a'.repeat(65) + '@example.test', 123, null]) {
    assert.equal(loginSchema.safeParse({ email, password: 'old' }).success, false);
    assert.equal(recoverySchema.safeParse({ email }).success, false);
  }
  assert.equal(recoverySchema.safeParse({ email: 'a@example.test', role: 'SUPER_ADMIN' }).success, false);
  assert.equal(loginSchema.safeParse({ email: 'a@example.test', password: 'old', hospitalId: id }).success, false);
});
test('registration checks dates, names, phone, sex, consent, scope and strong passwords', () => {
  assert.deepEqual(registration.parse(valid), valid);
  assert.deepEqual(registration.parse({ ...valid, name: "O'Neil & Family", phone: '+91 98765-43210' }), { ...valid, name: "O'Neil & Family", phone: '+91 98765-43210' });
  for (const change of [{ dateOfBirth: '2026-12-15' }, { dateOfBirth: '2001-02-29' }, { dateOfBirth: '1899-12-31' }, { name: '  ' }, { name: 'A\0B' }, { phone: '123' }, { sex: 'ADMIN' }, { consent: false }, { consent: 'true' }, { hospitalId: 'invalid' }, { password: 'weak' }, { role: 'SUPER_ADMIN' }]) {
    assert.equal(registration.safeParse({ ...valid, ...change }).success, false);
  }
});
test('reset requires the existing complete token format and new-password policy', () => {
  const token = `${id}.${'A'.repeat(43)}`;
  const input = { token, password: 'Sample1<&>!' };
  assert.deepEqual(resetSchema.parse(input), input);
  for (const bad of [{ token: 'secret' }, { token: token + 'A' }, { token: token + '\n' }, { password: 'weak' }, { password: 'a1!' + 'é'.repeat(35) }, { userId: id }]) assert.equal(resetSchema.safeParse({ ...input, ...bad }).success, false);
});
test('OTP and resend preserve leading zeroes and reject wrong types, scope and actions', () => {
  const input = { action: 'verify', challengeId: id, otp: '000012' };
  assert.deepEqual(verifySchema.parse(input), input);
  for (const bad of [{ otp: 12 }, { otp: '１２３４５６' }, { otp: '1234567' }, { otp: '000012\n' }, { challengeId: 'wrong' }, { action: 'resend' }, { phone: '+919876543210' }]) assert.equal(verifySchema.safeParse({ ...input, ...bad }).success, false);
  assert.equal(resendSchema.safeParse({ action: 'resend', challengeId: id }).success, true);
  assert.equal(resendSchema.safeParse({ action: 'resend', challengeId: id, otp: '000012' }).success, false);
});
test('phone challenge checks local and international phone formats without changing the value', () => {
  for (const phone of ['9876543210', '+91 98765-43210', '+12025550123']) {
    const input = { action: 'request', phone };
    assert.deepEqual(phoneRequestSchema.parse(input), input);
  }
  for (const phone of ['', '1234567890', '+00000000000', '+919876543210<script>']) assert.equal(phoneRequestSchema.safeParse({ action: 'request', phone }).success, false);
  assert.equal(phoneRequestSchema.safeParse({ action: 'request', phone: '+919876543210', challengeId: id }).success, false);
});
