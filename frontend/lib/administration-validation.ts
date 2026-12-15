import { z } from 'zod';
import { loginSchema, phoneRequestSchema, registrationSchema } from './auth-validation.ts';
import { scheduleBody } from './schedule-wire.ts';
import { subscriptionCreateBody } from './subscription-wire.ts';

// These form schemas preserve submitted values. Server policies and existing
// authenticated wire checks remain authoritative for authorization and writes.
const uuid = z.string().length(36).regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const text = (max: number, allowEmpty = false) => z.string().max(max).refine(value =>
  (allowEmpty || value.trim().length > 0) && [...value].every(char => {
    const code = char.charCodeAt(0);
    return code >= 32 && (code < 127 || code > 159);
  }),
);
const email = loginSchema.shape.email;
const phone = phoneRequestSchema.shape.phone;
const optionalPhone = z.union([phone, z.literal('')]).optional();
const address = (cityLimit: number) => z.object({
  line1: text(200), line2: text(200, true).optional(), city: text(cityLimit),
  state: text(cityLimit), postalCode: text(20), country: text(cityLimit),
}).strict();
const departmentIds = z.array(uuid).max(100).refine(ids => new Set(ids).size === ids.length);
const fee = z.string().regex(/^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/);
const staffRole = z.enum(['DOCTOR', 'NURSE', 'RECEPTIONIST', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT']);
export const hospitalFormSchema = z.object({ name: text(120), address: address(100) }).strict();
export const administratorFormSchema = z.object({ name: text(120), email, phone: optionalPhone }).strict();
export const staffFormSchema = z.object({
  name: text(120), email, phone: optionalPhone, role: staffRole,
  departmentIds, labApprovalAllowed: z.boolean(),
}).strict().refine(value => !value.labApprovalAllowed || value.role === 'LAB_TECHNICIAN');
export const departmentFormSchema = z.object({ name: text(120), consultationFee: fee }).strict();
export const consultationFeeFormSchema = z.object({ consultationFee: fee }).strict();
export const doctorFormSchema = z.object({
  userId: uuid, specialisation: text(120), consultationFee: fee,
  departmentIds: departmentIds.refine(ids => ids.length > 0),
}).strict();
export function patientFormSchema(now = new Date()) {
  return z.object({
    name: text(120), dateOfBirth: registrationSchema(now).shape.dateOfBirth,
    sex: z.enum(['female', 'male', 'other', 'unknown']), email: email.optional(),
    phone: phone.optional(), address: address(120).optional(),
    emergencyContact: z.object({ name: text(120), phone, relationship: text(80) }).strict().optional(),
  }).strict();
}
const time = z.string().length(5);
const scheduleWindow = z.object({ weekday: z.number().int().min(0).max(6),
  departmentId: uuid, startTime: time, endTime: time, slotMinutes: z.number().int().min(5).max(120),
}).strict();
const scheduleException = z.object({ date: z.string().length(10), unavailable: z.literal(true),
  startTime: time.optional(), endTime: time.optional(),
}).strict();
const scheduleForm = z.object({ timeZone: z.string().min(1).max(100),
  revision: z.string().length(64).regex(/^[a-f0-9]{64}$/), windows: z.array(scheduleWindow).max(48),
  exceptions: z.array(scheduleException).max(48),
}).strict();
const subscriptionForm = z.object({ periodStart: z.string().length(10), periodEnd: z.string().length(10),
  amount: fee, status: z.enum(['ACTIVE', 'INACTIVE', 'EXPIRED']),
}).strict();
export function validateScheduleForm(input: unknown) {
  const parsed = scheduleForm.safeParse(input);
  return parsed.success ? scheduleBody(parsed.data) : null;
}
export function validateSubscriptionForm(input: unknown, confirmed: boolean) {
  const parsed = subscriptionForm.safeParse(input);
  return parsed.success ? subscriptionCreateBody(parsed.data, confirmed) : null;
}
