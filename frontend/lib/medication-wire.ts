import type {
  CurrentUser,
  MedicalRecordSummary,
  MedicationAdministrationInput,
  RecordMedicationAdministration,
} from '@medcore/types';

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const iso = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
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
export function medicationBody(
  value: unknown,
): MedicationAdministrationInput | null {
  if (!object(value)) return null;
  const medicineName = checkedText(value.medicineName, 160),
    dose = checkedText(value.dose, 120),
    note =
      value.note === undefined
        ? undefined
        : checkedText(value.note, 2000, true);
  if (
    !medicineName ||
    !dose ||
    note === null ||
    !iso(value.administeredAt) ||
    (value.prescriptionItemId !== undefined && !uuid(value.prescriptionItemId))
  )
    return null;
  return {
    medicineName,
    dose,
    administeredAt: value.administeredAt,
    ...(uuid(value.prescriptionItemId)
      ? { prescriptionItemId: value.prescriptionItemId }
      : {}),
    ...(note ? { note } : {}),
  };
}
export function mayAddMedicationNote(
  user: CurrentUser,
  record: MedicalRecordSummary,
): boolean {
  return (
    user.role === 'NURSE' &&
    user.hospitalId === record.hospitalId &&
    record.canAddVitals &&
    record.status === 'IN_PROGRESS' &&
    record.releasedAt === null &&
    user.permissions.includes('POST /medical-records/:id/medication-notes')
  );
}
export function medicationProjection(
  value: unknown,
  record: MedicalRecordSummary,
): RecordMedicationAdministration | null {
  if (
    !object(value) ||
    !uuid(value.id) ||
    !uuid(value.administeredById) ||
    typeof value.administeredByName !== 'string' ||
    !value.administeredByName.trim() ||
    value.administeredByName.length > 2000 ||
    value.hospitalId !== record.hospitalId ||
    value.medicalRecordId !== record.id ||
    !iso(value.createdAt)
  )
    return null;
  const body = medicationBody(value);
  if (
    !body ||
    Date.parse(body.administeredAt) < Date.parse(record.createdAt) ||
    Date.parse(body.administeredAt) > Date.parse(value.createdAt) ||
    (record.releasedAt &&
      Date.parse(value.createdAt) > Date.parse(record.releasedAt))
  )
    return null;
  return {
    ...body,
    id: value.id,
    hospitalId: record.hospitalId,
    medicalRecordId: record.id,
    administeredById: value.administeredById,
    administeredByName: value.administeredByName,
    createdAt: value.createdAt,
  };
}
