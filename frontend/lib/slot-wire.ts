import type { AppointmentSlot, BookableSlots } from '@medcore/types';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function slotDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function shiftSlotDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function slotDateAt(timeZone: string, time: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(time)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function slotRange(from: unknown, to: unknown): boolean {
  return (
    slotDate(from) &&
    slotDate(to) &&
    to >= from &&
    Date.parse(to) - Date.parse(from) < 7 * 86400000
  );
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
export function slotProjection(
  value: unknown,
  hospitalId: string,
  doctorId: string,
  from: string,
  to: string,
  departmentId: string | null,
  allowOccupied: boolean,
): BookableSlots | null {
  if (
    !object(value) ||
    value.hospitalId !== hospitalId ||
    value.doctorId !== doctorId ||
    value.from !== from ||
    value.to !== to ||
    value.departmentId !== departmentId ||
    typeof value.timeZone !== 'string' ||
    !value.timeZone ||
    value.timeZone.length > 100 ||
    !Array.isArray(value.slots) ||
    value.slots.length > 2016 ||
    !Array.isArray(value.occupied) ||
    value.occupied.length + value.slots.length > 2016 ||
    (!allowOccupied && value.occupied.length > 0)
  )
    return null;
  const timeZone = value.timeZone;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    return null;
  }
  const slots: AppointmentSlot[] = [];
  const seen = new Set<string>();
  for (const s of value.slots) {
    if (
      !object(s) ||
      !uuid(s.id) ||
      seen.has(s.id) ||
      s.doctorId !== doctorId ||
      !uuid(s.departmentId) ||
      (departmentId !== null && s.departmentId !== departmentId) ||
      !instant(s.startsAt) ||
      !instant(s.endsAt)
    )
      return null;
    const duration = (Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000;
    const date = slotDateAt(timeZone, new Date(s.startsAt));
    if (
      !Number.isInteger(duration) ||
      duration < 5 ||
      duration > 120 ||
      date < from ||
      date > to ||
      (slots.length && slots[slots.length - 1].endsAt > s.startsAt)
    )
      return null;
    seen.add(s.id);
    slots.push({
      id: s.id,
      doctorId,
      departmentId: s.departmentId,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
    });
  }
  const occupied: BookableSlots['occupied'] = [];
  for (const s of value.occupied) {
    if (
      !object(s) ||
      !uuid(s.departmentId) ||
      (departmentId !== null && s.departmentId !== departmentId) ||
      !instant(s.startsAt) ||
      !instant(s.endsAt)
    )
      return null;
    const duration = (Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000;
    const date = slotDateAt(timeZone, new Date(s.startsAt));
    if (
      !Number.isInteger(duration) ||
      duration < 5 ||
      duration > 120 ||
      date < from ||
      date > to ||
      (occupied.length && occupied[occupied.length - 1].endsAt > s.startsAt)
    )
      return null;
    const start = s.startsAt,
      end = s.endsAt;
    if (slots.some((row) => row.startsAt < end && row.endsAt > start))
      return null;
    occupied.push({
      departmentId: s.departmentId,
      startsAt: start,
      endsAt: end,
    });
  }
  return {
    hospitalId,
    doctorId,
    timeZone,
    from,
    to,
    departmentId,
    slots,
    occupied,
  };
}
