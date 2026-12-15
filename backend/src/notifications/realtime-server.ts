import type { Server as HttpServer } from 'node:http';
import { Client } from 'pg';
import { Server, type Socket } from 'socket.io';
import type { CurrentUser } from '@medcore/types';
import type { AuthRuntime } from '../auth/auth-runtime';
import { takeRateLimit } from '../auth/auth-redis';
import { handshakeToken, realtimeIdentity, InboxConnections, INBOX_CHANNEL, INBOX_CHANGED, MAX_SOCKETS, REALTIME_PATH, TICK_MS } from './realtime-policy';

/** A dedicated LISTEN connection receives transaction-commit hints from every
 * API or worker process using this database. Redis-backed account verification
 * remains mandatory. A lost hint is harmless: REST is the durable inbox. */
export function startNotificationRealtime(http: HttpServer, runtime: Pick<AuthRuntime, 'config' | 'accounts' | 'redis'>, connectionString: string) {
  let closed = false;
  let listening = false;
  let retryAt = 0;
  let listener: Client | undefined;
  let opening: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const peers = new InboxConnections(token => runtime.accounts.me(token));
  const authorized = new WeakMap<Socket, { token: string; user: CurrentUser }>();
  const io = new Server(http, {
    path: REALTIME_PATH,
    serveClient: false,
    transports: ['websocket'],
    allowUpgrades: false,
    allowEIO3: false,
    maxHttpBufferSize: 8192,
    connectTimeout: 8000,
    perMessageDeflate: false,
    cors: { origin: runtime.config.allowedOrigin, credentials: false },
    allowRequest: (req, done) => {
      const ip = req.socket.remoteAddress;
      if (closed || !listening || !ip || req.headers.origin !== runtime.config.allowedOrigin) { done('Access denied', false); return; }
      void takeRateLimit(runtime.redis, runtime.config, 'api', ip).then(rate => {
        const allowed = !closed && listening && rate.allowed && io.engine.clientsCount < MAX_SOCKETS;
        done(allowed ? null : 'Access denied', allowed);
      }, () => done('Access denied', false));
    },
  });
  io.use((socket, next) => {
    const token = handshakeToken(socket.handshake.auth);
    socket.handshake.auth = {};
    if (!token || closed || !listening || socket.handshake.headers.origin !== runtime.config.allowedOrigin) { next(new Error('Access denied')); return; }
    void runtime.accounts.me(token).then(user => {
      if (!user || !realtimeIdentity(user) || closed || !listening) { next(new Error('Access denied')); return; }
      authorized.set(socket, { token, user });
      next();
    }, () => next(new Error('Access denied')));
  });
  io.on('connection', socket => {
    const auth = authorized.get(socket);
    authorized.delete(socket);
    const peer = {
      connected: () => socket.connected,
      changed: () => { socket.volatile.emit(INBOX_CHANGED); },
      disconnect: () => { socket.disconnect(true); },
    };
    if (!auth || closed || !listening || !peers.add(peer, auth.token, auth.user)) { socket.disconnect(true); return; }
    socket.on('disconnect', () => peers.remove(peer));
    // This is a receive-only socket. No subscriptions, joins or writes from clients.
    socket.onAny(() => socket.disconnect(true));
    socket.on('error', () => socket.disconnect(true));
  });

  function lose(client: Client): void {
    if (listener !== client) return;
    listening = false;
    listener = undefined;
    retryAt = Date.now() + 5000;
    peers.disconnectAll();
    io.disconnectSockets(true);
    void client.end().catch(() => {});
  }
  function connect(): void {
    if (closed || listener || opening || Date.now() < retryAt) return;
    const client = new Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 5000, keepAlive: true, keepAliveInitialDelayMillis: 10000 });
    listener = client;
    client.on('error', () => lose(client));
    client.on('end', () => lose(client));
    client.on('notification', note => { if (!closed && listening && listener === client) peers.hint(note.channel, note.payload); });
    opening = (async () => {
      try {
        await client.connect();
        if (closed || listener !== client) return;
        await client.query(`LISTEN ${INBOX_CHANNEL}`);
        if (!closed && listener === client) listening = true;
      } catch { lose(client); }
      finally { opening = undefined; }
    })();
  }
  const timer = setInterval(() => {
    if (closed) return;
    if (!listening) connect();
    else void peers.tick().catch(() => peers.disconnectAll());
  }, TICK_MS);
  timer.unref();
  connect();
  return {
    ready: () => listening && !closed,
    close(): Promise<void> {
      closing ??= (async () => {
        closed = true;
        listening = false;
        clearInterval(timer);
        peers.disconnectAll();
        try {
          // Opening is bounded by the connection/query timeouts. Avoid ending
          // a connection while its initial connect/LISTEN promise is pending.
          await opening;
          const client = listener;
          listener = undefined;
          if (client) await client.end();
        } finally {
          await io.close();
        }
      })();
      return closing;
    },
  };
}
