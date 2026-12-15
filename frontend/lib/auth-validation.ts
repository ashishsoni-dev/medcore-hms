import { z } from 'zod';
import { passwordIssue } from './auth-preview.ts';

// Client guidance only: the NestJS DTOs and account policies remain authoritative.
// Do not trim, sanitize, log or transform credentials or other submitted values.
const id = z.string().length(36).regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const email = z.string().max(254).refine((value) => {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(normalized)) return false;
  const [local, domain] = normalized.split('@');
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') &&
    !local.includes('..') && domain.split('.').every((label) => label.length <= 63);
});
const password = z.string().min(1).max(72).refine((value) =>
  !value.includes('\0') && new TextEncoder().encode(value).length <= 72,
);
const newPassword = password.refine((value) => passwordIssue(value) === null);
const phone = z.string().max(25).refine((value) => {
  const normalized = value.trim().replace(/[ ()-]/g, '');
  return /^[6-9][0-9]{9}$/.test(normalized) || /^\+[1-9][0-9]{7,14}$/.test(normalized);
});
const name = z.string().max(120).refine((value) => {
  const trimmed = value.trim();
  return trimmed.length > 0 && [...trimmed].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
});
function dateOfBirth(now: Date) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return z.string().length(10).refine((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > today) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
}

export const loginSchema = z.object({ email, password }).strict();
export const recoverySchema = z.object({ email }).strict();
export function registrationSchema(now = new Date()) {
  return z.object({
    hospitalId: id,
    name,
    email,
    dateOfBirth: dateOfBirth(now),
    sex: z.enum(['female', 'male', 'other', 'unknown']),
    phone: phone.optional(),
    password: newPassword,
    consent: z.literal(true),
  }).strict();
}
export const resetSchema = z.object({
  token: z.string().length(80).regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[A-Za-z0-9_-]{43}$/),
  password: newPassword,
}).strict();
export const verifySchema = z.object({
  action: z.literal('verify'), challengeId: id, otp: z.string().length(6).regex(/^[0-9]{6}$/),
}).strict();
export const resendSchema = z.object({ action: z.literal('resend'), challengeId: id }).strict();
export const phoneRequestSchema = z.object({ action: z.literal('request'), phone }).strict();
