import type { AuditAction, AuditEntry, CurrentUser } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

// Exact action/entity pairs emitted by the existing Phase 1 administrative writers.
// Authentication challenges, sessions, patient/clinical events and arbitrary metadata are excluded.
export const auditActions: Readonly<
  Record<AuditAction, AuditEntry['entityType']>
> = {
  HOSPITAL_CREATED: 'Hospital',
  HOSPITAL_UPDATED: 'Hospital',
  HOSPITAL_VERIFIED: 'Hospital',
  HOSPITAL_SUSPENDED: 'Hospital',
  HOSPITAL_ADMIN_PROVISIONED: 'User',
  HOSPITAL_ADMIN_INVITATION_REISSUED: 'User',
  HOSPITAL_ADMIN_ENABLED: 'User',
  HOSPITAL_ADMIN_INVITATION_CANCELLED: 'User',
  HOSPITAL_ADMIN_DISABLED: 'User',
  HOSPITAL_ADMIN_UPDATED: 'User',
  HOSPITAL_ADMIN_ACTIVATED: 'User',
  DEPARTMENT_CREATED: 'Department',
  DEPARTMENT_UPDATED: 'Department',
  DEPARTMENT_REACTIVATED: 'Department',
  DEPARTMENT_DEACTIVATED: 'Department',
  STAFF_PROVISIONED: 'User',
  STAFF_INVITATION_REISSUED: 'User',
  STAFF_ENABLED: 'User',
  STAFF_INVITATION_CANCELLED: 'User',
  STAFF_DISABLED: 'User',
  STAFF_ACCESS_UPDATED: 'User',
  STAFF_UPDATED: 'User',
  STAFF_ACTIVATED: 'User',
  DOCTOR_PROFILE_CREATED: 'Doctor',
  DOCTOR_PROFILE_ENABLED: 'Doctor',
  DOCTOR_PROFILE_DISABLED: 'Doctor',
  DOCTOR_PROFILE_UPDATED: 'Doctor',
  WARD_CREATED: 'Ward',
  WARD_UPDATED: 'Ward',
  WARD_REACTIVATED: 'Ward',
  WARD_DEACTIVATED: 'Ward',
  ROOM_CREATED: 'Room',
  ROOM_UPDATED: 'Room',
  ROOM_REACTIVATED: 'Room',
  ROOM_DEACTIVATED: 'Room',
  BED_CREATED: 'Bed',
  BED_UPDATED: 'Bed',
  BED_REACTIVATED: 'Bed',
  BED_DEACTIVATED: 'Bed',
  WARD_NURSE_ASSIGNED: 'Ward',
  WARD_NURSE_REMOVED: 'Ward',
};
export interface AuditQuery {
  hospitalId: string | null;
  page: number;
  limit: number;
  from: string | null;
  to: string | null;
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))
    return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}
export function auditQuery(value: unknown): AuditQuery | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).some(
      (key) => !['hospitalId', 'page', 'limit', 'from', 'to'].includes(key),
    )
  )
    return null;
  function number(key: 'page' | 'limit', fallback: number, max: number) {
    const v = row[key];
    return v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  }
  const page = number('page', 1, 100000),
    limit = number('limit', 20, 100);
  if (
    !page ||
    !limit ||
    (row.hospitalId !== undefined && !isAuthId(row.hospitalId)) ||
    (row.from !== undefined && !calendarDate(row.from)) ||
    (row.to !== undefined && !calendarDate(row.to))
  )
    return null;
  const from = (row.from as string | undefined) ?? null,
    to = (row.to as string | undefined) ?? null;
  if (from && to && from > to) return null;
  return {
    page,
    limit,
    hospitalId: (row.hospitalId as string | undefined) ?? null,
    from,
    to,
  };
}
export function auditScope(
  actor: CurrentUser,
  requested: string | null,
): string | null {
  if (
    !permits(actor, 'GET /audit-logs') ||
    (requested !== null && !isAuthId(requested))
  )
    return null;
  // The matrix grants Super Admin access to an explicit hospital record, not a global log dump.
  if (actor.role === 'SUPER_ADMIN') return requested;
  return actor.role === 'HOSPITAL_ADMIN' &&
    actor.hospitalId &&
    (requested === null || requested === actor.hospitalId)
    ? actor.hospitalId
    : null;
}
