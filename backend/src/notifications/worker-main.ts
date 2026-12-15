import 'reflect-metadata';
import { logServiceFailure } from '../observability/safe-log';
import { createAuthRuntime } from '../auth/auth-runtime';
import { startScheduledWorkers } from './scheduled-worker';

async function main() {
  const mode = process.env.NODE_ENV;
  if (mode !== 'development' && mode !== 'production') throw new Error('Explicit mode required');
  const runtime = await createAuthRuntime(mode);
  let stopRequested = false;
  let service: Awaited<ReturnType<typeof startScheduledWorkers>> | undefined;
  let shutdown: Promise<void> | undefined;
  function stop() {
    stopRequested = true;
    if (!service) return;
    shutdown ??= (async () => {
      try { await service?.close(); }
      finally { await runtime.onModuleDestroy(); }
    })();
    void shutdown.catch(() => {
      logServiceFailure('SCHEDULER_SHUTDOWN_FAILED');
      process.exitCode = 1;
    });
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    service = await startScheduledWorkers(runtime.db, runtime.config.redisUrl);
    if (stopRequested) stop();
    else console.log('MedCore scheduled notification workers ready (reminders, low stock, expiry). No external messages are sent.');
  } catch {
    await runtime.onModuleDestroy();
    throw new Error('Scheduled notification worker startup failed');
  }
}
void main().catch(() => {
  logServiceFailure('SCHEDULER_STARTUP_FAILED');
  process.exitCode = 1;
});
