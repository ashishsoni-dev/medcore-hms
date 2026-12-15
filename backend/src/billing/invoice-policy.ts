import type { CurrentUser, InvoiceStatus } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { permits } from '../auth/rbac-policy';

export type InvoicePermission =
  | 'GET /invoices'
  | 'GET /invoices/:id'
  | 'POST /invoices'
  | 'POST /invoices/:id/items'
  | 'POST /invoices/:id/finalize'
  | 'DELETE /invoices/:id/items/:itemId'
  | 'GET /invoices/:id/payments'
  | 'POST /invoices/:id/cash-payments';
export type InvoiceQuery = {
  page: number;
  limit: number;
  status: InvoiceStatus | null;
  id?: string;
  search?: string;
};
export type InvoiceLineInput = {
  source: 'CONSULTATION' | 'ROOM';
  sourceId: string;
  quantity: number;
};
export const MAX_INVOICE_PAISE = BigInt('99999999999999');
export const invoiceStatuses: readonly InvoiceStatus[] = [
  'DRAFT',
  'ISSUED',
  'PARTIALLY_PAID',
  'PAID',
  'VOID',
];
function object(
  raw: unknown,
  keys: string[],
  query = false,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const proto = Object.getPrototypeOf(raw),
    row = raw as Record<string, unknown>;
  return (proto === Object.prototype || (query && proto === null)) &&
    Object.keys(row).every((k) => keys.includes(k))
    ? row
    : null;
}
export function invoiceQuery(raw: unknown): InvoiceQuery | null {
  const r = object(raw, ['page', 'limit', 'status', 'search'], true);
  if (!r) return null;
  const n = (x: unknown, d: number, max: number) =>
    x === undefined
      ? d
      : typeof x === 'string' && /^[1-9]\d{0,5}$/.test(x) && Number(x) <= max
        ? Number(x)
        : null;
  const page = n(r.page, 1, 100000),
    limit = n(r.limit, 20, 100);
  if (
    page === null ||
    limit === null ||
    (r.search !== undefined && !validSearch(r.search)) ||
    (r.status !== undefined &&
      !invoiceStatuses.includes(r.status as InvoiceStatus))
  )
    return null;
  return {
    page,
    limit,
    status: r.status === undefined ? null : (r.status as InvoiceStatus),
    ...(typeof r.search === 'string' ? { search: r.search.trim() } : {}),
  };
}
function validSearch(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 120 &&
    !Array.from(value).some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || (n >= 127 && n <= 159);
    })
  );
}
export type BillingSelectionQuery =
  | { view: 'eligible-visits'; page: number; limit: number; search: string }
  | {
      view: 'available-room-charges';
      page: number;
      limit: number;
      invoiceId: string;
    };
export function billingSelectionQuery(
  raw: unknown,
): BillingSelectionQuery | null {
  const r = object(raw, ['view', 'page', 'limit', 'search', 'invoiceId'], true);
  if (!r) return null;
  const pagination = invoiceQuery({ page: r.page, limit: r.limit });
  if (!pagination) return null;
  const { page, limit } = pagination;
  if (
    r.view === 'eligible-visits' &&
    r.invoiceId === undefined &&
    (r.search === undefined || validSearch(r.search))
  )
    return {
      view: r.view,
      page,
      limit,
      search: typeof r.search === 'string' ? r.search.trim() : '',
    };
  if (
    r.view === 'available-room-charges' &&
    r.search === undefined &&
    isAuthId(r.invoiceId)
  )
    return { view: r.view, page, limit, invoiceId: r.invoiceId };
  return null;
}
export function invoiceInput(raw: unknown): { appointmentId: string } | null {
  const r = object(raw, ['appointmentId']);
  return r && isAuthId(r.appointmentId)
    ? { appointmentId: r.appointmentId }
    : null;
}
export function invoiceLineInput(raw: unknown): InvoiceLineInput | null {
  const r = object(raw, ['source', 'sourceId', 'quantity']);
  return r &&
    (r.source === 'CONSULTATION' || r.source === 'ROOM') &&
    isAuthId(r.sourceId) &&
    typeof r.quantity === 'number' &&
    Number.isSafeInteger(r.quantity) &&
    r.quantity > 0 &&
    r.quantity <= 2147483647
    ? { source: r.source, sourceId: r.sourceId, quantity: r.quantity }
    : null;
}
/** Explicit confirmation of the reviewed total, not a caller-supplied price. */
export function invoiceFinalizeInput(raw: unknown): { confirmed: true; expectedTotal: string } | null {
  const r = object(raw, ['confirmed', 'expectedTotal']);
  return r && r.confirmed === true && typeof r.expectedTotal === 'string' &&
    /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(r.expectedTotal)
    ? { confirmed: true, expectedTotal: r.expectedTotal }
    : null;
}
export function cashPaymentInput(raw: unknown): { amount: string; idempotencyKey: string } | null {
  const r = object(raw, ['amount', 'idempotencyKey']);
  return r && typeof r.amount === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(r.amount) && r.amount !== '0.00' && isAuthId(r.idempotencyKey)
    ? { amount: r.amount, idempotencyKey: r.idempotencyKey }
    : null;
}
export function paymentPageQuery(raw: unknown): { page: number; limit: number } | null {
  const r = object(raw, ['page', 'limit'], true);
  const parsed = r && invoiceQuery(r);
  return parsed ? { page: parsed.page, limit: parsed.limit } : null;
}
export function invoiceScope(
  actor: CurrentUser,
  permission: InvoicePermission,
): boolean {
  if (!isAuthId(actor.hospitalId) || !permits(actor, permission)) return false;
  if (actor.role === 'RECEPTIONIST' || actor.role === 'ACCOUNTANT') return true;
  return (
    permission.startsWith('GET ') &&
    ((actor.role === 'HOSPITAL_ADMIN' && permission !== 'GET /invoices/:id/payments') ||
      (actor.role === 'PATIENT' && isAuthId(actor.patientId)))
  );
}
export function paise(rate: string): bigint {
  if (!/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(rate))
    throw new Error('Invalid billing decimal');
  return BigInt(rate.replace('.', ''));
}
export function decimal(value: bigint): string {
  if (value < 0n || value > MAX_INVOICE_PAISE)
    throw new Error('Billing total outside supported precision');
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
}
