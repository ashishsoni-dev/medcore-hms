import type {
  CareDashboardContext,
  CoreDashboard,
  CurrentUser,
  DashboardAssignedPatient,
  DashboardCareActivity,
  DashboardReleasedPrescription,
  DashboardReleasedRecord,
  DashboardVital,
  DashboardWard,
  NurseDashboard,
  PatientDashboard,
} from '@medcore/types';
import { appointmentProjection } from './appointment-wire.ts';
import { hasOperationalDashboard, operationalDashboardProjection } from './operational-dashboard-wire.ts';
import { slotDate, slotDateAt } from './slot-wire.ts';
import { bmiFor, vitalsBody } from './record-wire.ts';
import {
  hasSchedulingDashboard,
  schedulingDashboardProjection,
} from './scheduling-dashboard-wire.ts';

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
const grants = (user: CurrentUser, permissions: string[]) =>
  permissions.every((p) => user.permissions.includes(p));

export function hasCareDashboard(user: CurrentUser): boolean {
  if (
    !user.active ||
    !user.emailVerified ||
    !uuid(user.hospitalId) ||
    !uuid(user.id) ||
    !grants(user, ['GET /dashboard', 'GET /medical-records/:patientId'])
  )
    return false;
  if (user.role === 'NURSE')
    return grants(user, [
      'GET /patients',
      'GET /wards',
      'GET /rooms',
      'GET /beds',
      'GET /bed-allocations',
    ]);
  return (
    user.role === 'PATIENT' &&
    uuid(user.patientId) &&
    grants(user, ['GET /appointments', 'GET /prescriptions', 'GET /lab-orders', 'GET /invoices'])
  );
}
export function hasCoreDashboard(user: CurrentUser): boolean {
  return hasSchedulingDashboard(user) || hasCareDashboard(user) || hasOperationalDashboard(user);
}

