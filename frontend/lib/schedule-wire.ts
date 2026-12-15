import type {
  AvailabilityException,
  AvailabilityWindow,
  DoctorSchedule,
  DoctorScheduleUpdate,
} from '@medcore/types';

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const minute = (v: unknown, end = false): number | null =>
  end && v === '24:00'
    ? 1440
    : typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)
      ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3))
      : null;
const date = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[1-9]\d{3}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + 'T00:00:00Z')) &&
  new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
function zone(v: unknown): v is string {
  if (typeof v !== 'string' || !v || v.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}
export function scheduleBody(v: unknown): DoctorScheduleUpdate | null {
  if (
    !object(v) ||
    !zone(v.timeZone) ||
    typeof v.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.revision) ||
    !Array.isArray(v.windows) ||
    !Array.isArray(v.exceptions) ||
    v.windows.length > 48 ||
    v.exceptions.length > 48
  )
    return null;
  const windows: AvailabilityWindow[] = [],
    exceptions: AvailabilityException[] = [];
  for (const w of v.windows) {
    if (
      !object(w) ||
      typeof w.weekday !== 'number' ||
      !Number.isInteger(w.weekday) ||
      w.weekday < 0 ||
      w.weekday > 6 ||
      !uuid(w.departmentId) ||
      typeof w.slotMinutes !== 'number' ||
      !Number.isInteger(w.slotMinutes) ||
      w.slotMinutes < 5 ||
      w.slotMinutes > 120 ||
      typeof w.startTime !== 'string' ||
      typeof w.endTime !== 'string'
    )
      return null;
    const start = minute(w.startTime),
      end = minute(w.endTime, true);
    if (start === null || end === null || end - start < w.slotMinutes)
      return null;
    windows.push({
      weekday: w.weekday as AvailabilityWindow['weekday'],
      startTime: w.startTime,
      endTime: w.endTime,
      slotMinutes: w.slotMinutes,
      departmentId: w.departmentId,
    });
  }
  windows.sort(
    (a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime),
  );
  if (
    windows.some(
      (w, i) =>
        i > 0 &&
        windows[i - 1].weekday === w.weekday &&
        windows[i - 1].endTime > w.startTime,
    )
  )
    return null;
  for (const e of v.exceptions) {
    if (!object(e) || !date(e.date) || e.unavailable !== true) return null;
    if (e.startTime === undefined && e.endTime === undefined)
      exceptions.push({ date: e.date, unavailable: true });
    else {
      const start = minute(e.startTime),
        end = minute(e.endTime, true);
      if (
        start === null ||
        end === null ||
        start >= end ||
        typeof e.startTime !== 'string' ||
        typeof e.endTime !== 'string'
      )
        return null;
      exceptions.push({
        date: e.date,
        unavailable: true,
        startTime: e.startTime,
        endTime: e.endTime,
      });
    }
  }
  exceptions.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.startTime ?? '00:00').localeCompare(b.startTime ?? '00:00'),
  );
  if (
    exceptions.some(
      (e, i) =>
        i > 0 &&
        exceptions[i - 1].date === e.date &&
        (exceptions[i - 1].endTime ?? '24:00') > (e.startTime ?? '00:00'),
    )
  )
    return null;
  return { timeZone: v.timeZone, revision: v.revision, windows, exceptions };
}
export function scheduleProjection(
  v: unknown,
  hospitalId: string,
  doctorId: string,
): DoctorSchedule | null {
  if (
    !object(v) ||
    v.hospitalId !== hospitalId ||
    v.doctorId !== doctorId ||
    typeof v.doctorName !== 'string' ||
    !v.doctorName.trim() ||
    v.doctorName.length > 120 ||
    !Array.isArray(v.departments) ||
    v.departments.length > 100
  )
    return null;
  const body = scheduleBody(v);
  if (!body) return null;
  const departments: { id: string; name: string; active: boolean }[] = [];
  for (const d of v.departments) {
    if (
      !object(d) ||
      !uuid(d.id) ||
      typeof d.name !== 'string' ||
      !d.name.trim() ||
      d.name.length > 120 ||
      typeof d.active !== 'boolean' ||
      departments.some((p) => p.id === d.id)
    )
      return null;
    departments.push({ id: d.id, name: d.name, active: d.active });
  }
  if (
    body.windows.some((w) => !departments.some((d) => d.id === w.departmentId))
  )
    return null;
  return {
    doctorId,
    hospitalId,
    doctorName: v.doctorName,
    departments,
    ...body,
  };
}
