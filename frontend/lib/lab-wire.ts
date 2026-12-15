import type { CurrentUser, MedicalRecordSummary, LabOrderListItem, LabOrderReceipt, LabStatus, LabReportDetail, LabOrderPdf, LabEvaluatedResult, LabResultSubmission, LabResultEntry, LabResultReceipt, LabReviewInput, LabReviewReceipt } from '@medcore/types';

import { attachmentFileInfo } from './attachment-wire.ts';
import { recordProjection } from './record-wire.ts';

export const labStatuses: readonly LabStatus[] = ['ORDERED', 'SAMPLE_COLLECTED', 'PROCESSING', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'];
export const catalogueStatuses = ['ACTIVE', 'INACTIVE', 'ALL'] as const;
export type CatalogueStatus = (typeof catalogueStatuses)[number];
export interface LabRangeInput {
  unit: string;
  lower: string | null;
  upper: string | null;
  sex: 'female' | 'male' | 'other' | 'unknown' | null;
  minAgeYears: number | null;
  maxAgeYears: number | null;
}
export interface LabCatalogueRow {
  id: string;
  hospitalId: string;
  name: string;
  category: string;
  charge: string;
  active: boolean;
  referenceRanges: (LabRangeInput & { id: string })[];
}
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function fields(v: unknown, keys: readonly string[]) {
  return object(v) && Object.keys(v).every(k => keys.includes(k)) ? v : null;
}
function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max && !Array.from(v).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159)) ? v.trim() || null : null;
}
function decimal(v: unknown, signed: boolean): string | null {
  if (typeof v !== 'string' || !(signed ? /^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/ : /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/).test(v) || v.trim() !== v) return null;
  const [whole, fraction = ''] = v.split('.');
  const result = `${whole}.${fraction.padEnd(signed ? 4 : 2, '0')}`;
  return BigInt(result.replace('.', '')) === BigInt(0) ? signed ? '0.0000' : '0.00' : result;
}
function age(v: unknown): v is number | null { return v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 150); }
function range(v: unknown): LabRangeInput | null {
  const r = fields(v, ['unit', 'lower', 'upper', 'sex', 'minAgeYears', 'maxAgeYears']);
  if (!r || !age(r.minAgeYears) || !age(r.maxAgeYears) || (r.sex !== null && !['female', 'male', 'other', 'unknown'].includes(r.sex as string))) return null;
  const unit = text(r.unit, 40), lower = r.lower === null ? null : decimal(r.lower, true), upper = r.upper === null ? null : decimal(r.upper, true);
  if (!unit || (r.lower !== null && lower === null) || (r.upper !== null && upper === null) || (lower !== null && upper !== null && BigInt(lower.replace('.', '')) > BigInt(upper.replace('.', ''))) || (r.minAgeYears ?? 0) > (r.maxAgeYears ?? 150)) return null;
  return { unit, lower, upper, sex: r.sex as LabRangeInput['sex'], minAgeYears: r.minAgeYears, maxAgeYears: r.maxAgeYears };
}
function ranges(v: unknown): LabRangeInput[] | null {
  if (!Array.isArray(v) || v.length > 30) return null;
  const result: LabRangeInput[] = [];
  for (const item of v) {
    const r = range(item);
    if (!r || result.some(p => p.unit !== r.unit || ((p.sex === null || r.sex === null || p.sex === r.sex) && (p.minAgeYears ?? 0) <= (r.maxAgeYears ?? 150) && (r.minAgeYears ?? 0) <= (p.maxAgeYears ?? 150)))) return null;
    result.push(r);
  }
  return result;
}
const labRoles: Record<string, readonly string[]> = {
  'GET /lab-tests': ['DOCTOR', 'LAB_TECHNICIAN'], 'POST /lab-tests': ['LAB_TECHNICIAN'], 'PATCH /lab-tests/:id': ['LAB_TECHNICIAN'],
  'GET /lab-orders': ['DOCTOR', 'RECEPTIONIST', 'LAB_TECHNICIAN', 'PATIENT'], 'POST /lab-orders': ['DOCTOR'],
  'POST /lab-orders/:id/collect': ['RECEPTIONIST', 'LAB_TECHNICIAN'], 'PATCH /lab-orders/:id/status': ['LAB_TECHNICIAN'],
  'PATCH /lab-orders/:id/result': ['LAB_TECHNICIAN'], 'POST /lab-orders/:id/review': ['LAB_TECHNICIAN'], 'POST /lab-orders/:id/attachments': ['LAB_TECHNICIAN'], 'GET /lab-orders/:id/report': ['DOCTOR', 'LAB_TECHNICIAN', 'PATIENT'],
};
export function canLab(user: CurrentUser, permission: string) {
  return user.active === true && uuid(user.hospitalId) && !!labRoles[permission]?.includes(user.role) && user.permissions.includes(permission) && (user.role !== 'DOCTOR' || uuid(user.doctorId)) && (user.role !== 'PATIENT' || uuid(user.patientId));
}
export function labCatalogueBody(raw: unknown, update = false) {
  const r = fields(raw, update ? ['category', 'charge', 'active', 'referenceRanges'] : ['name', 'category', 'charge', 'referenceRanges']);
  if (!r) return null;
  const category = text(r.category, 120), charge = decimal(r.charge, false), name = text(r.name, 120);
  if (!category || charge === null || (update ? typeof r.active !== 'boolean' : !name)) return null;
  const parsed = update && r.referenceRanges === undefined ? undefined : ranges(r.referenceRanges);
  if (parsed === null) return null;
  return update ? { category, charge, active: r.active as boolean, ...(parsed !== undefined ? { referenceRanges: parsed } : {}) } : { name: name!, category, charge, referenceRanges: parsed! };
}
export function labCatalogueProjection(raw: unknown, user: CurrentUser): LabCatalogueRow | null {
  if (!object(raw) || !canLab(user, 'GET /lab-tests') || !uuid(raw.id) || raw.hospitalId !== user.hospitalId || typeof raw.active !== 'boolean' || (user.role === 'DOCTOR' && !raw.active) || !Array.isArray(raw.referenceRanges)) return null;
  const name = text(raw.name, 120), category = text(raw.category, 120), charge = decimal(raw.charge, false);
  const ids: string[] = [], inputs: unknown[] = [];
  for (const r of raw.referenceRanges) {
    if (!object(r) || !uuid(r.id)) return null;
    ids.push(r.id);
    inputs.push({ unit: r.unit, lower: r.lower, upper: r.upper, sex: r.sex, minAgeYears: r.minAgeYears, maxAgeYears: r.maxAgeYears });
  }
  const rr = ranges(inputs);
  if (!name || !category || charge === null || !rr || new Set(ids).size !== ids.length) return null;
  return { id: raw.id, hospitalId: user.hospitalId!, name, category, charge, active: raw.active, referenceRanges: rr.map((r, i) => ({ ...r, id: ids[i] })) };
}
function query(page: number, search: string) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || typeof search !== 'string' || search.length > 120 || (search !== '' && !text(search, 120))) return null;
  return new URLSearchParams({ page: String(page), limit: '20', search: search.trim() });
}
export function labCatalogueQuery(user: CurrentUser, page: number, search: string, status: CatalogueStatus) {
  const q = query(page, search);
  if (!q || !catalogueStatuses.includes(status) || (user.role === 'DOCTOR' && status !== 'ACTIVE')) return null;
  q.set('status', status); return q;
}
export function labOrderQuery(user: CurrentUser, page: number, search: string, status: LabStatus | '', medicalRecordId?: string) {
  const q = query(page, search);
  if (!q || (status !== '' && !labStatuses.includes(status)) || (user.role === 'PATIENT' && status !== '' && status !== 'APPROVED') || (medicalRecordId !== undefined && !uuid(medicalRecordId))) return null;
  if (status) q.set('status', status);
  if (medicalRecordId) q.set('medicalRecordId', medicalRecordId);
  return q;
}
const iso = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export function labOrderProjection(raw: unknown, user: CurrentUser): LabOrderListItem | null {
  if (!object(raw) || !canLab(user, 'GET /lab-orders') || !uuid(raw.id) || raw.hospitalId !== user.hospitalId || !uuid(raw.medicalRecordId) || !uuid(raw.patientId) || !uuid(raw.doctorId) || (user.role === 'DOCTOR' && raw.doctorId !== user.doctorId) || (user.role === 'PATIENT' && (raw.patientId !== user.patientId || raw.status !== 'APPROVED')) || !labStatuses.includes(raw.status as LabStatus) || !iso(raw.createdAt)) return null;
  const status = raw.status as LabStatus;
  const sample = raw.sampleCollectedAt, approved = raw.approvedAt;
  if ((status === 'ORDERED' ? sample !== null : !iso(sample) || sample < raw.createdAt) || (status === 'APPROVED' ? !iso(approved) || !iso(sample) || approved < sample : approved !== null)) return null;
  const patientName = text(raw.patientName, 200), patientNumber = text(raw.patientNumber, 120), doctorName = text(raw.doctorName, 200);
  if (!patientName || !patientNumber || !doctorName || !Array.isArray(raw.tests) || raw.tests.length < 1 || raw.tests.length > 30 || !Array.isArray(raw.testIds)) return null;
  const tests: LabOrderListItem['tests'] = [];
  for (const t of raw.tests) {
    if (!object(t) || !uuid(t.id) || !uuid(t.testId)) return null;
    const name = text(t.name, 120), charge = decimal(t.charge, false);
    if (!name || charge === null) return null;
    tests.push({ id: t.id, testId: t.testId, name, charge });
  }
  const testIds = tests.map(t => t.testId);
  if (new Set(testIds).size !== tests.length || new Set(tests.map(t => t.id)).size !== tests.length || raw.testIds.length !== tests.length || !raw.testIds.every((id, i) => id === testIds[i])) return null;
  return { id: raw.id, hospitalId: user.hospitalId!, medicalRecordId: raw.medicalRecordId, patientId: raw.patientId, patientName, patientNumber, doctorId: raw.doctorId, doctorName, status, createdAt: raw.createdAt, sampleCollectedAt: sample as string | null, approvedAt: approved as string | null, testIds, tests };
}
/** Only an open encounter of the current treating doctor may initiate a lab order. */
export function canCreateLabOrder(user: CurrentUser, record: MedicalRecordSummary) {
  const scoped = recordProjection(record, user, record.patientId);
  return user.role === 'DOCTOR' && canLab(user, 'POST /lab-orders') && canLab(user, 'GET /lab-tests') && !!scoped && scoped.doctorId === user.doctorId && scoped.canAddNotes && scoped.status === 'IN_PROGRESS' && scoped.releasedAt === null;
}
export function labOrderCreationBody(user: CurrentUser, record: MedicalRecordSummary, selected: unknown) {
  if (!canCreateLabOrder(user, record) || !Array.isArray(selected) || selected.length < 1 || selected.length > 30) return null;
  const ids: string[] = [];
  for (const item of selected) {
    const row = labCatalogueProjection(item, user);
    if (!row || !row.active || ids.includes(row.id)) return null;
    ids.push(row.id);
  }
  return { medicalRecordId: record.id, testIds: ids.sort() };
}
export function labOrderCreationReceipt(raw: unknown, hospitalId: string): LabOrderReceipt | null {
  if (!object(raw) || !uuid(raw.id) || raw.hospitalId !== hospitalId || raw.status !== 'ORDERED' || raw.sampleCollectedAt !== null) return null;
  return { id: raw.id, hospitalId, status: 'ORDERED', sampleCollectedAt: null };
}
export type LabSampleAction = 'collect' | 'process';
export function labSampleAction(user: CurrentUser, order: LabOrderListItem): LabSampleAction | null {
  const selected = labOrderProjection(order, user);
  if (!selected) return null;
  if (selected.status === 'ORDERED' && canLab(user, 'POST /lab-orders/:id/collect')) return 'collect';
  if (selected.status === 'SAMPLE_COLLECTED' && canLab(user, 'PATCH /lab-orders/:id/status')) return 'process';
  return null;
}
export function labSampleReceipt(raw: unknown, order: LabOrderListItem, action: LabSampleAction): LabOrderReceipt | null {
  if (!object(raw) || raw.id !== order.id || raw.hospitalId !== order.hospitalId || raw.status !== (action === 'collect' ? 'SAMPLE_COLLECTED' : 'PROCESSING') || !iso(raw.sampleCollectedAt) || raw.sampleCollectedAt < order.createdAt || (action === 'process' && raw.sampleCollectedAt !== order.sampleCollectedAt)) return null;
  return { id: order.id, hospitalId: order.hospitalId, status: action === 'collect' ? 'SAMPLE_COLLECTED' : 'PROCESSING', sampleCollectedAt: raw.sampleCollectedAt };
}

