import type { CurrentUser, DoctorInput, DoctorUpdate } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { departmentFee } from '../departments/department-policy';
import { departmentIds } from '../staff/staff-policy';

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
function text(value: unknown, empty = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 120 ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || (code >= 127 && code <= 159);
    })
  )
    return null;
  return value.trim() || (empty ? '' : null);
}
function editFields(row: Record<string, unknown>): DoctorUpdate | null {
  const output: DoctorUpdate = {};
  if (Object.hasOwn(row, 'specialisation')) {
    const specialisation = text(row.specialisation);
    if (!specialisation) return null;
    output.specialisation = specialisation;
  }
  if (Object.hasOwn(row, 'departmentIds')) {
    const ids = departmentIds(row.departmentIds);
    if (!ids?.length) return null;
    output.departmentIds = ids;
  }
  if (Object.hasOwn(row, 'consultationFee')) {
    const fee = departmentFee(row.consultationFee);
    if (fee === null) return null;
    output.consultationFee = fee;
  }
  return output;
}
export function doctorInput(value: unknown): DoctorInput | null {
  const row = record(value, [
    'userId',
    'specialisation',
    'departmentIds',
    'consultationFee',
  ]);
  if (!row || !isAuthId(row.userId)) return null;
  const fields = editFields(row);
  if (
    !fields?.specialisation ||
    !fields.departmentIds ||
    fields.consultationFee === undefined
  )
    return null;
  return {
    userId: row.userId,
    specialisation: fields.specialisation,
    departmentIds: fields.departmentIds,
    consultationFee: fields.consultationFee,
  };
}
export function doctorUpdate(value: unknown): DoctorUpdate | null {
  const row = record(value, [
    'specialisation',
    'departmentIds',
    'consultationFee',
    'active',
  ]);
  if (!row || !Object.keys(row).length) return null;
  if (Object.hasOwn(row, 'active'))
    return typeof row.active === 'boolean' && Object.keys(row).length === 1
      ? { active: row.active }
      : null;
  return editFields(row);
}
export interface DoctorQuery {
  page: number;
  limit: number;
  search: string;
  specialisation: string;
  hospitalId: string | null;
  departmentId: string | null;
}
export function doctorQuery(value: unknown): DoctorQuery | null {
  const row = record(
    value,
    ['page', 'limit', 'search', 'specialisation', 'hospitalId', 'departmentId'],
    true,
  );
  if (!row) return null;
  function integer(key: string, fallback: number, max: number) {
    const value = row?.[key];
    return value === undefined
      ? fallback
      : typeof value === 'string' &&
          /^[1-9]\d{0,5}$/.test(value) &&
          Number(value) <= max
        ? Number(value)
        : null;
  }
  const page = integer('page', 1, 100000),
    limit = integer('limit', 20, 100);
  const search = row.search === undefined ? '' : text(row.search, true);
  const specialisation =
    row.specialisation === undefined ? '' : text(row.specialisation, true);
  if (
    !page ||
    !limit ||
    search === null ||
    specialisation === null ||
    (row.hospitalId !== undefined && !isAuthId(row.hospitalId)) ||
    (row.departmentId !== undefined && !isAuthId(row.departmentId))
  )
    return null;
  return {
    page,
    limit,
    search,
    specialisation,
    hospitalId: (row.hospitalId as string | undefined) ?? null,
    departmentId: (row.departmentId as string | undefined) ?? null,
  };
}
export function doctorScope(
  actor: CurrentUser,
  permission: 'GET /doctors' | 'POST /doctors' | 'PATCH /doctors/:id',
  requested: string | null,
): { hospitalId: string | null; admin: boolean } | null {
  if (
    !permits(actor, permission) ||
    (requested !== null && !isAuthId(requested))
  )
    return null;
  if (actor.role === 'SUPER_ADMIN')
    return permission === 'GET /doctors'
      ? { hospitalId: requested, admin: true }
      : null;
  if (
    !actor.hospitalId ||
    (requested !== null && requested !== actor.hospitalId) ||
    (permission !== 'GET /doctors' && actor.role !== 'HOSPITAL_ADMIN')
  )
    return null;
  return {
    hospitalId: actor.hospitalId,
    admin: actor.role === 'HOSPITAL_ADMIN',
  };
}
