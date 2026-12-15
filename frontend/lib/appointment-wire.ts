import type {
  AppointmentDetail,
  AppointmentFilterOptions,
  AppointmentHistoryEntry,
  AppointmentStatus,
  AppointmentSummary,
  CurrentUser,
} from '@medcore/types';
import { slotDate, slotDateAt, shiftSlotDate } from './slot-wire.ts';

export const appointmentStatuses = [
  'PENDING',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;
export const statusLabels: Record<AppointmentStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  NO_SHOW: 'No show',
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const text = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 200;
const instant = (v: unknown): v is string =>
  typeof v === 'string' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
export function appointmentProjection(
  value: unknown,
  user: CurrentUser,
): AppointmentSummary | null {
  if (
    !object(value) ||
    !uuid(user.hospitalId) ||
    value.hospitalId !== user.hospitalId ||
    !uuid(value.id) ||
    !uuid(value.patientId) ||
    !uuid(value.doctorId) ||
    !uuid(value.departmentId) ||
    !instant(value.startsAt) ||
    !instant(value.endsAt) ||
    value.startsAt >= value.endsAt ||
    !appointmentStatuses.some((s) => s === value.status) ||
    typeof value.emergency !== 'boolean' ||
    !appointmentVersion(value.version) ||
    !text(value.hospitalName) ||
    !text(value.patientName) ||
    !text(value.patientNumber) ||
    !text(value.doctorName) ||
    !text(value.departmentName) ||
    !text(value.timeZone)
  )
    return null;
  if (
    (user.role === 'PATIENT' && value.patientId !== user.patientId) ||
    (user.role === 'DOCTOR' && value.doctorId !== user.doctorId) ||
    !['PATIENT', 'DOCTOR', 'RECEPTIONIST', 'HOSPITAL_ADMIN'].includes(user.role)
  )
    return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
  } catch {
    return null;
  }
  return {
    id: value.id,
    hospitalId: user.hospitalId,
    patientId: value.patientId,
    doctorId: value.doctorId,
    departmentId: value.departmentId,
    startsAt: value.startsAt,
    endsAt: value.endsAt,
    status: value.status as AppointmentStatus,
    emergency: value.emergency,
    version: value.version,
    hospitalName: value.hospitalName,
    patientName: value.patientName,
    patientNumber: value.patientNumber,
    doctorName: value.doctorName,
    departmentName: value.departmentName,
    timeZone: value.timeZone,
  };
}

export function appointmentVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2147483647
  );
}
export const historyLabels: Record<AppointmentHistoryEntry['action'], string> =
  {
    APPOINTMENT_BOOKED: 'Booked',
    APPOINTMENT_CONFIRMED: 'Confirmed',
    APPOINTMENT_RESCHEDULED: 'Rescheduled',
    APPOINTMENT_CANCELLED: 'Cancelled',
    APPOINTMENT_NO_SHOW: 'Marked no-show',
    APPOINTMENT_EMERGENCY_BOOKED: 'Emergency booked',
    APPOINTMENT_STARTED: 'Encounter started',
    APPOINTMENT_COMPLETED: 'Encounter completed',
  };
export function appointmentDetailProjection(
  value: unknown,
  user: CurrentUser,
): AppointmentDetail | null {
  const item = appointmentProjection(value, user);
  if (
    !item ||
    !object(value) ||
    !Array.isArray(value.history) ||
    value.history.length > 100 ||
    typeof value.historyTruncated !== 'boolean' ||
    (value.historyTruncated && value.history.length !== 100)
  )
    return null;
  const history: AppointmentHistoryEntry[] = [];
  for (const row of value.history) {
    if (
      !object(row) ||
      typeof row.action !== 'string' ||
      !Object.hasOwn(historyLabels, row.action) ||
      !instant(row.at) ||
      !appointmentStatuses.some((s) => s === row.status) ||
      (history.length && history[history.length - 1].at < row.at)
    )
      return null;
    const action = row.action as AppointmentHistoryEntry['action'],
      status = row.status as AppointmentStatus;
    if (
      ((action === 'APPOINTMENT_BOOKED' ||
        action === 'APPOINTMENT_EMERGENCY_BOOKED') &&
        status !== 'PENDING') ||
      (action === 'APPOINTMENT_STARTED' && status !== 'IN_PROGRESS') ||
      (action === 'APPOINTMENT_COMPLETED' && status !== 'COMPLETED') ||
      (action === 'APPOINTMENT_CONFIRMED' && status !== 'CONFIRMED') ||
      (action === 'APPOINTMENT_CANCELLED' && status !== 'CANCELLED') ||
      (action === 'APPOINTMENT_NO_SHOW' && status !== 'NO_SHOW') ||
      (action === 'APPOINTMENT_RESCHEDULED' &&
        status !== 'PENDING' &&
        status !== 'CONFIRMED')
    )
      return null;
    history.push({ action, at: row.at, status });
  }
  return { ...item, history, historyTruncated: value.historyTruncated };
}
export type AppointmentAction =
  | { kind: 'reschedule'; slot: import('@medcore/types').AppointmentSlot }
  | {
      kind: 'confirm' | 'no-show' | 'cancel' | 'archive' | 'start' | 'complete';
    };
