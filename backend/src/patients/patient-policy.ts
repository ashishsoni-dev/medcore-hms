import type { CurrentUser, PatientInput, PatientUpdate } from '@medcore/types';
import {
  normalizeEmail,
  normalizePhone,
  validDateOfBirth,
} from '../auth/account-input';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

const sexes = ['female', 'male', 'other', 'unknown'] as const;
type Sex = (typeof sexes)[number];
const isSex = (value: unknown): value is Sex =>
  sexes.some((sex) => sex === value);

function record(value: unknown, keys: readonly string[], query = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function text(value: unknown, max = 120, empty = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    Array.from(value).some((c) => {
      const code = c.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    })
  )
    return null;
  return value.trim() || (empty ? '' : null);
}
export function patientToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
function patientFields(
  value: unknown,
  now: Date,
  patch: boolean,
): PatientUpdate | null {
  const row = record(value, [
    'name',
    'dateOfBirth',
    'sex',
    'email',
    'phone',
    'address',
    'emergencyContact',
  ]);
  if (
    !row ||
    (patch && !Object.keys(row).length) ||
    Object.values(row).some((v) => v === undefined)
  )
    return null;
  const input: PatientUpdate = {};
  if (!patch || Object.hasOwn(row, 'name')) {
    const name = text(row.name);
    if (!name) return null;
    input.name = name;
  }
  if (!patch || Object.hasOwn(row, 'dateOfBirth')) {
    if (!validDateOfBirth(row.dateOfBirth, patientToday(now))) return null;
    input.dateOfBirth = row.dateOfBirth;
  }
  if (!patch || Object.hasOwn(row, 'sex')) {
    if (!isSex(row.sex)) return null;
    input.sex = row.sex;
  }
  if (patch && row.email === null) input.email = null;
  else if (row.email !== undefined) {
    const email = normalizeEmail(row.email);
    if (!email) return null;
    input.email = email;
  }
  if (patch && row.phone === null) input.phone = null;
  else if (row.phone !== undefined) {
    const phone = normalizePhone(row.phone);
    if (!phone) return null;
    input.phone = phone;
  }
  if (patch && row.address === null) input.address = null;
  else if (row.address !== undefined) {
    const address = record(row.address, [
      'line1',
      'line2',
      'city',
      'state',
      'postalCode',
      'country',
    ]);
    if (!address) return null;
    const line1 = text(address.line1, 200),
      line2 = address.line2 === undefined ? '' : text(address.line2, 200, true),
      city = text(address.city),
      state = text(address.state),
      postalCode = text(address.postalCode, 20),
      country = text(address.country);
    if (!line1 || line2 === null || !city || !state || !postalCode || !country)
      return null;
    input.address = {
      line1,
      ...(line2 ? { line2 } : {}),
      city,
      state,
      postalCode,
      country,
    };
  }
  if (patch && row.emergencyContact === null) input.emergencyContact = null;
  else if (row.emergencyContact !== undefined) {
    const contact = record(row.emergencyContact, [
      'name',
      'phone',
      'relationship',
    ]);
    if (!contact) return null;
    const name = text(contact.name),
      phone = normalizePhone(contact.phone),
      relationship = text(contact.relationship, 80);
    if (!name || !phone || !relationship) return null;
    input.emergencyContact = { name, phone, relationship };
  }
  return input;
}
export function patientInput(
  value: unknown,
  now = new Date(),
): PatientInput | null {
  // Required fields are checked and null is rejected in creation mode.
  return patientFields(value, now, false) as PatientInput | null;
}
export function patientUpdate(
  value: unknown,
  now = new Date(),
): PatientUpdate | null {
  return patientFields(value, now, true);
}
export function patientDeleteBody(value: unknown): boolean {
  const row = record(value, []);
  return value === undefined || row !== null;
}
export interface PatientQuery {
  page: number;
  limit: number;
  search: string;
  sex: Sex | null;
  registered: 'today' | 'last7' | 'last30' | null;
}
export function patientQuery(value: unknown): PatientQuery | null {
  const row = record(
    value,
    ['page', 'limit', 'search', 'sex', 'registered'],
    true,
  );
  if (!row) return null;
  function integer(value: unknown, fallback: number, max: number) {
    return value === undefined
      ? fallback
      : typeof value === 'string' &&
          /^[1-9]\d{0,5}$/.test(value) &&
          Number(value) <= max
        ? Number(value)
        : null;
  }
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100),
    search = row.search === undefined ? '' : text(row.search, 120, true),
    sex = row.sex === undefined || row.sex === '' ? null : row.sex,
    registered =
      row.registered === undefined || row.registered === ''
        ? null
        : row.registered;
  if (
    !page ||
    !limit ||
    search === null ||
    (sex !== null && !isSex(sex)) ||
    (registered !== null &&
      registered !== 'today' &&
      registered !== 'last7' &&
      registered !== 'last30')
  )
    return null;
  return { page, limit, search, sex, registered };
}
export type PatientScope = 'directory' | 'clinical' | 'own' | 'intake';
export function patientScope(
  actor: CurrentUser,
  permission:
    | 'GET /patients'
    | 'GET /patients/:id'
    | 'POST /patients'
    | 'PATCH /patients/:id'
    | 'DELETE /patients/:id',
  id?: string,
): PatientScope | null {
  if (
    !actor.hospitalId ||
    !permits(actor, permission) ||
    (id !== undefined && !isAuthId(id))
  )
    return null;
  if (permission === 'DELETE /patients/:id')
    return actor.role === 'RECEPTIONIST' && isAuthId(id) ? 'intake' : null;
  if (permission === 'PATCH /patients/:id')
    return isAuthId(id)
      ? actor.role === 'RECEPTIONIST'
        ? 'intake'
        : actor.role === 'PATIENT' && actor.patientId === id
          ? 'own'
          : null
      : null;
  if (permission === 'POST /patients')
    return actor.role === 'RECEPTIONIST' ? 'intake' : null;
  if (actor.role === 'PATIENT')
    return permission === 'GET /patients/:id' &&
      isAuthId(actor.patientId) &&
      actor.patientId === id
      ? 'own'
      : null;
  if (actor.role === 'HOSPITAL_ADMIN') return 'directory';
  if (actor.role === 'RECEPTIONIST') return 'intake';
  if (
    actor.role === 'NURSE' ||
    (actor.role === 'DOCTOR' && isAuthId(actor.doctorId))
  )
    return 'clinical';
  return null;
}
