// Real local Redis and BullMQ, using only a unique disposable queue namespace.
// Database queries are stubbed here; the clinical integration suite tests the
// actual PostgreSQL processors against a disposable database independently.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Queue } = require('bullmq');
const { failedJobSnapshot } = require('./queue-check-helpers.cjs');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis } = require('../dist/auth/auth-redis.js');
const { startScheduledWorkers } = require('../dist/notifications/scheduled-worker.js');
const { scheduledJobs, redisConnection } = require('../dist/notifications/scheduler-policy.js');

async function until(check, limit = 25000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for scheduled queue check');
}
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Local checks only');
  const config = loadAuthConfig('development');
  const prefix = 'medcore:scheduled:test:' + randomBytes(16).toString('hex');
  const preflight = await connectAuthRedis(config);
  preflight.destroy();
  const queues = new Map();
  const calls = { reminders: 0, 'low-stock': 0, expiry: 0 };
  let worker, other, stage = 'isolated queue setup';
  // The first reminder scan fails before returning its page. BullMQ must
  // retain a sanitized error and retry; no real notification or clinical data.
  const db = { $transaction: async fn => fn({ $queryRaw: async parts => {
    const sql = parts.join('?');
    const kind = sql.includes('FROM "AppointmentReminder"') ? 'reminders' : sql.includes('FROM "Medicine" m') ? 'low-stock' : sql.includes('FROM "MedicineBatch" b') ? 'expiry' : null;
    assert.ok(kind);
    calls[kind]++;
    if (kind === 'reminders' && calls[kind] === 1) throw new Error('fictional-private-diagnostic');
    return [];
  } }) };
  try {
    for (const kind of scheduledJobs) {
      const q = new Queue(kind, { prefix, connection: redisConnection(config.redisUrl, false) });
      q.on('error', () => {});
      queues.set(kind, q);
      await q.waitUntilReady();
    }
    stage = 'registration, catch-up and retry';
    worker = await startScheduledWorkers(db, config.redisUrl, prefix);
    for (const [kind, queue] of queues) {
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      assert.equal(schedulers.length, 1);
      assert.equal(schedulers[0].key, `scan-${kind}-v1`);
      assert.equal(schedulers[0].name, kind);
      if (kind === 'reminders') assert.equal(Number(schedulers[0].every), 60000);
      else {
        assert.equal(schedulers[0].pattern, '0 0 0 * * *');
        assert.equal(schedulers[0].tz, 'Asia/Kolkata');
      }
      assert.equal(await queue.getGlobalConcurrency(), 1);
      const done = await until(async () => {
        const completed = await queue.getJobs(['completed'], 0, 99);
        return completed.find(job => job.name === kind && job.returnvalue === 0);
      });
      assert.deepEqual(done.data, { version: 1 });
    }
    await until(async () => {
      const jobs = await queues.get('reminders').getJobs(['completed'], 0, 99);
      return jobs.find(job => job.attemptsMade >= 2 && job.returnvalue === 0);
    });
    assert.ok(calls.reminders >= 2);
    // The repeat scheduler itself must execute, not just the bootstrap job.
    await until(async () => {
      const completed = await queues.get('reminders').getJobs(['completed'], 0, 99);
      return completed.find(job => job.repeatJobKey === 'scan-reminders-v1' && job.returnvalue === 0);
    }, 75000);
    assert.ok((await queues.get('reminders').getJobScheduler('scan-reminders-v1')).next > Date.now() - 60000);
    console.log('PASS BullMQ registers fixed schedulers, executes startup scans and retries a failed scan');
    stage = 'second scheduled worker startup';
    other = await startScheduledWorkers(db, config.redisUrl, prefix);
    for (const [kind, queue] of queues) {
      stage = `duplicate ${kind} scheduler count and identity`;
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      assert.equal(schedulers.length, 1);
      assert.equal(schedulers[0].key, `scan-${kind}-v1`);
      assert.equal(await queue.getGlobalConcurrency(), 1);
    }
    stage = 'enqueue malformed reminder job';
    const q = queues.get('reminders');
    const bad = await q.add('reminders', { version: 1, hospitalId: 'invalid-test' }, { attempts: 1, jobId: 'invalid-payload' });
    stage = 'wait for malformed reminder job terminal failure';
    const rejected = await until(() => failedJobSnapshot(q, bad.id));
    stage = 'malformed reminder job exact failed reason';
    assert.equal(rejected.failedReason, 'Invalid scheduled notification job');
    stage = 'malformed reminder job single attempt';
    assert.equal(rejected.attemptsMade, 1);
    stage = 'retained scheduled diagnostics redaction';
    const attempts = await q.getJobs(['completed', 'failed'], 0, 99);
    for (const job of attempts) {
      assert.ok(!JSON.stringify([job.failedReason, job.stacktrace]).includes('fictional-private-diagnostic'));
    }
    console.log('PASS repeated registration is duplicate-safe; malformed jobs fail closed with sanitized diagnostics');
  } catch {
    console.error(`Scheduled queue integration failed at ${stage}. No secrets logged.`);
    throw new Error('Scheduled queue integration failed');
  } finally {
    // Stop consumers first, then delete only this run's isolated queues.
    const closed = await Promise.allSettled([other?.close(), worker?.close()]);
    const cleaned = await Promise.allSettled([...queues.values()].map(async q => {
      try { await q.obliterate({ force: true }); }
      finally { await q.close(); }
    }));
    assert.ok([...closed, ...cleaned].every(result => result.status === 'fulfilled'), 'Isolated queue cleanup failed');
  }
  console.log('All scheduled BullMQ Redis checks passed; disposable queues removed.');
}
main().catch(() => {
  console.error('Scheduled BullMQ Redis check failed. No secrets logged.');
  process.exitCode = 1;
});
