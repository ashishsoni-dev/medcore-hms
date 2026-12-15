import type {
  CurrentUser,
  HospitalAdminUpdate,
  ProvisionAdminInput,
} from '@medcore/types';
import { normalizeEmail, normalizePhone } from '../auth/account-input';
import { isAuthId } from '../auth/auth-secrets';

function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function nameInput(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 120 ||
    [...value].some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || (n >= 127 && n <= 159);
    })
  )
    return null;
  return value.trim() || null;
}
export function provisionInput(value: unknown): ProvisionAdminInput | null {
  const row = record(value, ['name', 'email', 'phone']);
  if (!row) return null;
  const name = nameInput(row.name),
    email = normalizeEmail(row.email);
  const phone =
    row.phone === undefined || row.phone === ''
      ? undefined
      : normalizePhone(row.phone);
  return name && email && phone !== null
    ? { name, email, ...(phone ? { phone } : {}) }
    : null;
}
export function adminUpdateInput(value: unknown): HospitalAdminUpdate | null {
  const row = record(value, ['name', 'phone', 'active']);
  if (!row || !Object.keys(row).length) return null;
  const result: HospitalAdminUpdate = {};
  if (Object.hasOwn(row, 'name')) {
    const name = nameInput(row.name);
    if (!name) return null;
    result.name = name;
  }
  if (Object.hasOwn(row, 'phone')) {
    const phone = row.phone === '' ? '' : normalizePhone(row.phone);
    if (phone === null) return null;
    result.phone = phone;
  }
  if (Object.hasOwn(row, 'active')) {
    if (typeof row.active !== 'boolean') return null;
    result.active = row.active;
  }
  // Treat status changes as distinct reviewed actions; never hide them in an identity edit.
  if (result.active !== undefined && Object.keys(result).length !== 1)
    return null;
  return result;
}
export function administratorPage(value: unknown): number | null | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const query = Object.getPrototypeOf(value) === null ? { ...value } : value;
  const row = record(query, ['adminPage']);
  if (!row) return null;
  if (!Object.hasOwn(row, 'adminPage')) return undefined;
  return typeof row.adminPage === 'string' &&
    /^[1-9]\d{0,5}$/.test(row.adminPage) &&
    Number(row.adminPage) <= 100000
    ? Number(row.adminPage)
    : null;
}
export function isPlatformAdmin(actor: CurrentUser): boolean {
  return (
    isAuthId(actor.id) &&
    actor.role === 'SUPER_ADMIN' &&
    actor.active === true &&
    actor.emailVerified === true &&
    actor.hospitalId === null
  );
}
export function activationState(row: {
  active: boolean;
  emailVerifiedAt: Date | null;
  passwordChangedAt: Date | null;
}): 'ACTIVE' | 'DISABLED' | 'UNACTIVATED' {
  return row.active
    ? 'ACTIVE'
    : !row.emailVerifiedAt && !row.passwordChangedAt
      ? 'UNACTIVATED'
      : 'DISABLED';
}
