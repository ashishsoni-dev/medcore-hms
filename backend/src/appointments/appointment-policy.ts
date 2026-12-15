import type {
  AppointmentStatus,
  BookingInput,
  CurrentUser,
  EmergencyBookingInput,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { calendarDate } from '../availability/availability-policy';

export const appointmentStatuses: readonly AppointmentStatus[] = [
  'PENDING',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];
function record(value: unknown, keys: string[], query = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((k) => keys.includes(k)) ? row : null;
}
export function bookingInput(value: unknown): BookingInput | null {
  const row = record(value, [
    'patientId',
    'doctorId',
    'departmentId',
    'slotId',
  ]);
  if (
    !row ||
    !isAuthId(row.doctorId) ||
    !isAuthId(row.departmentId) ||
    !isAuthId(row.slotId) ||
    (Object.hasOwn(row, 'patientId') && !isAuthId(row.patientId))
  )
    return null;
  return {
    doctorId: row.doctorId,
    departmentId: row.departmentId,
    slotId: row.slotId,
    ...(isAuthId(row.patientId) ? { patientId: row.patientId } : {}),
  };
}
export function emergencyBookingInput(
  value: unknown,
): EmergencyBookingInput | null {
  const row = record(value, [
    'patientId',
    'doctorId',
    'departmentId',
    'reason',
  ]);
  if (
    !row ||
    !isAuthId(row.patientId) ||
    !isAuthId(row.doctorId) ||
    !isAuthId(row.departmentId) ||
    typeof row.reason !== 'string' ||
    row.reason.length > 500 ||
    !row.reason.trim() ||
    Array.from(row.reason).some((c) => {
      const n = c.charCodeAt(0);
      return n <= 31 || (n >= 127 && n <= 159);
    })
  )
    return null;
  return {
    patientId: row.patientId,
    doctorId: row.doctorId,
    departmentId: row.departmentId,
    reason: row.reason.trim(),
  };
}
export function bookingPatient(
  actor: CurrentUser,
  input: BookingInput,
): string | null {
  if (!actor.hospitalId || !permits(actor, 'POST /appointments')) return null;
  if (actor.role === 'RECEPTIONIST')
    return isAuthId(input.patientId) ? input.patientId : null;
  // Self booking never accepts a caller-selected patient identity, even if it matches.
  if (
    actor.role === 'PATIENT' &&
    input.patientId === undefined &&
    isAuthId(actor.patientId)
  )
    return actor.patientId;
  return null;
}
export interface AppointmentQuery {
  page: number;
  limit: number;
  search: string;
  from: string | null;
  to: string | null;
  status: AppointmentStatus | null;
  doctorId: string | null;
  departmentId: string | null;
  includeFilters?: true;
}
export function appointmentQuery(value: unknown): AppointmentQuery | null {
  const row = record(
    value,
    [
      'page',
      'limit',
      'search',
      'from',
      'to',
      'status',
      'doctorId',
      'departmentId',
      'includeFilters',
    ],
    true,
  );
  if (
    !row ||
    (row.includeFilters !== undefined && row.includeFilters !== 'true')
  )
    return null;
  const integer = (v: unknown, fallback: number, max: number) =>
    v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100);
  const search = row.search === undefined ? '' : row.search;
  const from = row.from === undefined ? null : row.from,
    to = row.to === undefined ? null : row.to;
  const status = row.status === undefined ? null : row.status,
    doctorId = row.doctorId === undefined ? null : row.doctorId,
    departmentId = row.departmentId === undefined ? null : row.departmentId;
  if (
    !page ||
    !limit ||
    typeof search !== 'string' ||
    search.length > 120 ||
    Array.from(search).some((c) => {
      const n = c.charCodeAt(0);
      return n <= 31 || (n >= 127 && n <= 159);
    }) ||
    (from !== null && !calendarDate(from)) ||
    (to !== null && !calendarDate(to)) ||
    (from && to && from > to) ||
    (status !== null && !appointmentStatuses.some((s) => s === status)) ||
    (doctorId !== null && !isAuthId(doctorId)) ||
    (departmentId !== null && !isAuthId(departmentId))
  )
    return null;
  return {
    page,
    limit,
    search: search.trim(),
    from,
    to,
    status: status as AppointmentStatus | null,
    doctorId,
    departmentId,
    ...(row.includeFilters === 'true' ? { includeFilters: true as const } : {}),
  };
}
export function appointmentScope(
  actor: CurrentUser,
  permission: 'GET /appointments' | 'GET /appointments/:id',
) {
  if (!actor.hospitalId || !permits(actor, permission)) return null;
  if (actor.role === 'DOCTOR')
    return isAuthId(actor.doctorId)
      ? {
          hospitalId: actor.hospitalId,
          doctorId: actor.doctorId,
          patientId: null,
        }
      : null;
  if (actor.role === 'PATIENT')
    return isAuthId(actor.patientId)
      ? {
          hospitalId: actor.hospitalId,
          doctorId: null,
          patientId: actor.patientId,
        }
      : null;
  if (actor.role === 'HOSPITAL_ADMIN' || actor.role === 'RECEPTIONIST')
    return { hospitalId: actor.hospitalId, doctorId: null, patientId: null };
  return null;
}

