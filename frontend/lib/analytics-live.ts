import type { CurrentUser, LiveReport, LiveReportId, LiveReportQuery, LiveReportOption, LiveReportRow } from '@medcore/types';
import { shiftSlotDate, slotDate, slotDateAt } from './slot-wire.ts';

export const liveReportSpecs = {
  revenue: { title: 'Revenue summary', category: 'financial', unit: 'currency', columns: ['Cash collected', 'Simulated payments', 'Provider test payments', 'Issued value', 'Cohort outstanding', 'Issued invoices'], description: 'Confirmed payments by payment date, including earlier invoices. Issued value and outstanding use the issued-in-period cohort as of the end date. Simulated and provider-test amounts are not real funds.' },
  invoices: { title: 'Invoice status', category: 'financial', unit: 'count', columns: ['Unpaid', 'Partially paid', 'Paid', 'Current drafts'], description: 'Issued invoice cohort by issue date, with balances reconstructed from confirmed payments through the selected end date. Current drafts are grouped by creation date; void invoices are excluded.' },
  services: { title: 'Billed services', category: 'financial', unit: 'currency', columns: ['Issued line value'], description: 'Issued invoice lines by service source and invoice issue date, not an allocation of collected funds.' },
  appointments: { title: 'Appointment volume', category: 'service', unit: 'count', columns: ['All visits', 'Completed', 'Cancelled', 'No show'], description: 'Non-archived appointments by scheduled date and current status, not reconstructed historical status.' },
  doctors: { title: 'Doctor activity & schedules', category: 'service', unit: 'count', columns: ['Scheduled visits', 'Doctors with visits', 'Configured slots'], description: 'Current schedule capacity projected onto the selected dates, excluding recorded schedule exceptions. It is not historical free-slot availability; doctor counts across days are doctor-days.' },
  occupancy: { title: 'Ward occupancy', category: 'service', unit: 'count', columns: ['Occupied', 'Available', 'Unavailable'], description: 'Current ward capacity, including inactive beds. No historical capacity or department-to-ward attribution is inferred.' },
  beds: { title: 'Bed status', category: 'service', unit: 'count', columns: ['Occupied', 'Available', 'Unavailable'], description: 'Current bed inventory for the selected hospital scope, including inactive beds. Date filters do not apply.' },
  patients: { title: 'Patient growth', category: 'patient', unit: 'count', columns: ['New registrations'], description: 'Non-archived patient registrations by registration date. No identities or clinical details; registration is hospital-wide.' },
} as const satisfies Record<LiveReportId, {title: string; category: string; unit: 'currency'|'count'; columns: readonly string[]; description: string}>;
export const reportUnit = (report: LiveReportId, index: number): 'currency'|'count' => report === 'revenue' && index === 5 ? 'count' : liveReportSpecs[report].unit;
export const reportIds = Object.keys(liveReportSpecs) as LiveReportId[];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v) && v.length === 36;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 512 && !Array.from(v).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));
const safe = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 99999999999999;
export const snapshotReport = (report: LiveReportId) => report === 'occupancy' || report === 'beds';
export const departmentReport = (report: LiveReportId) => !snapshotReport(report) && report !== 'patients';
export const liveReportPermission = (report: LiveReportId) => liveReportSpecs[report].category === 'financial' ? 'GET /analytics/revenue' : 'GET /analytics/operations';
export function canReadAnalytics(user: CurrentUser, report: LiveReportId) {
  if (!reportIds.includes(report) || !user.active || !user.emailVerified || !uuid(user.id)) return false;
  if (user.role === 'SUPER_ADMIN' ? user.hospitalId !== null : !uuid(user.hospitalId)) return false;
  return (user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN' || (user.role === 'ACCOUNTANT' && liveReportSpecs[report].category === 'financial')) && user.permissions.includes(liveReportPermission(report));
}
export function reportQuery(user: CurrentUser, q: LiveReportQuery): string | null {
  if (!object(q) || Object.keys(q).some(k => !['report','from','to','hospitalId','departmentId'].includes(k)) || !canReadAnalytics(user,q.report) || !slotDate(q.from) || !slotDate(q.to) || q.from > q.to || Date.parse(q.to)-Date.parse(q.from)>=31*86400000) return null;
  if (q.hospitalId !== undefined && (user.role !== 'SUPER_ADMIN' || !uuid(q.hospitalId))) return null;
  if (q.departmentId !== undefined && (!departmentReport(q.report) || !uuid(q.departmentId) || (user.role==='SUPER_ADMIN' && !q.hospitalId))) return null;
  return new URLSearchParams({ report: q.report, from: q.from, to: q.to, ...(q.hospitalId ? {hospitalId:q.hospitalId}:{}), ...(q.departmentId ? {departmentId:q.departmentId}:{}) }).toString();
}
function options(raw: unknown): LiveReportOption[] | null {
  if (!Array.isArray(raw) || raw.length > 200) return null;
  const seen = new Set<string>(), out: LiveReportOption[] = [];
  for (const v of raw) {
    if (!object(v) || !uuid(v.id) || !text(v.label) || seen.has(v.id)) return null;
    seen.add(v.id); out.push({id:v.id,label:v.label});
  }
  return out;
}
export function liveReportProjection(raw: unknown, user: CurrentUser, q: LiveReportQuery): LiveReport | null {
  const scope = user.role === 'SUPER_ADMIN' ? q.hospitalId ?? null : user.hospitalId;
  if (!reportQuery(user,q) || !object(raw) || raw.report!==q.report || raw.hospitalId!==scope || raw.departmentId!==(q.departmentId??null) || raw.from!==q.from || raw.to!==q.to || !slotDate(raw.today) || raw.today<q.to || typeof raw.asOf!=='string' || !Number.isFinite(Date.parse(raw.asOf)) || new Date(raw.asOf).toISOString()!==raw.asOf || slotDateAt('Asia/Kolkata',new Date(raw.asOf))!==raw.today) return null;
  const hospitals=options(raw.hospitals), departments=options(raw.departments);
  if (!hospitals || !departments || (user.role !== 'SUPER_ADMIN' && hospitals.length) || (!scope && departments.length) || (q.hospitalId && !hospitals.some(h=>h.id===q.hospitalId)) || (q.departmentId && !departments.some(d=>d.id===q.departmentId)) || !Array.isArray(raw.rows) || raw.rows.length>200) return null;
  const columns=liveReportSpecs[q.report].columns, sums=columns.map(()=>0), seen=new Set<string>(), rows:LiveReportRow[]=[];
  for (const v of raw.rows) {
    if (!object(v) || !text(v.key) || !text(v.label) || seen.has(v.key) || !Array.isArray(v.values) || v.values.length!==columns.length || !v.values.every(safe)) return null;
    const values=v.values as number[];
    if (q.report==='revenue' && values[4]>values[3]) return null;
    if (q.report==='appointments' && values[1]+values[2]+values[3]>values[0]) return null;
    if (q.report==='doctors' && values[1]>values[0]) return null;
    if (q.report==='occupancy' && !uuid(v.key)) return null;
    seen.add(v.key);
    for (let i=0;i<values.length;i++) { sums[i]+=values[i]; if (!safe(sums[i])) return null; }
    rows.push({key:v.key,label:v.label,values:[...values]});
  }
  if (q.report==='services') {
    if (rows.map(r=>r.key).join(',')!=='CONSULTATION,LAB,PHARMACY,ROOM' || rows.some(r=>r.label!==r.key)) return null;
  } else if (q.report==='beds') {
    if (rows.length!==1 || rows[0].key!=='all' || rows[0].label!=='All beds') return null;
  } else if (q.report!=='occupancy') {
    const days=(Date.parse(q.to)-Date.parse(q.from))/86400000+1;
    if (rows.length!==days || rows.some((r,i)=>r.key!==shiftSlotDate(q.from,i)||r.label!==r.key)) return null;
  }
  return {report:q.report,hospitalId:scope,departmentId:q.departmentId??null,from:q.from,to:q.to,asOf:raw.asOf,today:raw.today,hospitals,departments,rows};
}
export function defaultLiveReport(): LiveReportQuery {
  const today=slotDateAt('Asia/Kolkata',new Date());
  return {report:'revenue',from:shiftSlotDate(today,-6),to:today};
}
/** Export only the authorized aggregate snapshot. Guard spreadsheet formula prefixes. */
export function aggregateCsv(report: LiveReport): string {
  const spec=liveReportSpecs[report.report];
  const quote=(s:string)=>'"'+(/^[\s]*[=+@-]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';
  return [
    ['Report',spec.title],['Period',snapshotReport(report.report)?'Current snapshot':`${report.from} to ${report.to} (IST)`],['Scope',report.hospitalId ? 'Selected hospital':'Verified hospitals'],['Department',report.departments.find(d=>d.id===report.departmentId)?.label??'All applicable departments'],['Snapshot',report.asOf],['Definition',spec.description],['Group',...spec.columns.map((c,i)=>reportUnit(report.report,i)==='currency'?`${c} (INR)`:c)],
    ...report.rows.map(r=>[r.label,...r.values.map((n,i)=>reportUnit(report.report,i)==='currency'?(n/100).toFixed(2):String(n))]),
  ].map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n';
}