export function appointmentActions(
  user: CurrentUser,
  item: AppointmentSummary,
  now = Date.now(),
): AppointmentAction['kind'][] {
  if (!appointmentProjection(item, user)) return [];
  const future = Date.parse(item.startsAt) > now,
    open = item.status === 'PENDING' || item.status === 'CONFIRMED';
  const result: AppointmentAction['kind'][] = [];
  if (user.role === 'DOCTOR') {
    if (item.status === 'CONFIRMED' && !future) result.push('start');
    if (item.status === 'IN_PROGRESS') result.push('complete');
    return result;
  }
  if (user.role === 'RECEPTIONIST' && item.status === 'PENDING')
    result.push('confirm');
  if (
    (user.role === 'RECEPTIONIST' || user.role === 'PATIENT') &&
    open &&
    (future || (user.role === 'RECEPTIONIST' && item.emergency))
  ) {
    if (!item.emergency) result.push('reschedule');
    result.push('cancel');
  }
  if (user.role === 'RECEPTIONIST' && item.status === 'CONFIRMED' && !future)
    result.push('no-show');
  if (
    user.role === 'RECEPTIONIST' &&
    (item.status === 'CANCELLED' || item.status === 'NO_SHOW')
  )
    result.push('archive');
  return result;
}

export function emergencyReason(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 500 ||
    !value.trim() ||
    Array.from(value).some((c) => {
      const n = c.charCodeAt(0);
      return n <= 31 || (n >= 127 && n <= 159);
    })
  )
    return null;
  return value.trim();
}

/** Safe optional list metadata: only historical doctor/department choices and the authenticated hospital calendar. */
export function appointmentFiltersProjection(
  value: unknown,
  user: CurrentUser,
): AppointmentFilterOptions | null {
  if (
    !object(value) ||
    !uuid(user.hospitalId) ||
    value.hospitalId !== user.hospitalId ||
    !text(value.timeZone) ||
    !slotDate(value.today) ||
    typeof value.truncated !== 'boolean' ||
    !['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'HOSPITAL_ADMIN'].includes(user.role)
  )
    return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
  } catch {
    return null;
  }
  function choices(rows: unknown): { id: string; name: string }[] | null {
    if (!Array.isArray(rows) || rows.length > 200) return null;
    const seen = new Set<string>(),
      result: { id: string; name: string }[] = [];
    for (const row of rows) {
      if (!object(row) || !uuid(row.id) || seen.has(row.id) || !text(row.name))
        return null;
      seen.add(row.id);
      result.push({ id: row.id, name: row.name });
    }
    return result;
  }
  const doctors = choices(value.doctors),
    departments = choices(value.departments);
  if (
    !doctors ||
    !departments ||
    (user.role === 'DOCTOR' &&
      (!uuid(user.doctorId) || doctors.some((d) => d.id !== user.doctorId))) ||
    (value.truncated && doctors.length !== 200 && departments.length !== 200)
  )
    return null;
  return {
    hospitalId: user.hospitalId,
    timeZone: value.timeZone,
    today: value.today,
    doctors,
    departments,
    truncated: value.truncated,
  };
}
export function appointmentWeek(
  from: unknown,
): { from: string; to: string; days: string[] } | null {
  if (!slotDate(from) || from > '9999-12-25') return null;
  const days = Array.from({ length: 7 }, (_, i) => shiftSlotDate(from, i));
  return { from, to: days[6], days };
}
/** Only the current server page is grouped. Empty groups do not imply the entire day is empty. */
export function groupAppointmentWeek(
  from: string,
  items: readonly AppointmentSummary[],
): { day: string; items: AppointmentSummary[] }[] {
  const week = appointmentWeek(from);
  if (!week) return [];
  const groups = week.days.map((day) => ({
    day,
    items: [] as AppointmentSummary[],
  }));
  for (const a of items) {
    const day = slotDateAt(a.timeZone, new Date(a.startsAt));
    const group = groups.find((g) => g.day === day);
    if (group) group.items.push(a);
  }
  for (const group of groups)
    group.items.sort(
      (a, b) =>
        a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id),
    );
  return groups;
}
