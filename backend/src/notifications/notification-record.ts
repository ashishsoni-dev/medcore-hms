import type { CurrentUser, Notification, NotificationRecordView } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { permits } from '../auth/rbac-policy';
import { calendarDate, validZone } from '../availability/availability-policy';
import { readAppointment } from '../appointments/appointment-service';
import { invoiceDetail } from '../billing/invoice-service';
import { authorizeLabReport } from '../laboratory/report-service';
import { authorizePrescriptionPdf } from '../prescriptions/prescription-service';
import { readNotificationDetail } from './inbox-service';
import { notificationDetailQuery } from './inbox-policy';

type Kind = NotificationRecordView['record']['kind'];
function missing(): never { throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.'); }
function unavailable(): never { throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Linked record unavailable.'); }
function text(value: unknown, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || Array.from(value).some(c => { const n = c.codePointAt(0)!; return n < 32 || (n >= 127 && n <= 159) || (n >= 0xd800 && n <= 0xdfff); })) return unavailable();
  return value;
}
function instant(value: Date | string | null): string {
  if (!(value instanceof Date) && typeof value !== 'string') return unavailable();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return unavailable();
  return date.toISOString();
}
function scope(row: { id: string; hospitalId: string } | undefined, hospitalId: string, id: string) {
  if (!row || row.hospitalId !== hospitalId || row.id !== id) missing();
}
/** An inbox item is not a resource grant. Exact event/entity pairing, intended
 * role and the original live resource permission are all required. No platform
 * bypass or new pharmacy-directory access for hospital administrators. */
export function notificationRecordKind(actor: CurrentUser, n: Notification): Kind | null {
  if (!permits(actor, 'GET /notifications/:id/record') || !permits(actor, 'GET /notifications/:id') || !actor.hospitalId || !n.linkedEntity || !isAuthId(n.linkedEntity.id)) return null;
  const entity = n.linkedEntity.type;
  switch (n.type) {
    case 'APPOINTMENT_CONFIRMED':
    case 'EMERGENCY_APPOINTMENT':
      return entity === 'Appointment' && (n.type === 'APPOINTMENT_CONFIRMED' ? actor.role === 'PATIENT' && isAuthId(actor.patientId) : actor.role === 'DOCTOR' && isAuthId(actor.doctorId)) && permits(actor, 'GET /appointments/:id') ? entity : null;
    case 'LAB_REPORT_APPROVED':
      return entity === 'LabOrder' && (actor.role === 'PATIENT' && isAuthId(actor.patientId) || actor.role === 'DOCTOR' && isAuthId(actor.doctorId)) && permits(actor, 'GET /lab-orders/:id/report') ? entity : null;
    case 'PRESCRIPTION_READY':
      return entity === 'Prescription' && actor.role === 'PATIENT' && isAuthId(actor.patientId) && permits(actor, 'GET /prescriptions/:id/pdf') ? entity : null;
    case 'INVOICE_GENERATED':
      return entity === 'Invoice' && actor.role === 'PATIENT' && isAuthId(actor.patientId) && permits(actor, 'GET /invoices/:id') ? entity : null;
    case 'LOW_STOCK':
      return entity === 'Medicine' && actor.role === 'PHARMACIST' && permits(actor, 'GET /medicines') ? entity : null;
    case 'STOCK_EXPIRY_ALERT':
      return entity === 'MedicineBatch' && actor.role === 'PHARMACIST' && permits(actor, 'GET /medicine-batches') ? entity : null;
    default: return null;
  }
}
/** Use existing domain read policies for clinical and billing records. Stock
 * projections are exact-ID, read-only equivalents of the authorized inventory
 * directory, without a patient, cost, movement or supplier projection. */
export async function readNotificationRecord(tx: AuthTransaction, actor: CurrentUser, notificationId: string, raw: unknown): Promise<NotificationRecordView> {
  if (!permits(actor, 'GET /notifications/:id/record') || !permits(actor, 'GET /notifications/:id')) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  if (!isAuthId(notificationId) || !notificationDetailQuery(raw)) return invalidRequest();
  const { notification } = await readNotificationDetail(tx, actor, notificationId, {});
  const kind = notificationRecordKind(actor, notification);
  if (!kind || !actor.hospitalId || !notification.linkedEntity) return missing();
  const h = actor.hospitalId, id = notification.linkedEntity.id;
  let record: NotificationRecordView['record'];
  switch (kind) {
    case 'Appointment': {
      const a = await readAppointment(tx, actor, id);
      scope(a, h, id);
      if (actor.role === 'PATIENT' && a.patientId !== actor.patientId || actor.role === 'DOCTOR' && a.doctorId !== actor.doctorId || notification.type === 'EMERGENCY_APPOINTMENT' && !a.emergency) return missing();
      if (!validZone(a.timeZone) || !['PENDING','CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW'].includes(a.status) || typeof a.emergency !== 'boolean') return unavailable();
      const startsAt = instant(a.startsAt), endsAt = instant(a.endsAt);
      if (endsAt <= startsAt) return unavailable();
      record = { kind, id, status: a.status, startsAt, endsAt, doctorName: text(a.doctorName), departmentName: text(a.departmentName), timeZone: a.timeZone, emergency: a.emergency };
      break;
    }
    case 'LabOrder': {
      const r = await authorizeLabReport(tx, actor, id, true);
      scope(r, h, id);
      if (r.status !== 'APPROVED' || !r.approvedAt) return missing();
      record = { kind, id, status: 'APPROVED', approvedAt: instant(r.approvedAt), doctorName: text(r.doctorName), patientNumber: text(r.patientNumber, 120) };
      break;
    }
    case 'Prescription': {
      const r = await authorizePrescriptionPdf(tx, actor, id);
      scope(r, h, id);
      if (r.patientId !== actor.patientId) return missing();
      const issuedAt = instant(r.issuedAt), signedAt = instant(r.signedAt);
      if (signedAt < issuedAt || r.pdfAvailable !== true) return unavailable();
      record = { kind, id, issuedAt, signedAt };
      break;
    }
    case 'Invoice': {
      const r = await invoiceDetail(tx, actor, id);
      scope(r, h, id);
      if (r.patientId !== actor.patientId || r.status === 'DRAFT') return missing();
      if (!['ISSUED','PARTIALLY_PAID','PAID','VOID'].includes(r.status) || r.currency !== 'INR' || !/^(0|[1-9]\d{0,11})\.\d{2}$/.test(r.total) || !/^(0|[1-9]\d{0,11})\.\d{2}$/.test(r.outstanding) || BigInt(r.outstanding.replace('.','')) > BigInt(r.total.replace('.','')) || (['PAID','VOID'].includes(r.status) && r.outstanding !== '0.00')) return unavailable();
      record = { kind, id, status: r.status, number: text(r.invoiceNumber, 120), total: r.total, outstanding: r.outstanding, currency: 'INR', createdAt: instant(r.createdAt) };
      break;
    }
    case 'Medicine': {
      const rows = await tx.$queryRaw<{ id: string; hospitalId: string; name: string; availableQuantity: string; reorderLevel: number }[]>`
        SELECT m."id",m."hospitalId",m."name",m."reorderLevel",coalesce((SELECT sum(b."quantity") FROM "MedicineBatch" b WHERE b."hospitalId"=m."hospitalId" AND b."medicineId"=m."id" AND NOT b."quarantined" AND b."manufacturedOn"<=d.today AND b."expiresOn">=d.today),0)::text AS "availableQuantity"
        FROM "Medicine" m JOIN "Hospital" h ON h."id"=m."hospitalId" AND h."status"='VERIFIED' CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
        WHERE m."hospitalId"=${h}::uuid AND m."id"=${id}::uuid AND m."active"`;
      const r = rows[0]; scope(r, h, id);
      if (rows.length !== 1 || typeof r.availableQuantity !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(r.availableQuantity) || !Number.isInteger(r.reorderLevel) || r.reorderLevel < 0 || r.reorderLevel > 2147483647) return unavailable();
      record = { kind, id, name: text(r.name), availableQuantity: r.availableQuantity, reorderLevel: r.reorderLevel };
      break;
    }
    case 'MedicineBatch': {
      const rows = await tx.$queryRaw<{ id: string; hospitalId: string; name: string; batchNumber: string; expiresOn: string; quantity: number; quarantined: boolean; expired: boolean; expiringSoon: boolean }[]>`
        SELECT b."id",b."hospitalId",m."name",b."batchNumber",to_char(b."expiresOn",'YYYY-MM-DD') AS "expiresOn",b."quantity",b."quarantined",b."expiresOn"<d.today AS expired,b."expiresOn" BETWEEN d.today AND d.today+30 AS "expiringSoon"
        FROM "MedicineBatch" b JOIN "Medicine" m ON m."hospitalId"=b."hospitalId" AND m."id"=b."medicineId" JOIN "Hospital" h ON h."id"=b."hospitalId" AND h."status"='VERIFIED' CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE h."timeZone")::date AS today) d
        WHERE b."hospitalId"=${h}::uuid AND b."id"=${id}::uuid`;
      const r = rows[0]; scope(r, h, id);
      if (rows.length !== 1 || !calendarDate(r.expiresOn) || !Number.isInteger(r.quantity) || r.quantity < 0 || r.quantity > 2147483647 || typeof r.quarantined !== 'boolean' || typeof r.expired !== 'boolean' || typeof r.expiringSoon !== 'boolean' || r.expired && r.expiringSoon) return unavailable();
      record = { kind, id, name: text(r.name), batchNumber: text(r.batchNumber, 120), expiresOn: r.expiresOn, quantity: r.quantity, quarantined: r.quarantined, expired: r.expired, expiringSoon: r.expiringSoon };
      break;
    }
  }
  return { notification, hospitalId: h, record };
}
