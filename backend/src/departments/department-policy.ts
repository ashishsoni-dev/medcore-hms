import type { CurrentUser, DepartmentInput } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

export type DepartmentQuery = {
  page: number;
  limit: number;
  search: string;
  active: boolean | null;
};
function record(
  value: unknown,
  keys: readonly string[],
  query = false,
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && !(query && prototype === null))
    return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => keys.includes(key)) ? row : null;
}
function nameText(value: unknown, allowEmpty = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 120 ||
    [...value].some((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  )
    return null;
  const result = value.trim();
  return result || allowEmpty ? result : null;
}
/** Exact decimal(14,2) currency. No floats, exponents, implicit rounding, or negative fees. */
export function departmentFee(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$(?![\s\S])/.test(value)
  )
    return null;
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
export function departmentInput(
  value: unknown,
  partial: false,
): DepartmentInput | null;
export function departmentInput(
  value: unknown,
  partial: true,
): Partial<DepartmentInput> | null;
export function departmentInput(
  value: unknown,
  partial: boolean,
): Partial<DepartmentInput> | null {
  const row = record(value, ['name', 'consultationFee', 'active']);
  if (!row || !Object.keys(row).length) return null;
  const name = Object.hasOwn(row, 'name') ? nameText(row.name) : undefined;
  const fee = Object.hasOwn(row, 'consultationFee')
    ? departmentFee(row.consultationFee)
    : undefined;
  if (
    name === null ||
    fee === null ||
    (!partial && !name) ||
    (Object.hasOwn(row, 'active') && typeof row.active !== 'boolean')
  )
    return null;
  return {
    ...(name ? { name } : {}),
    ...(fee !== undefined ? { consultationFee: fee } : {}),
    ...(typeof row.active === 'boolean' ? { active: row.active } : {}),
  };
}
export function departmentQuery(value: unknown): DepartmentQuery | null {
  const row = record(value, ['page', 'limit', 'search', 'active'], true);
  if (!row) return null;
  const integer = (v: unknown, fallback: number, max: number) =>
    v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100);
  const search = row.search === undefined ? '' : nameText(row.search, true);
  const active =
    row.active === undefined
      ? null
      : row.active === 'true'
        ? true
        : row.active === 'false'
          ? false
          : undefined;
  return page !== null &&
    limit !== null &&
    search !== null &&
    active !== undefined
    ? { page, limit, search, active }
    : null;
}
export function departmentScope(
  actor: CurrentUser,
  hospitalId: string,
  action: 'read' | 'create' | 'edit',
): boolean {
  const permission =
    action === 'read'
      ? 'GET /hospitals/:id/departments'
      : action === 'create'
        ? 'POST /hospitals/:id/departments'
        : 'PATCH /departments/:id';
  return (
    isAuthId(hospitalId) &&
    permits(actor, permission) &&
    (actor.role === 'SUPER_ADMIN'
      ? action !== 'edit'
      : actor.hospitalId === hospitalId)
  );
}
