import type {
  CurrentUser,
  FacilityDirectoryEntry,
  FacilityKind,
  FacilityMutation,
} from '@medcore/types';
export const facilityRoutes = {
  WARD: 'wards',
  ROOM: 'rooms',
  BED: 'beds',
} as const;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const nameText = (v: unknown, empty = false): v is string =>
  typeof v === 'string' &&
  v.length <= 120 &&
  (empty || !!v.trim()) &&
  !Array.from(v).some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n <= 159);
  });
const money = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(v);
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export function facilityProjection(
  v: unknown,
  user: CurrentUser,
  kind: FacilityKind,
  parentId?: string,
): FacilityDirectoryEntry | null {
  if (
    !['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(user.role) ||
    !object(v) ||
    !uuid(v.id) ||
    !uuid(v.hospitalId) ||
    v.hospitalId !== user.hospitalId ||
    v.kind !== kind ||
    !nameText(v.name) ||
    typeof v.active !== 'boolean' ||
    !uuid(v.wardId) ||
    !count(v.activeBeds) ||
    !count(v.occupiedBeds) ||
    v.occupiedBeds > v.activeBeds ||
    !Array.isArray(v.nurses) ||
    v.nurses.length > 50
  )
    return null;
  if (
    kind === 'WARD'
      ? v.parentId !== null || v.wardId !== v.id || v.chargePerDay !== null
      : !uuid(v.parentId) ||
        !money(v.chargePerDay) ||
        (kind === 'ROOM' && v.wardId !== v.parentId)
  )
    return null;
  if (
    (parentId !== undefined && v.parentId !== parentId) ||
    (kind === 'BED' && v.activeBeds > 1) ||
    (!v.active && v.activeBeds !== 0) ||
    (user.role !== 'HOSPITAL_ADMIN' && (!v.active || v.nurses.length !== 0)) ||
    (kind !== 'WARD' && v.nurses.length !== 0) ||
    (user.role === 'DOCTOR' &&
      (v.activeBeds === 0 || v.activeBeds !== v.occupiedBeds))
  )
    return null;
  const nurses: FacilityDirectoryEntry['nurses'] = [];
  for (const n of v.nurses) {
    if (
      !object(n) ||
      !uuid(n.id) ||
      !nameText(n.name) ||
      typeof n.active !== 'boolean' ||
      nurses.some((x) => x.id === n.id)
    )
      return null;
    nurses.push({ id: n.id, name: n.name, active: n.active });
  }
  return {
    id: v.id,
    hospitalId: v.hospitalId,
    kind,
    name: v.name,
    active: v.active,
    parentId: v.parentId as string | null,
    wardId: v.wardId,
    chargePerDay: v.chargePerDay as string | null,
    activeBeds: v.activeBeds,
    occupiedBeds: v.occupiedBeds,
    nurses,
  };
}
export function facilityBody(
  kind: FacilityKind,
  raw: unknown,
  edit: boolean,
): FacilityMutation | null {
  if (!object(raw)) return null;
  const out: FacilityMutation = {};
  if (raw.name !== undefined) {
    if (!nameText(raw.name)) return null;
    out.name = raw.name.trim();
  }
  if (!edit) {
    if (!out.name) return null;
    if (kind !== 'WARD') {
      if (!uuid(raw.parentId)) return null;
      out.parentId = raw.parentId;
    }
  }
  if (edit && raw.active !== undefined) {
    if (typeof raw.active !== 'boolean') return null;
    out.active = raw.active;
  }
  if (kind === 'ROOM' && (raw.chargePerDay !== undefined || !edit)) {
    const fee = raw.chargePerDay;
    if (
      typeof fee !== 'string' ||
      !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$(?![\s\S])/.test(fee)
    )
      return null;
    const [whole, fraction = ''] = fee.split('.');
    out.chargePerDay = `${whole}.${fraction.padEnd(2, '0')}`;
  }
  if (
    edit &&
    kind === 'WARD' &&
    (raw.addNurseId !== undefined || raw.removeNurseId !== undefined)
  ) {
    if (
      Object.keys(out).length ||
      (raw.addNurseId !== undefined && raw.removeNurseId !== undefined)
    )
      return null;
    if (uuid(raw.addNurseId)) out.addNurseId = raw.addNurseId;
    else if (uuid(raw.removeNurseId)) out.removeNurseId = raw.removeNurseId;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}
export function facilitySearch(value: unknown): value is string {
  return nameText(value, true);
}
