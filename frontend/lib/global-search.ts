import type { CurrentUser, GlobalSearchPage, GlobalSearchQuery, SearchResult, SearchResultType } from '@medcore/types';
import { roles } from '../constants/navigation.ts';

const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(v);
const obj = (v: unknown): v is Record<string,unknown> => !!v && typeof v==='object' && Object.getPrototypeOf(v)===Object.prototype;
const text = (v: unknown,max:number): v is string => typeof v==='string' && v.trim().length>0 && v.length<=max && !Array.from(v).some(c => { const n=c.codePointAt(0)!; return n<32 || (n>=127 && n<=159) || (n>=0xd800 && n<=0xdfff); });
const count = (v: unknown): v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
export const searchLabels: Record<SearchResultType,string> = {PATIENT:'Patients',DOCTOR:'Doctors',MEDICINE:'Medicines'};
export function searchTypes(user: CurrentUser): SearchResultType[] {
  if (!roles.includes(user.role) || !user.active || !user.emailVerified || !id(user.id) || !(user.role==='SUPER_ADMIN'?user.hospitalId===null:id(user.hospitalId)) || !user.permissions.includes('GET /search')) return [];
  const result: SearchResultType[]=[];
  if ((['HOSPITAL_ADMIN','NURSE','RECEPTIONIST'].includes(user.role) || (user.role==='DOCTOR'&&id(user.doctorId))) && user.permissions.includes('GET /patients') || (user.role==='PATIENT'&&id(user.patientId)&&user.permissions.includes('GET /patients/:id'))) result.push('PATIENT');
  if (user.permissions.includes('GET /doctors')) result.push('DOCTOR');
  if ((user.role==='PHARMACIST'||(user.role==='DOCTOR'&&id(user.doctorId)))&&user.permissions.includes('GET /medicines')) result.push('MEDICINE');
  return result;
}
export function searchQueryString(user:CurrentUser,q:GlobalSearchQuery): string|null {
  if (!obj(q)||Object.keys(q).length!==3||Object.keys(q).some(k=>!['type','search','page'].includes(k))||!searchTypes(user).includes(q.type)||!text(q.search,120)||q.search.trim().length<2||q.search!==q.search.trim()||!count(q.page)||q.page<1||q.page>10000) return null;
  return new URLSearchParams({type:q.type,search:q.search,page:String(q.page)}).toString();
}
export function searchProjection(raw:unknown,user:CurrentUser,q:GlobalSearchQuery):GlobalSearchPage|null {
  if (!searchQueryString(user,q)||!obj(raw)||raw.type!==q.type||raw.search!==q.search||raw.hospitalId!==user.hospitalId||raw.page!==q.page||raw.limit!==10||!count(raw.total)||raw.totalPages!==Math.ceil(raw.total/10)||!Array.isArray(raw.rows)||raw.rows.length!==Math.max(0,Math.min(10,raw.total-(q.page-1)*10))||(user.role==='PATIENT'&&q.type==='PATIENT'&&raw.total>1)) return null;
  const seen=new Set<string>(),rows:SearchResult[]=[];
  for(const r of raw.rows){
    if(!obj(r)||r.type!==q.type||!id(r.id)||seen.has(r.id)||!id(r.hospitalId)||(user.hospitalId!==null&&r.hospitalId!==user.hospitalId)||(user.role==='PATIENT'&&q.type==='PATIENT'&&r.id!==user.patientId)||!text(r.name,160)||!text(r.detail,400))return null;
    seen.add(r.id);rows.push({type:q.type,id:r.id,hospitalId:r.hospitalId,name:r.name,detail:r.detail});
  }
  return {type:q.type,search:q.search,hospitalId:user.hospitalId,page:q.page,limit:10,total:raw.total,totalPages:Math.ceil(raw.total/10),rows};
}