const resultStates: readonly LabStatus[] = ['PENDING_APPROVAL', 'REJECTED', 'APPROVED'];
const revisionNumber = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
export function canReadLabReport(user: CurrentUser, order: LabOrderListItem) {
  return !!labOrderProjection(order, user) && canLab(user, 'GET /lab-orders/:id/report') && (user.role === 'LAB_TECHNICIAN' || order.status === 'APPROVED');
}
export function canEnterLabResults(user: CurrentUser, report: Pick<LabReportDetail, 'status' | 'hospitalId'>) {
  return report.hospitalId === user.hospitalId && canLab(user, 'PATCH /lab-orders/:id/result') && (report.status === 'PROCESSING' || report.status === 'REJECTED');
}
export function canReviewLabResults(user: CurrentUser, report: Pick<LabReportDetail, 'status' | 'hospitalId'>) {
  return report.hospitalId === user.hospitalId && report.status === 'PENDING_APPROVAL' && canLab(user, 'POST /lab-orders/:id/review');
}
function resultText(raw: unknown, max: number): string | null {
  const parsed = text(raw, max);
  return parsed && !Array.from(parsed).some(c => c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff) ? parsed : null;
}
function resultEntry(raw: unknown): LabResultEntry | null {
  const r = fields(raw, ['testId', 'value', 'unit', 'attachmentId']);
  if (!r || !uuid(r.testId) || (r.attachmentId !== undefined && !uuid(r.attachmentId))) return null;
  if (r.value === null) return r.unit === null && uuid(r.attachmentId) ? { testId: r.testId, value: null, unit: null, attachmentId: r.attachmentId } : null;
  const value = resultText(r.value, 500), unit = r.unit === null ? null : resultText(r.unit, 40);
  if (!value || (r.unit !== null && !unit)) return null;
  return { testId: r.testId, value, unit, ...(uuid(r.attachmentId) ? { attachmentId: r.attachmentId } : {}) };
}
function evaluatedResult(raw: unknown): LabEvaluatedResult | null {
  if (!object(raw)) return null;
  const r = resultEntry({ testId: raw.testId, value: raw.value, unit: raw.unit, ...(raw.attachmentId !== undefined ? { attachmentId: raw.attachmentId } : {}) });
  if (!r || r.value !== raw.value || r.unit !== raw.unit || (raw.abnormal !== null && typeof raw.abnormal !== 'boolean')) return null;
  if (raw.referenceRange === null) return raw.abnormal === null ? { ...r, abnormal: null, referenceRange: null } : null;
  const range = raw.referenceRange;
  if (!object(range) || !uuid(range.id) || r.value === null || r.unit === null) return null;
  const value = decimal(r.value, true), lower = range.lower === null ? null : decimal(range.lower, true), upper = range.upper === null ? null : decimal(range.upper, true);
  if (value === null || (range.lower !== null && lower === null) || (range.upper !== null && upper === null)) return null;
  const n = (v: string) => BigInt(v.replace('.', ''));
  if (lower !== null && upper !== null && n(lower) > n(upper)) return null;
  const abnormal = lower === null && upper === null ? null : (lower !== null && n(value) < n(lower)) || (upper !== null && n(value) > n(upper));
  return raw.abnormal === abnormal ? { ...r, abnormal, referenceRange: { id: range.id, lower, upper } } : null;
}
/** Bind report to the selected scoped order and reject changed status; refresh rather than acting on stale metadata. */
export function labReportProjection(raw: unknown, user: CurrentUser, order: LabOrderListItem): LabReportDetail | null {
  if (!canReadLabReport(user, order) || !object(raw) || raw.id !== order.id || raw.hospitalId !== order.hospitalId || raw.medicalRecordId !== order.medicalRecordId || raw.patientId !== order.patientId || raw.doctorId !== order.doctorId || raw.status !== order.status || raw.createdAt !== order.createdAt || raw.sampleCollectedAt !== order.sampleCollectedAt || raw.approvedAt !== order.approvedAt || !revisionNumber(raw.revision)) return null;
  const hospitalName = text(raw.hospitalName, 200), patientName = text(raw.patientName, 200), patientNumber = text(raw.patientNumber, 120), doctorName = text(raw.doctorName, 200);
  const hasResults = resultStates.includes(order.status);
  if (!hospitalName || !patientName || !patientNumber || !doctorName || !Array.isArray(raw.tests) || !Array.isArray(raw.results) || raw.tests.length !== order.tests.length || (hasResults ? raw.revision < 1 || raw.results.length !== order.tests.length : raw.revision !== 0 || raw.results.length !== 0)) return null;
  const tests: LabReportDetail['tests'] = [];
  for (const t of raw.tests) {
    if (!object(t) || !uuid(t.testId) || !order.tests.some(o => o.testId === t.testId && o.name === t.name) || tests.some(o => o.testId === t.testId)) return null;
    const name = text(t.name, 120); if (!name) return null;
    tests.push({ testId: t.testId, name });
  }
  const results: LabReportDetail['results'] = [];
  for (const r of raw.results) {
    const parsed = evaluatedResult(r);
    if (!parsed || !object(r) || !tests.some(t => t.testId === parsed.testId && t.name === r.testName) || results.some(t => t.testId === parsed.testId)) return null;
    results.push({ ...parsed, testName: r.testName as string });
  }
  const rejectionReason = order.status === 'REJECTED' ? resultText(raw.rejectionReason, 1000) : null;
  if (order.status === 'REJECTED' ? !rejectionReason : raw.rejectionReason !== null) return null;
  return { id: order.id, hospitalId: order.hospitalId, hospitalName, medicalRecordId: order.medicalRecordId, patientId: order.patientId, patientName, patientNumber, doctorId: order.doctorId, doctorName, createdAt: order.createdAt, sampleCollectedAt: order.sampleCollectedAt, approvedAt: order.approvedAt, status: order.status, revision: raw.revision, tests, results, rejectionReason };
}
export function labPdfProjection(raw: unknown, order: LabOrderListItem): LabOrderPdf | null {
  if (!object(raw) || !uuid(raw.id) || raw.hospitalId !== order.hospitalId || raw.orderId !== order.id || typeof raw.fileName !== 'string' || raw.mimeType !== 'application/pdf' || typeof raw.sizeBytes !== 'number' || !attachmentFileInfo(raw.fileName, raw.mimeType, raw.sizeBytes) || !iso(raw.createdAt) || !order.sampleCollectedAt || raw.createdAt < order.sampleCollectedAt) return null;
  return { id: raw.id, hospitalId: order.hospitalId, orderId: order.id, fileName: raw.fileName, mimeType: raw.mimeType, sizeBytes: raw.sizeBytes, createdAt: raw.createdAt };
}
export function labResultBody(raw: unknown, report: LabReportDetail, uploads: readonly LabOrderPdf[]): LabResultSubmission | null {
  const body = fields(raw, ['expectedRevision', 'results']);
  if (!body || body.expectedRevision !== report.revision || !revisionNumber(body.expectedRevision) || body.expectedRevision === 2147483647 || !Array.isArray(body.results) || body.results.length !== report.tests.length || body.results.length < 1 || body.results.length > 30) return null;
  const results: LabResultEntry[] = [];
  for (const item of body.results) {
    const r = resultEntry(item);
    if (!r || !report.tests.some(t => t.testId === r.testId) || results.some(t => t.testId === r.testId) || (r.attachmentId && (!uploads.some(u => u.id === r.attachmentId && u.orderId === report.id && u.hospitalId === report.hospitalId) || report.results.some(t => t.attachmentId === r.attachmentId)))) return null;
    results.push(r);
  }
  return { expectedRevision: body.expectedRevision, results };
}
export function labResultReceipt(raw: unknown, report: LabReportDetail, body: LabResultSubmission): LabResultReceipt | null {
  if (!object(raw) || raw.id !== report.id || raw.hospitalId !== report.hospitalId || raw.status !== 'PENDING_APPROVAL' || raw.sampleCollectedAt !== report.sampleCollectedAt || raw.revision !== body.expectedRevision + 1 || !Array.isArray(raw.results) || raw.results.length !== body.results.length) return null;
  const results: LabEvaluatedResult[] = [];
  for (const item of raw.results) {
    const r = evaluatedResult(item);
    if (!r || results.some(t => t.testId === r.testId) || !body.results.some(t => t.testId === r.testId && t.value === r.value && t.unit === r.unit && t.attachmentId === r.attachmentId)) return null;
    results.push(r);
  }
  return { id: report.id, hospitalId: report.hospitalId, status: 'PENDING_APPROVAL', sampleCollectedAt: report.sampleCollectedAt, revision: body.expectedRevision + 1, results };
}
export function labReviewBody(raw: unknown, report: LabReportDetail): LabReviewInput | null {
  const r = fields(raw, ['expectedRevision', 'approved', 'reason']);
  if (!r || r.expectedRevision !== report.revision || !revisionNumber(r.expectedRevision) || r.expectedRevision < 1 || typeof r.approved !== 'boolean') return null;
  const reason = r.reason === undefined ? undefined : resultText(r.reason, 1000);
  if (reason === null || (!r.approved && !reason)) return null;
  return { expectedRevision: r.expectedRevision, approved: r.approved, ...(reason ? { reason } : {}) };
}
export function labReviewReceipt(raw: unknown, report: LabReportDetail, body: LabReviewInput): LabReviewReceipt | null {
  const status = body.approved ? 'APPROVED' : 'REJECTED';
  if (!object(raw) || raw.id !== report.id || raw.hospitalId !== report.hospitalId || raw.status !== status || raw.sampleCollectedAt !== report.sampleCollectedAt || raw.revision !== report.revision || (body.approved ? !iso(raw.approvedAt) || !report.sampleCollectedAt || raw.approvedAt < report.sampleCollectedAt : raw.approvedAt !== null)) return null;
  return { id: report.id, hospitalId: report.hospitalId, status, sampleCollectedAt: report.sampleCollectedAt, revision: report.revision, approvedAt: raw.approvedAt as string | null };
}
