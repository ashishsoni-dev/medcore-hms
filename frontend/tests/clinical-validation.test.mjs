import test from 'node:test';
import assert from 'node:assert/strict';
import { validateClinicalNote, validateVitals, validateMedicalHistory, validateMedicationNote, validatePrescription } from '../lib/clinical-validation.ts';

const id = '12345678-1234-1234-1234-123456789abc';
const otherId = '12345678-1234-1234-1234-123456789abd';
const timestamp = '2026-12-14T03:00:00.000Z';

test('clinical note form rejects unexpected fields and invalid text while preserving clinical comparison signs', () => {
  const input = { confirmedDiagnosis: 'Fictional finding', note: 'SpO2 < 95% & follow-up > 1 day', icd10Code: 'J06.9' };
  assert.deepEqual(validateClinicalNote(input), input);
  assert.deepEqual(validateClinicalNote({ note: ' <script>fictional</script> ' }), { note: '<script>fictional</script>' });
  for (const bad of [{}, { note: ' ' }, { note: 12 }, { note: 'x\0x' }, { note: 'x'.repeat(2001) }, { icd10Code: 'j06.9' }, { ...input, hospitalId: id }, { ...input, role: 'DOCTOR' }]) assert.equal(validateClinicalNote(bad), null);
});
test('vital form rejects coerced values, unknown measurements, invalid pairs and decimals', () => {
  const input = { systolic: 120, diastolic: 80, pulse: 72, temperatureC: 36.75, spo2: 98, heightCm: 170, weightKg: 65 };
  assert.deepEqual(validateVitals(input), input);
  for (const bad of [{}, { pulse: '72' }, { pulse: NaN }, { pulse: Infinity }, { pulse: 72.5 }, { systolic: 120 }, { systolic: 60, diastolic: 80 }, { spo2: 101 }, { temperatureC: 36.123 }, { ...input, bmi: 20 }, { ...input, patientId: id }]) assert.equal(validateVitals(bad), null);
});
test('medical history forms require exactly the selected variant and valid chronological dates', () => {
  for (const valid of [
    { kind: 'ALLERGY', substance: 'Fictional medicine', reaction: 'Rash' },
    { kind: 'MEDICATION', name: 'Fictional medicine', details: 'Example only', startedOn: '2024-02-29', endedOn: '2025-01-01' },
    { kind: 'VACCINATION', vaccine: 'Fictional vaccine', date: '2025-01-01', nextDueDate: '2026-01-01' },
    { kind: 'FAMILY', condition: 'Fictional condition', relative: 'Parent' },
  ]) {
    assert.deepEqual(validateMedicalHistory(valid), valid);
    assert.equal(validateMedicalHistory({ ...valid, patientId: id }), null);
  }
  for (const bad of [{ kind: 'ALLERGY', substance: 'x', reaction: '' }, { kind: 'MEDICATION', name: 'x', details: 'y', startedOn: '2025-02-29' }, { kind: 'MEDICATION', name: 'x', details: 'y', startedOn: '2026-01-01', endedOn: '2025-01-01' }, { kind: 'VACCINATION', vaccine: 'x', date: '2026-01-01', nextDueDate: '2025-01-01' }, { kind: 'FAMILY', condition: 'x', reaction: 'y' }, { kind: 'UNKNOWN' }]) assert.equal(validateMedicalHistory(bad), null);
});
test('medication note form requires exact timestamp and bounded plain text without actor overrides', () => {
  const input = { medicineName: 'Fictional medication', dose: 'Example dose', administeredAt: timestamp, note: 'Observation < threshold & recheck' };
  assert.deepEqual(validateMedicationNote(input), input);
  for (const bad of [{ ...input, administeredAt: '2026-02-30T03:00:00.000Z' }, { ...input, administeredAt: '2026-12-14' }, { ...input, dose: 5 }, { ...input, medicineName: ' ' }, { ...input, note: 'x\0x' }, { ...input, prescriptionItemId: 'invalid' }, { ...input, administeredById: id }]) assert.equal(validateMedicationNote(bad), null);
});
test('prescription form requires explicit authorized quantity and rejects duplicate medicines or identity overrides', () => {
  const item = { medicineId: id, form: 'TABLET', dosage: 'Fictional dose', frequency: 'OD', durationDays: 5, authorizedQuantity: 5 };
  const input = { medicalRecordId: otherId, items: [item] };
  assert.deepEqual(validatePrescription(input), input);
  for (const bad of [{ ...input, doctorId: id }, { ...input, items: [] }, { ...input, items: [item, item] }, ...[{ authorizedQuantity: undefined }, { authorizedQuantity: 0 }, { authorizedQuantity: '5' }, { durationDays: 366 }, { frequency: 'OTHER' }, { instructions: 'x'.repeat(301) }, { hospitalId: id }].map(change => ({ ...input, items: [{ ...item, ...change }] }))]) assert.equal(validatePrescription(bad), null);
});
