'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CurrentUser, Notification, NotificationInboxPage } from '@medcore/types';
import type { Socket } from 'socket.io-client';
import { authClient, authErrorMessage, AuthClientError, onAuthChanged } from '../../lib/auth-client';
import { createInboxRefresh } from '../../lib/inbox-refresh';
import { canUseInbox, inboxDefault, inboxQueryString, type InboxQuery } from '../../lib/notification-wire';

type ReadState = { data: NotificationInboxPage | null; error: string; denied?: boolean };
const empty: ReadState = { data: null, error: '' };
function useInboxRead(user: CurrentUser, query: InboxQuery, enabled: boolean, epoch: number) {
  const [snapshot, setSnapshot] = useState<ReadState>(empty);
  const cycle = useRef<ReturnType<typeof createInboxRefresh<NotificationInboxPage>> | null>(null);
  const refresh = useCallback(() => cycle.current?.refresh(), []);
  const invalidate = useCallback(() => { setSnapshot(empty); cycle.current?.invalidate(); }, []);
  const stop = useCallback(() => { cycle.current?.stop(); cycle.current = null; setSnapshot(empty); }, []);
  useLayoutEffect(() => {
    setSnapshot(empty);
    if (!enabled) return;
    const reader = createInboxRefresh({
      read: () => authClient().notificationInbox(user, query),
      received: data => setSnapshot({ data, error: '' }),
      failed: error => {
        setSnapshot({ data: null, error: authErrorMessage(error), denied: error instanceof AuthClientError && (error.status === 401 || error.status === 403) });
        return error instanceof AuthClientError && error.status === 429 ? (error.retryAfterSeconds ?? 60) * 1000 : 30000;
      },
    });
    cycle.current = reader;
    reader.refresh();
    return () => { reader.stop(); if (cycle.current === reader) cycle.current = null; };
  }, [user, query, enabled, epoch]);
  return { snapshot: enabled ? snapshot : empty, refresh, stop, invalidate };
}

type InboxContext = {
  user: CurrentUser;
  summary: ReadState;
  page: ReadState;
  query: InboxQuery;
  setQuery: (query: InboxQuery) => void;
  connected: boolean;
  busy: boolean;
  feedback: { error: boolean; text: string } | null;
  refresh: () => void;
  mark: (row: Notification, read: boolean) => Promise<void>;
  markAll: () => Promise<void>;
};
const Context = createContext<InboxContext | null>(null);
export function useLiveNotifications() { return useContext(Context); }

/** Mounted only in the authenticated workspace, keyed by verified identity and
 * grants. The latest three, full unread count and unfiltered first page share a
 * single server snapshot. Neither tokens nor messages go into browser storage. */
