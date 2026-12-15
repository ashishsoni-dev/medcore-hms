import type { AccountDatabase } from '../auth/account-challenges';
import { runReminderPage, runStockPage } from './scheduled-alerts';

// The queue is a wake-up signal, never a source of patient or tenant authority.
export const scheduledJobs = ['reminders', 'low-stock', 'expiry'] as const;
export type ScheduledJob = (typeof scheduledJobs)[number];
export const schedulerPrefix = 'medcore:scheduled:v1';
export const jobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 86400, count: 100 },
  removeOnFail: { age: 604800, count: 100 },
};
export function scheduleFor(kind: ScheduledJob) {
  return kind === 'reminders'
    ? { every: 60000 }
    : { pattern: '0 0 0 * * *', tz: 'Asia/Kolkata' };
}
export function redisConnection(raw: string, worker: boolean) {
  // The URL is already checked by loadAuthConfig. Recheck the transport and
  // shape here; never silently fall back to localhost or unauthenticated Redis.
  try {
    const url = new URL(raw);
    const db = Number(url.pathname.slice(1));
    const port = Number(url.port || 6379);
    if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname || !url.password
      || url.search || url.hash || !/^\/(0|[1-9][0-9]*)$/.test(url.pathname)
      || !Number.isSafeInteger(db) || db < 0 || db > 2147483647
      || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: url.hostname,
      port, db,
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      password: decodeURIComponent(url.password),
      ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname, rejectUnauthorized: true } } : {}),
      connectTimeout: 5000,
      maxRetriesPerRequest: worker ? null : 1,
      ...(worker ? {} : { enableOfflineQueue: false, commandTimeout: 10000, retryStrategy: () => null }),
    };
  } catch {
    throw new Error('Invalid scheduled worker Redis configuration');
  }
}

/** Walk bounded database pages; each page is independently transactional.
 * A retry starts from the beginning and relies on persisted deterministic IDs.
 * No clinical fields, contact data, or cursor are stored in Redis. */
export async function runScheduledJob(db: AccountDatabase, expected: ScheduledJob, name: unknown, data: unknown): Promise<number> {
  if (!scheduledJobs.includes(expected) || name !== expected || !data || typeof data !== 'object'
    || Array.isArray(data) || Object.keys(data).length !== 1 || !Object.hasOwn(data, 'version')
    || (data as { version?: unknown }).version !== 1) throw new Error('Invalid scheduled notification job');
  let examined = 0;
  // Existing page functions enforce strict ordering and validate the cursor.
  // A new scan also discovers rows that became due after an earlier scan.
  try {
    if (expected === 'reminders') {
      let result = await runReminderPage(db);
      examined += result.examined;
      while (result.next !== null) {
        result = await runReminderPage(db, result.next);
        examined += result.examined;
      }
    } else {
      const kind = expected === 'low-stock' ? 'LOW_STOCK' : 'STOCK_EXPIRY_ALERT';
      let result = await runStockPage(db, kind);
      examined += result.examined;
      while (result.next !== null) {
        result = await runStockPage(db, kind, result.next);
        examined += result.examined;
      }
    }
    return examined;
  } catch {
    // BullMQ retains failedReason and stacktrace. Never propagate raw SQL or
    // connection errors into Redis, even when an operation is retried.
    throw new Error('Scheduled notification scan failed');
  }
}
