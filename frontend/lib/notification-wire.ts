import type { CurrentUser, Notification, NotificationInboxPage, NotificationDetail, NotificationDeliverySummary } from '@medcore/types';
import { roles } from '../constants/navigation.ts';
import type { NotificationCategory } from '../constants/notification-preview.ts';

export type InboxFilter = 'all' | 'unread' | 'read';
export type InboxQuery = { page: number; filter: InboxFilter; type: string; search: string };
export const inboxDefault: InboxQuery = { page: 1, filter: 'all', type: '', search: '' };
export type InboxPermission = 'GET /notifications/me' | 'GET /notifications/:id' | 'GET /notifications/:id/record' | 'PATCH /notifications/:id' | 'POST /notifications/read-all';
export const notificationTypes = {
  APPOINTMENT_CONFIRMED: ['Appointment confirmed', 'Appointments'],
  APPOINTMENT_REMINDER_24H: ['24-hour appointment reminder', 'Appointments'],
  APPOINTMENT_REMINDER_1H: ['One-hour appointment reminder', 'Appointments'],
  EMERGENCY_APPOINTMENT: ['Emergency appointment', 'Appointments'],
  LAB_REPORT_APPROVED: ['Laboratory report approved', 'Laboratory'],
  PRESCRIPTION_READY: ['Prescription ready', 'Pharmacy'],
  INVOICE_GENERATED: ['Invoice generated', 'Billing'],
  PAYMENT_RECEIVED: ['Payment received', 'Billing'],
  LOW_STOCK: ['Low stock', 'Pharmacy'],
  STOCK_EXPIRY_ALERT: ['Stock expiry alert', 'Pharmacy'],
} as const satisfies Record<string, readonly [string, NotificationCategory]>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(v);
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const safe = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !Array.from(v).some(c => { const n = c.codePointAt(0)!; return n < 32 || (n >= 127 && n <= 159) || (n >= 0xd800 && n <= 0xdfff); });
const eventType = (v: unknown): v is string => typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$(?![\s\S])/.test(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export function canUseInbox(user: CurrentUser, permission: InboxPermission = 'GET /notifications/me'): boolean {
  return roles.includes(user.role) && user.active === true && user.emailVerified === true && id(user.id) && (user.role === 'SUPER_ADMIN' ? user.hospitalId === null : id(user.hospitalId)) && user.permissions.includes(permission);
}
export function sameInboxScope(expected: CurrentUser, live: CurrentUser): boolean {
  return expected.id === live.id && expected.hospitalId === live.hospitalId && expected.role === live.role && expected.patientId === live.patientId && expected.doctorId === live.doctorId;
}
export function inboxQueryString(raw: unknown): string | null {
  if (!object(raw) || Object.keys(raw).length !== 4 || Object.keys(raw).some(key => !['page', 'filter', 'type', 'search'].includes(key)) || !count(raw.page) || raw.page < 1 || raw.page > 100000 || !['all', 'unread', 'read'].includes(raw.filter as string) || !(raw.type === '' || eventType(raw.type)) || !safe(raw.search, 120)) return null;
  const q = new URLSearchParams({ page: String(raw.page), limit: '20' });
  if (raw.filter === 'unread') q.set('unreadOnly', 'true');
  if (raw.filter === 'read') q.set('readOnly', 'true');
  if (raw.type) q.set('type', raw.type as string);
  if (raw.search.trim()) q.set('search', raw.search.trim());
  return q.toString();
}
export function notificationProjection(raw: unknown): Notification | null {
  if (!object(raw) || !id(raw.id) || !eventType(raw.type) || !safe(raw.title, 160) || !raw.title.trim() || !safe(raw.message, 1000) || !raw.message.trim() || !instant(raw.createdAt) || (raw.readAt !== undefined && (!instant(raw.readAt) || raw.readAt < raw.createdAt))) return null;
  const linked = raw.linkedEntity;
  if (linked !== undefined && (!object(linked) || !id(linked.id) || typeof linked.type !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,63}$(?![\s\S])/.test(linked.type))) return null;
  return { id: raw.id, type: raw.type, title: raw.title, message: raw.message, createdAt: raw.createdAt, ...(raw.readAt ? { readAt: raw.readAt } : {}), ...(linked !== undefined ? { linkedEntity: { id: (linked as { id: string }).id, type: (linked as { type: string }).type } } : {}) };
}
export function notificationPage(raw: unknown, query: InboxQuery): NotificationInboxPage | null {
  if (!inboxQueryString(query) || !object(raw) || raw.success !== true || !Array.isArray(raw.data) || !object(raw.meta) || !count(raw.unreadCount)) return null;
  const m = raw.meta;
  if (m.page !== query.page || m.limit !== 20 || !count(m.total) || m.totalPages !== Math.ceil(m.total / 20) || raw.data.length !== Math.min(20, Math.max(0, m.total - (query.page - 1) * 20))) return null;
  const rows = raw.data.map(notificationProjection);
  if (rows.some(row => !row)) return null;
  const data = rows as Notification[];
  if (new Set(data.map(row => row.id)).size !== data.length || data.some((row, i) => (query.type && row.type !== query.type) || (query.filter === 'read' && !row.readAt) || (query.filter === 'unread' && !!row.readAt) || (i > 0 && row.createdAt > data[i - 1].createdAt)) || data.filter(row => !row.readAt).length > raw.unreadCount || (query.filter === 'unread' && m.total > raw.unreadCount)) return null;
  if (query.filter === 'all' && !query.type && !query.search.trim() && (raw.unreadCount > m.total || data.filter(row => row.readAt).length > m.total - raw.unreadCount)) return null;
  if (query.filter === 'unread' && !query.type && !query.search.trim() && m.total !== raw.unreadCount) return null;
  return { success: true, data, unreadCount: raw.unreadCount, meta: { page: query.page, limit: 20, total: m.total, totalPages: Math.ceil(m.total / 20) } };
}
export function notificationReceipt(raw: unknown, previous: Notification, read: boolean): Notification | null {
  const before = notificationProjection(previous), next = notificationProjection(raw);
  if (!before || !next || typeof read !== 'boolean' || !!next.readAt !== read || before.id !== next.id || before.type !== next.type || before.title !== next.title || before.message !== next.message || before.createdAt !== next.createdAt || before.linkedEntity?.id !== next.linkedEntity?.id || before.linkedEntity?.type !== next.linkedEntity?.type) return null;
  // A second device may have changed the read state since this view loaded.
  // The server's returned timestamp is authoritative.
  return next;
}
/** Bind the detail to the exact immutable notification selected by the user.
 * Read status may legitimately have changed on another device. */
