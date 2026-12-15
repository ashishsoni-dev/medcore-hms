import type { LabStatus } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';

const statuses: readonly LabStatus[] = [
  'ORDERED', 'SAMPLE_COLLECTED', 'PROCESSING', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED',
];
function object(raw: unknown, keys: readonly string[], query = false) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && !(query && proto === null)) return null;
  const value = raw as Record<string, unknown>;
  return Object.keys(value).every(k => keys.includes(k)) ? value : null;
}
export function labOrderInput(raw: unknown): { medicalRecordId: string; testIds: string[] } | null {
  const value = object(raw, ['medicalRecordId', 'testIds']);
  if (!value || !isAuthId(value.medicalRecordId) || !Array.isArray(value.testIds) || value.testIds.length < 1 || value.testIds.length > 30 || !value.testIds.every(isAuthId) || new Set(value.testIds).size !== value.testIds.length) return null;
  return { medicalRecordId: value.medicalRecordId, testIds: [...value.testIds].sort() };
}
export function labCollectionInput(raw: unknown): boolean {
  return object(raw, ['confirmed'])?.confirmed === true;
}
export function labProcessingInput(raw: unknown): boolean {
  return object(raw, ['status'])?.status === 'PROCESSING';
}
export interface LabOrderQuery {
  page: number;
  limit: number;
  search: string;
  status: LabStatus | null;
  medicalRecordId: string | null;
  id: string | null;
}
export function labOrderQuery(raw: unknown): LabOrderQuery | null {
  const value = object(raw, ['page', 'limit', 'search', 'status', 'medicalRecordId', 'id'], true);
  if (!value) return null;
  function number(v: unknown, fallback: number, max: number) {
    return v === undefined ? fallback : typeof v === 'string' && /^[1-9]\d{0,5}$/.test(v) && Number(v) <= max ? Number(v) : null;
  }
  const page = number(value.page, 1, 100000), limit = number(value.limit, 20, 100), search = value.search === undefined ? '' : value.search;
  if (!page || !limit || typeof search !== 'string' || search.length > 120 || Array.from(search).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159)) || (value.status !== undefined && !statuses.includes(value.status as LabStatus)) || (value.medicalRecordId !== undefined && !isAuthId(value.medicalRecordId)) || (value.id !== undefined && !isAuthId(value.id))) return null;
  return { page, limit, search: search.trim(), status: (value.status as LabStatus | undefined) ?? null, medicalRecordId: (value.medicalRecordId as string | undefined) ?? null, id: (value.id as string | undefined) ?? null };
}
