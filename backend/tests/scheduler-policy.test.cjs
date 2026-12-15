const assert = require('node:assert/strict');
const { test } = require('./unit-runner.cjs');
const { randomUUID } = require('node:crypto');
const { scheduledJobs, schedulerPrefix, scheduleFor, jobOptions, redisConnection, runScheduledJob } = require('../dist/notifications/scheduler-policy.js');

test('scheduler has fixed queues, minute reminder wakeups, nightly IST stock scans and bounded retry retention', () => {
  assert.deepEqual(scheduledJobs, ['reminders', 'low-stock', 'expiry']);
  assert.equal(schedulerPrefix, 'medcore:scheduled:v1');
  assert.deepEqual(scheduleFor('reminders'), { every: 60000 });
  for (const kind of ['low-stock', 'expiry']) assert.deepEqual(scheduleFor(kind), { pattern: '0 0 0 * * *', tz: 'Asia/Kolkata' });
  assert.equal(jobOptions.attempts, 3);
  assert.deepEqual(jobOptions.backoff, { type: 'exponential', delay: 5000 });
  assert.equal(jobOptions.removeOnComplete.count, 100);
  assert.equal(jobOptions.removeOnFail.count, 100);
});

test('queue connections preserve authenticated database and TLS and distinguish producer and blocking worker retry settings', () => {
  const url = 'redis://:fictional-password@127.0.0.1:56379/0';
  const producer = redisConnection(url, false);
  assert.equal(producer.host, '127.0.0.1');
  assert.equal(producer.port, 56379);
  assert.equal(producer.db, 0);
  assert.equal(producer.password, 'fictional-password');
  assert.equal(producer.maxRetriesPerRequest, 1);
  assert.equal(producer.enableOfflineQueue, false);
  assert.equal(producer.retryStrategy(), null);
  const worker = redisConnection('rediss://worker:fictional%40password@redis.example.invalid:6380/2', true);
  assert.equal(worker.username, 'worker');
  assert.equal(worker.password, 'fictional@password');
  assert.equal(worker.db, 2);
  assert.equal(worker.maxRetriesPerRequest, null);
  assert.deepEqual(worker.tls, { servername: 'redis.example.invalid', rejectUnauthorized: true });
  for (const invalid of ['redis://localhost/0', 'http://:secret@localhost/0', 'redis://:secret@localhost/abc', 'redis://:secret@localhost/0?x=y', 'redis://:secret@localhost/0#hash', 'redis://:secret@localhost/999999999999999999999', 'redis://:%ZZ@localhost/0']) {
    assert.throws(() => redisConnection(invalid, true), { message: 'Invalid scheduled worker Redis configuration' });
  }
});

test('queue payloads contain only the protocol version; unexpected jobs fail before database access', async () => {
  const denied = { $transaction: async () => assert.fail('No database access permitted') };
  for (const [kind, name, data] of [
    ['reminders', 'expiry', { version: 1 }], ['foreign', 'foreign', { version: 1 }],
    ['reminders', 'reminders', null], ['reminders', 'reminders', { version: 2 }],
    ['low-stock', 'low-stock', { version: 1, hospitalId: randomUUID() }],
    ['expiry', 'expiry', { version: '1' }], ['expiry', 'expiry', [1]],
  ]) await assert.rejects(runScheduledJob(denied, kind, name, data), { message: 'Invalid scheduled notification job' });
});

test('all queue jobs call only their existing database discovery functions and return a count', async () => {
  for (const kind of scheduledJobs) {
    const sql = [];
    const db = { $transaction: async fn => fn({ $queryRaw: async parts => { sql.push(parts.join('?')); return []; } }) };
    assert.equal(await runScheduledJob(db, kind, kind, { version: 1 }), 0);
    assert.equal(sql.length, 1);
    assert.match(sql[0], kind === 'reminders' ? /FROM "AppointmentReminder"/ : kind === 'low-stock' ? /FROM "Medicine" m/ : /FROM "MedicineBatch" b/);
  }
});

test('a full page advances the exact cursor and retries sanitize database failures without returning partial success', async () => {
  const hospitalId = randomUUID();
  const rows = Array.from({ length: 100 }, (_, i) => ({ hospitalId, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }));
  let calls = 0;
  const db = { $transaction: async fn => {
    const call = ++calls;
    return fn({ $queryRaw: async (parts, ...params) => {
      if (call === 1) return rows;
      if (call === 102) { assert.deepEqual(params, [hospitalId, hospitalId, rows.at(-1).id, 100]); return []; }
      assert.match(parts.join('?'), /FROM "Hospital"/);
      return [];
    } });
  } };
  // A suspended hospital is a no-op for each candidate, not a write.
  assert.equal(await runScheduledJob(db, 'low-stock', 'low-stock', { version: 1 }), 100);
  assert.equal(calls, 102);
  const broken = { $transaction: async () => { throw new Error('fictional-private-database-credential'); } };
  for (const kind of scheduledJobs) await assert.rejects(runScheduledJob(broken, kind, kind, { version: 1 }), { message: 'Scheduled notification scan failed' });
});
