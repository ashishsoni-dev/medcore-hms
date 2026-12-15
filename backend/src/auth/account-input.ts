import { isAuthId, passwordIssue } from './auth-secrets';

export interface PatientRegistration {
  name: string;
  email: string;
  phone: string | null;
  dateOfBirth: string;
  sex: 'female' | 'male' | 'other' | 'unknown';
  hospitalId: string;
  password: string;
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 254) return null;
  const email = value.trim().toLowerCase();
  if (
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      email,
    )
  )
    return null;
  const [local, domain] = email.split('@');
  if (
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    domain.split('.').some((label) => label.length > 63)
  )
    return null;
  return email;
}

export function normalizePhone(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 25) return null;
  const phone = value.trim().replace(/[ ()-]/g, '');
  // The local registration form serves India; keep explicit country codes intact.
  if (/^[6-9][0-9]{9}$/.test(phone)) return `+91${phone}`;
  return /^\+[1-9][0-9]{7,14}$/.test(phone) ? phone : null;
}

export function validDateOfBirth(
  value: unknown,
  today: string,
): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value < '1900-01-01' ||
    value > today
  )
    return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function registrationInput(
  value: unknown,
  now = new Date(),
): PatientRegistration | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const allowed = [
    'name',
    'email',
    'phone',
    'dateOfBirth',
    'sex',
    'hospitalId',
    'password',
    'consent',
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key))) return null;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const email = normalizeEmail(input.email);
  const absentPhone =
    input.phone === undefined || input.phone === null || input.phone === '';
  const phone = absentPhone ? null : normalizePhone(input.phone);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const sex = input.sex;
  if (
    !name ||
    name.length > 120 ||
    [...name].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    ) ||
    !email ||
    (!absentPhone && !phone) ||
    !validDateOfBirth(input.dateOfBirth, today) ||
    (sex !== 'female' &&
      sex !== 'male' &&
      sex !== 'other' &&
      sex !== 'unknown') ||
    !isAuthId(input.hospitalId) ||
    input.consent !== true ||
    typeof input.password !== 'string' ||
    passwordIssue(input.password)
  )
    return null;
  return {
    name,
    email,
    phone,
    dateOfBirth: input.dateOfBirth,
    sex,
    hospitalId: input.hospitalId,
    password: input.password,
  };
}
