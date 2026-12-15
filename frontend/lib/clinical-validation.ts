import { z } from 'zod';
import { clinicalNoteBody, vitalsBody } from './record-wire.ts';
import { historyInput } from './history-wire.ts';
import { medicationBody } from './medication-wire.ts';
import { prescriptionBody } from './prescription-wire.ts';

// Strict, non-coercing form schemas. Existing wire validators remain responsible
// for semantic checks, canonical payloads, and response projection. The server
// remains authoritative for access, clinical policy, chronology and persistence.
const uuid = z.string().length(36).regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const text = (max: number) => z.string().min(1).max(max);
const optionalNote = text(2000).optional();
const day = z.string().length(10).regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalNumber = z.number().finite().optional();

const noteSchema = z.object({
  chiefComplaint: optionalNote,
  symptoms: optionalNote,
  differentialDiagnosis: optionalNote,
  confirmedDiagnosis: optionalNote,
  icd10Code: text(8).optional(),
  treatmentPlan: optionalNote,
  instructions: optionalNote,
  note: optionalNote,
}).strict();
const vitalsSchema = z.object({
  systolic: optionalNumber,
  diastolic: optionalNumber,
  pulse: optionalNumber,
  temperatureC: optionalNumber,
  spo2: optionalNumber,
  heightCm: optionalNumber,
  weightKg: optionalNumber,
}).strict();
const historySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ALLERGY'), substance: text(160), reaction: text(1000) }).strict(),
  z.object({ kind: z.literal('MEDICATION'), name: text(160), details: text(1000), startedOn: day.optional(), endedOn: day.optional() }).strict(),
  z.object({ kind: z.literal('VACCINATION'), vaccine: text(160), date: day, batchNumber: text(100).optional(), nextDueDate: day.optional() }).strict(),
  z.object({ kind: z.literal('FAMILY'), condition: text(160), relative: text(100).optional() }).strict(),
]);
const medicationSchema = z.object({
  medicineName: text(160),
  dose: text(120),
  administeredAt: z.string().length(24),
  note: optionalNote,
  prescriptionItemId: uuid.optional(),
}).strict();
const prescriptionSchema = z.object({
  medicalRecordId: uuid,
  items: z.array(z.object({
    medicineId: uuid,
    form: z.enum(['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'TOPICAL']),
    dosage: text(80),
    frequency: z.enum(['OD', 'BD', 'TDS', 'QID', 'SOS']),
    durationDays: z.number().int().min(1).max(365),
    authorizedQuantity: z.number().int().min(1).max(100000),
    instructions: text(300).optional(),
  }).strict()).min(1).max(12),
}).strict();

function checked<T>(schema: z.ZodType, input: unknown, canonicalize: (value: unknown) => T | null): T | null {
  const parsed = schema.safeParse(input);
  return parsed.success ? canonicalize(parsed.data) : null;
}
// Plain text is not HTML. Do not remove comparison signs, ampersands or other
// clinically meaningful characters; React renders these values as text.
export function validateClinicalNote(input: unknown) {
  return checked(noteSchema, input, clinicalNoteBody);
}
export function validateVitals(input: unknown) {
  return checked(vitalsSchema, input, vitalsBody);
}
export function validateMedicalHistory(input: unknown) {
  return checked(historySchema, input, historyInput);
}
export function validateMedicationNote(input: unknown) {
  return checked(medicationSchema, input, medicationBody);
}
export function validatePrescription(input: unknown) {
  return checked(prescriptionSchema, input, prescriptionBody);
}
