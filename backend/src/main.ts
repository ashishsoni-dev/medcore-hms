import 'reflect-metadata';
import { logServiceFailure } from './observability/safe-log';
import type { Server } from 'node:http';
import { createAuthRuntime, databaseUrl } from './auth/auth-runtime';
import { createAuthApplication } from './auth/http-application';
import { startNotificationRealtime } from './notifications/realtime-server';

async function bootstrap(): Promise<void> {
  const mode = process.env.NODE_ENV;
  if (mode !== 'development' && mode !== 'production')
    throw new Error('Explicit authentication mode required');
  const runtime = await createAuthRuntime(mode);
  let app: Awaited<ReturnType<typeof createAuthApplication>> | undefined;
  let realtime: ReturnType<typeof startNotificationRealtime> | undefined;
  let stopping: Promise<void> | undefined;
  function stop() {
    stopping ??= (async () => {
      try { await realtime?.close(); }
      finally {
        if (app) await app.close();
        else await runtime.onModuleDestroy();
      }
    })();
    return stopping;
  }
  try {
    app = await createAuthApplication(runtime);
    // Attach before listen; the ordinary API remains available if LISTEN is temporarily unavailable.
    realtime = startNotificationRealtime(app.getHttpServer() as Server, runtime, databaseUrl(mode));
    await app.listen(3001, '127.0.0.1');
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
      void stop().catch(() => {
        logServiceFailure('API_SHUTDOWN_FAILED');
        process.exitCode = 1;
      });
    });
    console.log('MedCore API listening on loopback port 3001. Notification realtime listener enabled.');
  } catch {
    await stop();
    throw new Error('Authentication startup failed');
  }
}
void bootstrap().catch(() => {
  logServiceFailure('API_STARTUP_FAILED');
  process.exitCode = 1;
});
