import type {
  BillingInvoice,
  BillingInvoiceSummary,
  BillingPayment,
  BillingRoomCandidate,
  BillingVisitCandidate,
  CurrentUser,
  InvoiceItem,
  InvoiceStatus,
} from '@medcore/types';
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const uuid = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const text = (x: unknown, max = 120): x is string =>
  typeof x === 'string' &&
  x.length > 0 &&
  x.length <= max &&
  !!x.trim() &&
  !Array.from(x).some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n <= 159);
  });
const date = (x: unknown): x is string =>
  typeof x === 'string' &&
  Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString() === x;
const money = (x: unknown): x is string =>
  typeof x === 'string' && /^(?:0|[1-9]\d{0,11})\.\d{2}$(?![\s\S])/.test(x);
const paise = (x: string) => BigInt(x.replace('.', ''));
const quantity = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x > 0 && x <= 2147483647;
export const invoiceStatuses: readonly InvoiceStatus[] = [
  'DRAFT',
  'ISSUED',
  'PARTIALLY_PAID',
  'PAID',
  'VOID',
];
export const billingSearch = (x: unknown): x is string =>
  typeof x === 'string' &&
  x.length <= 120 &&
  !Array.from(x).some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n <= 159);
  });
export function canWriteInvoice(
  user: CurrentUser,
  permission: 'POST /invoices' | 'POST /invoices/:id/items' | 'DELETE /invoices/:id/items/:itemId' | 'POST /invoices/:id/finalize' | 'POST /invoices/:id/cash-payments' = 'POST /invoices',
) {
  return (
    uuid(user.hospitalId) &&
    ['ACCOUNTANT', 'RECEPTIONIST'].includes(user.role) &&
    user.permissions.includes(permission)
  );
}
export function canReadInvoice(user: CurrentUser) {
  return (
    uuid(user.hospitalId) &&
    ['HOSPITAL_ADMIN', 'ACCOUNTANT', 'RECEPTIONIST', 'PATIENT'].includes(
      user.role,
    ) &&
    user.permissions.includes('GET /invoices') &&
    (user.role !== 'PATIENT' || uuid(user.patientId))
  );
}
export function invoiceSummaryProjection(
  x: unknown,
  user: CurrentUser,
  status?: InvoiceStatus,
): BillingInvoiceSummary | null {
  if (
    !canReadInvoice(user) ||
    !object(x) ||
    !uuid(x.id) ||
    !uuid(x.hospitalId) ||
    x.hospitalId !== user.hospitalId ||
    !invoiceStatuses.includes(x.status as InvoiceStatus) ||
    (status !== undefined && x.status !== status) ||
    x.currency !== 'INR' ||
    !money(x.total) ||
    !money(x.outstanding) ||
    paise(x.outstanding) > paise(x.total) ||
    !date(x.createdAt)
  )
    return null;
  if (
    (x.status === 'DRAFT' || x.status === 'VOID' || x.status === 'PAID') &&
    x.outstanding !== '0.00'
  )
    return null;
  if (user.role === 'HOSPITAL_ADMIN') {
    if (
      x.invoiceNumber !== null ||
      x.patientId !== null ||
      x.patientName !== null ||
      x.patientNumber !== null ||
      x.appointmentId !== null
    )
      return null;
  } else if (
    !text(x.invoiceNumber) ||
    !uuid(x.patientId) ||
    !text(x.patientName) ||
    !text(x.patientNumber) ||
    !uuid(x.appointmentId) ||
    (user.role === 'PATIENT' &&
      (x.patientId !== user.patientId || x.status === 'DRAFT'))
  )
    return null;
  return {
    id: x.id,
    hospitalId: x.hospitalId,
    status: x.status as InvoiceStatus,
    currency: x.currency,
    total: x.total,
    outstanding: x.outstanding,
    createdAt: x.createdAt,
    invoiceNumber: x.invoiceNumber as string | null,
    patientId: x.patientId as string | null,
    patientName: x.patientName as string | null,
    patientNumber: x.patientNumber as string | null,
    appointmentId: x.appointmentId as string | null,
  };
}
export function invoiceDetailProjection(
  x: unknown,
  user: CurrentUser,
  expectedId?: string,
): BillingInvoice | BillingInvoiceSummary | null {
  const base = invoiceSummaryProjection(x, user);
  if (
    !base ||
    (expectedId !== undefined && base.id !== expectedId) ||
    !object(x)
  )
    return null;
  if (user.role === 'HOSPITAL_ADMIN') return 'items' in x ? null : base;
  if (
    !base.patientId ||
    !base.appointmentId ||
    !base.invoiceNumber ||
    !base.patientName ||
    !base.patientNumber ||
    !Array.isArray(x.items)
  )
    return null;
  const items: InvoiceItem[] = [],
    ids = new Set<string>(),
    sources = new Set<string>();
  let total = BigInt(0);
  for (const l of x.items) {
    if (
      !object(l) ||
      !uuid(l.id) ||
      ids.has(l.id) ||
      !uuid(l.sourceId) ||
      !['CONSULTATION', 'ROOM', 'LAB', 'PHARMACY'].includes(
        l.source as string,
      ) ||
      !text(l.description, 1000) ||
      !quantity(l.quantity) ||
      !money(l.unitPrice) ||
      !money(l.amount) ||
      paise(l.unitPrice) * BigInt(l.quantity) !== paise(l.amount) ||
      (l.source === 'CONSULTATION' &&
        (l.quantity !== 1 || l.sourceId !== base.appointmentId))
    )
      return null;
    const key = `${l.source}:${l.sourceId}`;
    if (sources.has(key)) return null;
    ids.add(l.id);
    sources.add(key);
    total += paise(l.amount);
    items.push({
      id: l.id,
      source: l.source as InvoiceItem['source'],
      sourceId: l.sourceId,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      amount: l.amount,
    });
  }
  if (total !== paise(base.total)) return null;
  return {
    ...base,
    patientId: base.patientId,
    appointmentId: base.appointmentId,
    invoiceNumber: base.invoiceNumber,
    patientName: base.patientName,
    patientNumber: base.patientNumber,
    items,
  };
}
export function visitCandidateProjection(
  x: unknown,
  user: CurrentUser,
): BillingVisitCandidate | null {
  if (
    !canWriteInvoice(user) ||
    !object(x) ||
    !uuid(x.id) ||
    !uuid(x.hospitalId) ||
    x.hospitalId !== user.hospitalId ||
    !uuid(x.patientId) ||
    !text(x.patientName) ||
    !text(x.patientNumber) ||
    !text(x.doctorName) ||
    !date(x.startsAt) ||
    (x.status !== 'IN_PROGRESS' && x.status !== 'COMPLETED') ||
    !money(x.consultationFee)
  )
    return null;
  return {
    id: x.id,
    hospitalId: x.hospitalId,
    patientId: x.patientId,
    patientName: x.patientName,
    patientNumber: x.patientNumber,
    doctorName: x.doctorName,
    startsAt: x.startsAt,
    status: x.status,
    consultationFee: x.consultationFee,
  };
}
export function roomCandidateProjection(
  x: unknown,
  user: CurrentUser,
  invoice: BillingInvoice,
): BillingRoomCandidate | null {
  if (
    !canWriteInvoice(user, 'POST /invoices/:id/items') ||
    invoice.status !== 'DRAFT' ||
    invoice.hospitalId !== user.hospitalId ||
    !object(x) ||
    !uuid(x.id) ||
    !uuid(x.hospitalId) ||
    x.hospitalId !== user.hospitalId ||
    x.invoiceId !== invoice.id ||
    x.appointmentId !== invoice.appointmentId ||
    !date(x.admittedAt) ||
    !date(x.dischargedAt) ||
    !quantity(x.quantity) ||
    !money(x.unitPrice) ||
    !money(x.amount) ||
    invoice.items.some((l) => l.source === 'ROOM' && l.sourceId === x.id)
  )
    return null;
  const elapsed = Date.parse(x.dischargedAt) - Date.parse(x.admittedAt);
  if (
    elapsed <= 0 ||
    x.quantity !== Math.ceil(elapsed / 86400000) ||
    paise(x.unitPrice) * BigInt(x.quantity) !== paise(x.amount)
  )
    return null;
  return {
    id: x.id,
    hospitalId: x.hospitalId,
    invoiceId: invoice.id,
    appointmentId: invoice.appointmentId,
    admittedAt: x.admittedAt,
    dischargedAt: x.dischargedAt,
    quantity: x.quantity,
    unitPrice: x.unitPrice,
    amount: x.amount,
  };
}
/** Format already validated exact decimal strings without floating point. */
export function billingMoney(value: string) {
  const [whole, fraction] = value.split('.');
  return `₹${BigInt(whole).toLocaleString('en-IN')}.${fraction}`;
}

