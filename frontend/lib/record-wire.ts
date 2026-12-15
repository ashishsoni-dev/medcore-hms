import type {
  ApiPage,
  ClinicalNoteInput,
  CurrentUser,
  MedicalRecordDetail,
  MedicalRecordSummary,
  RecordClinicalNote,
  RecordVitals,
  VitalsInput,
} from '@medcore/types';
import { historyProjection } from './history-wire.ts';
import { attachmentProjection } from './attachment-wire.ts';
import { medicationProjection } from './medication-wire.ts';
export const noteLabels = {
  chiefComplaint: 'Chief complaint',
  symptoms: 'Symptoms',
  differentialDiagnosis: 'Differential diagnosis',
  confirmedDiagnosis: 'Confirmed diagnosis',
  icd10Code: 'ICD-10 (optional)',
  treatmentPlan: 'Treatment plan',
  instructions: 'Instructions',
  note: 'Additional note',
} as const;
export const vitalLabels = {
  systolic: 'Systolic BP (mmHg)',
  diastolic: 'Diastolic BP (mmHg)',
  pulse: 'Pulse (bpm)',
  temperatureC: 'Temperature (°C)',
  spo2: 'SpO₂ (%)',
  heightCm: 'Height (cm)',
  weightKg: 'Weight (kg)',
} as const;
const notes = Object.keys(noteLabels) as (keyof ClinicalNoteInput)[];
const vitals = Object.keys(vitalLabels) as (keyof VitalsInput)[];
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const iso = (v: unknown): v is string =>
  typeof v === 'string' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const text = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 2000;
export const validPage = (v: number) =>
  Number.isInteger(v) && v >= 1 && v <= 100000;
