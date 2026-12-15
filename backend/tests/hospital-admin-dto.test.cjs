require('reflect-metadata');
const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const {
  provisionDto,
  adminUpdateDto,
} = require('../dist/hospitals/admin-dto.js');
test('Nest DTO policy accepts canonical identity, rejects privilege injection, and requires explicit boolean actions', () => {
  const input = {
    name: ' Fictional Admin ',
    email: ' ADMIN@EXAMPLE.INVALID ',
    phone: '98765 43210',
  };
  assert.deepEqual(provisionDto(input), {
    name: 'Fictional Admin',
    email: 'admin@example.invalid',
    phone: '+919876543210',
  });
  assert.deepEqual(adminUpdateDto({ active: false }), { active: false });
  assert.deepEqual(adminUpdateDto({ phone: '' }), { phone: '' });
  for (const body of [
    { ...input, role: 'SUPER_ADMIN' },
    { ...input, password: 'x' },
    { ...input, emailVerifiedAt: 'x' },
    { ...input, hospitalId: 'x' },
    { ...input, phone: null },
  ])
    assert.throws(
      () => provisionDto(body),
      (e) => e.status === 400,
    );
  for (const body of [
    { active: 'true' },
    { active: true, phone: '' },
    { name: null },
    { email: 'x@x.invalid' },
    { active: null },
  ])
    assert.throws(
      () => adminUpdateDto(body),
      (e) => e.status === 400,
    );
});
