import type {
  CurrentUser,
  ProvisionStaffInput,
  StaffRole,
  StaffUpdate,
} from '@medcore/types';
import { normalizeEmail, normalizePhone } from '../auth/account-input';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

export const STAFF_ROLES: readonly StaffRole[] = [
  'DOCTOR',
  'NURSE',
  'RECEPTIONIST',
  'LAB_TECHNICIAN',
  'PHARMACIST',
  'ACCOUNTANT',
];
export function staffRole(value: unknown): value is StaffRole {
  return (
    typeof value === 'string' && STAFF_ROLES.some((role) => role === value)
  );
}
function record(
  value: unknown,
  keys: readonly string[],
  query = false,
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function text(value: unknown, max: number, empty = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    })
  )
    return null;
  const trimmed = value.trim();
  return trimmed || (empty ? '' : null);
}
export function departmentIds(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !value.every(isAuthId) ||
    new Set(value).size !== value.length
  )
    return null;
  return [...value].sort();
}
export function staffInput(value: unknown): ProvisionStaffInput | null {
  const row = record(value, [
    'name',
    'email',
    'phone',
    'role',
    'departmentIds',
    'labApprovalAllowed',
  ]);
  if (!row) return null;
  const name = text(row.name, 120),
    email = normalizeEmail(row.email);
  const phone =
    row.phone === undefined || row.phone === ''
      ? undefined
      : normalizePhone(row.phone);
  const departments =
    row.departmentIds === undefined ? [] : departmentIds(row.departmentIds);
  const lab =
    row.labApprovalAllowed === undefined ? false : row.labApprovalAllowed;
  if (
    !name ||
    !email ||
    phone === null ||
    !staffRole(row.role) ||
    !departments ||
    typeof lab !== 'boolean' ||
    (lab && row.role !== 'LAB_TECHNICIAN')
  )
    return null;
  return {
    name,
    email,
    ...(phone ? { phone } : {}),
    role: row.role,
    departmentIds: departments,
    labApprovalAllowed: lab,
  };
}
export function staffUpdate(value: unknown): StaffUpdate | null {
  const row = record(value, [
    'name',
    'phone',
    'role',
    'departmentIds',
    'active',
    'labApprovalAllowed',
  ]);
  if (!row || !Object.keys(row).length) return null;
  const input: StaffUpdate = {};
  if (Object.hasOwn(row, 'name')) {
    const name = text(row.name, 120);
    if (!name) return null;
    input.name = name;
  }
  if (Object.hasOwn(row, 'phone')) {
    const phone = row.phone === '' ? '' : normalizePhone(row.phone);
    if (phone === null) return null;
    input.phone = phone;
  }
  if (Object.hasOwn(row, 'role')) {
    if (!staffRole(row.role)) return null;
    input.role = row.role;
  }
  if (Object.hasOwn(row, 'departmentIds')) {
    const ids = departmentIds(row.departmentIds);
    if (!ids) return null;
    input.departmentIds = ids;
  }
  if (Object.hasOwn(row, 'labApprovalAllowed')) {
    if (
      typeof row.labApprovalAllowed !== 'boolean' ||
      (row.labApprovalAllowed && input.role && input.role !== 'LAB_TECHNICIAN')
    )
      return null;
    input.labApprovalAllowed = row.labApprovalAllowed;
  }
  if (Object.hasOwn(row, 'active')) {
    if (typeof row.active !== 'boolean' || Object.keys(row).length !== 1)
      return null;
    input.active = row.active;
  }
  return input;
}
export interface StaffQuery {
  page: number;
  limit: number;
  search: string;
  hospitalId: string | null;
  role: StaffRole | null;
}
export function staffQuery(value: unknown): StaffQuery | null {
  const row = record(
    value,
    ['page', 'limit', 'search', 'hospitalId', 'role'],
    true,
  );
  if (!row) return null;
  function number(key: 'page' | 'limit', fallback: number, max: number) {
    const v = row?.[key];
    return v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  }
  const page = number('page', 1, 100000),
    limit = number('limit', 20, 100);
  const search = row.search === undefined ? '' : text(row.search, 120, true);
  if (
    !page ||
    !limit ||
    search === null ||
    (row.hospitalId !== undefined && !isAuthId(row.hospitalId)) ||
    (row.role !== undefined && !staffRole(row.role))
  )
    return null;
  return {
    page,
    limit,
    search,
    hospitalId: (row.hospitalId as string | undefined) ?? null,
    role: (row.role as StaffRole | undefined) ?? null,
  };
}
export function staffScope(
  actor: CurrentUser,
  permission: 'GET /staff' | 'POST /staff' | 'PATCH /staff/:id',
  requested: string | null,
): { hospitalId: string | null } | null {
  if (
    !permits(actor, permission) ||
    (requested !== null && !isAuthId(requested))
  )
    return null;
  if (actor.role === 'SUPER_ADMIN' && permission === 'GET /staff')
    return { hospitalId: requested };
  if (
    actor.role !== 'HOSPITAL_ADMIN' ||
    !actor.hospitalId ||
    (requested !== null && requested !== actor.hospitalId)
  )
    return null;
  return { hospitalId: actor.hospitalId };
}
