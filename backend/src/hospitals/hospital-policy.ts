import type {
  AddressInput,
  CurrentUser,
  HospitalInput,
  HospitalStatus,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';

export const hospitalStatuses = ['PENDING', 'VERIFIED', 'SUSPENDED'] as const;
export type HospitalQuery = {
  page: number;
  limit: number;
  search: string;
  status: HospitalStatus | null;
};
function record(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every((key) => allowed.includes(key)) ? row : null;
}
function text(value: unknown, max: number, empty = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    [...value].some((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  )
    return null;
  const result = value.trim();
  return result || empty ? result : null;
}
export function addressInput(value: unknown): AddressInput | null {
  const row = record(value, [
    'line1',
    'line2',
    'city',
    'state',
    'postalCode',
    'country',
  ]);
  if (!row) return null;
  const line1 = text(row.line1, 200),
    line2 = row.line2 === undefined ? '' : text(row.line2, 200, true),
    city = text(row.city, 100),
    state = text(row.state, 100),
    postalCode = text(row.postalCode, 20),
    country = text(row.country, 100);
  if (!line1 || line2 === null || !city || !state || !postalCode || !country)
    return null;
  return {
    line1,
    ...(line2 ? { line2 } : {}),
    city,
    state,
    postalCode,
    country,
  };
}
export function hospitalInput(
  value: unknown,
  partial: false,
): HospitalInput | null;
export function hospitalInput(
  value: unknown,
  partial: true,
): Partial<HospitalInput> | null;
export function hospitalInput(
  value: unknown,
  partial: boolean,
): Partial<HospitalInput> | null {
  const row = record(value, ['name', 'address']);
  if (!row || !Object.keys(row).length) return null;
  const name = Object.hasOwn(row, 'name') ? text(row.name, 120) : undefined;
  const address = Object.hasOwn(row, 'address')
    ? addressInput(row.address)
    : undefined;
  if (name === null || address === null || (!partial && (!name || !address)))
    return null;
  return { ...(name ? { name } : {}), ...(address ? { address } : {}) };
}
export function hospitalQuery(value: unknown): HospitalQuery | null {
  // Express's simple query parser can return a null-prototype object.
  const query =
    value && typeof value === 'object' && Object.getPrototypeOf(value) === null
      ? { ...value }
      : value;
  const row = record(query, ['page', 'limit', 'search', 'status']);
  if (!row) return null;
  const integer = (v: unknown, fallback: number, max: number) =>
    v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100);
  const search = row.search === undefined ? '' : text(row.search, 120, true);
  const status =
    row.status === undefined
      ? null
      : hospitalStatuses.find((value) => value === row.status);
  return page !== null &&
    limit !== null &&
    search !== null &&
    status !== undefined
    ? { page, limit, search, status }
    : null;
}
export function statusInput(value: unknown): 'VERIFIED' | 'SUSPENDED' | null {
  const row = record(value, ['status']);
  return row?.status === 'VERIFIED' || row?.status === 'SUSPENDED'
    ? row.status
    : null;
}
export function mayChangeStatus(
  from: HospitalStatus,
  to: 'VERIFIED' | 'SUSPENDED',
): boolean {
  return (
    from === to ||
    (to === 'VERIFIED' && (from === 'PENDING' || from === 'SUSPENDED')) ||
    (to === 'SUSPENDED' && from === 'VERIFIED')
  );
}
export function hospitalScope(actor: CurrentUser, id: string): boolean {
  return (
    isAuthId(id) &&
    actor.active &&
    actor.emailVerified &&
    (actor.role === 'SUPER_ADMIN'
      ? actor.hospitalId === null
      : actor.role === 'HOSPITAL_ADMIN' && actor.hospitalId === id)
  );
}
