import type { DoctorSchedule } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { calendarDate, minute } from './availability-policy';

export const SLOT_CACHE_SECONDS = 60;
export const MAX_SLOT_DAYS = 7;
export const SLOT_HORIZON_DAYS = 90;
const DAY = 86400000;
const MINUTE = 60000;
export interface SlotQuery {
  from: string;
  to: string;
  departmentId: string | null;
}
export interface SlotWindow {
  departmentId: string;
  startsAt: string;
  endsAt: string;
}
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);
}
export function slotQuery(value: unknown): SlotQuery | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
    return null;
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).some(
      (key) => !['from', 'to', 'departmentId'].includes(key),
    ) ||
    !calendarDate(row.from) ||
    !calendarDate(row.to) ||
    row.to < row.from ||
    Date.parse(row.to) - Date.parse(row.from) >= MAX_SLOT_DAYS * DAY ||
    (row.departmentId !== undefined && !isAuthId(row.departmentId))
  )
    return null;
  return {
    from: row.from,
    to: row.to,
    departmentId: (row.departmentId as string | undefined) ?? null,
  };
}
function dateFormatter(zone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}
function localKey(format: Intl.DateTimeFormat, time: number): string {
  const parts = Object.fromEntries(
    format.formatToParts(time).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function localDate(zone: string, time: number): string {
  return localKey(dateFormatter(zone), time).slice(0, 10);
}
export function withinHorizon(query: SlotQuery, today: string): boolean {
  return query.from >= today && query.to <= addDays(today, SLOT_HORIZON_DAYS);
}
function clockKey(date: string, value: number): string {
  if (value === 1440) return `${addDays(date, 1)}T00:00`;
  return `${date}T${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
/** Pure schedule expansion. Repeated/nonexistent local minutes and offset-crossing slots are deliberately not bookable. */
export function expandSlots(
  schedule: DoctorSchedule,
  query: SlotQuery,
): SlotWindow[] {
  const format = dateFormatter(schedule.timeZone);
  const minutes = new Map<string, number | null>();
  const next = addDays(query.to, 1);
  for (
    let t = Date.parse(query.from) - DAY;
    t <= Date.parse(next) + DAY;
    t += MINUTE
  ) {
    const key = localKey(format, t);
    if (key.slice(0, 10) < query.from || key.slice(0, 10) > next) continue;
    minutes.set(key, minutes.has(key) ? null : t);
  }
  const result: SlotWindow[] = [];
  for (let date = query.from; date <= query.to; date = addDays(date, 1)) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const exceptions = schedule.exceptions.filter((e) => e.date === date);
    for (const w of schedule.windows) {
      if (
        w.weekday !== weekday ||
        !schedule.departments.some((d) => d.id === w.departmentId && d.active)
      )
        continue;
      const start = minute(w.startTime)!;
      const end = minute(w.endTime, true)!;
      for (let m = start; m + w.slotMinutes <= end; m += w.slotMinutes) {
        const finish = m + w.slotMinutes;
        if (
          exceptions.some(
            (e) =>
              (minute(e.startTime) ?? 0) < finish &&
              (minute(e.endTime, true) ?? 1440) > m,
          )
        )
          continue;
        const first = minutes.get(clockKey(date, m));
        if (first == null) continue;
        let valid = true;
        for (let n = m + 1; n <= finish; n++) {
          if (minutes.get(clockKey(date, n)) !== first + (n - m) * MINUTE) {
            valid = false;
            break;
          }
        }
        if (!valid) continue;
        result.push({
          departmentId: w.departmentId,
          startsAt: new Date(first).toISOString(),
          endsAt: new Date(first + w.slotMinutes * MINUTE).toISOString(),
        });
      }
    }
  }
  return result.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
