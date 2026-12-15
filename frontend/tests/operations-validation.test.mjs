import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMedicineCreate, validateMedicineUpdate, validateBatchReceipt, validateStockAdjustment, validateBatchQuarantine, validateLabCatalogue, validateLabResults, validateLabReview, validateClaimCreate, validateClaimDecision, validateCashAmount } from '../lib/operations-validation.ts';

const id = '12345678-1234-1234-1234-123456789abc';
const other = '12345678-1234-1234-1234-123456789abd';
const time = '2026-12-14T03:00:00.000Z';

test('medicine forms reject unexpected fields and coercion while retaining existing normalization', () => {
  const input = { name: 'Fictional medicine', form: 'TABLET', category: 'Demo', strength: '', reorderLevel: 0 };
  assert.deepEqual(validateMedicineCreate(input), { ...input, strength: null });
  assert.deepEqual(validateMedicineUpdate({ category: ' Demo ', reorderLevel: 7 }), { category: 'Demo', reorderLevel: 7 });
  for (const change of [{ hospitalId: id }, { form: 'OTHER' }, { reorderLevel: '0' }, { reorderLevel: -1 }, { strength: 20 }, { name: '' }]) assert.equal(validateMedicineCreate({ ...input, ...change }), null);
  assert.equal(validateMedicineUpdate({ category: 'Demo', reorderLevel: 2, name: 'Changed' }), null);
});

test('batch receipt preserves exact currency and rejects invalid quantities, dates and identity overrides', () => {
  const input = { batchNumber: 'DEMO-1', manufacturedOn: '2026-01-01', expiresOn: '2027-01-01', quantity: 10, unitCost: '10.5', mrp: '15' };
  assert.deepEqual(validateBatchReceipt(input, id), { ...input, medicineId: id, unitCost: '10.50', mrp: '15.00' });
  for (const change of [{ medicineId: other }, { quantity: '10' }, { quantity: 0 }, { manufacturedOn: '2026-02-30' }, { expiresOn: '2025-12-31' }, { mrp: '9.00' }, { unitCost: '1e2' }]) assert.equal(validateBatchReceipt({ ...input, ...change }, id), null);
});

test('stock adjustments and quarantine retain batch-state and reason checks', () => {
  const batch = { quantity: 10, medicineActive: true, expired: false, quarantined: false };
  const valid = { quantityDelta: -2, reason: 'DAMAGED' };
  assert.deepEqual(validateStockAdjustment(valid, batch), valid);
  for (const bad of [{ ...valid, batchId: id }, { ...valid, quantityDelta: '-2' }, { ...valid, quantityDelta: -11 }, { ...valid, quantityDelta: 1 }, { ...valid, quantityDelta: 0 }]) assert.equal(validateStockAdjustment(bad, batch), null);
  assert.deepEqual(validateBatchQuarantine({ reason: 'QUALITY_CONCERN' }, batch), { reason: 'QUALITY_CONCERN' });
  assert.equal(validateBatchQuarantine({ reason: 'EXPIRED' }, batch), null);
  assert.equal(validateBatchQuarantine({ reason: 'QUALITY_CONCERN' }, { ...batch, quarantined: true }), null);
});

test('lab catalogue requires exact range shapes and preserves decimal normalization and disjoint ranges', () => {
  const range = { unit: 'demo units', lower: '1', upper: '5', sex: 'female', minAgeYears: 18, maxAgeYears: null };
  const input = { name: 'Fictional test', category: 'Demo', charge: '100', referenceRanges: [range] };
  assert.deepEqual(validateLabCatalogue(input), { ...input, charge: '100.00', referenceRanges: [{ ...range, lower: '1.0000', upper: '5.0000' }] });
  const update = { category: 'Demo', charge: '100.00', active: true };
  assert.deepEqual(validateLabCatalogue(update, true), update);
  for (const change of [{ hospitalId: id }, { charge: 100 }, { referenceRanges: [range, range] }, { referenceRanges: [{ ...range, minAgeYears: '18' }] }, { referenceRanges: [{ ...range, lower: '6' }] }, { referenceRanges: [{ ...range, id }] }]) assert.equal(validateLabCatalogue({ ...input, ...change }), null);
  assert.equal(validateLabCatalogue({ ...update, active: 'true' }, true), null);
});

test('lab result and review forms bind exact revisions and tests without stripping plain text', () => {
  const report = { id: other, hospitalId: other, revision: 1, tests: [{ testId: id }], results: [] };
  const row = { testId: id, value: 'Observation < reference & recheck', unit: null };
  const input = { expectedRevision: 1, results: [row] };
  assert.deepEqual(validateLabResults(input, report, []), input);
  for (const bad of [{ ...input, expectedRevision: '1' }, { ...input, expectedRevision: 0 }, { ...input, results: [row, row] }, { ...input, results: [{ ...row, testId: other }] }, { ...input, results: [{ ...row, abnormal: true }] }, { ...input, results: [{ ...row, attachmentId: other }] }]) assert.equal(validateLabResults(bad, report, []), null);
  const review = { expectedRevision: 1, approved: false, reason: 'Fictional sample issue' };
  assert.deepEqual(validateLabReview(review, report), review);
  assert.equal(validateLabReview({ expectedRevision: 1, approved: false }, report), null);
  assert.equal(validateLabReview({ ...review, approved: 'false' }, report), null);
});

test('claim forms preserve scoped invoices, confirmation, transition rules and exact positive amounts', () => {
  const user = { role: 'ACCOUNTANT', hospitalId: id, permissions: ['GET /invoices'] };
  const invoice = { id: other, hospitalId: id, status: 'ISSUED', currency: 'INR', total: '200.00', outstanding: '100.00', createdAt: time, invoiceNumber: 'DEMO-1', patientId: id, patientName: 'Fictional Patient', patientNumber: 'DEMO-P1', appointmentId: id };
  const input = { provider: 'Fictional insurer', policyNumber: 'DEMO-1', requestedAmount: '80.00' };
  assert.deepEqual(validateClaimCreate(user, invoice, input, true), { invoiceId: other, ...input });
  for (const bad of [{ ...input, invoiceId: other }, { ...input, requestedAmount: '100.01' }, { ...input, requestedAmount: 80 }, { ...input, requestedAmount: '80.00\n' }]) assert.equal(validateClaimCreate(user, invoice, bad, true), null);
  assert.equal(validateClaimCreate(user, invoice, input, false), null);
  assert.equal(validateClaimCreate(user, { ...invoice, hospitalId: other }, input, true), null);
  const claim = { status: 'SUBMITTED', requestedAmount: '80.00' }, approval = { status: 'APPROVED', approvedAmount: '70.00' };
  assert.deepEqual(validateClaimDecision(claim, approval, true), approval);
  assert.equal(validateClaimDecision(claim, { ...approval, approvedAmount: '81.00' }, true), null);
  assert.equal(validateClaimDecision(claim, { ...approval, status: 'REJECTED' }, true), null);
});

test('cash form uses canonical paise without coercion, exponent notation or excess amounts', () => {
  for (const amount of ['0.01', '100.00']) assert.equal(validateCashAmount(amount, '100.00'), true);
  for (const amount of ['0.00', '100.01', '1e2', '100', 100, '01.00', '1.00\n']) assert.equal(validateCashAmount(amount, '100.00'), false);
  assert.equal(validateCashAmount('1.00', 'invalid'), false);
});
