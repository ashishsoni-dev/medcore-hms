const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { verifyHostedRuntime } = require('../dist/hosted-runtime-policy.js');
function fixture({ role = 'medcore_app', restricted = true, valid = true, eviction = 'noeviction' } = {}) {
  const clinicalKey = randomBytes(32).toString('hex');
  const queries = [];
  const runtime = { clinicalKey, db: { async $transaction(work) {
    return work({ async $queryRaw(parts, ...values) {
      const sql = parts.join('?');
      queries.push(sql);
      if (sql.includes('FROM pg_roles')) { assert.deepEqual(values, []); return [{ username: role, restricted }]; }
      if (sql.includes('pgp_sym_decrypt')) { assert.deepEqual(values, [clinicalKey]); return [{ valid }]; }
      throw new Error('Unexpected startup query');
    } });
  } }, redis: { async info(section) { assert.equal(section, 'memory'); return `# Memory\r\nmaxmemory_policy:${eviction}\r\n`; } } };
  return { runtime, queries };
}
test('hosted startup verifies the restricted account, encrypted seed and no-eviction Redis', async () => {
  const f = fixture();
  await verifyHostedRuntime(f.runtime);
  assert.equal(f.queries.length, 2);
  assert.ok(f.queries.every(sql => sql.trim().startsWith('SELECT')));
  assert.ok(f.queries.every(sql => !sql.includes(f.runtime.clinicalKey)));
});
test('hosted startup refuses owner and privileged runtime accounts before querying clinical data', async () => {
  for (const override of [{ role: 'postgres' }, { restricted: false }]) {
    const f = fixture(override);
    await assert.rejects(verifyHostedRuntime(f.runtime), /Restricted runtime role/);
    assert.equal(f.queries.length, 1);
  }
});
test('hosted startup refuses missing keys, unverified seed or unsafe eviction', async () => {
  const f = fixture();
  await assert.rejects(verifyHostedRuntime({ ...f.runtime, clinicalKey: undefined }), /clinical key/);
  assert.equal(f.queries.length, 0);
  await assert.rejects(verifyHostedRuntime(fixture({ valid: false }).runtime), /seed encryption/);
  await assert.rejects(verifyHostedRuntime(fixture({ eviction: 'allkeys-lru' }).runtime), /eviction policy/);
});
