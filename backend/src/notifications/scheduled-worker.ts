import { logServiceFailure } from '../observability/safe-log';
import { Queue, Worker } from 'bullmq';
import type { AccountDatabase } from '../auth/account-challenges';
import { jobOptions, redisConnection, runScheduledJob, scheduledJobs, schedulerPrefix, scheduleFor } from './scheduler-policy';

async function readyWithin<T>(ready: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Scheduled queue readiness timeout')), 15000);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Separate process; the HTTP server and its transaction lifetimes are unchanged. */
export async function startScheduledWorkers(db: AccountDatabase, redisUrl: string, prefix = schedulerPrefix) {
  // Only the fixed application namespace or a disposable integration-test
  // namespace is accepted. No caller or environment-controlled arbitrary prefix.
  if (prefix !== schedulerPrefix && !/^medcore:scheduled:test:[0-9a-f]{32}$/.test(prefix))
    throw new Error('Invalid scheduled notification queue namespace');
  const queues: Queue[] = [];
  const workers: Worker[] = [];
  let closing: Promise<void> | undefined;
  function close(force = false) {
    closing ??= (async () => {
      const results = await Promise.allSettled(workers.map(worker => worker.close(force)));
      const producers = await Promise.allSettled(queues.map(queue => queue.close()));
      if ([...results, ...producers].some(result => result.status === 'rejected'))
        throw new Error('Scheduled worker shutdown failed');
    })();
    return closing;
  }
  try {
    for (const kind of scheduledJobs) {
      const queue = new Queue(kind, { prefix, connection: redisConnection(redisUrl, false) });
      queues.push(queue);
      queue.on('error', () => logServiceFailure('SCHEDULER_QUEUE_UNAVAILABLE'));
      await readyWithin(queue.waitUntilReady());
      // Prevent overlapping scans of the same kind, even across worker processes.
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(`scan-${kind}-v1`, scheduleFor(kind), {
        name: kind, data: { version: 1 }, opts: jobOptions,
      });
      // On startup catch up from the database, including a missed nightly scan.
      // Repeated startups within the same minute reuse this ID. DB deduplication
      // also makes reprocessing after job retention expires safe.
      await queue.add(kind, { version: 1 }, {
        ...jobOptions, jobId: `startup-${Math.floor(Date.now() / 60000)}`,
      });
      const worker = new Worker(kind, job => runScheduledJob(db, kind, job.name, job.data), {
        prefix, connection: redisConnection(redisUrl, true), concurrency: 1,
      });
      workers.push(worker);
      worker.on('error', () => logServiceFailure('SCHEDULER_WORKER_UNAVAILABLE'));
      worker.on('failed', () => logServiceFailure('SCHEDULER_SCAN_FAILED'));
      await readyWithin(worker.waitUntilReady());
    }
    return { close };
  } catch {
    await close(true).catch(() => undefined);
    throw new Error('Scheduled notification workers could not start');
  }
}
