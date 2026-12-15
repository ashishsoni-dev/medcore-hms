import type {
  AvailabilityException,
  AvailabilityWindow,
  CurrentUser,
  DoctorScheduleUpdate,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

export const MAX_WINDOWS = 48;
export const MAX_EXCEPTIONS = 48;
function record(
  value: unknown,
  keys: string[],
): Record<string, unknown> | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
export function minute(value: unknown, end = false): number | null {
  if (end && value === '24:00') return 1440;
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))
    return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
export function clock(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
export function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:[1-9]\d{3})-\d{2}-\d{2}$/.test(value))
    return false;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
export function validZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100 || !value) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
export function normalizeSchedule(
  windows: unknown,
  exceptions: unknown,
): Pick<DoctorScheduleUpdate, 'windows' | 'exceptions'> | null {
  if (
    !Array.isArray(windows) ||
    windows.length > MAX_WINDOWS ||
    !Array.isArray(exceptions) ||
    exceptions.length > MAX_EXCEPTIONS
  )
    return null;
  const normalized: AvailabilityWindow[] = [];
  const blocks: AvailabilityException[] = [];
  for (const item of windows) {
    const w = record(item, [
      'weekday',
      'startTime',
      'endTime',
      'slotMinutes',
      'departmentId',
    ]);
    if (
      !w ||
      typeof w.weekday !== 'number' ||
      !Number.isInteger(w.weekday) ||
      w.weekday < 0 ||
      w.weekday > 6 ||
      !isAuthId(w.departmentId) ||
      typeof w.slotMinutes !== 'number' ||
      !Number.isInteger(w.slotMinutes) ||
      w.slotMinutes < 5 ||
      w.slotMinutes > 120
    )
      return null;
    const start = minute(w.startTime),
      end = minute(w.endTime, true);
    if (start === null || end === null || end - start < w.slotMinutes)
      return null;
    normalized.push({
      weekday: w.weekday as AvailabilityWindow['weekday'],
      startTime: clock(start),
      endTime: clock(end),
      slotMinutes: w.slotMinutes,
      departmentId: w.departmentId,
    });
  }
  normalized.sort(
    (a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime),
  );
  if (
    normalized.some(
      (w, i) =>
        i > 0 &&
        normalized[i - 1].weekday === w.weekday &&
        normalized[i - 1].endTime > w.startTime,
    )
  )
    return null;
  for (const item of exceptions) {
    const e = record(item, ['date', 'unavailable', 'startTime', 'endTime']);
    if (!e || !calendarDate(e.date) || e.unavailable !== true) return null;
    const start = Object.hasOwn(e, 'startTime') ? minute(e.startTime) : null;
    const end = Object.hasOwn(e, 'endTime') ? minute(e.endTime, true) : null;
    if (Object.hasOwn(e, 'startTime') || Object.hasOwn(e, 'endTime')) {
      if (start === null || end === null || start >= end) return null;
      blocks.push({
        date: e.date,
        unavailable: true,
        startTime: clock(start),
        endTime: clock(end),
      });
    } else blocks.push({ date: e.date, unavailable: true });
  }
  blocks.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.startTime ?? '00:00').localeCompare(b.startTime ?? '00:00'),
  );
  if (
    blocks.some(
      (e, i) =>
        i > 0 &&
        blocks[i - 1].date === e.date &&
        (blocks[i - 1].endTime ?? '24:00') > (e.startTime ?? '00:00'),
    )
  )
    return null;
  return { windows: normalized, exceptions: blocks };
}
export function scheduleInput(value: unknown): DoctorScheduleUpdate | null {
  const row = record(value, ['timeZone', 'revision', 'windows', 'exceptions']);
  if (
    !row ||
    !validZone(row.timeZone) ||
    typeof row.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.revision)
  )
    return null;
  const normalized = normalizeSchedule(row.windows, row.exceptions);
  return normalized
    ? { timeZone: row.timeZone, revision: row.revision, ...normalized }
    : null;
}
export function scheduleScope(
  actor: CurrentUser,
  id: string,
  permission: 'GET /doctors/:id/availability' | 'PUT /doctors/:id/availability',
): string | null {
  if (!isAuthId(id) || !permits(actor, permission) || !actor.hospitalId)
    return null;
  if (
    actor.role === 'HOSPITAL_ADMIN' ||
    (actor.role === 'DOCTOR' && actor.doctorId === id)
  )
    return actor.hospitalId;
  return null;
}
