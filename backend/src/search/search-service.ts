import type { CurrentUser, GlobalSearchPage, GlobalSearchQuery, SearchResult } from '@medcore/types';
import type { AuthTransaction } from '../auth/account-challenges';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { listPatients } from '../patients/patient-service';
import { listDoctors } from '../doctors/doctor-service';
import { searchMedicines } from '../prescriptions/prescription-service';
import { canSearch, searchQuery, SEARCH_LIMIT } from './search-policy';

/** Inherit directory-level resource scope. Never search EMR content or return directory-private fields. */
export async function globalSearch(tx: AuthTransaction, actor: CurrentUser, q: GlobalSearchQuery): Promise<GlobalSearchPage> {
  if (!searchQuery({type:q.type,search:q.search,page:String(q.page)})) invalidRequest();
  if (!canSearch(actor, q.type)) throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
  const limit = SEARCH_LIMIT, page = q.page, search = q.search, hospitalId = actor.hospitalId;
  let rows: SearchResult[], total: number;
  if (q.type === 'PATIENT' && actor.role === 'PATIENT') {
    // This branch can read only the account's own linked, non-archived record.
    const found = await tx.$queryRaw<{id:string; name:string; patientNumber:string}[]>`SELECT p.id,p.name,p."patientNumber" FROM "Patient" p JOIN "PatientAccount" a ON a."hospitalId"=p."hospitalId" AND a."patientId"=p.id WHERE p."hospitalId"=${hospitalId}::uuid AND p.id=${actor.patientId}::uuid AND a."userId"=${actor.id}::uuid AND p."deletedAt" IS NULL AND (position(lower(${search}) in lower(p.name))>0 OR position(lower(${search}) in lower(p."patientNumber"))>0)`;
    total = found.length;
    rows = page === 1 ? found.map(r => ({type:'PATIENT',id:r.id,hospitalId:hospitalId!,name:r.name,detail:r.patientNumber})) : [];
  } else if (q.type === 'PATIENT') {
    const result = await listPatients(tx, actor, {page,limit,search,sex:null,registered:null});
    total = result.meta.total;
    rows = result.data.map(r => ({type:'PATIENT',id:r.id,hospitalId:hospitalId!,name:r.name,detail:r.patientNumber}));
  } else if (q.type === 'DOCTOR') {
    const result = await listDoctors(tx, actor, {page,limit,search,specialisation:'',departmentId:null,hospitalId:null});
    total = result.meta.total;
    rows = result.data.map(r => ({type:'DOCTOR',id:r.id,hospitalId:'hospitalId' in r ? r.hospitalId : hospitalId!,name:r.name,detail:r.specialisation + (!r.active || ('accountActive' in r && !r.accountActive) ? ' · Inactive profile' : '')}));
  } else {
    const result = await searchMedicines(tx, actor, {page,limit,search});
    total = result.meta.total;
    rows = result.data.map(r => ({type:'MEDICINE',id:r.id,hospitalId:r.hospitalId,name:r.name,detail:[r.form,r.strength,r.category,`${r.availableQuantity} available`].filter(Boolean).join(' · ')}));
  }
  const safeText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !Array.from(v).some(c => { const n=c.codePointAt(0)!; return n<32 || (n>=127 && n<=159) || (n>=0xd800 && n<=0xdfff); });
  if (!Number.isSafeInteger(total) || total < 0 || (q.type==='PATIENT' && actor.role==='PATIENT' && total>1) || rows.length !== Math.max(0, Math.min(limit,total-(page-1)*limit)) || new Set(rows.map(r=>r.id)).size !== rows.length || rows.some(r=>!isAuthId(r.id)||!isAuthId(r.hospitalId)||(hospitalId!==null && r.hospitalId!==hospitalId)||!safeText(r.name,160)||!safeText(r.detail,400)||(actor.role==='PATIENT' && q.type==='PATIENT' && r.id!==actor.patientId))) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Search unavailable.');
  return {type:q.type,search,hospitalId,page,limit,total,totalPages:Math.ceil(total/limit),rows};
}
