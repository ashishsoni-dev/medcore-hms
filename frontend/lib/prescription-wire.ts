import type {
  CurrentUser,
  MedicineForm,
  DosageFrequency,
  Prescription,
  PrescriptionInput,
  PrescriptionMedicine,
  Attachment,
} from '@medcore/types';
export const medicineForms: readonly MedicineForm[] = [
  'TABLET',
  'CAPSULE',
  'SYRUP',
  'INJECTION',
  'TOPICAL',
];
export const doseFrequencies: readonly DosageFrequency[] = [
  'OD',
  'BD',
  'TDS',
  'QID',
  'SOS',
];
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const iso = (v: unknown): v is string =>
  typeof v === 'string' &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' &&
  v.length <= max &&
  !!v.trim() &&
  !/[\u0000-\u001f\u007f-\u009f]/u.test(v);
const nonnegative = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export function prescriptionBody(raw: unknown, allowLegacy = false): PrescriptionInput | null {
  if (
    !object(raw) ||
    !uuid(raw.medicalRecordId) ||
    !Array.isArray(raw.items) ||
    !raw.items.length ||
    raw.items.length > 12
  )
    return null;
  const items: PrescriptionInput['items'] = [];
  for (const i of raw.items) {
    if (
      !object(i) ||
      !uuid(i.medicineId) ||
      !medicineForms.includes(i.form as MedicineForm) ||
      !doseFrequencies.includes(i.frequency as DosageFrequency) ||
      !text(i.dosage, 80) ||
      typeof i.durationDays !== 'number' ||
      !Number.isInteger(i.durationDays) ||
      i.durationDays < 1 ||
      i.durationDays > 365 ||
      (!(allowLegacy && i.authorizedQuantity === undefined) &&
        (!nonnegative(i.authorizedQuantity) || i.authorizedQuantity < 1 || i.authorizedQuantity > 100000)) ||
      (i.instructions !== undefined && !text(i.instructions, 300)) ||
      items.some((x) => x.medicineId === i.medicineId)
    )
      return null;
    items.push({
      medicineId: i.medicineId,
      form: i.form as MedicineForm,
      dosage: i.dosage.trim(),
      frequency: i.frequency as DosageFrequency,
      durationDays: i.durationDays,
      ...(typeof i.authorizedQuantity === 'number' ? { authorizedQuantity: i.authorizedQuantity } : {}),
      ...(typeof i.instructions === 'string'
        ? { instructions: i.instructions.trim() }
        : {}),
    });
  }
  const result = { medicalRecordId: raw.medicalRecordId, items };
  return new TextEncoder().encode(JSON.stringify(result)).length <= 14000
    ? result
    : null;
}
export function medicineProjection(
  raw: unknown,
  user: CurrentUser,
): PrescriptionMedicine | null {
  if (
    !['DOCTOR', 'PHARMACIST'].includes(user.role) ||
    !object(raw) ||
    !uuid(raw.id) ||
    !uuid(raw.hospitalId) ||
    raw.hospitalId !== user.hospitalId ||
    !text(raw.name, 200) ||
    !text(raw.category, 120) ||
    !medicineForms.includes(raw.form as MedicineForm) ||
    !nonnegative(raw.reorderLevel) ||
    !nonnegative(raw.availableQuantity) ||
    (raw.strength !== undefined && !text(raw.strength, 120))
  )
    return null;
  return {
    id: raw.id,
    hospitalId: raw.hospitalId,
    name: raw.name,
    category: raw.category,
    form: raw.form as MedicineForm,
    reorderLevel: raw.reorderLevel,
    availableQuantity: raw.availableQuantity,
    ...(typeof raw.strength === 'string' ? { strength: raw.strength } : {}),
  };
}
export type PharmacyView = 'queue' | 'history';
export function prescriptionProjection(
  raw: unknown,
  user: CurrentUser,
  patientId?: string,
  recordId?: string,
  pharmacyView?: PharmacyView,
): Prescription | null {
  if (
    !['DOCTOR', 'PATIENT', 'PHARMACIST'].includes(user.role) ||
    (pharmacyView !== undefined && user.role !== 'PHARMACIST') ||
    (pharmacyView !== undefined && pharmacyView !== 'queue' && pharmacyView !== 'history') ||
    !object(raw) ||
    !uuid(raw.id) ||
    !uuid(raw.hospitalId) ||
    raw.hospitalId !== user.hospitalId ||
    !uuid(raw.patientId) ||
    (patientId && raw.patientId !== patientId) ||
    (user.role === 'PATIENT' && raw.patientId !== user.patientId) ||
    !uuid(raw.doctorId) ||
    (user.role === 'DOCTOR' && raw.doctorId !== user.doctorId) ||
    !text(raw.patientName, 200) ||
    !text(raw.patientNumber, 120) ||
    !text(raw.doctorName, 200) ||
    !iso(raw.issuedAt) ||
    !iso(raw.signedAt) ||
    raw.signedAt < raw.issuedAt ||
    (pharmacyView === 'queue' && raw.fulfillmentStatus === 'FULFILLED') ||
    (pharmacyView === 'history' && (raw.fulfillmentStatus !== 'FULFILLED' || !iso(raw.fulfilledAt) || raw.fulfilledAt < raw.signedAt)) ||
    typeof raw.pdfAvailable !== 'boolean' ||
    !['PENDING', 'VERIFIED', 'FULFILLED'].includes(
      String(raw.fulfillmentStatus),
    )
  )
    return null;
  const input = prescriptionBody(raw, true);
  if (
    !input ||
    (recordId && input.medicalRecordId !== recordId) ||
    !Array.isArray(raw.items)
  )
    return null;
  const items: Prescription['items'] = [];
  for (let n = 0; n < input.items.length; n++) {
    const row = raw.items[n];
    if (
      !object(row) ||
      !text(row.medicineName, 200) ||
      (row.strength !== undefined && !text(row.strength, 120))
    )
      return null;
    items.push({
      ...input.items[n],
      medicineName: row.medicineName,
      ...(typeof row.strength === 'string' ? { strength: row.strength } : {}),
    });
  }
  return {
    id: raw.id,
    hospitalId: raw.hospitalId,
    medicalRecordId: input.medicalRecordId,
    patientId: raw.patientId,
    patientName: raw.patientName,
    patientNumber: raw.patientNumber,
    doctorId: raw.doctorId,
    doctorName: raw.doctorName,
    issuedAt: raw.issuedAt,
    signedAt: raw.signedAt,
    fulfillmentStatus:
      raw.fulfillmentStatus as Prescription['fulfillmentStatus'],
    ...(pharmacyView === 'history' && typeof raw.fulfilledAt === 'string' ? { fulfilledAt: raw.fulfilledAt } : {}),
    pdfAvailable: raw.pdfAvailable,
    items,
  };
}
export type FulfillmentAction = 'verify' | 'dispense';
export type FulfillmentReceipt =
  | { id: string; dispenseId: string; fulfillmentStatus: 'VERIFIED' }
  | { id: string; dispenseId: string; fulfillmentStatus: 'FULFILLED'; invoiceId: string };

