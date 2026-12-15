import type {
  AdmissionCandidate,
  BedStay,
  CurrentUser,
  FacilityDirectoryEntry,
} from '@medcore/types';
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const uuid = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const text = (x: unknown): x is string =>
  typeof x === 'string' &&
  x.length > 0 &&
  x.length <= 120 &&
  !!x.trim() &&
  !Array.from(x).some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n <= 159);
  });
const date = (x: unknown): x is string =>
  typeof x === 'string' &&
  Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString() === x;
const money = (x: unknown): x is string =>
  typeof x === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(x);
export function admissionCandidateProjection(
  x: unknown,
  user: CurrentUser,
  bed: FacilityDirectoryEntry,
  number?: string,
): AdmissionCandidate | null {
  if (
    user.role !== 'NURSE' ||
    bed.kind !== 'BED' ||
    !bed.active ||
    bed.activeBeds !== 1 ||
    bed.occupiedBeds !== 0 ||
    bed.hospitalId !== user.hospitalId ||
    !object(x) ||
    !uuid(x.hospitalId) ||
    x.hospitalId !== user.hospitalId ||
    x.bedId !== bed.id ||
    !uuid(x.patientId) ||
    !uuid(x.appointmentId) ||
    !text(x.patientName) ||
    !text(x.patientNumber) ||
    (number !== undefined && x.patientNumber !== number)
  )
    return null;
  return {
    hospitalId: x.hospitalId,
    bedId: bed.id,
    patientId: x.patientId,
    patientName: x.patientName,
    patientNumber: x.patientNumber,
    appointmentId: x.appointmentId,
  };
}
export function bedStayProjection(
  x: unknown,
  user: CurrentUser,
  filter: { bedId?: string; wardId?: string; active?: boolean } = {},
): BedStay | null {
  if (
    !['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(user.role) ||
    !object(x) ||
    !uuid(x.id) ||
    !uuid(x.hospitalId) ||
    x.hospitalId !== user.hospitalId ||
    !uuid(x.wardId) ||
    !uuid(x.roomId) ||
    !uuid(x.bedId) ||
    !text(x.wardName) ||
    !text(x.roomName) ||
    !text(x.bedName) ||
    !date(x.admittedAt) ||
    !(x.dischargedAt === null || date(x.dischargedAt)) ||
    !money(x.chargePerDay) ||
    typeof x.canDischarge !== 'boolean'
  )
    return null;
  if (
    (filter.bedId && x.bedId !== filter.bedId) ||
    (filter.wardId && x.wardId !== filter.wardId) ||
    (filter.active !== undefined &&
      (x.dischargedAt === null) !== filter.active) ||
    (x.canDischarge &&
      (user.role !== 'NURSE' ||
        x.dischargedAt !== null ||
        !user.permissions.includes('POST /bed-allocations/:id/discharge')))
  )
    return null;
  if (
    user.role === 'HOSPITAL_ADMIN'
      ? x.patientId !== null ||
        x.patientName !== null ||
        x.patientNumber !== null ||
        x.appointmentId !== null
      : !uuid(x.patientId) ||
        !text(x.patientName) ||
        !text(x.patientNumber) ||
        (x.appointmentId !== null && !uuid(x.appointmentId))
  )
    return null;
  if (x.dischargedAt === null) {
    if (x.billableDays !== null || x.roomChargeTotal !== null) return null;
  } else {
    const elapsed = Date.parse(x.dischargedAt) - Date.parse(x.admittedAt),
      days = Math.ceil(elapsed / 86400000);
    if (elapsed <= 0 || !Number.isSafeInteger(days) || x.billableDays !== days)
      return null;
    const paise = BigInt(x.chargePerDay.replace('.', '')) * BigInt(days),
      total = `${paise / BigInt(100)}.${(paise % BigInt(100)).toString().padStart(2, '0')}`;
    if (x.roomChargeTotal !== total) return null;
  }
  return {
    id: x.id,
    hospitalId: x.hospitalId,
    wardId: x.wardId,
    roomId: x.roomId,
    bedId: x.bedId,
    wardName: x.wardName,
    roomName: x.roomName,
    bedName: x.bedName,
    patientId: x.patientId as string | null,
    patientName: x.patientName as string | null,
    patientNumber: x.patientNumber as string | null,
    appointmentId: x.appointmentId as string | null,
    admittedAt: x.admittedAt,
    dischargedAt: x.dischargedAt,
    chargePerDay: x.chargePerDay,
    billableDays: x.billableDays as number | null,
    roomChargeTotal: x.roomChargeTotal as string | null,
    canDischarge: x.canDischarge,
  };
}
