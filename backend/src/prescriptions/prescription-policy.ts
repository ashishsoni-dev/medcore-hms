import type {
  CurrentUser,
  PrescriptionInput,
  PrescriptionItemInput,
  MedicineForm,
  DosageFrequency,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { validatedAttachment } from '../medical-records/attachment-storage';

export const MAX_SIGNATURE_BYTES = 1024 * 1024;
export const FORMS: readonly MedicineForm[] = [
  'TABLET',
  'CAPSULE',
  'SYRUP',
  'INJECTION',
  'TOPICAL',
];
export const FREQUENCIES: readonly DosageFrequency[] = [
  'OD',
  'BD',
  'TDS',
  'QID',
  'SOS',
];
function object(
  value: unknown,
  keys: readonly string[],
  query = false,
): Record<string, unknown> | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !(
      Object.getPrototypeOf(value) === Object.prototype ||
      (query && Object.getPrototypeOf(value) === null)
    )
  )
    return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((k) => keys.includes(k)) ? row : null;
}
function text(value: unknown, max: number): string | null {
  return typeof value === 'string' &&
    value.trim() &&
    value.length <= max &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    })
    ? value.trim()
    : null;
}
export function prescriptionInput(value: unknown, allowLegacy = false): PrescriptionInput | null {
  const row = object(value, ['medicalRecordId', 'items']);
  if (
    !row ||
    !isAuthId(row.medicalRecordId) ||
    !Array.isArray(row.items) ||
    row.items.length < 1 ||
    row.items.length > 12
  )
    return null;
  const items: PrescriptionItemInput[] = [];
  for (const raw of row.items) {
    const v = object(raw, [
      'medicineId',
      'form',
      'dosage',
      'frequency',
      'durationDays',
      'authorizedQuantity',
      'instructions',
    ]);
    if (
      !v ||
      !isAuthId(v.medicineId) ||
      !FORMS.includes(v.form as MedicineForm) ||
      !FREQUENCIES.includes(v.frequency as DosageFrequency) ||
      typeof v.durationDays !== 'number' ||
      !Number.isInteger(v.durationDays) ||
      v.durationDays < 1 ||
      v.durationDays > 365 ||
      (!(allowLegacy && v.authorizedQuantity === undefined) &&
        (typeof v.authorizedQuantity !== 'number' ||
          !Number.isSafeInteger(v.authorizedQuantity) ||
          v.authorizedQuantity < 1 || v.authorizedQuantity > 100000))
    )
      return null;
    const dosage = text(v.dosage, 80),
      instructions =
        v.instructions === undefined ? undefined : text(v.instructions, 300);
    if (
      !dosage ||
      instructions === null ||
      items.some((i) => i.medicineId === v.medicineId)
    )
      return null;
    items.push({
      medicineId: v.medicineId,
      form: v.form as MedicineForm,
      dosage,
      frequency: v.frequency as DosageFrequency,
      durationDays: v.durationDays,
      ...(typeof v.authorizedQuantity === 'number' ? { authorizedQuantity: v.authorizedQuantity } : {}),
      ...(instructions ? { instructions } : {}),
    });
  }
  const result = { medicalRecordId: row.medicalRecordId, items };
  return Buffer.byteLength(JSON.stringify(result), 'utf8') <= 14000
    ? result
    : null;
}
export interface PrescriptionQuery {
  page: number;
  limit: number;
  patientId?: string;
  medicalRecordId?: string;
  pharmacyView?: 'queue' | 'history';
}
export interface MedicineQuery {
  page: number;
  limit: number;
  search: string;
  category?: string;
  lowStock?: true;
}
function positive(v: unknown, d: number, max: number) {
  return v === undefined
    ? d
    : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
      ? Number(v)
      : null;
}
export function prescriptionQuery(value: unknown): PrescriptionQuery | null {
  const row = object(
    value,
    ['page', 'limit', 'patientId', 'medicalRecordId', 'pharmacyView'],
    true,
  );
  if (!row) return null;
  const page = positive(row.page, 1, 100000),
    limit = positive(row.limit, 20, 50);
  if (
    !page ||
    !limit ||
    (row.patientId !== undefined && !isAuthId(row.patientId)) ||
    (row.medicalRecordId !== undefined && !isAuthId(row.medicalRecordId)) ||
    (row.pharmacyView !== undefined && row.pharmacyView !== 'queue' && row.pharmacyView !== 'history')
  )
    return null;
  return {
    page,
    limit,
    ...(row.pharmacyView === 'queue' || row.pharmacyView === 'history' ? { pharmacyView: row.pharmacyView } : {}),
    ...(isAuthId(row.patientId) ? { patientId: row.patientId } : {}),
    ...(isAuthId(row.medicalRecordId)
      ? { medicalRecordId: row.medicalRecordId }
      : {}),
  };
}
export function medicineQuery(value: unknown): MedicineQuery | null {
  const row = object(value, ['page', 'limit', 'search', 'category', 'lowStock'], true);
  if (!row || (row.lowStock !== undefined && row.lowStock !== 'true')) return null;
  const page = positive(row.page, 1, 100000),
    limit = positive(row.limit, 20, 100),
    search =
      row.search === undefined || row.search === ''
        ? ''
        : text(row.search, 120),
    category = row.category === undefined ? undefined : text(row.category, 120);
  return page && limit && search !== null && category !== null
    ? { page, limit, search, ...(category ? { category } : {}), ...(row.lowStock === 'true' ? { lowStock: true as const } : {}) }
    : null;
}
export function prescriptionActor(
  actor: CurrentUser,
  permission:
    | 'GET /prescriptions/:id/pdf'
    | 'GET /prescriptions'
    | 'POST /prescriptions'
    | 'GET /medicines'
    | 'POST /doctors/:id/signature',
): boolean {
  if (!permits(actor, permission)) return false;
  if (actor.role === 'DOCTOR') return isAuthId(actor.doctorId);
  if (actor.role === 'PATIENT')
    return (
      (permission === 'GET /prescriptions' ||
        permission === 'GET /prescriptions/:id/pdf') &&
      isAuthId(actor.patientId)
    );
  return (
    actor.role === 'PHARMACIST' &&
    (permission === 'GET /medicines' || permission === 'GET /prescriptions')
  );
}
export function signatureFile(raw: unknown) {
  const file = validatedAttachment(raw);
  return file &&
    file.mimetype === 'image/png' &&
    file.size <= MAX_SIGNATURE_BYTES &&
    file.buffer.readUInt32BE(16) <= 2000 &&
    file.buffer.readUInt32BE(20) <= 1000
    ? file
    : null;
}
