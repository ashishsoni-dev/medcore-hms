import type { BillingInvoiceSummary, CurrentUser, InsuranceClaim, PatientInsuranceClaim, InsuranceClaimDocument, PaymentStatus, ReconciliationPayment, PaymentReconciliationReceipt } from '@medcore/types';
import { attachmentFileInfo } from './attachment-wire.ts';
import { billingSearch, invoiceSummaryProjection } from './invoice-wire.ts';
import { validPage } from './record-wire.ts';
import { slotDate } from './slot-wire.ts';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$(?![\s\S])/.test(v);
const iso = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const money = (v: unknown): v is string => typeof v === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(v);
export const positiveFinanceAmount = (v: unknown, limit?: string): v is string => money(v) && v !== '0.00' && (limit === undefined || (money(limit) && BigInt(v.replace('.', '')) <= BigInt(limit.replace('.', ''))));
export const financeText = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && billingSearch(v);
export const claimStatuses = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'] as const;
export const paymentStatuses = ['SUCCEEDED', 'PENDING', 'FAILED', 'CANCELLED'] as const;
export type FinancePermission = 'GET /insurance-claims' | 'POST /insurance-claims' | 'PATCH /insurance-claims/:id' | 'GET /insurance-claims/:id/attachments' | 'POST /insurance-claims/:id/attachments' | 'GET /payments/reconciliation' | 'POST /payments/:id/reconcile';
export function canFinance(user: CurrentUser, permission: FinancePermission) {
  return user.role === 'ACCOUNTANT' && user.active === true && user.emailVerified === true && uuid(user.hospitalId) && user.permissions.includes(permission);
}
export const patientClaimStatuses = ['SUBMITTED','APPROVED','REJECTED'] as const;
export function canReadPatientClaims(user: CurrentUser): boolean {
  return user.role === 'PATIENT' && user.active === true && user.emailVerified === true && uuid(user.id) && uuid(user.hospitalId) && uuid(user.patientId) && user.permissions.includes('GET /insurance-claims/me');
}
export function patientClaimQuery(page:number,search:string,status?:PatientInsuranceClaim['status']) {
  if (!validPage(page) || !billingSearch(search) || (status!==undefined && !patientClaimStatuses.includes(status))) return null;
  return new URLSearchParams({page:String(page),limit:'20',...(search.trim()?{search:search.trim()}:{}),...(status?{status}:{})});
}
export function patientClaimProjection(raw:unknown,user:CurrentUser,status?:PatientInsuranceClaim['status']):PatientInsuranceClaim|null {
  if (!canReadPatientClaims(user) || !object(raw) || !uuid(raw.id) || !uuid(raw.invoiceId) || raw.hospitalId!==user.hospitalId || raw.patientId!==user.patientId || !financeText(raw.invoiceNumber) || !financeText(raw.provider) || !positiveFinanceAmount(raw.requestedAmount) || !money(raw.outstanding) || !iso(raw.createdAt) || !iso(raw.updatedAt) || raw.updatedAt<raw.createdAt || !patientClaimStatuses.includes(raw.status as PatientInsuranceClaim['status']) || (status!==undefined && raw.status!==status)) return null;
  if (raw.status==='APPROVED' ? !positiveFinanceAmount(raw.approvedAmount,raw.requestedAmount) : raw.approvedAmount!==null) return null;
  return {id:raw.id,hospitalId:user.hospitalId!,patientId:user.patientId!,invoiceId:raw.invoiceId,invoiceNumber:raw.invoiceNumber,provider:raw.provider,status:raw.status as PatientInsuranceClaim['status'],requestedAmount:raw.requestedAmount,approvedAmount:raw.approvedAmount as string|null,outstanding:raw.outstanding,createdAt:raw.createdAt,updatedAt:raw.updatedAt};
}
export type ClaimFilter = { status?: InsuranceClaim['status']; id?: string; invoiceId?: string };
export type ReconciliationFilter = { status?: PaymentStatus; from?: string; to?: string; reconciled?: boolean };
export function claimQuery(page: number, search: string, filter: ClaimFilter) {
  if (!validPage(page) || !billingSearch(search) || !object(filter) || Object.keys(filter).some(k => !['status', 'id', 'invoiceId'].includes(k)) || (filter.status !== undefined && !claimStatuses.includes(filter.status)) || (filter.id !== undefined && !uuid(filter.id)) || (filter.invoiceId !== undefined && !uuid(filter.invoiceId))) return null;
  return new URLSearchParams({ page: String(page), limit: '20', ...(search.trim() ? { search: search.trim() } : {}), ...(filter.status ? { status: filter.status } : {}), ...(filter.id ? { id: filter.id } : {}), ...(filter.invoiceId ? { invoiceId: filter.invoiceId } : {}) });
}
export function reconciliationQuery(page: number, search: string, filter: ReconciliationFilter) {
  if (!validPage(page) || !billingSearch(search) || !object(filter) || Object.keys(filter).some(k => !['status', 'from', 'to', 'reconciled'].includes(k)) || (filter.status !== undefined && !paymentStatuses.includes(filter.status)) || (filter.from !== undefined && !slotDate(filter.from)) || (filter.to !== undefined && !slotDate(filter.to)) || (filter.from && filter.to && filter.from > filter.to) || (filter.reconciled !== undefined && (typeof filter.reconciled !== 'boolean' || (filter.status !== undefined && filter.status !== 'SUCCEEDED')))) return null;
  return new URLSearchParams({ page: String(page), limit: '20', ...(search.trim() ? { search: search.trim() } : {}), status: filter.status ?? 'SUCCEEDED', ...(filter.from ? { from: filter.from } : {}), ...(filter.to ? { to: filter.to } : {}), ...(filter.reconciled === undefined ? {} : { reconciled: String(filter.reconciled) }) });
}
export function claimProjection(raw: unknown, user: CurrentUser, filter: ClaimFilter = {}): InsuranceClaim | null {
  if (!canFinance(user, 'GET /insurance-claims') || !object(raw) || !uuid(raw.id) || !uuid(raw.invoiceId) || !uuid(raw.patientId) || raw.hospitalId !== user.hospitalId || !financeText(raw.invoiceNumber) || !financeText(raw.patientName) || !financeText(raw.patientNumber) || !financeText(raw.provider) || !financeText(raw.policyNumber) || !positiveFinanceAmount(raw.requestedAmount) || !money(raw.outstanding) || !iso(raw.createdAt) || !iso(raw.updatedAt) || raw.updatedAt < raw.createdAt || !claimStatuses.includes(raw.status as InsuranceClaim['status']) || (filter.id !== undefined && filter.id !== raw.id) || (filter.invoiceId !== undefined && filter.invoiceId !== raw.invoiceId) || (filter.status !== undefined && filter.status !== raw.status)) return null;
  if (raw.status === 'APPROVED' ? !positiveFinanceAmount(raw.approvedAmount, raw.requestedAmount) : raw.approvedAmount !== undefined) return null;
  if ((raw.tpaReference !== undefined && !financeText(raw.tpaReference)) || !Array.isArray(raw.attachmentIds) || raw.attachmentIds.length > 10 || raw.attachmentIds.some(id => !uuid(id)) || new Set(raw.attachmentIds).size !== raw.attachmentIds.length) return null;
  return { id: raw.id, hospitalId: user.hospitalId!, invoiceId: raw.invoiceId, patientId: raw.patientId, invoiceNumber: raw.invoiceNumber, patientName: raw.patientName, patientNumber: raw.patientNumber, provider: raw.provider, policyNumber: raw.policyNumber, requestedAmount: raw.requestedAmount, status: raw.status as InsuranceClaim['status'], ...(typeof raw.approvedAmount === 'string' ? { approvedAmount: raw.approvedAmount } : {}), ...(typeof raw.tpaReference === 'string' ? { tpaReference: raw.tpaReference } : {}), attachmentIds: [...raw.attachmentIds] as string[], outstanding: raw.outstanding, createdAt: raw.createdAt, updatedAt: raw.updatedAt };
}
export function claimCreateBody(user: CurrentUser, raw: BillingInvoiceSummary, input: unknown, confirmed: boolean) {
  const invoice = invoiceSummaryProjection(raw, user);
  if (!invoice || confirmed !== true || !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || !object(input) || Object.keys(input).some(k => !['provider', 'policyNumber', 'requestedAmount'].includes(k)) || !financeText(input.provider) || !financeText(input.policyNumber) || !positiveFinanceAmount(input.requestedAmount, invoice.outstanding)) return null;
  return { invoiceId: invoice.id, provider: input.provider.trim(), policyNumber: input.policyNumber.trim(), requestedAmount: input.requestedAmount };
}
export function claimDecisionBody(claim: InsuranceClaim, input: unknown, confirmed: boolean) {
  if (confirmed !== true || !object(input) || Object.keys(input).some(k => !['status', 'approvedAmount', 'tpaReference'].includes(k)) || (claim.status === 'DRAFT' ? input.status !== 'SUBMITTED' : claim.status !== 'SUBMITTED' || (input.status !== 'APPROVED' && input.status !== 'REJECTED')) || (input.status === 'APPROVED' ? !positiveFinanceAmount(input.approvedAmount, claim.requestedAmount) : input.approvedAmount !== undefined) || (input.tpaReference !== undefined && !financeText(input.tpaReference))) return null;
  return { status: input.status as Exclude<InsuranceClaim['status'], 'DRAFT'>, ...(typeof input.approvedAmount === 'string' ? { approvedAmount: input.approvedAmount } : {}), ...(typeof input.tpaReference === 'string' ? { tpaReference: input.tpaReference.trim() } : {}) };
}
export function claimDocumentProjection(raw: unknown, claim: InsuranceClaim): InsuranceClaimDocument | null {
  if (!object(raw) || !uuid(raw.id) || raw.hospitalId !== claim.hospitalId || raw.claimId !== claim.id || typeof raw.fileName !== 'string' || typeof raw.mimeType !== 'string' || typeof raw.sizeBytes !== 'number' || !attachmentFileInfo(raw.fileName, raw.mimeType, raw.sizeBytes) || !iso(raw.createdAt) || raw.createdAt < claim.createdAt) return null;
  return { id: raw.id, hospitalId: claim.hospitalId, claimId: claim.id, fileName: raw.fileName, mimeType: raw.mimeType, sizeBytes: raw.sizeBytes, createdAt: raw.createdAt };
}
export function reconciliationProjection(raw: unknown, user: CurrentUser, filter: ReconciliationFilter = {}): ReconciliationPayment | null {
  if (!canFinance(user, 'GET /payments/reconciliation') || !object(raw) || !uuid(raw.id) || raw.hospitalId !== user.hospitalId || !uuid(raw.invoiceId) || !uuid(raw.patientId) || !financeText(raw.invoiceNumber) || !financeText(raw.patientName) || !financeText(raw.patientNumber) || !money(raw.outstanding) || !positiveFinanceAmount(raw.amount) || !iso(raw.createdAt) || (raw.method !== 'CASH' && raw.method !== 'STRIPE' && raw.method !== 'RAZORPAY') || raw.status !== (filter.status ?? 'SUCCEEDED')) return null;
  if (raw.status === 'SUCCEEDED' ? (!iso(raw.confirmedAt) || raw.confirmedAt < raw.createdAt || (raw.reconciledAt !== null && (!iso(raw.reconciledAt) || raw.reconciledAt < raw.confirmedAt))) : raw.confirmedAt !== null || raw.reconciledAt !== null) return null;
  if (filter.reconciled !== undefined && filter.reconciled !== (raw.reconciledAt !== null)) return null;
  if (raw.simulated !== undefined && (raw.simulated !== true || raw.method === 'CASH')) return null;
  return { id: raw.id, hospitalId: user.hospitalId!, invoiceId: raw.invoiceId, patientId: raw.patientId, invoiceNumber: raw.invoiceNumber, patientName: raw.patientName, patientNumber: raw.patientNumber, amount: raw.amount, outstanding: raw.outstanding, method: raw.method, status: raw.status as PaymentStatus, createdAt: raw.createdAt, confirmedAt: raw.confirmedAt as string | null, reconciledAt: raw.reconciledAt as string | null, ...(raw.simulated === true ? { simulated:true as const } : {}) };
}
export function reconciliationReceipt(raw: unknown, payment: ReconciliationPayment): PaymentReconciliationReceipt | null {
  if (!object(raw) || raw.id !== payment.id || raw.hospitalId !== payment.hospitalId || raw.invoiceId !== payment.invoiceId || raw.amount !== payment.amount || !payment.confirmedAt || !iso(raw.reconciledAt) || raw.reconciledAt < payment.confirmedAt || (payment.reconciledAt !== null && raw.reconciledAt !== payment.reconciledAt)) return null;
  return { id: payment.id, hospitalId: payment.hospitalId, invoiceId: payment.invoiceId, amount: payment.amount, reconciledAt: raw.reconciledAt };
}
