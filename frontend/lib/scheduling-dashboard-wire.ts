import type {
  AppointmentStatus,
  LabStatus,
  AppointmentSummary,
  CurrentUser,
  DashboardPrescription,
  DashboardRegistration,
  SchedulingDashboard,
} from '@medcore/types';
import {
  appointmentProjection,
  appointmentStatuses,
} from './appointment-wire.ts';
import { slotDate, slotDateAt } from './slot-wire.ts';
import { labStatuses } from './lab-wire.ts';

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const text = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 200;
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const instant = (v: unknown): v is string =>
  typeof v === 'string' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;

export function hasSchedulingDashboard(user: CurrentUser): boolean {
  return (
    user.active &&
    user.emailVerified &&
    uuid(user.hospitalId) &&
    ['GET /dashboard', 'GET /appointments', 'GET /patients'].every((p) =>
      user.permissions.includes(p),
    ) &&
    ((user.role === 'RECEPTIONIST' && user.permissions.includes('GET /invoices')) ||
      (user.role === 'DOCTOR' &&
        uuid(user.doctorId) &&
        ['GET /prescriptions', 'GET /bed-allocations', 'GET /lab-orders'].every((p) =>
          user.permissions.includes(p),
        )))
  );
}

export function schedulingDashboardProjection(
  raw: unknown,
  user: CurrentUser,
): SchedulingDashboard | null {
  if (
    !hasSchedulingDashboard(user) ||
    !uuid(user.hospitalId) ||
    !object(raw) ||
    raw.hospitalId !== user.hospitalId ||
    raw.role !== user.role ||
    !text(raw.hospitalName) ||
    !text(raw.timeZone) ||
    !slotDate(raw.today) ||
    !instant(raw.asOf) ||
    !object(raw.statusCounts) ||
    !Array.isArray(raw.appointments)
  )
    return null;
  const { timeZone, today, asOf, hospitalName } = raw;
  try {
    if (slotDateAt(timeZone, new Date(asOf)) !== today) return null;
  } catch {
    return null;
  }
  const statusCounts = {} as Record<AppointmentStatus, number>;
  for (const status of appointmentStatuses) {
    const n = raw.statusCounts[status];
    if (!count(n)) return null;
    statusCounts[status] = n;
  }
  if (Object.keys(raw.statusCounts).length !== appointmentStatuses.length)
    return null;
  const total = Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
  if (!count(total) || raw.appointments.length !== Math.min(12, total))
    return null;
  const appointments: AppointmentSummary[] = [];
  const seen = new Set<string>();
  const listedCounts = Object.fromEntries(
    appointmentStatuses.map((s) => [s, 0]),
  ) as Record<AppointmentStatus, number>;
  for (const entry of raw.appointments) {
    const a = appointmentProjection(entry, user);
    if (
      !a ||
      seen.has(a.id) ||
      a.timeZone !== timeZone ||
      a.hospitalName !== hospitalName ||
      slotDateAt(timeZone, new Date(a.startsAt)) !== today ||
      ++listedCounts[a.status] > statusCounts[a.status]
    )
      return null;
    const previous = appointments[appointments.length - 1];
    if (
      previous &&
      (previous.startsAt > a.startsAt ||
        (previous.startsAt === a.startsAt && previous.id >= a.id))
    )
      return null;
    seen.add(a.id);
    appointments.push(a);
  }
  const common = {
    hospitalId: user.hospitalId,
    hospitalName,
    timeZone,
    today,
    asOf,
    statusCounts,
    appointments,
  };
  if (user.role === 'DOCTOR') {
    if (
      !count(raw.admittedPatients) ||
      !Array.isArray(raw.upcomingDates) ||
      raw.upcomingDates.length > 31 ||
      !Array.isArray(raw.recentPrescriptions) ||
      raw.recentPrescriptions.length > 6 ||
      'recentRegistrations' in raw ||
      'registrationsToday' in raw ||
      'draftInvoices' in raw
    )
      return null;
    const labStatusCounts = {} as Record<LabStatus, number>;
    if (!object(raw.labStatusCounts) || Object.keys(raw.labStatusCounts).length !== labStatuses.length) return null;
    for (const status of labStatuses) {
      const value = raw.labStatusCounts[status];
      if (!count(value)) return null;
      labStatusCounts[status] = value;
    }
    if (!count(Object.values(labStatusCounts).reduce((sum, value) => sum + value, 0))) return null;
    const upcomingDates: { date: string; count: number }[] = [];
    for (const v of raw.upcomingDates) {
      if (
        !object(v) ||
        !slotDate(v.date) ||
        v.date < today ||
        v.date.slice(0, 7) !== today.slice(0, 7) ||
        !count(v.count) ||
        v.count === 0 ||
        (upcomingDates.length &&
          upcomingDates[upcomingDates.length - 1].date >= v.date) ||
        (v.date === today &&
          v.count > statusCounts.PENDING + statusCounts.CONFIRMED)
      )
        return null;
      upcomingDates.push({ date: v.date, count: v.count });
    }
    const recentPrescriptions: DashboardPrescription[] = [];
    const rxSeen = new Set<string>();
    for (const r of raw.recentPrescriptions) {
      if (
        !object(r) ||
        r.hospitalId !== user.hospitalId ||
        !uuid(r.id) ||
        rxSeen.has(r.id) ||
        !uuid(r.doctorId) ||
        r.doctorId !== user.doctorId ||
        !uuid(r.patientId) ||
        !uuid(r.medicalRecordId) ||
        !text(r.patientName) ||
        !text(r.patientNumber) ||
        !instant(r.issuedAt) ||
        r.issuedAt > asOf
      )
        return null;
      const prev = recentPrescriptions[recentPrescriptions.length - 1];
      if (
        prev &&
        (prev.issuedAt < r.issuedAt ||
          (prev.issuedAt === r.issuedAt && prev.id >= r.id))
      )
        return null;
      rxSeen.add(r.id);
      recentPrescriptions.push({
        id: r.id,
        hospitalId: user.hospitalId,
        doctorId: r.doctorId,
        patientId: r.patientId,
        medicalRecordId: r.medicalRecordId,
        patientName: r.patientName,
        patientNumber: r.patientNumber,
        issuedAt: r.issuedAt,
      });
    }
    return {
      ...common,
      role: 'DOCTOR',
      admittedPatients: raw.admittedPatients,
      labStatusCounts,
      upcomingDates,
      recentPrescriptions,
    };
  }
  if (
    !count(raw.registrationsToday) ||
    !count(raw.draftInvoices) ||
    !Array.isArray(raw.recentRegistrations) ||
    raw.recentRegistrations.length !== Math.min(raw.registrationsToday, 6) ||
    'recentPrescriptions' in raw ||
    'upcomingDates' in raw ||
    'admittedPatients' in raw ||
    'labStatusCounts' in raw
  )
    return null;
  const recentRegistrations: DashboardRegistration[] = [];
  const patientSeen = new Set<string>();
  for (const r of raw.recentRegistrations) {
    if (
      !object(r) ||
      r.hospitalId !== user.hospitalId ||
      !uuid(r.id) ||
      patientSeen.has(r.id) ||
      !text(r.name) ||
      !text(r.patientNumber) ||
      !instant(r.registeredAt) ||
      r.registeredAt > asOf ||
      slotDateAt(timeZone, new Date(r.registeredAt)) !== today
    )
      return null;
    const prev = recentRegistrations[recentRegistrations.length - 1];
    if (
      prev &&
      (prev.registeredAt < r.registeredAt ||
        (prev.registeredAt === r.registeredAt && prev.id >= r.id))
    )
      return null;
    patientSeen.add(r.id);
    recentRegistrations.push({
      id: r.id,
      hospitalId: user.hospitalId,
      name: r.name,
      patientNumber: r.patientNumber,
      registeredAt: r.registeredAt,
    });
  }
  return {
    ...common,
    role: 'RECEPTIONIST',
    registrationsToday: raw.registrationsToday,
    draftInvoices: raw.draftInvoices,
    recentRegistrations,
  };
}

/** A calendar date is not a browser-local timestamp. Monday is the first column. */
export function dashboardMonth(today: string): {
  first: number;
  dates: string[];
} {
  if (!slotDate(today)) return { first: 0, dates: [] };
  const month = today.slice(0, 7),
    firstDay = new Date(`${month}-01T00:00:00.000Z`);
  const next = new Date(firstDay);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const days = Math.round((next.getTime() - firstDay.getTime()) / 86400000);
  return {
    first: (firstDay.getUTCDay() + 6) % 7,
    dates: Array.from(
      { length: days },
      (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
    ),
  };
}
