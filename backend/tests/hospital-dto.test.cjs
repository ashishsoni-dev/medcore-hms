require('reflect-metadata');
const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { hospitalDto } = require('../dist/hospitals/hospital-dto.js');
const address = {
  line1: 'Demo lane',
  city: 'Demo City',
  state: 'Demo State',
  postalCode: '000000',
  country: 'India',
};
test('nested DTO allows only canonical writable fields, accepts omitted optional line and disallows implicit conversion', () => {
  assert.deepEqual(hospitalDto({ name: ' Demo ', address }, false), {
    name: 'Demo',
    address,
  });
  assert.deepEqual(hospitalDto({ name: 'Updated' }, true), { name: 'Updated' });
  for (const body of [
    { name: 'Demo', address: { ...address, city: 1 } },
    { name: 'Demo', address: { ...address, role: 'SUPER_ADMIN' } },
    { name: 'Demo', address: { ...address, line2: null } },
    { name: 'Demo', address: { ...address, constructor: {} } },
    { name: 'Demo', address, status: 'VERIFIED' },
  ])
    assert.throws(
      () => hospitalDto(body, false),
      (e) => e.status === 400,
    );
});
