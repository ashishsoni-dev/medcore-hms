import type { CurrentUser, Notification, NotificationRecordView } from '@medcore/types';
import { canUseInbox, notificationProjection, notificationReceipt } from './notification-wire.ts';

const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(v);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const safe = (v: unknown, max = 200): v is string => typeof v === 'string' && !!v.trim() && v.length <= max && !Array.from(v).some(c => { const n = c.codePointAt(0)!; return n < 32 || (n >= 127 && n <= 159) || (n >= 0xd800 && n <= 0xdfff); });
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const money = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(v);
function zone(v: unknown): v is string { if (!safe(v, 100)) return false; try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; } }
function day(v: unknown): v is string { return typeof v === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$(?![\s\S])/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v; }
export function notificationRecordId(raw: unknown): string | null { return id(raw) ? raw : null; }
export type NotificationRecordPath = '/portal' | '/appointments' | '/medical-records' | '/pharmacy';
/** A route hint only: the destination separately authorizes the exact owned
 * notification and current resource. Only fixed relative paths are emitted. */
export function notificationRecordRoute(user: CurrentUser, raw: Notification): NotificationRecordPath | null {
  const n = notificationProjection(raw);
  if (!n?.linkedEntity || !canUseInbox(user, 'GET /notifications/:id/record') || !canUseInbox(user, 'GET /notifications/:id') || !user.hospitalId) return null;
  const entity = n.linkedEntity.type, grant = (permission: string) => user.permissions.includes(permission);
  const patient = user.role === 'PATIENT' && id(user.patientId) && grant('GET /patients/:id');
  const doctor = user.role === 'DOCTOR' && id(user.doctorId);
  const pharmacist = user.role === 'PHARMACIST' && grant('GET /medicine-batches');
  switch (n.type) {
    case 'APPOINTMENT_CONFIRMED': return entity === 'Appointment' && patient && grant('GET /appointments/:id') ? '/portal' : null;
    case 'EMERGENCY_APPOINTMENT': return entity === 'Appointment' && doctor && grant('GET /appointments') && grant('GET /appointments/:id') ? '/appointments' : null;
    case 'LAB_REPORT_APPROVED': return entity === 'LabOrder' && grant('GET /lab-orders/:id/report') ? patient ? '/portal' : doctor && grant('GET /medical-records/:patientId') ? '/medical-records' : null : null;
    case 'PRESCRIPTION_READY': return entity === 'Prescription' && patient && grant('GET /prescriptions/:id/pdf') ? '/portal' : null;
    case 'INVOICE_GENERATED': return entity === 'Invoice' && patient && grant('GET /invoices/:id') ? '/portal' : null;
    case 'LOW_STOCK': return entity === 'Medicine' && pharmacist && grant('GET /medicines') ? '/pharmacy' : null;
    case 'STOCK_EXPIRY_ALERT': return entity === 'MedicineBatch' && pharmacist ? '/pharmacy' : null;
    default: return null;
  }
}
export function notificationRecordHref(user: CurrentUser, n: Notification): string | null {
  const path = notificationRecordRoute(user, n);
  return path ? `${path}?notification=${n.id}` : null;
}
/** Project only the exact notification, tenant, entity kind and fields. Unknown
 * fields (including URLs) are never retained or followed. */
