import type { LabEvaluatedResult, LabReportDetail } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { evaluateLabResult, labResultSubmission } from './result-policy';
import { labReviewInput } from './review-policy';

function parse(text: string | null, keys: string[]): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.length > 32768) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const row = raw as Record<string, unknown>;
    return Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row, k)) ? row : null;
  } catch { return null; }
}
export function labReportFormat(raw: unknown): 'detail' | 'pdf' | 'uploads' | 'attachment' | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return null;
  const q = raw as Record<string, unknown>;
  if (Object.keys(q).length === 0) return 'pdf';
  if (Object.keys(q).length !== 1) return null;
  if (q.format === 'detail' || q.format === 'uploads') return q.format;
  return isAuthId(q.attachmentId) ? 'attachment' : null;
}
export function readReviewSnapshot(text: string | null, approved: boolean) {
  const doc = parse(text, ['version', 'revision', 'resultIds', 'reason']);
  if (!doc || doc.version !== 1 || !Array.isArray(doc.resultIds) || doc.resultIds.length < 1 || doc.resultIds.length > 30 || !doc.resultIds.every(isAuthId) || new Set(doc.resultIds).size !== doc.resultIds.length) return null;
  const review = labReviewInput({ expectedRevision: doc.revision, approved, ...(doc.reason !== null ? { reason: doc.reason } : {}) });
  if (!review) return null;
  return { revision: review.expectedRevision, resultIds: doc.resultIds as string[], reason: review.reason ?? null };
}
export function readResultSnapshot(testId: string, text: string | null, unit: string | null, abnormal: boolean | null): LabEvaluatedResult | null {
  const doc = parse(text, ['version', 'value', 'referenceRange']);
  if (!doc || doc.version !== 1) return null;
  const validated = labResultSubmission({ expectedRevision: 0, results: [{ testId, value: doc.value, unit }] });
  if (!validated || typeof validated.results[0].value !== 'string' || validated.results[0].value !== doc.value || validated.results[0].unit !== unit) return null;
  const input = { testId, value: validated.results[0].value, unit: validated.results[0].unit };
  if (doc.referenceRange === null) return abnormal === null ? { ...input, abnormal, referenceRange: null } : null;
  if (!doc.referenceRange || typeof doc.referenceRange !== 'object' || Array.isArray(doc.referenceRange)) return null;
  const range = doc.referenceRange as Record<string, unknown>;
  const bound = (v: unknown): v is string | null => v === null || (typeof v === 'string' && /^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/.test(v));
  if (Object.keys(range).length !== 3 || !isAuthId(range.id) || !bound(range.lower) || !bound(range.upper) || !unit) return null;
  const result = evaluateLabResult(input, [{ id: range.id, unit, lower: range.lower, upper: range.upper, sex: null, minAgeYears: null, maxAgeYears: null }], 0, 'unknown');
  return result && result.abnormal === abnormal ? result : null;
}
function escape(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}
/** No active content, remote resources or unescaped database values. */
export function labReportHtml(report: LabReportDetail): string {
  if (report.status !== 'APPROVED' || !report.approvedAt || !report.sampleCollectedAt || report.revision < 1 || report.results.length !== report.tests.length) throw new Error('Approved report unavailable');
  const e = escape;
  const rows = report.results.map(r => {
    const range = r.referenceRange;
    const reference = range ? `${range.lower ?? 'No lower bound'} to ${range.upper ?? 'No upper bound'}` : 'Not available';
    return `<tr><td>${e(r.testName)}</td><td>${e(r.value ?? 'See attached PDF')}${r.attachmentId && r.value !== null ? ' (PDF also available)' : ''}</td><td>${e(r.unit ?? '—')}</td><td>${e(reference)}</td><td>${r.abnormal === null ? 'Not evaluated' : r.abnormal ? 'Outside range' : 'Within range'}</td></tr>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Laboratory report</title><style>@page{size:A4;margin:18mm}*{box-sizing:border-box}body{font:12px Arial,sans-serif;color:#203e40}h1{font-size:24px;color:#0f766e;margin:0 0 8px}h2{font-size:16px;margin:20px 0 10px}p{margin:6px 0;overflow-wrap:anywhere}header{border-bottom:2px solid #14b8a6;padding-bottom:12px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border-bottom:1px solid #d5e5e4;padding:8px;vertical-align:top;overflow-wrap:anywhere;text-align:left}th{background:#edf9f6}tr{break-inside:avoid}thead{display:table-header-group}.meta{padding:12px;background:#f2f9f7;margin:16px 0}.foot{margin-top:24px;color:#53696b}</style></head><body><header><h1>${e(report.hospitalName)}</h1><p>Approved laboratory report · Revision ${report.revision}</p></header><section class="meta"><p>Order: ${e(report.id)}</p><p>Patient: ${e(report.patientName)} (${e(report.patientNumber)})</p><p>Ordering doctor: ${e(report.doctorName)}</p><p>Sample collected (UTC): ${e(report.sampleCollectedAt)}</p><p>Approved (UTC): ${e(report.approvedAt)}</p></section><h2>Results</h2><table><thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference range</th><th>Flag</th></tr></thead><tbody>${rows}</tbody></table><p class="foot">Generated from the approved laboratory result revision. Reference flags are not diagnoses.</p></body></html>`;
}
