import type {
  ClinicalNoteInput,
  CurrentUser,
  VitalsInput,
  MedicationAdministrationInput,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

export const noteFields = [
  'chiefComplaint',
  'symptoms',
  'differentialDiagnosis',
  'confirmedDiagnosis',
  'icd10Code',
  'treatmentPlan',
  'instructions',
  'note',
] as const;
export const vitalFields = [
  'systolic',
  'diastolic',
  'pulse',
  'temperatureC',
  'spo2',
  'heightCm',
  'weightKg',
] as const;
function object(
  value: unknown,
  keys: readonly string[],
  query = false,
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((k) => keys.includes(k)) ? row : null;
}
export function clinicalNoteInput(value: unknown): ClinicalNoteInput | null {
  const row = object(value, noteFields);
  if (!row || !Object.keys(row).length) return null;
  const result: ClinicalNoteInput = {};
  for (const key of noteFields) {
    if (!Object.hasOwn(row, key)) continue;
    const text = row[key];
    if (
      typeof text !== 'string' ||
      text.length > 2000 ||
      !text.trim() ||
      Array.from(text).some((c) => {
        const n = c.charCodeAt(0);
        return (
          (n < 32 && n !== 9 && n !== 10 && n !== 13) || (n >= 127 && n <= 159)
        );
      })
    )
      return null;
    const normalized = text.trim();
    if (
      key === 'icd10Code' &&
      !/^[A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?$/.test(normalized)
    )
      return null;
    result[key] = normalized;
  }
  return Buffer.byteLength(JSON.stringify(result), 'utf8') <= 14000
    ? result
    : null;
}
const bounds: Record<(typeof vitalFields)[number], [number, number, boolean]> =
  {
    systolic: [1, 400, true],
    diastolic: [1, 300, true],
    pulse: [1, 400, true],
    temperatureC: [10, 50, false],
    spo2: [0, 100, false],
    heightCm: [1, 300, false],
    weightKg: [0.01, 999.99, false],
  };
export function calculateBmi(input: VitalsInput): number | undefined {
  return input.heightCm !== undefined && input.weightKg !== undefined
    ? Math.round((input.weightKg / (input.heightCm / 100) ** 2) * 100) / 100
    : undefined;
}
export function vitalsInput(value: unknown): VitalsInput | null {
  const row = object(value, vitalFields);
  if (!row || !Object.keys(row).length) return null;
  const result: VitalsInput = {};
  for (const key of vitalFields) {
    if (!Object.hasOwn(row, key)) continue;
    const n = row[key],
      [min, max, integer] = bounds[key];
    if (
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      n < min ||
      n > max ||
      (integer ? !Number.isInteger(n) : Math.round(n * 100) / 100 !== n)
    )
      return null;
    result[key] = n;
  }
  if (
    (result.systolic === undefined) !== (result.diastolic === undefined) ||
    (result.systolic !== undefined &&
      result.diastolic !== undefined &&
      result.systolic < result.diastolic)
  )
    return null;
  const bmi = calculateBmi(result);
  return bmi !== undefined && (bmi <= 0 || bmi > 9999.99) ? null : result;
}
export type RecordQuery = {
  page: number;
  limit: number;
  recordId?: string;
  notesPage: number;
  vitalsPage: number;
  historyPage?: number;
  attachmentsPage?: number;
  medicationPage?: number;
};
export function recordQuery(value: unknown): RecordQuery | null {
  const row = object(
    value,
    [
      'page',
      'limit',
      'recordId',
      'notesPage',
      'vitalsPage',
      'historyPage',
      'attachmentsPage',
      'medicationPage',
    ],
    true,
  );
  if (!row) return null;
  const integer = (v: unknown, d: number, max: number) =>
    v === undefined
      ? d
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100),
    notesPage = integer(row.notesPage, 1, 100000),
    vitalsPage = integer(row.vitalsPage, 1, 100000);
  if (!page || !limit || !notesPage || !vitalsPage) return null;
  if (row.recordId !== undefined) {
    if (
      !isAuthId(row.recordId) ||
      row.page !== undefined ||
      row.limit !== undefined
    )
      return null;
    const historyPage = integer(row.historyPage, 1, 100000),
      attachmentsPage = integer(row.attachmentsPage, 1, 100000),
      medicationPage = integer(row.medicationPage, 1, 100000);
    if (!historyPage || !attachmentsPage || !medicationPage) return null;
    return {
      page,
      limit,
      recordId: row.recordId,
      notesPage,
      vitalsPage,
      ...(row.historyPage !== undefined ? { historyPage } : {}),
      ...(row.attachmentsPage !== undefined ? { attachmentsPage } : {}),
      ...(row.medicationPage !== undefined ? { medicationPage } : {}),
    };
  }
  if (
    row.notesPage !== undefined ||
    row.vitalsPage !== undefined ||
    row.historyPage !== undefined ||
    row.attachmentsPage !== undefined ||
    row.medicationPage !== undefined
  )
    return null;
  return { page, limit, notesPage, vitalsPage };
}
export function openRecordInput(
  value: unknown,
): { appointmentId: string; initialNote?: ClinicalNoteInput } | null {
  const row = object(value, ['appointmentId', 'initialNote']);
  if (!row || !isAuthId(row.appointmentId)) return null;
  if (!Object.hasOwn(row, 'initialNote'))
    return { appointmentId: row.appointmentId };
  const initialNote = clinicalNoteInput(row.initialNote);
  return initialNote ? { appointmentId: row.appointmentId, initialNote } : null;
}
export type RecordPermission =
  | 'GET /medical-records/:patientId'
  | 'POST /medical-records'
  | 'POST /medical-records/:id/notes'
  | 'POST /medical-records/:id/vitals'
  | 'POST /medical-records/:id/history'
  | 'POST /medical-records/:id/release'
  | 'POST /medical-records/:id/attachments'
  | 'POST /medical-records/:id/medication-notes';
export function recordActor(
  actor: CurrentUser,
  permission: RecordPermission,
): boolean {
  if (!actor.hospitalId || !permits(actor, permission)) return false;
  if (actor.role === 'DOCTOR') return isAuthId(actor.doctorId);
  if (actor.role === 'NURSE')
    return (
      permission === 'GET /medical-records/:patientId' ||
      permission === 'POST /medical-records/:id/vitals' ||
      permission === 'POST /medical-records/:id/medication-notes'
    );
  return (
    actor.role === 'PATIENT' &&
    permission === 'GET /medical-records/:patientId' &&
    isAuthId(actor.patientId)
  );
}

export function medicationInput(
  raw: unknown,
): MedicationAdministrationInput | null {
  const row = object(raw, [
    'medicineName',
    'dose',
    'administeredAt',
    'prescriptionItemId',
    'note',
  ]);
  if (!row) return null;
  function checkedText(
    value: unknown,
    max: number,
    multiline = false,
  ): string | null {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > max ||
      Array.from(value).some((c) => {
        const code = c.charCodeAt(0);
        return (
          (code < 32 && !(multiline && [9, 10, 13].includes(code))) ||
          (code >= 127 && code <= 159)
        );
      })
    )
      return null;
    return value.trim();
  }
  const medicineName = checkedText(row.medicineName, 160),
    dose = checkedText(row.dose, 120),
    note =
      row.note === undefined ? undefined : checkedText(row.note, 2000, true);
  const administeredAt = row.administeredAt;
  if (
    !medicineName ||
    !dose ||
    note === null ||
    typeof administeredAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(administeredAt) ||
    !Number.isFinite(Date.parse(administeredAt)) ||
    new Date(administeredAt).toISOString() !== administeredAt ||
    (row.prescriptionItemId !== undefined && !isAuthId(row.prescriptionItemId))
  )
    return null;
  return {
    medicineName,
    dose,
    administeredAt,
    ...(isAuthId(row.prescriptionItemId)
      ? { prescriptionItemId: row.prescriptionItemId }
      : {}),
    ...(note ? { note } : {}),
  };
}
