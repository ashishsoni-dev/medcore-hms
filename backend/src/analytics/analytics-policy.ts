import type { CurrentUser, LiveReport, LiveReportId, LiveReportQuery } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { AuthHttpError, invalidRequest } from '../auth/http-policy';

export const financialReports = ['revenue', 'invoices', 'services'] as const;
export const operationalReports = ['appointments', 'doctors', 'occupancy', 'beds', 'patients'] as const;
export type ReportPermission = 'GET /analytics/revenue' | 'GET /analytics/operations';
const widths: Record<LiveReportId, number> = { revenue: 6, invoices: 4, services: 1, appointments: 4, doctors: 3, occupancy: 3, beds: 3, patients: 1 };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const date = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
export function reportPermission(report: LiveReportId): ReportPermission {
  return (financialReports as readonly string[]).includes(report) ? 'GET /analytics/revenue' : 'GET /analytics/operations';
}
export function analyticsQuery(raw: unknown, permission: ReportPermission): LiveReportQuery | null {
  if (!object(raw) || Object.keys(raw).some(k => !['report','from','to','hospitalId','departmentId'].includes(k))) return null;
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return null;
  const report = raw.report === undefined ? (permission === 'GET /analytics/revenue' ? 'revenue' : 'appointments') : raw.report;
  const allowed: readonly unknown[] = permission === 'GET /analytics/revenue' ? financialReports : operationalReports;
  if (!allowed.includes(report) || !date(raw.from) || !date(raw.to) || raw.from > raw.to || Date.parse(raw.to) - Date.parse(raw.from) >= 31 * 86400000 || (raw.hospitalId !== undefined && !isAuthId(raw.hospitalId)) || (raw.departmentId !== undefined && !isAuthId(raw.departmentId))) return null;
  if (raw.departmentId !== undefined && ['patients','occupancy','beds'].includes(String(report))) return null;
  return { report: report as LiveReportId, from: raw.from, to: raw.to, ...(typeof raw.hospitalId === 'string' ? { hospitalId: raw.hospitalId } : {}), ...(typeof raw.departmentId === 'string' ? { departmentId: raw.departmentId } : {}) };
}
export function analyticsScope(actor: CurrentUser, query: LiveReportQuery): string | null {
  if (!analyticsQuery(query, reportPermission(query.report))) invalidRequest();
  if (!permits(actor, reportPermission(query.report))) throw new AuthHttpError(403,'FORBIDDEN','Access denied.');
  if (actor.role !== 'SUPER_ADMIN' && query.hospitalId !== undefined) invalidRequest();
  const scope = actor.role === 'SUPER_ADMIN' ? query.hospitalId ?? null : actor.hospitalId;
  if (query.departmentId && !scope) invalidRequest();
  return scope;
}
const safeAggregate = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 99999999999999;
const label = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 512 && !Array.from(v).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
/** Never return a partial or imprecise report. The SQL limits are sentinel limits. */
export function checkedReport(value: unknown, q: LiveReportQuery, scope: string | null): LiveReport {
  if (!object(value) || value.hospitalId !== scope || value.departmentId !== (q.departmentId ?? null) || value.report !== q.report || value.from !== q.from || value.to !== q.to || !date(value.today) || !instant(value.asOf)) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  if (q.to > value.today) invalidRequest();
  const localDate = new Date(Date.parse(value.asOf) + 330 * 60000).toISOString().slice(0, 10);
  if (localDate !== value.today) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  if (value.scopeValid !== true) throw new AuthHttpError(404,'NOT_FOUND','Report scope unavailable.');
  const options = (raw: unknown) => {
    if (!Array.isArray(raw) || raw.length > 200) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report scope too large.');
    const seen = new Set<string>();
    return raw.map(v => {
      if (!object(v) || !isAuthId(v.id) || !label(v.label) || seen.has(v.id)) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
      seen.add(v.id); return { id: v.id, label: v.label };
    });
  };
  const hospitals = options(value.hospitals), departments = options(value.departments);
  if ((scope && !q.hospitalId && hospitals.length) || (!scope && departments.length) || (q.hospitalId && !hospitals.some(h => h.id === q.hospitalId)) || (q.departmentId && !departments.some(d => d.id === q.departmentId))) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  if (!Array.isArray(value.rows) || value.rows.length > 200) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report too large. Select a smaller scope.');
  const sums = Array<number>(widths[q.report]).fill(0), seen = new Set<string>();
  const rows = value.rows.map(v => {
    if (!object(v) || !label(v.key) || !label(v.label) || seen.has(v.key) || !Array.isArray(v.values) || v.values.length !== sums.length || !v.values.every(safeAggregate)) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
    seen.add(v.key); const values = v.values as number[];
    values.forEach((n,i) => { sums[i] += n; if (!safeAggregate(sums[i])) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report amount exceeds the supported range.'); });
    return { key: v.key, label: v.label, values };
  });
  if (q.report === 'services') {
    if (rows.map(r => r.key).join(',') !== 'CONSULTATION,LAB,PHARMACY,ROOM' || rows.some(r => r.label !== r.key)) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  } else if (q.report === 'beds') {
    if (rows.length !== 1 || rows[0].key !== 'all' || rows[0].label !== 'All beds') throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  } else if (q.report === 'occupancy') {
    if (rows.some(r => !isAuthId(r.key))) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  } else {
    const days = (Date.parse(q.to) - Date.parse(q.from))/86400000+1;
    if (rows.length !== days || rows.some((r,i) => r.key !== new Date(Date.parse(q.from)+i*86400000).toISOString().slice(0,10) || r.label !== r.key)) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  }
  if (rows.some(r => (q.report === 'revenue' && r.values[4]>r.values[3]) || (q.report === 'appointments' && r.values[1]+r.values[2]+r.values[3]>r.values[0]) || (q.report === 'doctors' && r.values[1]>r.values[0]))) throw new AuthHttpError(409,'REPORT_UNAVAILABLE','Report unavailable.');
  return { report: q.report, hospitalId: scope, departmentId: q.departmentId ?? null, from: q.from, to: q.to, today: value.today, asOf: value.asOf, hospitals, departments, rows };
}