/** Billing actions use the same authenticated, tenant-scoped invoice projection. */
export function fullInvoice(raw: unknown, user: CurrentUser): BillingInvoice | null {
  const invoice = invoiceDetailProjection(raw, user);
  return invoice && 'items' in invoice ? invoice : null;
}
export function issuedInvoice(invoice: BillingInvoice) {
  return ['ISSUED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status);
}
export function canReadPayment(user: CurrentUser, invoice: BillingInvoice, permission: 'GET /invoices/:id/payments' | 'GET /invoices/:id/pdf' | 'GET /payments/:id/receipt') {
  return !!fullInvoice(invoice, user) && issuedInvoice(invoice) && user.permissions.includes(permission);
}
export function cashPaymentBody(invoice: BillingInvoice, amount: unknown, key: unknown, confirmed: boolean) {
  if (confirmed !== true || !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || !money(amount) || paise(amount) <= BigInt(0) || paise(amount) > paise(invoice.outstanding) || !uuid(key)) return null;
  return { amount, idempotencyKey: key };
}
export function paymentProjection(raw: unknown, invoice: BillingInvoice): BillingPayment | null {
  if (!object(raw) || !uuid(raw.id) || raw.hospitalId !== invoice.hospitalId || raw.invoiceId !== invoice.id || !money(raw.amount) || paise(raw.amount) <= BigInt(0) || !date(raw.createdAt) || raw.createdAt < invoice.createdAt || (raw.method !== 'CASH' && raw.method !== 'STRIPE' && raw.method !== 'RAZORPAY') || (raw.status !== 'PENDING' && raw.status !== 'SUCCEEDED' && raw.status !== 'FAILED' && raw.status !== 'CANCELLED')) return null;
  if (raw.status === 'SUCCEEDED' ? (!date(raw.confirmedAt) || raw.confirmedAt < raw.createdAt || paise(raw.amount) > paise(invoice.total)) : raw.confirmedAt !== null) return null;
  if (raw.simulated !== undefined && (raw.simulated !== true || raw.method === 'CASH')) return null;
  return { id: raw.id, hospitalId: invoice.hospitalId, invoiceId: invoice.id, method: raw.method, status: raw.status, amount: raw.amount, createdAt: raw.createdAt, confirmedAt: raw.confirmedAt as string | null, ...(raw.simulated === true ? { simulated:true as const } : {}) };
}
export function invoiceMutationProjection(raw: unknown, user: CurrentUser, invoice: BillingInvoice, removedId?: string): BillingInvoice | null {
  const saved = fullInvoice(raw, user);
  if (!saved || saved.id !== invoice.id || saved.patientId !== invoice.patientId || saved.appointmentId !== invoice.appointmentId || saved.invoiceNumber !== invoice.invoiceNumber || saved.createdAt !== invoice.createdAt) return null;
  const expectedItems = invoice.items.filter(i => i.id !== removedId);
  if (removedId) {
    if (!invoice.items.some(i => i.id === removedId && i.source === 'ROOM') || saved.status !== 'DRAFT' || saved.items.some(i => i.id === removedId)) return null;
    // Other department charges may have been added concurrently. Do not claim
    // an exact draft total based on stale client data; reload the server state.
    if (!expectedItems.every(i => saved.items.some(j => JSON.stringify(j) === JSON.stringify(i)))) return null;
  } else if (saved.status !== 'ISSUED' || saved.total !== invoice.total || saved.outstanding !== saved.total || saved.items.length !== expectedItems.length || !expectedItems.every(i => saved.items.some(j => JSON.stringify(j) === JSON.stringify(i)))) return null;
  return saved;
}
