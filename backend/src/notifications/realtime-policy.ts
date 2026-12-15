import type { CurrentUser } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { notificationScope } from './inbox-policy';

export const REALTIME_PATH = '/socket.io';
export const INBOX_CHANNEL = 'medcore_inbox_v1';
export const INBOX_CHANGED = 'inbox:changed';
export const MAX_SOCKETS = 64;
export const MAX_ACCOUNT_SOCKETS = 4;
export const RECHECK_MS = 30000;
export const TICK_MS = 250;
const BATCH = 8;

export function handshakeToken(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype || Object.keys(raw).length !== 1 || !Object.hasOwn(raw, 'token')) return null;
  const token = (raw as { token: unknown }).token;
  return typeof token === 'string' && token.length <= 4096 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? token : null;
}
export function signalScope(channel: string, payload: unknown): string | null {
  if (channel !== INBOX_CHANNEL || typeof payload !== 'string' || payload.length > 128) return null;
  try {
    const ids: unknown = JSON.parse(payload);
    if (!Array.isArray(ids) || ids.length !== 2 || !isAuthId(ids[0]) || (ids[1] !== null && !isAuthId(ids[1]))) return null;
    return JSON.stringify(ids);
  } catch { return null; }
}
export function realtimeIdentity(user: CurrentUser | null): { scope: string; identity: string } | null {
  if (!user || !notificationScope(user, 'GET /notifications/me')) return null;
  if ((user.role === 'PATIENT' && !isAuthId(user.patientId)) || (user.role === 'DOCTOR' && !isAuthId(user.doctorId))) return null;
  const scope = JSON.stringify([user.id, user.hospitalId]);
  return { scope, identity: JSON.stringify([scope, user.role, user.patientId ?? null, user.doctorId ?? null, [...user.permissions].sort()]) };
}

export interface InboxPeer {
  connected(): boolean;
  changed(): void;
  disconnect(): void;
}
type Entry = { peer: InboxPeer; token: string; scope: string; identity: string; dirty: boolean; next: number };
/** No client-supplied room names. Hints are coalesced and reauthorized using
 * the same durable account/session check as REST; no clinical data on sockets. */
export class InboxConnections {
  private readonly entries = new Map<InboxPeer, Entry>();
  private running = false;
  constructor(private readonly current: (token: string) => Promise<CurrentUser | null>, private readonly now = Date.now) {}
  add(peer: InboxPeer, token: string, user: CurrentUser): boolean {
    const identity = realtimeIdentity(user);
    if (!identity || !handshakeToken({ token }) || !peer.connected() || this.entries.has(peer) || this.entries.size >= MAX_SOCKETS || [...this.entries.values()].filter(e => e.scope === identity.scope).length >= MAX_ACCOUNT_SOCKETS) return false;
    this.entries.set(peer, { peer, token, ...identity, dirty: false, next: this.now() + RECHECK_MS });
    return true;
  }
  remove(peer: InboxPeer): void { this.entries.delete(peer); }
  private drop(peer: InboxPeer): void { this.remove(peer); peer.disconnect(); }
  disconnectAll(): void { for (const peer of this.entries.keys()) this.drop(peer); }
  hint(channel: string, payload: unknown): void {
    const scope = signalScope(channel, payload);
    if (scope === null) return;
    for (const entry of this.entries.values()) if (entry.scope === scope) entry.dirty = true;
  }
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const due = [...this.entries.values()].filter(e => e.dirty || e.next <= this.now() || !e.peer.connected()).slice(0, BATCH);
      await Promise.all(due.map(async entry => {
        // Move checked entries to the end so a frequently changing inbox cannot
        // starve periodic revocation checks for other connected accounts.
        if (this.entries.get(entry.peer) !== entry) return;
        this.entries.delete(entry.peer);
        this.entries.set(entry.peer, entry);
        if (!entry.peer.connected()) { this.remove(entry.peer); return; }
        const dirty = entry.dirty;
        entry.dirty = false;
        try {
          const live = realtimeIdentity(await this.current(entry.token));
          if (this.entries.get(entry.peer) !== entry || !entry.peer.connected()) return;
          if (live?.identity !== entry.identity) { this.drop(entry.peer); return; }
          entry.next = this.now() + RECHECK_MS;
          if (dirty) entry.peer.changed();
        } catch {
          if (this.entries.get(entry.peer) === entry) this.drop(entry.peer);
        }
      }));
    } finally { this.running = false; }
  }
}
