import type { CurrentUser, InsuranceClaimInput, InsuranceClaim, PaymentStatus } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';
import { calendarDate } from '../availability/availability-policy';
import { invoiceQuery } from './invoice-policy';

export const claimStatuses = ['DRAFT','SUBMITTED','APPROVED','REJECTED'] as const;
export const patientClaimStatuses = ['SUBMITTED','APPROVED','REJECTED'] as const;
export function patientClaimScope(actor: CurrentUser): boolean {
  return actor.role === 'PATIENT' && isAuthId(actor.patientId) && isAuthId(actor.hospitalId) && permits(actor,'GET /insurance-claims/me');
}
export function patientClaimQuery(raw: unknown) {
  const r = exact(raw, ['page','limit','search','status'], true);
  if (!r || [r.page,r.limit].some(v=>v!==undefined && (typeof v!=='string' || !/^[1-9]\d{0,5}$(?![\s\S])/.test(v))) || (r.status !== undefined && !patientClaimStatuses.includes(r.status as typeof patientClaimStatuses[number]))) return null;
  const p = invoiceQuery({page:r.page,limit:r.limit,search:r.search});
  return p ? {page:p.page,limit:p.limit,search:p.search ?? '',status:r.status === undefined ? null : r.status as typeof patientClaimStatuses[number]} : null;
}
export const paymentStatuses = ['PENDING','SUCCEEDED','FAILED','CANCELLED'] as const;
export type FinancePermission = 'GET /insurance-claims' | 'POST /insurance-claims' | 'PATCH /insurance-claims/:id' | 'GET /payments/reconciliation' | 'POST /payments/:id/reconcile' | 'GET /insurance-claims/:id/attachments' | 'POST /insurance-claims/:id/attachments';
export function financeScope(actor: CurrentUser, permission: FinancePermission): boolean {
  return actor.role === 'ACCOUNTANT' && isAuthId(actor.hospitalId) && permits(actor, permission);
}
function exact(raw: unknown, keys: readonly string[], query = false): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw);
  return (proto === Object.prototype || (query && proto === null)) && Object.keys(raw).every(k => keys.includes(k)) ? raw as Record<string, unknown> : null;
}
export function financeText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string' || raw.length > max || Array.from(raw).some(c => { const n = c.charCodeAt(0); return n < 32 || (n >= 127 && n <= 159); })) return null;
  return raw.trim() || null;
}
function positive(raw: unknown): raw is string {
  return typeof raw === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(raw) && raw !== '0.00';
}
export function claimInput(raw: unknown): Omit<InsuranceClaimInput,'attachmentIds'> | null {
  const r = exact(raw, ['invoiceId','provider','policyNumber','requestedAmount','attachmentIds']);
  if (!r || !isAuthId(r.invoiceId) || !positive(r.requestedAmount) || (r.attachmentIds !== undefined && (!Array.isArray(r.attachmentIds) || r.attachmentIds.length !== 0))) return null;
  const provider = financeText(r.provider, 120), policyNumber = financeText(r.policyNumber, 120);
  return provider && policyNumber ? {invoiceId:r.invoiceId,provider,policyNumber,requestedAmount:r.requestedAmount} : null;
}
export type ClaimDecision = { status: 'SUBMITTED' | 'APPROVED' | 'REJECTED'; approvedAmount?: string; tpaReference?: string };
export function claimDecision(raw: unknown): ClaimDecision | null {
  const r = exact(raw, ['status','approvedAmount','tpaReference']);
  if (!r || (r.status !== 'SUBMITTED' && r.status !== 'APPROVED' && r.status !== 'REJECTED')) return null;
  if (r.status === 'APPROVED' ? !positive(r.approvedAmount) : r.approvedAmount !== undefined) return null;
  const reference = r.tpaReference === undefined ? undefined : financeText(r.tpaReference, 120);
  if (reference === null) return null;
  return {status:r.status,...(typeof r.approvedAmount === 'string' ? {approvedAmount:r.approvedAmount} : {}),...(reference === undefined ? {} : {tpaReference:reference})};
}
export function claimQuery(raw: unknown) {
  const r = exact(raw,['page','limit','search','id','invoiceId','status'],true);
  if (!r) return null;
  const p = invoiceQuery({page:r.page,limit:r.limit,search:r.search});
  if (!p || (r.id !== undefined && !isAuthId(r.id)) || (r.invoiceId !== undefined && !isAuthId(r.invoiceId)) || (r.status !== undefined && !claimStatuses.includes(r.status as InsuranceClaim['status']))) return null;
  return {page:p.page,limit:p.limit,search:p.search ?? '',id:typeof r.id === 'string' ? r.id : null,invoiceId:typeof r.invoiceId === 'string' ? r.invoiceId : null,status:r.status === undefined ? null : r.status as InsuranceClaim['status']};
}
export function reconciliationQuery(raw: unknown) {
  const r = exact(raw,['page','limit','search','status','from','to','reconciled'],true);
  if (!r) return null;
  const p = invoiceQuery({page:r.page,limit:r.limit,search:r.search});
  if (!p || (r.status !== undefined && !paymentStatuses.includes(r.status as PaymentStatus)) || (r.from !== undefined && !calendarDate(r.from)) || (r.to !== undefined && !calendarDate(r.to)) || (typeof r.from === 'string' && typeof r.to === 'string' && r.from > r.to) || (r.reconciled !== undefined && r.reconciled !== 'true' && r.reconciled !== 'false') || (r.reconciled !== undefined && r.status !== undefined && r.status !== 'SUCCEEDED')) return null;
  return {page:p.page,limit:p.limit,search:p.search ?? '',status:r.status === undefined ? 'SUCCEEDED' as const : r.status as PaymentStatus,from:typeof r.from === 'string' ? r.from : null,to:typeof r.to === 'string' ? r.to : null,reconciled:r.reconciled === undefined ? null : r.reconciled === 'true'};
}

/** Explicit confirmation against the exact amount displayed to the accountant. */
export function reconciliationInput(raw: unknown) {
  const r = exact(raw, ['confirmed','expectedAmount']);
  return r && r.confirmed === true && positive(r.expectedAmount) ? {confirmed:true as const,expectedAmount:r.expectedAmount} : null;
}
export function claimAttachmentQuery(raw: unknown) {
  const r = exact(raw, ['attachmentId'], true);
  if (!r || (r.attachmentId !== undefined && !isAuthId(r.attachmentId))) return null;
  return {attachmentId:typeof r.attachmentId === 'string' ? r.attachmentId : null};
}