export type AppointmentMutation =
  | { kind: 'reschedule'; version: number; slotId: string }
  | {
      kind: 'status';
      version: number;
      status: 'CONFIRMED' | 'NO_SHOW' | 'IN_PROGRESS' | 'COMPLETED';
    }
  | { kind: 'cancel' | 'archive'; version: number };

export function appointmentMutation(
  kind: AppointmentMutation['kind'],
  raw: unknown,
): AppointmentMutation | null {
  const row = record(
    raw,
    kind === 'reschedule'
      ? ['version', 'slotId']
      : kind === 'status'
        ? ['version', 'status']
        : ['version'],
  );
  if (
    !row ||
    typeof row.version !== 'number' ||
    !Number.isInteger(row.version) ||
    row.version < 0 ||
    row.version >= 2147483647
  )
    return null;
  const version = row.version;
  if (kind === 'reschedule')
    return isAuthId(row.slotId) ? { kind, version, slotId: row.slotId } : null;
  if (kind === 'status')
    return row.status === 'CONFIRMED' ||
      row.status === 'NO_SHOW' ||
      row.status === 'IN_PROGRESS' ||
      row.status === 'COMPLETED'
      ? { kind, version, status: row.status }
      : null;
  return { kind, version };
}
export const mutationPermissions = {
  reschedule: 'PATCH /appointments/:id/reschedule',
  status: 'PATCH /appointments/:id/status',
  cancel: 'POST /appointments/:id/cancel',
  archive: 'DELETE /appointments/:id',
} as const;

/** The receptionist handles scheduling; only the assigned doctor handles encounters. */
export function canMutateAppointment(
  actor: CurrentUser,
  kind: AppointmentMutation['kind'],
): boolean {
  return (
    !!actor.hospitalId &&
    permits(actor, mutationPermissions[kind]) &&
    (actor.role === 'RECEPTIONIST' ||
      (actor.role === 'DOCTOR' &&
        kind === 'status' &&
        isAuthId(actor.doctorId)) ||
      (actor.role === 'PATIENT' &&
        (kind === 'cancel' || kind === 'reschedule') &&
        isAuthId(actor.patientId)))
  );
}
export function canSetAppointmentStatus(
  actor: CurrentUser,
  status: AppointmentStatus,
): boolean {
  return (
    canMutateAppointment(actor, 'status') &&
    ((actor.role === 'RECEPTIONIST' &&
      (status === 'CONFIRMED' || status === 'NO_SHOW')) ||
      (actor.role === 'DOCTOR' &&
        permits(actor, 'POST /medical-records') &&
        (status === 'IN_PROGRESS' || status === 'COMPLETED')))
  );
}
export function validAppointmentChange(
  current: {
    status: AppointmentStatus;
    emergency: boolean;
    startsAt: Date;
    endsAt: Date;
  },
  input: AppointmentMutation,
  now: Date,
  receptionist = false,
): boolean {
  const future = current.startsAt > now;
  switch (input.kind) {
    case 'reschedule':
      return (
        !current.emergency &&
        future &&
        (current.status === 'PENDING' || current.status === 'CONFIRMED')
      );
    case 'cancel':
      return (
        (future || (current.emergency && receptionist)) &&
        (current.status === 'PENDING' || current.status === 'CONFIRMED')
      );
    case 'archive':
      return current.status === 'CANCELLED' || current.status === 'NO_SHOW';
    case 'status':
      if (input.status === 'CONFIRMED') return current.status === 'PENDING';
      if (input.status === 'COMPLETED') return current.status === 'IN_PROGRESS';
      return current.status === 'CONFIRMED' && current.startsAt <= now;
  }
}
