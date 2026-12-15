import type { CurrentUser } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { facilityName } from './facility-policy';
export type AdmissionInput = {
  bedId: string;
  patientId: string;
  appointmentId: string;
};
export type StayQuery = {
  page: number;
  limit: number;
  wardId: string | null;
  bedId: string | null;
  active: boolean | null;
  id?: string;
};
export type CandidateQuery = { bedId: string; patientNumber: string };
export type AdmissionPermission =
  | 'GET /bed-allocations'
  | 'GET /bed-allocations/admission-candidate'
  | 'POST /bed-allocations'
  | 'POST /bed-allocations/:id/discharge';
function object(
  raw: unknown,
  keys: string[],
  query = false,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw),
    row = raw as Record<string, unknown>;
  return (proto === Object.prototype || (query && proto === null)) &&
    Object.keys(row).every((k) => keys.includes(k))
    ? row
    : null;
}
export function admissionInput(raw: unknown): AdmissionInput | null {
  const r = object(raw, ['bedId', 'patientId', 'appointmentId']);
  return r &&
    isAuthId(r.bedId) &&
    isAuthId(r.patientId) &&
    isAuthId(r.appointmentId)
    ? { bedId: r.bedId, patientId: r.patientId, appointmentId: r.appointmentId }
    : null;
}
export function candidateQuery(raw: unknown): CandidateQuery | null {
  const r = object(raw, ['bedId', 'patientNumber'], true);
  if (!r || !isAuthId(r.bedId)) return null;
  const number = facilityName(r.patientNumber);
  return number ? { bedId: r.bedId, patientNumber: number } : null;
}
export function dischargeInput(raw: unknown): boolean {
  return object(raw, ['confirm'])?.confirm === true;
}
export function stayQuery(raw: unknown): StayQuery | null {
  const r = object(raw, ['page', 'limit', 'wardId', 'bedId', 'active'], true);
  if (!r) return null;
  const n = (x: unknown, d: number, max: number) =>
    x === undefined
      ? d
      : typeof x === 'string' && /^[1-9]\d{0,5}$/.test(x) && Number(x) <= max
        ? Number(x)
        : null;
  const page = n(r.page, 1, 100000),
    limit = n(r.limit, 20, 100);
  if (
    page === null ||
    limit === null ||
    (r.wardId !== undefined && !isAuthId(r.wardId)) ||
    (r.bedId !== undefined && !isAuthId(r.bedId)) ||
    (r.active !== undefined && r.active !== 'true' && r.active !== 'false')
  )
    return null;
  return {
    page,
    limit,
    wardId: typeof r.wardId === 'string' ? r.wardId : null,
    bedId: typeof r.bedId === 'string' ? r.bedId : null,
    active: r.active === undefined ? null : r.active === 'true',
  };
}
export function admissionScope(
  actor: CurrentUser,
  permission: AdmissionPermission,
): boolean {
  return (
    isAuthId(actor.hospitalId) &&
    permits(actor, permission) &&
    (actor.role === 'NURSE' ||
      (permission === 'GET /bed-allocations' &&
        (actor.role === 'HOSPITAL_ADMIN' ||
          (actor.role === 'DOCTOR' && isAuthId(actor.doctorId)))))
  );
}
/** Exact elapsed 24-hour blocks, minimum one, no floating-point currency arithmetic. */
export function finalRoomCharge(
  rate: string,
  admittedAt: Date,
  dischargedAt: Date,
) {
  const elapsed = dischargedAt.getTime() - admittedAt.getTime();
  if (
    !Number.isSafeInteger(elapsed) ||
    elapsed <= 0 ||
    !/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(rate)
  )
    throw new Error('Invalid bed stay');
  const billableDays = Math.max(1, Math.ceil(elapsed / 86400000));
  const paise = BigInt(rate.replace('.', '')) * BigInt(billableDays);
  return {
    billableDays,
    roomChargeTotal: `${paise / 100n}.${(paise % 100n).toString().padStart(2, '0')}`,
  };
}
