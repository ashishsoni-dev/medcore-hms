import { logServiceFailure } from '../observability/safe-log';
import { Queue, Worker } from 'bullmq';
import type { AccountDatabase } from '../auth/account-challenges';
import { jobOptions, redisConnection } from './scheduler-policy';
import { runExternalDeliveryJob, type DeliveryTransports } from './external-delivery';

export const deliveryChannels = ['EMAIL', 'SMS'] as const;
export const deliveryPrefix = 'medcore:delivery:v1';
async function readyWithin<T>(ready: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('External queue readiness timeout')), 15000);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** Independent queues: an email error or retry cannot block SMS, and neither
 * queue can change an in-app notification. PostgreSQL is the durable outbox.
 * No transport is enabled unless explicitly injected by the trusted runtime. */
export async function startDeliveryWorkers(db: AccountDatabase, redisUrl: string, transports: DeliveryTransports = {}, prefix = deliveryPrefix, simulate = false, hybridDemo = false) {
  if (prefix !== deliveryPrefix && !/^medcore:delivery:test:[0-9a-f]{32}$/.test(prefix)) throw new Error('Invalid external notification queue namespace');
  if (typeof simulate !== 'boolean' || (simulate && Object.keys(transports).length) || typeof hybridDemo !== 'boolean' || (hybridDemo && (simulate || !transports.EMAIL || !!transports.SMS))) throw new Error('Invalid demonstration notification mode');
  if (Object.keys(transports).some(key => !deliveryChannels.some(channel => channel === key && typeof transports[channel] === 'function'))) throw new Error('Invalid external notification transports');
  const queues: Queue[] = [], workers: Worker[] = [];
  let closing: Promise<void> | undefined;
  function close(force = false) {
    closing ??= (async () => {
      const consumers = await Promise.allSettled(workers.map(worker => worker.close(force)));
      const producers = await Promise.allSettled(queues.map(queue => queue.close()));
      if ([...consumers,...producers].some(result => result.status === 'rejected')) throw new Error('External notification shutdown failed');
    })();
    return closing;
  }
  try {
    for (const channel of deliveryChannels) {
      const kind = channel.toLowerCase(), transport = transports[channel];
      const queue = new Queue(kind, { prefix, connection: redisConnection(redisUrl, false) });
      queues.push(queue);
      queue.on('error', () => logServiceFailure('DELIVERY_QUEUE_UNAVAILABLE'));
      await readyWithin(queue.waitUntilReady());
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(`scan-${kind}-v1`, { every: 30000 }, { name: kind, data: { version: 1 }, opts: jobOptions });
      await queue.add(kind, { version: 1 }, { ...jobOptions, jobId: `startup-${Math.floor(Date.now()/30000)}` });
      const worker = new Worker(kind, job => runExternalDeliveryJob(db, channel, job.name, job.data, transport, simulate || (hybridDemo && channel === 'SMS'), hybridDemo && channel === 'EMAIL'), {
        prefix, connection: redisConnection(redisUrl, true), concurrency: 1,
      });
      workers.push(worker);
      worker.on('error', () => logServiceFailure('DELIVERY_WORKER_UNAVAILABLE'));
      worker.on('failed', () => logServiceFailure('DELIVERY_SCAN_FAILED'));
      await readyWithin(worker.waitUntilReady());
    }
    return { close };
  } catch {
    await close(true).catch(() => undefined);
    throw new Error('External notification workers could not start');
  }
}