/** Only a signed snapshot containing explicit authorized units may be processed. */
export function fulfillmentAction(user: CurrentUser, raw: unknown): FulfillmentAction | null {
  if (user.role !== 'PHARMACIST') return null;
  const rx = prescriptionProjection(raw, user);
  if (!rx?.pdfAvailable || rx.items.some((item) => item.authorizedQuantity === undefined)) return null;
  const action = rx.fulfillmentStatus === 'PENDING' ? 'verify'
    : rx.fulfillmentStatus === 'VERIFIED' ? 'dispense' : null;
  return action && user.permissions.includes(`POST /prescriptions/:id/${action}`) ? action : null;
}

export function fulfillmentReceipt(raw: unknown, id: string, action: FulfillmentAction): FulfillmentReceipt | null {
  if (!object(raw) || !uuid(id) || raw.id !== id || !uuid(raw.dispenseId)) return null;
  if (action === 'verify' && raw.fulfillmentStatus === 'VERIFIED' && raw.invoiceId === undefined)
    return { id, dispenseId: raw.dispenseId, fulfillmentStatus: 'VERIFIED' };
  if (action === 'dispense' && raw.fulfillmentStatus === 'FULFILLED' && uuid(raw.invoiceId))
    return { id, dispenseId: raw.dispenseId, fulfillmentStatus: 'FULFILLED', invoiceId: raw.invoiceId };
  return null;
}
export function signatureProjection(
  raw: unknown,
  size: number,
): Attachment | null {
  return object(raw) &&
    uuid(raw.id) &&
    raw.fileName === 'signature.png' &&
    raw.mimeType === 'image/png' &&
    raw.sizeBytes === size
    ? {
        id: raw.id,
        fileName: 'signature.png',
        mimeType: 'image/png',
        sizeBytes: size,
      }
    : null;
}