export function LiveNotificationProvider({ user, children }: { user: CurrentUser; children: ReactNode }) {
  const [query, changeQuery] = useState<InboxQuery>(inboxDefault);
  const [visible, setVisible] = useState(true), [blocked, setBlocked] = useState(false), [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visibilityEpoch, setVisibilityEpoch] = useState(0);
  const [feedback, setFeedback] = useState<InboxContext['feedback']>(null);
  const writing = useRef(false), mounted = useRef(false), live = useRef(false), generation = useRef<symbol | null>(null);
  const active = visible && !blocked && canUseInbox(user);
  const separate = inboxQueryString(query) !== inboxQueryString(inboxDefault);
  const { snapshot: summary, refresh: refreshSummary, stop: stopSummary, invalidate: invalidateSummary } = useInboxRead(user, inboxDefault, active, visibilityEpoch);
  const { snapshot: selected, refresh: refreshSelected, stop: stopSelected, invalidate: invalidateSelected } = useInboxRead(user, query, active && separate, visibilityEpoch);
  const refresh = useCallback(() => { refreshSummary(); refreshSelected(); }, [refreshSummary, refreshSelected]);
  const stopReads = useCallback(() => { stopSummary(); stopSelected(); }, [stopSummary, stopSelected]);
  const denied = summary.denied ? summary : selected.denied ? selected : null;
  const shared = denied ?? summary;
  const page = denied ?? (separate ? selected : summary);
  const stopSocket = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    // Each active lifecycle gets a unique identity; cleanup only invalidates it.
    generation.current = active ? Symbol() : null;
    live.current = active;
    return () => { live.current = false; generation.current = null; };
  }, [user, active, visibilityEpoch]);
  useLayoutEffect(() => {
    function suspend() {
      live.current = false; generation.current = null; stopReads(); stopSocket.current?.(); setVisible(false); setVisibilityEpoch(value => value + 1); setFeedback(null);
    }
    function visibility() {
      if (document.visibilityState === 'hidden') suspend();
      else setVisible(true);
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) visibility(); }
    const unsubscribe = onAuthChanged(() => { suspend(); setBlocked(true); });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', restore);
    visibility();
    return () => { unsubscribe(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', suspend); window.removeEventListener('pageshow', restore); };
  }, [stopReads]);
  useEffect(() => {
    setConnected(false);
    if (!active) return;
    let stopped = false, opening = false;
    let socket: Socket | undefined;
    let retryAt = 0;
    function closeSocket() {
      const old = socket; socket = undefined;
      if (old) { old.auth = {}; old.removeAllListeners(); old.disconnect(); }
    }
    function stop() { stopped = true; closeSocket(); }
    stopSocket.current = stop;
    const usable = () => !stopped && live.current && document.visibilityState !== 'hidden';
    async function connect() {
      if (!usable() || opening || socket?.connected || Date.now() < retryAt) return;
      opening = true;
      retryAt = Date.now() + 30000;
      try {
        const { io } = await import('socket.io-client');
        if (!usable()) return;
        await authClient().connectNotificationSocket(user, (origin, token) => {
          if (!usable()) return;
          closeSocket();
          const target = new URL(origin);
          const next = io(target.origin, { path: `${target.pathname.replace(/\/$/, '')}/socket.io`, transports: ['websocket'], auth: { token }, withCredentials: false, autoConnect: false, reconnection: false, forceNew: true, timeout: 8000 });
          socket = next;
          const current = () => usable() && socket === next;
          next.on('connect', () => { next.auth = {}; if (current()) { setConnected(true); refresh(); } });
          next.on('inbox:changed', (...args: unknown[]) => { if (current() && args.length === 0) refresh(); });
          const lost = () => { next.auth = {}; if (current()) { setConnected(false); retryAt = Date.now() + 30000; } };
          next.on('disconnect', lost);
          next.on('connect_error', lost);
          next.connect();
        });
      } catch { if (usable()) setConnected(false); }
      finally { opening = false; }
    }
    function wake() { if (usable()) { refresh(); void connect(); } }
    // REST remains authoritative even if a volatile hint is missed or WebSocket
    // access is blocked. Reconnect with a fresh memory credential, never a stale one.
    let unsubscribeCredential: (() => void) | undefined;
    try {
      unsubscribeCredential = authClient().onNotificationCredentialChanged(() => {
        if (!usable() || !socket) return;
        closeSocket(); setConnected(false); retryAt = 0;
        void connect();
      });
    } catch { /* The REST read will report unsupported authentication. */ }
    const timer = window.setInterval(wake, 30000);
    window.addEventListener('online', wake);
    void connect();
    return () => { stop(); unsubscribeCredential?.(); window.clearInterval(timer); window.removeEventListener('online', wake); if (stopSocket.current === stop) stopSocket.current = null; };
  }, [active, user, refresh, visibilityEpoch]);
  const lastPage = page.data ? Math.max(1, page.data.meta.totalPages) : undefined;
  useEffect(() => {
    if (lastPage !== undefined && query.page > lastPage)
      changeQuery(previous => ({ ...previous, page: Math.min(previous.page, lastPage) }));
  }, [lastPage, query.page]);
  function setQuery(next: InboxQuery) {
    if (!live.current || writing.current || !inboxQueryString(next)) return;
    setFeedback(null); changeQuery(next);
  }
  async function mutate(work: () => Promise<string>) {
    const epoch = generation.current;
    if (!live.current || writing.current || epoch === null) return;
    writing.current = true; setBusy(true); setFeedback(null);
    try {
      const text = await work();
      if (mounted.current && generation.current === epoch) setFeedback({ error: false, text });
    } catch (failure) {
      if (mounted.current && generation.current === epoch) setFeedback({ error: true, text: `${authErrorMessage(failure)} Refresh to confirm the current read status.` });
    } finally {
      writing.current = false;
      if (mounted.current) { setBusy(false); if (live.current) { invalidateSummary(); invalidateSelected(); } }
    }
  }
  async function mark(row: Notification, read: boolean) {
    if (!canUseInbox(user, 'PATCH /notifications/:id') || !(page.data?.data.some(n => n.id === row.id) || shared.data?.data.some(n => n.id === row.id))) return;
    await mutate(async () => { await authClient().markNotification(user, row, read); return read ? 'Notification marked as read.' : 'Notification marked as unread.'; });
  }
  async function markAll() {
    if (!canUseInbox(user, 'POST /notifications/read-all') || !shared.data?.unreadCount) return;
    await mutate(async () => { const { updated } = await authClient().markAllNotifications(user, true); return updated ? `${updated} notification${updated === 1 ? '' : 's'} marked as read.` : 'No unread notifications at the time of the update.'; });
  }
  return <Context.Provider value={{ user, summary: shared, page, query, setQuery, connected: active && connected, busy, feedback, refresh, mark, markAll }}>{children}</Context.Provider>;
}