export function notificationRecordProjection(raw: unknown, user: CurrentUser, selectedId: string, path: string): NotificationRecordView | null {
  if (!id(selectedId) || !object(raw) || raw.hospitalId !== user.hospitalId || !id(raw.hospitalId) || !object(raw.record)) return null;
  const n = notificationProjection(raw.notification), r = raw.record;
  if (!n || n.id !== selectedId || !n.linkedEntity || notificationRecordRoute(user, n) !== path || r.id !== n.linkedEntity.id || r.kind !== n.linkedEntity.type) return null;
  const sourceId = n.linkedEntity.id;
  let record: NotificationRecordView['record'];
  switch (r.kind) {
    case 'Appointment':
      if (!['PENDING','CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW'].includes(String(r.status)) || typeof r.status !== 'string' || !instant(r.startsAt) || !instant(r.endsAt) || r.endsAt <= r.startsAt || !zone(r.timeZone) || !safe(r.doctorName) || !safe(r.departmentName) || typeof r.emergency !== 'boolean' || (n.type === 'EMERGENCY_APPOINTMENT' && !r.emergency)) return null;
      record = { kind: r.kind, id: sourceId, status: r.status as Extract<NotificationRecordView['record'], { kind: 'Appointment' }>['status'], startsAt: r.startsAt, endsAt: r.endsAt, timeZone: r.timeZone, doctorName: r.doctorName, departmentName: r.departmentName, emergency: r.emergency }; break;
    case 'LabOrder':
      if (r.status !== 'APPROVED' || !instant(r.approvedAt) || !safe(r.doctorName) || !safe(r.patientNumber, 120)) return null;
      record = { kind: r.kind, id: sourceId, status: r.status, approvedAt: r.approvedAt, doctorName: r.doctorName, patientNumber: r.patientNumber }; break;
    case 'Prescription':
      if (!instant(r.issuedAt) || !instant(r.signedAt) || r.signedAt < r.issuedAt) return null;
      record = { kind: r.kind, id: sourceId, issuedAt: r.issuedAt, signedAt: r.signedAt }; break;
    case 'Invoice':
      if (typeof r.status !== 'string' || !['ISSUED','PARTIALLY_PAID','PAID','VOID'].includes(r.status) || !safe(r.number, 120) || r.currency !== 'INR' || !money(r.total) || !money(r.outstanding) || BigInt(r.outstanding.replace('.','')) > BigInt(r.total.replace('.','')) || !instant(r.createdAt) || (['PAID','VOID'].includes(r.status) && r.outstanding !== '0.00')) return null;
      record = { kind: r.kind, id: sourceId, status: r.status as Extract<NotificationRecordView['record'], { kind: 'Invoice' }>['status'], number: r.number, total: r.total, outstanding: r.outstanding, currency: r.currency, createdAt: r.createdAt }; break;
    case 'Medicine':
      if (!safe(r.name) || typeof r.availableQuantity !== 'string' || !/^(0|[1-9]\d{0,18})$(?![\s\S])/.test(r.availableQuantity) || !whole(r.reorderLevel)) return null;
      record = { kind: r.kind, id: sourceId, name: r.name, availableQuantity: r.availableQuantity, reorderLevel: r.reorderLevel }; break;
    case 'MedicineBatch':
      if (!safe(r.name) || !safe(r.batchNumber, 120) || !day(r.expiresOn) || !whole(r.quantity) || typeof r.quarantined !== 'boolean' || typeof r.expired !== 'boolean' || typeof r.expiringSoon !== 'boolean' || r.expired && r.expiringSoon) return null;
      record = { kind: r.kind, id: sourceId, name: r.name, batchNumber: r.batchNumber, expiresOn: r.expiresOn, quantity: r.quantity, quarantined: r.quarantined, expired: r.expired, expiringSoon: r.expiringSoon }; break;
    default: return null;
  }
  return { notification: n, hospitalId: raw.hospitalId, record };
}
/** Current record must match the exact selected notification before a second
 * authorized binary request. Provider URLs and arbitrary routes are never used. */
export function notificationRecordPdf(user: CurrentUser, selected: NotificationRecordView, current: NotificationRecordView): string | null {
  const path = notificationRecordRoute(user, selected.notification);
  if (!path) return null;
  const before = notificationRecordProjection(selected, user, selected.notification.id, path), after = notificationRecordProjection(current, user, selected.notification.id, path);
  if (!before || !after || !notificationReceipt(after.notification, before.notification, !!after.notification.readAt)) return null;
  const r = after.record;
  switch (r.kind) {
    case 'LabOrder': return user.permissions.includes('GET /lab-orders/:id/report') ? `/lab-orders/${r.id}/report` : null;
    case 'Prescription': return user.permissions.includes('GET /prescriptions/:id/pdf') ? `/prescriptions/${r.id}/pdf` : null;
    case 'Invoice': return r.status !== 'VOID' && user.permissions.includes('GET /invoices/:id/pdf') ? `/invoices/${r.id}/pdf` : null;
    default: return null;
  }
}
