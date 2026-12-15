const test = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { failedJobSnapshot } = require('./queue-check-helpers.cjs');

// Reproduce the interleaving without a timing-dependent sleep or real Redis.
test('failed-job checks reload metadata after observing the terminal state', async () => {
  let failed = false, reads = 0;
  const id = 'invalid-payload';
  const queue = { getJob: async key => {
    assert.equal(key, id); reads++;
    return { id, failedReason: failed ? 'Invalid external notification job' : undefined,
      attemptsMade: failed ? 1 : 0, getState: async () => { failed = true; return 'failed'; } };
  } };
  const job = await failedJobSnapshot(queue, id);
  assert.equal(reads, 2);
  assert.equal(job.failedReason, 'Invalid external notification job');
  assert.equal(job.attemptsMade, 1);
});
test('missing or unfinished jobs remain pending and do not report a terminal snapshot', async () => {
  for (const state of ['active', 'waiting', 'delayed', 'completed', 'unknown']) {
    let reads = 0;
    assert.equal(await failedJobSnapshot({ getJob: async () => { reads++; return { id: 'job', getState: async () => state }; } }, 'job'), null);
    assert.equal(reads, 1);
  }
  assert.equal(await failedJobSnapshot({ getJob: async () => undefined }, 'job'), null);
});
test('terminal metadata remains authoritative; missing or mismatched retained jobs fail closed', async () => {
  const id = 'job', observed = { id, getState: async () => 'failed' };
  const read = fresh => { let calls = 0; return failedJobSnapshot({ getJob: async () => ++calls === 1 ? observed : fresh }, id); };
  const wrongReason = { id, failedReason: 'unexpected failure' };
  assert.equal(await read(wrongReason), wrongReason);
  await assert.rejects(read(undefined), /Terminal test job missing/);
  await assert.rejects(read({ id: 'different-job' }), /Terminal test job missing/);
});