function context(
  raw: Record<string, unknown>,
  user: CurrentUser,
): CareDashboardContext | null {
  if (
    !uuid(user.hospitalId) ||
    raw.hospitalId !== user.hospitalId ||
    raw.role !== user.role ||
    !text(raw.hospitalName) ||
    !text(raw.timeZone) ||
    !slotDate(raw.today) ||
    !instant(raw.asOf)
  )
    return null;
  try {
    if (slotDateAt(raw.timeZone, new Date(raw.asOf)) !== raw.today) return null;
  } catch {
    return null;
  }
  return {
    hospitalId: user.hospitalId,
    hospitalName: raw.hospitalName,
    timeZone: raw.timeZone,
    today: raw.today,
    asOf: raw.asOf,
  };
}
function rows<T extends { id: string }>(
  raw: unknown,
  max: number,
  project: (v: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(raw) || raw.length > max) return null;
  const result: T[] = [],
    seen = new Set<string>();
  for (const item of raw) {
    const value = project(item);
    if (!value || seen.has(value.id)) return null;
    seen.add(value.id);
    result.push(value);
  }
  return result;
}
function newest<T extends { id: string }>(
  items: T[],
  time: (v: T) => string,
): boolean {
  return items.every(
    (v, i) =>
      i === 0 ||
      time(items[i - 1]) > time(v) ||
      (time(items[i - 1]) === time(v) && items[i - 1].id < v.id),
  );
}
function nurseProjection(
  raw: Record<string, unknown>,
  base: CareDashboardContext,
): NurseDashboard | null {
  if (
    !count(raw.assignedPatients) ||
    !count(raw.assignedWards) ||
    !count(raw.activeBeds) ||
    !count(raw.occupiedBeds) ||
    raw.occupiedBeds > raw.activeBeds ||
    [
      'appointments',
      'recentRecords',
      'recentPrescriptions',
      'patientId',
      'releasedRecords',
      'approvedLabReports',
      'issuedInvoices',
      'outstandingBalance',
      'statusCounts',
    ].some((k) => k in raw)
  )
    return null;
  const wards = rows<DashboardWard>(raw.wards, 12, (v) =>
    object(v) &&
    uuid(v.id) &&
    v.hospitalId === base.hospitalId &&
    text(v.name) &&
    count(v.activeBeds) &&
    count(v.occupiedBeds) &&
    v.occupiedBeds <= v.activeBeds
      ? {
          id: v.id,
          hospitalId: base.hospitalId,
          name: v.name,
          activeBeds: v.activeBeds,
          occupiedBeds: v.occupiedBeds,
        }
      : null,
  );
  if (!wards || wards.length !== Math.min(raw.assignedWards, 12)) return null;
  const knownWards = new Map(wards.map((w) => [w.id, w])),
    completeWards = raw.assignedWards === wards.length;
  const listedBeds = wards.reduce((n, w) => n + w.activeBeds, 0),
    listedOccupied = wards.reduce((n, w) => n + w.occupiedBeds, 0);
  if (
    listedBeds > raw.activeBeds ||
    listedOccupied > raw.occupiedBeds ||
    (completeWards &&
      (listedBeds !== raw.activeBeds || listedOccupied !== raw.occupiedBeds))
  )
    return null;
  const patients = rows<DashboardAssignedPatient>(raw.patients, 12, (v) => {
    if (
      !object(v) ||
      !uuid(v.id) ||
      v.hospitalId !== base.hospitalId ||
      !text(v.patientName) ||
      !text(v.patientNumber)
    )
      return null;
    let bed: DashboardAssignedPatient['bed'] = null;
    if (v.bed !== null) {
      if (
        !object(v.bed) ||
        !uuid(v.bed.wardId) ||
        !text(v.bed.wardName) ||
        !text(v.bed.roomName) ||
        !text(v.bed.bedName)
      )
        return null;
      const ward = knownWards.get(v.bed.wardId);
      if (
        ward
          ? ward.name !== v.bed.wardName || ward.occupiedBeds === 0
          : completeWards
      )
        return null;
      bed = {
        wardId: v.bed.wardId,
        wardName: v.bed.wardName,
        roomName: v.bed.roomName,
        bedName: v.bed.bedName,
      };
    }
    return {
      id: v.id,
      hospitalId: base.hospitalId,
      patientName: v.patientName,
      patientNumber: v.patientNumber,
      bed,
    };
  });
  if (
    !patients ||
    patients.length !== Math.min(raw.assignedPatients, 12) ||
    patients.filter((p) => p.bed).length > raw.occupiedBeds
  )
    return null;
  const beds = patients.flatMap((p) =>
    p.bed
      ? [JSON.stringify([p.bed.wardId, p.bed.roomName, p.bed.bedName])]
      : [],
  );
  if (new Set(beds).size !== beds.length) return null;
  const knownPatients = new Map(patients.map((p) => [p.id, p])),
    completePatients = patients.length === raw.assignedPatients;
  function activity(v: unknown): DashboardCareActivity | null {
    if (
      !object(v) ||
      !uuid(v.id) ||
      v.hospitalId !== base.hospitalId ||
      !uuid(v.patientId) ||
      !uuid(v.medicalRecordId) ||
      !text(v.patientName) ||
      !text(v.patientNumber) ||
      !instant(v.at) ||
      v.at > base.asOf
    )
      return null;
    const patient = knownPatients.get(v.patientId);
    if (
      patient
        ? patient.patientName !== v.patientName ||
          patient.patientNumber !== v.patientNumber
        : completePatients
    )
      return null;
    return {
      id: v.id,
      hospitalId: base.hospitalId,
      patientId: v.patientId,
      patientName: v.patientName,
      patientNumber: v.patientNumber,
      medicalRecordId: v.medicalRecordId,
      at: v.at,
    };
  }
  const recentVitals = rows<DashboardVital>(raw.recentVitals, 6, (v) => {
    const a = activity(v);
    if (!a || !object(v) || !object(v.measurements)) return null;
    const measurements = vitalsBody(v.measurements);
    if (!measurements) return null;
    const bmi = bmiFor(measurements);
    if (v.measurements.bmi !== bmi) return null;
    return {
      ...a,
      measurements: { ...measurements, ...(bmi !== undefined ? { bmi } : {}) },
    };
  });
  const recentCareNotes = rows<DashboardCareActivity>(
    raw.recentCareNotes,
    6,
    activity,
  );
  if (
    !recentVitals ||
    !recentCareNotes ||
    !newest(recentVitals, (v) => v.at) ||
    !newest(recentCareNotes, (v) => v.at)
  )
    return null;
  return {
    ...base,
    role: 'NURSE',
    assignedPatients: raw.assignedPatients,
    assignedWards: raw.assignedWards,
    activeBeds: raw.activeBeds,
    occupiedBeds: raw.occupiedBeds,
    wards,
    patients,
    recentVitals,
    recentCareNotes,
  };
}
function patientProjection(
  raw: Record<string, unknown>,
  base: CareDashboardContext,
  user: CurrentUser,
): PatientDashboard | null {
  if (
    !uuid(user.patientId) ||
    raw.patientId !== user.patientId ||
    !count(raw.upcomingAppointments) ||
    !count(raw.releasedRecords) ||
    !count(raw.releasedPrescriptions) ||
    !count(raw.approvedLabReports) ||
    !count(raw.issuedInvoices) ||
    typeof raw.outstandingBalance !== 'string' ||
    !/^(?:0|[1-9]\d{0,21})\.\d{2}$(?![\s\S])/.test(raw.outstandingBalance) ||
    (raw.issuedInvoices === 0 && raw.outstandingBalance !== '0.00') ||
    [
      'patients',
      'wards',
      'recentVitals',
      'recentCareNotes',
      'statusCounts',
    ].some((k) => k in raw)
  )
    return null;
  const patientId = user.patientId;
  const appointments = rows(raw.appointments, 12, (v) => {
    const a = appointmentProjection(v, user);
    return a &&
      a.hospitalName === base.hospitalName &&
      a.timeZone === base.timeZone &&
      a.startsAt > base.asOf &&
      (a.status === 'PENDING' || a.status === 'CONFIRMED')
      ? a
      : null;
  });
  if (
    !appointments ||
    appointments.length !== Math.min(raw.upcomingAppointments, 12) ||
    !appointments.every(
      (a, i) =>
        i === 0 ||
        appointments[i - 1].startsAt < a.startsAt ||
        (appointments[i - 1].startsAt === a.startsAt &&
          appointments[i - 1].id < a.id),
    )
  )
    return null;
  const own = (v: Record<string, unknown>) =>
    v.hospitalId === base.hospitalId && v.patientId === patientId;
  const recentRecords = rows<DashboardReleasedRecord>(
    raw.recentRecords,
    6,
    (v) => {
      if (
        !object(v) ||
        !own(v) ||
        !uuid(v.id) ||
        !uuid(v.doctorId) ||
        !text(v.doctorName) ||
        !uuid(v.appointmentId) ||
        !instant(v.createdAt) ||
        !instant(v.releasedAt) ||
        v.createdAt > v.releasedAt ||
        v.releasedAt > base.asOf
      )
        return null;
      return {
        id: v.id,
        hospitalId: base.hospitalId,
        patientId,
        doctorId: v.doctorId,
        doctorName: v.doctorName,
        appointmentId: v.appointmentId,
        createdAt: v.createdAt,
        releasedAt: v.releasedAt,
      };
    },
  );
  if (
    !recentRecords ||
    recentRecords.length !== Math.min(raw.releasedRecords, 6) ||
    !newest(recentRecords, (r) => r.releasedAt)
  )
    return null;
  const records = new Map(recentRecords.map((r) => [r.id, r])),
    completeRecords = recentRecords.length === raw.releasedRecords;
  const recentPrescriptions = rows<DashboardReleasedPrescription>(
    raw.recentPrescriptions,
    6,
    (v) => {
      if (
        !object(v) ||
        !own(v) ||
        !uuid(v.id) ||
        !uuid(v.medicalRecordId) ||
        !uuid(v.doctorId) ||
        !text(v.doctorName) ||
        !instant(v.issuedAt) ||
        !instant(v.releasedAt) ||
        v.issuedAt > v.releasedAt ||
        v.releasedAt > base.asOf ||
        typeof v.pdfAvailable !== 'boolean'
      )
        return null;
      const record = records.get(v.medicalRecordId);
      if (
        record
          ? record.doctorId !== v.doctorId ||
            record.doctorName !== v.doctorName ||
            record.releasedAt !== v.releasedAt ||
            v.issuedAt < record.createdAt
          : completeRecords
      )
        return null;
      return {
        id: v.id,
        hospitalId: base.hospitalId,
        patientId,
        medicalRecordId: v.medicalRecordId,
        doctorId: v.doctorId,
        doctorName: v.doctorName,
        issuedAt: v.issuedAt,
        releasedAt: v.releasedAt,
        pdfAvailable: v.pdfAvailable,
      };
    },
  );
  if (
    !recentPrescriptions ||
    recentPrescriptions.length !== Math.min(raw.releasedPrescriptions, 6) ||
    !newest(recentPrescriptions, (r) => r.issuedAt)
  )
    return null;
  return {
    ...base,
    role: 'PATIENT',
    patientId,
    upcomingAppointments: raw.upcomingAppointments,
    releasedRecords: raw.releasedRecords,
    releasedPrescriptions: raw.releasedPrescriptions,
    approvedLabReports: raw.approvedLabReports,
    issuedInvoices: raw.issuedInvoices,
    outstandingBalance: raw.outstandingBalance,
    appointments,
    recentRecords,
    recentPrescriptions,
  };
}
export function coreDashboardProjection(
  raw: unknown,
  user: CurrentUser,
): CoreDashboard | null {
  if (user.role === 'DOCTOR' || user.role === 'RECEPTIONIST')
    return schedulingDashboardProjection(raw, user);
  if (user.role !== 'NURSE' && user.role !== 'PATIENT') return operationalDashboardProjection(raw, user);
  if (!hasCareDashboard(user) || !object(raw)) return null;
  const base = context(raw, user);
  if (!base) return null;
  return user.role === 'NURSE'
    ? nurseProjection(raw, base)
    : patientProjection(raw, base, user);
}
