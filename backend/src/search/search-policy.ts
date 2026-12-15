import type { CurrentUser, GlobalSearchQuery, SearchResultType } from '@medcore/types';
import { permits } from '../auth/rbac-policy';
import { patientScope } from '../patients/patient-policy';
import { doctorScope } from '../doctors/doctor-policy';
import { prescriptionActor } from '../prescriptions/prescription-policy';

export const SEARCH_LIMIT = 10;
export const SEARCH_TYPES: readonly SearchResultType[] = ['PATIENT', 'DOCTOR', 'MEDICINE'];
export function searchQuery(raw: unknown): GlobalSearchQuery | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return null;
  const q = raw as Record<string, unknown>;
  if (Object.keys(q).some(k => !['type', 'search', 'page'].includes(k)) || !SEARCH_TYPES.includes(q.type as SearchResultType) || typeof q.search !== 'string' || q.search.length > 120 || Array.from(q.search).some(c => { const n=c.codePointAt(0)!; return n<32 || (n>=127 && n<=159) || (n>=0xd800 && n<=0xdfff); })) return null;
  const search = q.search.trim();
  const page = q.page === undefined ? 1 : typeof q.page === 'string' && /^[1-9]\d{0,4}$/.test(q.page) ? Number(q.page) : 0;
  return search.length >= 2 && page > 0 && page <= 10000 ? { type: q.type as SearchResultType, search, page } : null;
}
export function canSearch(actor: CurrentUser, type: SearchResultType): boolean {
  if (!permits(actor, 'GET /search')) return false;
  switch (type) {
    case 'PATIENT': return !!(patientScope(actor, 'GET /patients') || (actor.role === 'PATIENT' && actor.patientId && patientScope(actor, 'GET /patients/:id', actor.patientId)));
    case 'DOCTOR': return !!doctorScope(actor, 'GET /doctors', null);
    case 'MEDICINE': return !!actor.hospitalId && prescriptionActor(actor, 'GET /medicines');
    default: return false;
  }
}