export function notificationDetail(raw: unknown, previous: Notification): NotificationDetail | null {
  if (!object(raw) || !Array.isArray(raw.deliveries) || raw.deliveries.length < 1 || raw.deliveries.length > 3) return null;
  const next = notificationProjection(raw.notification);
  if (!next || !notificationReceipt(next, previous, !!next.readAt)) return null;
  const deliveries: NotificationDeliverySummary[] = [];
  const channels = new Set<string>();
  for (const d of raw.deliveries) {
    if (!object(d) || !['IN_APP','EMAIL','SMS'].includes(d.channel as string) || channels.has(d.channel as string)
      || !['PENDING','SENT','FAILED','UNAVAILABLE'].includes(d.status as string) || !count(d.attempts) || d.attempts > 3
      || (d.sentAt !== undefined && (!instant(d.sentAt) || d.sentAt < next.createdAt || d.attempts < 1))
      || (d.status === 'SENT') !== (d.sentAt !== undefined) || (d.channel === 'IN_APP' && (d.status !== 'SENT' || d.attempts !== 1))) return null;
    if (d.simulated !== undefined && (d.simulated !== true || d.channel === 'IN_APP' || d.status !== 'SENT' || d.attempts !== 1)) return null;
    const channel = d.channel as NotificationDeliverySummary['channel'];
    channels.add(channel);
    deliveries.push({ channel, status: d.status as NotificationDeliverySummary['status'], attempts: d.attempts, ...(typeof d.sentAt === 'string' ? { sentAt: d.sentAt } : {}), ...(d.simulated === true ? { simulated: true } : {}) });
  }
  if (!channels.has('IN_APP') && !deliveries.some(d => d.simulated === true)) return null;
  return { notification: next, deliveries };
}
export function deliveryPresentation(d: NotificationDeliverySummary): { label: string; description: string; tone: 'success' | 'neutral' | 'warning' | 'danger' } {
  if (d.status === 'SENT' && d.simulated === true) return { label: 'Simulated delivery', description: 'Available in your secure demo inbox. No real email or SMS was sent.', tone: 'neutral' };
  if (d.status === 'SENT') return d.channel === 'IN_APP'
    ? { label: 'Available in inbox', description: 'Saved in your in-app inbox.', tone: 'success' }
    : { label: 'Provider accepted', description: 'Accepted by the external provider; final receipt is not confirmed.', tone: 'success' };
  if (d.status === 'UNAVAILABLE') return { label: 'Unavailable', description: d.attempts === 0 ? 'External sending was unavailable or disabled. No send was attempted.' : 'Provider did not accept this attempt. Eligible retries are handled by the worker.', tone: 'warning' };
  if (d.status === 'FAILED') return { label: 'Failed', description: 'No confirmed provider acceptance. An uncertain outcome is not automatically replayed.', tone: 'danger' };
  return { label: 'Pending', description: 'Awaiting processing or a provider response.', tone: 'neutral' };
}
export function notificationReadAllReceipt(raw: unknown): { updated: number } | null {
  return object(raw) && Object.keys(raw).length === 1 && count(raw.updated) ? { updated: raw.updated } : null;
}
export function notificationPresentation(type: string): { label: string; category: NotificationCategory } {
  const entry = Object.hasOwn(notificationTypes, type) ? notificationTypes[type as keyof typeof notificationTypes] : null;
  return entry ? { label: entry[0], category: entry[1] } : { label: 'Notification', category: 'Administration' };
}
