import 'reflect-metadata';
import type { Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createAuthRuntime, databaseUrl } from './auth/auth-runtime';
import { createAuthApplication } from './auth/http-application';
import { startNotificationRealtime } from './notifications/realtime-server';
import { startScheduledWorkers } from './notifications/scheduled-worker';
import { startDeliveryWorkers } from './notifications/delivery-worker';
import { deliveryTransports } from './notifications/delivery-providers';
import { brevoDemoFallback, notificationDemoMode } from './notifications/demo-delivery';
import { s3AttachmentConfig } from './medical-records/s3-attachment-transport';
import { logServiceFailure } from './observability/safe-log';
import { verifyHostedRuntime } from './hosted-runtime-policy';

// Hosted-only entry point. The ordinary offline main and separate workers are unchanged.
// Share one database pool and authentication runtime on the small demo instance.
async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'production' || process.env.MEDCORE_HOSTED_RUNTIME !== 'approved-demo'
      || process.env.MEDCORE_ATTACHMENT_PROVIDER !== 's3') throw new Error('Hosted demo not approved');
  s3AttachmentConfig(process.env);
  const transports = deliveryTransports('production', process.env);
  const simulate = notificationDemoMode('production', process.env.NOTIFICATION_DEMO_MODE, Object.keys(transports).length !== 0);
  const hybrid = brevoDemoFallback('production', process.env.NOTIFICATION_BREVO_DEMO_FALLBACK, process.env.NOTIFICATION_EMAIL_PROVIDER, process.env.NOTIFICATION_SMS_PROVIDER, simulate);
  const runtime = await createAuthRuntime('production');
  let app: Awaited<ReturnType<typeof createAuthApplication>> | undefined;
  let realtime: ReturnType<typeof startNotificationRealtime> | undefined;
  let scheduled: Awaited<ReturnType<typeof startScheduledWorkers>> | undefined;
  let delivery: Awaited<ReturnType<typeof startDeliveryWorkers>> | undefined;
  let stopRequested = false;
  let started = false;
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= (async () => {
      try {
        const results = await Promise.allSettled([delivery?.close(), scheduled?.close()]);
        if (results.some(result => result.status === 'rejected')) throw new Error('Hosted worker shutdown failed');
      } finally {
        try { await realtime?.close(); }
        finally {
          if (app) await app.close();
          else await runtime.onModuleDestroy();
        }
      }
    })();
    return closing;
  }
  function stop() {
    stopRequested = true;
    if (started) void close().catch(() => {
      logServiceFailure('API_SHUTDOWN_FAILED');
      process.exitCode = 1;
    });
  }
  function checkStop() { if (stopRequested) throw new Error('Shutdown requested'); }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await verifyHostedRuntime(runtime);
    checkStop();
    scheduled = await startScheduledWorkers(runtime.db, runtime.config.redisUrl);
    checkStop();
    delivery = await startDeliveryWorkers(runtime.db, runtime.config.redisUrl, transports, undefined, simulate, hybrid);
    checkStop();
    app = await createAuthApplication(runtime);
    realtime = startNotificationRealtime(app.getHttpServer() as Server, runtime, databaseUrl('production'));
    for (let i = 0; i < 30 && !realtime.ready(); i++) { checkStop(); await delay(500); }
    if (!realtime.ready()) throw new Error('Realtime startup failed');
    checkStop();
    await app.listen(3001, '127.0.0.1');
    started = true;
    if (stopRequested) await close();
    else console.log('MedCore hosted API and both worker groups ready on loopback.');
  } catch (error) {
    await close();
    if (!stopRequested) throw error;
  }
}
void main().catch(() => {
  logServiceFailure('API_STARTUP_FAILED');
  process.exitCode = 1;
});
