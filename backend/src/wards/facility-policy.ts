import type {
  CurrentUser,
  FacilityKind,
  FacilityMutation,
} from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { departmentFee } from '../departments/department-policy';
export const facilityRoutes = {
  WARD: 'wards',
  ROOM: 'rooms',
  BED: 'beds',
} as const;
export type FacilityQuery = {
  page: number;
  limit: number;
  search: string;
  parentId: string | null;
  id?: string;
};
function record(raw: unknown, query = false): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || (query && proto === null)
    ? (raw as Record<string, unknown>)
    : null;
}
export function facilityName(raw: unknown, empty = false): string | null {
  if (
    typeof raw !== 'string' ||
    raw.length > 120 ||
    Array.from(raw).some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || (n >= 127 && n <= 159);
    })
  )
    return null;
  const name = raw.trim();
  return name || empty ? name : null;
}
export function facilityQuery(
  kind: FacilityKind,
  raw: unknown,
): FacilityQuery | null {
  const row = record(raw, true);
  if (
    !row ||
    Object.keys(row).some(
      (k) =>
        ![
          'page',
          'limit',
          'search',
          ...(kind === 'WARD' ? [] : [kind === 'ROOM' ? 'wardId' : 'roomId']),
        ].includes(k),
    )
  )
    return null;
  const integer = (v: unknown, fallback: number, max: number) =>
    v === undefined
      ? fallback
      : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max
        ? Number(v)
        : null;
  const page = integer(row.page, 1, 100000),
    limit = integer(row.limit, 20, 100),
    search = row.search === undefined ? '' : facilityName(row.search, true),
    parentValue = kind === 'ROOM' ? row.wardId : row.roomId,
    parentId = parentValue === undefined ? null : parentValue;
  return page !== null &&
    limit !== null &&
    search !== null &&
    (parentValue === undefined || isAuthId(parentValue))
    ? {
        page,
        limit,
        search,
        parentId: typeof parentId === 'string' ? parentId : null,
      }
    : null;
}
export function facilityInput(
  kind: FacilityKind,
  raw: unknown,
  edit: boolean,
): FacilityMutation | null {
  const row = record(raw);
  if (!row || !Object.keys(row).length) return null;
  const allowed = [
    'name',
    ...(edit ? ['active'] : kind === 'WARD' ? [] : ['parentId']),
    ...(kind === 'ROOM' ? ['chargePerDay'] : []),
    ...(edit && kind === 'WARD' ? ['addNurseId', 'removeNurseId'] : []),
  ];
  if (Object.keys(row).some((k) => !allowed.includes(k))) return null;
  const out: FacilityMutation = {};
  if (Object.hasOwn(row, 'name')) {
    const name = facilityName(row.name);
    if (!name) return null;
    out.name = name;
  }
  if (
    !edit &&
    (!out.name ||
      (kind !== 'WARD' && !isAuthId(row.parentId)) ||
      (kind === 'ROOM' && !Object.hasOwn(row, 'chargePerDay')))
  )
    return null;
  if (!edit && kind !== 'WARD') {
    if (!isAuthId(row.parentId)) return null;
    out.parentId = row.parentId;
  }
  if (Object.hasOwn(row, 'active')) {
    if (typeof row.active !== 'boolean') return null;
    out.active = row.active;
  }
  if (Object.hasOwn(row, 'chargePerDay')) {
    const fee = departmentFee(row.chargePerDay);
    if (fee === null) return null;
    out.chargePerDay = fee;
  }
  if (Object.hasOwn(row, 'addNurseId') || Object.hasOwn(row, 'removeNurseId')) {
    if (Object.keys(row).length !== 1) return null;
    if (isAuthId(row.addNurseId)) out.addNurseId = row.addNurseId;
    else if (isAuthId(row.removeNurseId)) out.removeNurseId = row.removeNurseId;
    else return null;
  }
  return out;
}
export function facilityScope(
  actor: CurrentUser,
  kind: FacilityKind,
  action: 'read' | 'create' | 'edit',
) {
  const route = facilityRoutes[kind],
    permission =
      action === 'read'
        ? `GET /${route}`
        : action === 'create'
          ? `POST /${route}`
          : `PATCH /${route}/:id`;
  return (
    isAuthId(actor.hospitalId) &&
    permits(actor, permission) &&
    (actor.role === 'HOSPITAL_ADMIN' ||
      (action === 'read' &&
        (actor.role === 'NURSE' ||
          (actor.role === 'DOCTOR' && isAuthId(actor.doctorId)))))
  );
}
