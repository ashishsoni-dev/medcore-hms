import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hospitalFormSchema, administratorFormSchema, staffFormSchema,
  departmentFormSchema, consultationFeeFormSchema, doctorFormSchema,
  patientFormSchema, validateScheduleForm, validateSubscriptionForm,
} from '../lib/administration-validation.ts';

const id = '12345678-1234-1234-1234-123456789abc';
const second = '12345678-1234-1234-1234-123456789abd';
const address = { line1: 'Fictional Road', line2: '', city: 'Demo City', state: 'Demo State', postalCode: '123456', country: 'India' };
const contact = { name: 'Fictional Person', email: 'demo@example.test', phone: '9876543210' };
const valid = (schema, input) => schema.safeParse(input).success;

test('hospital forms require complete bounded addresses and do not accept tenant or status overrides', () => {
  const input = { name: 'Fictional Hospital', address };
  assert.deepEqual(hospitalFormSchema.parse(input), input);
  for (const bad of [{ ...input, status: 'VERIFIED' }, { ...input, hospitalId: id }, { ...input, name: ' ' }, { ...input, address: { ...address, city: '' } }, { ...input, address: { ...address, state: 'x'.repeat(101) } }, { ...input, address: { ...address, country: 1 } }, { ...input, address: { ...address, extra: 'x' } }]) assert.equal(valid(hospitalFormSchema, bad), false);
});

test('administrator forms validate contact information without allowing role or password input', () => {
  assert.deepEqual(administratorFormSchema.parse(contact), contact);
  assert.equal(valid(administratorFormSchema, { ...contact, phone: '' }), true);
  for (const change of [{ role: 'SUPER_ADMIN' }, { password: 'not-allowed' }, { email: 'invalid' }, { phone: '123' }, { name: 'x\u0000y' }]) assert.equal(valid(administratorFormSchema, { ...contact, ...change }), false);
});

test('staff forms reject privileged roles, duplicate department IDs and invalid approval grants', () => {
  const input = { ...contact, role: 'LAB_TECHNICIAN', departmentIds: [id], labApprovalAllowed: true };
  assert.deepEqual(staffFormSchema.parse(input), input);
  assert.equal(valid(staffFormSchema, { ...input, role: 'NURSE', departmentIds: [], labApprovalAllowed: false }), true);
  for (const change of [{ role: 'SUPER_ADMIN' }, { role: 'HOSPITAL_ADMIN' }, { role: 'NURSE' }, { departmentIds: [id, id] }, { departmentIds: ['invalid'] }, { labApprovalAllowed: 'true' }, { hospitalId: id }]) assert.equal(valid(staffFormSchema, { ...input, ...change }), false);
});

test('department and fee-only forms preserve exact canonical currency and reject extra fields', () => {
  assert.equal(valid(departmentFormSchema, { name: 'Fictional department', consultationFee: '25.00' }), true);
  assert.equal(valid(departmentFormSchema, { name: ' ', consultationFee: '25.00' }), false);
  assert.equal(valid(consultationFeeFormSchema, { consultationFee: '0.00' }), true);
  for (const amount of ['1e2', '-1.00', '0.1', '01.00', '1.000', '1.00\n', 25]) assert.equal(valid(consultationFeeFormSchema, { consultationFee: amount }), false);
  assert.equal(valid(consultationFeeFormSchema, { consultationFee: '25.00', name: 'Changed' }), false);
});

test('doctor profile forms require linked identity, nonempty unique departments and exact fee', () => {
  const input = { userId: id, specialisation: 'General medicine', consultationFee: '0.00', departmentIds: [id, second] };
  assert.deepEqual(doctorFormSchema.parse(input), input);
  for (const change of [{ userId: '' }, { departmentIds: [] }, { departmentIds: [id, id] }, { consultationFee: 10 }, { specialisation: ' ' }, { active: true }]) assert.equal(valid(doctorFormSchema, { ...input, ...change }), false);
});

test('patient forms check chronology, sex, optional address and exact emergency-contact structure', () => {
  const schema = patientFormSchema(new Date('2026-12-14T00:00:00Z'));
  const input = { ...contact, dateOfBirth: '2000-02-29', sex: 'female', address, emergencyContact: { name: 'Fictional contact', phone: '+919876543210', relationship: 'Family' } };
  assert.deepEqual(schema.parse(input), input);
  assert.equal(valid(schema, { name: 'Fictional patient', dateOfBirth: '2026-12-14', sex: 'unknown' }), true);
  for (const change of [{ dateOfBirth: '2001-02-29' }, { dateOfBirth: '2026-12-15' }, { sex: 'invalid' }, { address: { ...address, line1: ' ' } }, { emergencyContact: { name: 'Demo', phone: '9876543210' } }, { patientId: id }, { phone: '' }]) assert.equal(valid(schema, { ...input, ...change }), false);
});

test('doctor schedule form retains existing overlap, calendar and time checks and rejects extra scope', () => {
  const window = { weekday: 1, departmentId: id, startTime: '09:00', endTime: '12:00', slotMinutes: 30 };
  const input = { timeZone: 'Asia/Kolkata', revision: 'a'.repeat(64), windows: [window], exceptions: [{ date: '2026-12-15', unavailable: true }] };
  assert.deepEqual(validateScheduleForm(input), input);
  for (const change of [{ hospitalId: id }, { revision: 'invalid' }, { timeZone: 'invalid' }, { windows: [{ ...window, slotMinutes: '30' }] }, { windows: [window, { ...window, startTime: '11:00' }] }, { windows: [{ ...window, doctorId: id }] }, { exceptions: [{ date: '2026-02-30', unavailable: true }] }, { exceptions: [{ date: '2026-12-15', unavailable: false }] }]) assert.equal(validateScheduleForm({ ...input, ...change }), null);
});

test('subscription form preserves confirmation, period order and exact amount without scope injection', () => {
  const input = { periodStart: '2026-12-01', periodEnd: '2026-12-31', amount: '1000.00', status: 'ACTIVE' };
  assert.deepEqual(validateSubscriptionForm(input, true), { ...input, confirmed: true });
  assert.equal(validateSubscriptionForm(input, false), null);
  for (const change of [{ hospitalId: id }, { amount: 1000 }, { amount: '1e3' }, { periodEnd: '2026-11-30' }, { periodEnd: '2026-12-32' }, { status: 'PAID' }]) assert.equal(validateSubscriptionForm({ ...input, ...change }, true), null);
});