export function clinicalNoteBody(value: unknown): ClinicalNoteInput | null {
  if (!object(value)) return null;
  const result: ClinicalNoteInput = {};
  for (const k of notes) {
    const v = value[k];
    if (v === undefined) continue;
    if (
      !text(v) ||
      Array.from(v).some((c) => {
        const n = c.charCodeAt(0);
        return (
          (n < 32 && n !== 9 && n !== 10 && n !== 13) || (n >= 127 && n <= 159)
        );
      })
    )
      return null;
    const normalized = v.trim();
    if (
      k === 'icd10Code' &&
      !/^[A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?$/.test(normalized)
    )
      return null;
    result[k] = normalized;
  }
  return Object.keys(result).length &&
    new TextEncoder().encode(JSON.stringify(result)).length <= 14000
    ? result
    : null;
}
export function bmiFor(input: VitalsInput) {
  return input.heightCm !== undefined && input.weightKg !== undefined
    ? Math.round((input.weightKg / (input.heightCm / 100) ** 2) * 100) / 100
    : undefined;
}
const bounds: Record<keyof VitalsInput, [number, number, boolean]> = {
  systolic: [1, 400, true],
  diastolic: [1, 300, true],
  pulse: [1, 400, true],
  temperatureC: [10, 50, false],
  spo2: [0, 100, false],
  heightCm: [1, 300, false],
  weightKg: [0.01, 999.99, false],
};
export function vitalsBody(value: unknown): VitalsInput | null {
  if (!object(value)) return null;
  const result: VitalsInput = {};
  for (const k of vitals) {
    const n = value[k];
    if (n === undefined) continue;
    const [min, max, integer] = bounds[k];
    if (
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      n < min ||
      n > max ||
      (integer ? !Number.isInteger(n) : Math.round(n * 100) / 100 !== n)
    )
      return null;
    result[k] = n;
  }
  if (
    !Object.keys(result).length ||
    (result.systolic === undefined) !== (result.diastolic === undefined) ||
    (result.systolic !== undefined &&
      result.diastolic !== undefined &&
      result.systolic < result.diastolic)
  )
    return null;
  const bmi = bmiFor(result);
  return bmi !== undefined && (bmi <= 0 || bmi > 9999.99) ? null : result;
}
export function recordProjection(
  value: unknown,
  user: CurrentUser,
  patientId: string,
): MedicalRecordSummary | null {
  if (
    !['DOCTOR', 'NURSE', 'PATIENT'].includes(user.role) ||
    !object(value) ||
    !uuid(value.id) ||
    !uuid(value.hospitalId) ||
    value.hospitalId !== user.hospitalId ||
    !uuid(value.patientId) ||
    value.patientId !== patientId ||
    !uuid(value.doctorId) ||
    !uuid(value.appointmentId) ||
    !text(value.patientName) ||
    !text(value.patientNumber) ||
    !text(value.doctorName) ||
    !iso(value.createdAt) ||
    (value.releasedAt !== null && !iso(value.releasedAt)) ||
    (value.status !== 'IN_PROGRESS' && value.status !== 'COMPLETED') ||
    typeof value.canAddNotes !== 'boolean' ||
    typeof value.canAddVitals !== 'boolean' ||
    typeof value.canAddHistory !== 'boolean' ||
    typeof value.canRelease !== 'boolean'
  )
    return null;
  if (
    value.releasedAt !== null &&
    (value.status !== 'COMPLETED' ||
      Date.parse(value.releasedAt) < Date.parse(value.createdAt))
  )
    return null;
  if (
    user.role === 'PATIENT' &&
    (user.patientId !== patientId ||
      !value.releasedAt ||
      value.status !== 'COMPLETED' ||
      value.canAddNotes ||
      value.canAddVitals ||
      value.canAddHistory ||
      value.canRelease)
  )
    return null;
  const ownDoctor = user.role === 'DOCTOR' && user.doctorId === value.doctorId;
  if (
    (value.canAddNotes &&
      (!ownDoctor ||
        !user.permissions.includes('POST /medical-records/:id/notes'))) ||
    (value.canAddVitals &&
      (!(ownDoctor || user.role === 'NURSE') ||
        !user.permissions.includes('POST /medical-records/:id/vitals'))) ||
    ((value.canAddNotes || value.canAddVitals) &&
      (value.status !== 'IN_PROGRESS' || value.releasedAt !== null))
  )
    return null;
  if (
    (value.canAddHistory &&
      (!ownDoctor ||
        !user.permissions.includes('POST /medical-records/:id/history') ||
        value.status !== 'IN_PROGRESS' ||
        value.releasedAt !== null)) ||
    (value.canRelease &&
      (!ownDoctor ||
        !user.permissions.includes('POST /medical-records/:id/release') ||
        value.status !== 'COMPLETED' ||
        value.releasedAt !== null))
  )
    return null;
  return {
    id: value.id,
    hospitalId: value.hospitalId,
    patientId: value.patientId,
    patientName: value.patientName,
    patientNumber: value.patientNumber,
    doctorId: value.doctorId,
    doctorName: value.doctorName,
    appointmentId: value.appointmentId,
    status: value.status,
    createdAt: value.createdAt,
    releasedAt: value.releasedAt,
    canAddNotes: value.canAddNotes,
    canAddVitals: value.canAddVitals,
    canAddHistory: value.canAddHistory,
    canRelease: value.canRelease,
  };
}
export function noteProjection(
  value: unknown,
  record: MedicalRecordSummary,
): RecordClinicalNote | null {
  if (
    !object(value) ||
    !uuid(value.id) ||
    !uuid(value.authorId) ||
    !iso(value.createdAt) ||
    value.hospitalId !== record.hospitalId ||
    value.medicalRecordId !== record.id
  )
    return null;
  const body = clinicalNoteBody(value);
  return body
    ? {
        ...body,
        id: value.id,
        hospitalId: record.hospitalId,
        medicalRecordId: record.id,
        authorId: value.authorId,
        createdAt: value.createdAt,
      }
    : null;
}
export function vitalsProjection(
  value: unknown,
  record: MedicalRecordSummary,
): RecordVitals | null {
  if (
    !object(value) ||
    !uuid(value.id) ||
    !iso(value.recordedAt) ||
    value.hospitalId !== record.hospitalId ||
    value.medicalRecordId !== record.id
  )
    return null;
  const body = vitalsBody(value);
  if (!body) return null;
  const bmi = bmiFor(body);
  if (value.bmi !== bmi) return null;
  return {
    ...body,
    id: value.id,
    hospitalId: record.hospitalId,
    medicalRecordId: record.id,
    recordedAt: value.recordedAt,
    ...(bmi !== undefined ? { bmi } : {}),
  };
}
export function recordPage<T extends { id: string }>(
  value: unknown,
  page: number,
  project: (row: unknown) => T | null,
): ApiPage<T> | null {
  if (
    !object(value) ||
    value.success !== true ||
    !Array.isArray(value.data) ||
    !object(value.meta)
  )
    return null;
  const m = value.meta;
  if (
    m.page !== page ||
    m.limit !== 20 ||
    typeof m.total !== 'number' ||
    !Number.isSafeInteger(m.total) ||
    m.total < 0 ||
    m.totalPages !== Math.ceil(m.total / 20) ||
    value.data.length !== Math.min(20, Math.max(0, m.total - (page - 1) * 20))
  )
    return null;
  const rows = value.data.map(project);
  if (rows.some((r) => r === null)) return null;
  const data = rows as T[];
  if (new Set(data.map((r) => r.id)).size !== data.length) return null;
  return {
    success: true,
    data,
    meta: {
      page,
      limit: 20,
      total: m.total,
      totalPages: m.totalPages as number,
    },
  };
}
export function detailProjection(
  value: unknown,
  user: CurrentUser,
  patientId: string,
  recordId: string,
  notesPage: number,
  vitalsPage: number,
  historyPage?: number,
  attachmentsPage?: number,
  medicationPage?: number,
): MedicalRecordDetail | null {
  const record = recordProjection(value, user, patientId);
  if (!record || record.id !== recordId || !object(value)) return null;
  const n = recordPage(value.notes, notesPage, (r) =>
      noteProjection(r, record),
    ),
    v = recordPage(value.vitals, vitalsPage, (r) =>
      vitalsProjection(r, record),
    );
  if (!n || !v) return null;
  const history =
    historyPage === undefined
      ? undefined
      : recordPage(value.history, historyPage, (r) =>
          historyProjection(r, record, user),
        );
  if (historyPage !== undefined && !history) return null;
  const attachments =
    attachmentsPage === undefined
      ? undefined
      : recordPage(value.attachments, attachmentsPage, (r) =>
          attachmentProjection(r, record),
        );
  if (attachmentsPage !== undefined && !attachments) return null;
  const medicationNotes =
    medicationPage === undefined
      ? undefined
      : recordPage(value.medicationNotes, medicationPage, (r) =>
          medicationProjection(r, record),
        );
  if (medicationPage !== undefined && !medicationNotes) return null;
  return {
    ...record,
    notes: n,
    vitals: v,
    ...(history ? { history } : {}),
    ...(attachments ? { attachments } : {}),
    ...(medicationNotes ? { medicationNotes } : {}),
  };
}
