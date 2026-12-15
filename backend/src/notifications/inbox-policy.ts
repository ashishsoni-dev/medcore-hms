import type { CurrentUser } from '@medcore/types';
import { permits } from '../auth/rbac-policy';

export type InboxPermission = 'GET /notifications/me' | 'GET /notifications/:id' | 'PATCH /notifications/:id' | 'POST /notifications/read-all';
export type InboxQuery = {
  page: number;
  limit: number;
  read: boolean | null;
  type: string | null;
  search: string;
};
export function notificationScope(actor: CurrentUser, permission: InboxPermission): boolean {
  return permits(actor, permission);
}
export function notificationType(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
}
function object(raw: unknown, keys: readonly string[], query = false): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  return (proto === Object.prototype || (query && proto === null)) && Object.keys(raw).every(k => keys.includes(k))
    ? raw as Record<string, unknown> : null;
}
export function notificationQuery(raw: unknown): InboxQuery | null {
  const r = object(raw, ['page', 'limit', 'unreadOnly', 'readOnly', 'type', 'search'], true);
  if (!r) return null;
  const number = (v: unknown, fallback: number, max: number) => v === undefined ? fallback
    : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max ? Number(v) : null;
  const flag = (v: unknown) => v === undefined || v === 'true' || v === 'false';
  const page = number(r.page, 1, 100000), limit = number(r.limit, 20, 100);
  if (page === null || limit === null || !flag(r.unreadOnly) || !flag(r.readOnly) || (r.unreadOnly === 'true' && r.readOnly === 'true')) return null;
  if (r.type !== undefined && !notificationType(r.type)) return null;
  if (r.search !== undefined && (typeof r.search !== 'string' || r.search.length > 120 || Array.from(r.search).some(c => { const n = c.codePointAt(0)!; return n < 32 || (n >= 127 && n <= 159) || (n >= 0xd800 && n <= 0xdfff); }))) return null;
  return { page, limit, read: r.unreadOnly === 'true' ? false : r.readOnly === 'true' ? true : null, type: typeof r.type === 'string' ? r.type : null, search: typeof r.search === 'string' ? r.search.trim() : '' };
}
export function notificationReadInput(raw: unknown): { read: boolean } | null {
  const r = object(raw, ['read']);
  return r && Object.keys(r).length === 1 && typeof r.read === 'boolean' ? { read: r.read } : null;
}

export function notificationDetailQuery(raw: unknown): boolean {
  const r = object(raw, [], true);
  return !!r && Object.keys(r).length === 0;
}

export function notificationReadAllInput(raw: unknown): boolean {
  const r = object(raw, ['confirmed']);
  return !!r && Object.keys(r).length === 1 && r.confirmed === true;
}
