import 'reflect-metadata';
import { logServiceFailure } from '../observability/safe-log';
import { createAuthRuntime } from '../auth/auth-runtime';
import { startDeliveryWorkers } from './delivery-worker';
import { notificationDemoMode, brevoDemoFallback } from './demo-delivery';
import { deliveryTransports } from './delivery-providers';

/** Local demonstration delivery is credential-free. Hosted demo mode is explicit. */
async function main() {
  const mode = process.env.NODE_ENV;
  if (mode !== 'development' && mode !== 'production') throw new Error('Explicit mode required');
  const transports = deliveryTransports(mode, process.env);
  const simulate = notificationDemoMode(mode, process.env.NOTIFICATION_DEMO_MODE, Object.keys(transports).length !== 0);
  const hybrid = brevoDemoFallback(mode, process.env.NOTIFICATION_BREVO_DEMO_FALLBACK, process.env.NOTIFICATION_EMAIL_PROVIDER, process.env.NOTIFICATION_SMS_PROVIDER, simulate);
  const runtime = await createAuthRuntime(mode);
  let stopRequested = false;
  let service: Awaited<ReturnType<typeof startDeliveryWorkers>> | undefined;
  let shutdown: Promise<void> | undefined;
  function stop() {
    stopRequested = true;
    if (!service) return;
    shutdown ??= (async () => {
      try { await service?.close(); }
      finally { await runtime.onModuleDestroy(); }
    })();
    void shutdown.catch(() => {
      logServiceFailure('DELIVERY_SHUTDOWN_FAILED');
      process.exitCode = 1;
    });
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    service = await startDeliveryWorkers(runtime.db, runtime.config.redisUrl, transports, undefined, simulate, hybrid);
    if (stopRequested) stop();
    else console.log(`MedCore email and SMS workers ready (email: ${simulate ? 'simulation' : hybrid ? 'Brevo and fictional simulation' : transports.EMAIL ? (process.env.NOTIFICATION_EMAIL_PROVIDER === 'brevo' ? 'Brevo' : 'Resend') : 'offline'}, SMS: ${simulate || hybrid ? 'simulation' : transports.SMS ? 'Twilio' : 'offline'}).`);
  } catch {
    await runtime.onModuleDestroy();
    throw new Error('External notification startup failed');
  }
}
void main().catch(() => {
  logServiceFailure('DELIVERY_STARTUP_FAILED');
  process.exitCode = 1;
});
