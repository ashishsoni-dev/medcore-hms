import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOtp, passwordIssue } from '../lib/auth-preview.ts';

test('preview password policy accepts a compliant fictional password', () => {
  assert.equal(passwordIssue('Sample123!'), null);
});

test('preview password policy rejects weak or overlong passwords', () => {
  for (const password of [
    'short1!',
    'abcdefgh',
    'abcdefg1',
    '1234567!',
    'a1!' + 'é'.repeat(35),
  ]) {
    assert.notEqual(passwordIssue(password), null);
  }
});

test('OTP preview accepts only six ASCII digits and preserves leading zeroes', () => {
  assert.equal(normalizeOtp('01x23-4567'), '012345');
  assert.equal(normalizeOtp('000012'), '000012');
  assert.equal(normalizeOtp('abc'), '');
});
