import {
  claims,
  invoiceById,
  invoiceStatus,
  invoices,
  money,
  openSources,
  outstandingFor,
  payments,
  totalFor,
  unbilledVisits,
  eligibleLines,
  type BillingAction,
} from '../constants/billing-preview.ts';

// Accept decimal currency without floating-point multiplication or exponential notation.
export function parsePaise(raw: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const n = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
type FileMetadata = { name: string; size: number; type: string };
type Review = { error: string | null; message: string };
const reject = (error: string): Review => ({ error, message: '' });
const ok = (message: string): Review => ({
  error: null,
  message: `${message} Preview only; nothing was saved or sent.`,
});
export function reviewBillingAction(
  action: BillingAction,
  values: Record<string, string>,
  file?: FileMetadata,
): Review {
  if (action.deferred)
    return reject('This workflow is not available in this snapshot.');
  const val = (k: string) =>
    typeof values[k] === 'string' ? values[k].trim() : '';
  for (const f of action.fields) {
    if (f.type === 'file') continue;
    const v = val(f.key);
    if (!v && !f.optional) return reject(`${f.label} is required.`);
    if (v.length > 1000) return reject(`${f.label} is too long.`);
    if (v && f.options && !f.options.some((o) => o.value === v))
      return reject(`Invalid ${f.label}.`);
  }
  if (action.id === 'create') {
    const appointment = unbilledVisits.find((v) => v.id === val('appointment'));
    if (!appointment || invoices.some((i) => i.appointment === appointment.id))
      return reject('Choose an unbilled eligible appointment.');
    const total = eligibleLines(appointment.id).reduce(
      (n, l) => n + l.unitPaise * l.quantity,
      0,
    );
    return ok(`Draft total would be ${money(total)}.`);
  }
  if (action.id === 'cash' || action.id === 'cash-select') {
    const invoice = invoiceById(action.target ?? val('invoice')),
      amount = parsePaise(val('amount'));
    if (!invoice || !invoice.issued || !outstandingFor(invoice))
      return reject('Choose an issued invoice with a positive balance.');
    if (amount === null || amount > outstandingFor(invoice))
      return reject(
        'Enter a positive amount, at most the outstanding balance, with up to two decimal places.',
      );
    return ok(
      `Cash review: ${money(amount)}; remaining balance would be ${money(outstandingFor(invoice) - amount)}.`,
    );
  }
  if (action.id === 'remove') {
    const invoice = invoiceById(action.target ?? ''),
      line = invoice?.lines.find((l) => l.id === val('line'));
    if (
      !invoice ||
      invoice.issued ||
      !line ||
      line.source === 'Consultation' ||
      !val('reason')
    )
      return reject('Choose an authorized draft line and give a reason.');
    return ok(
      `Revised draft total would be ${money(totalFor(invoice) - line.quantity * line.unitPaise)}.`,
    );
  }
  if (action.id === 'finalize') {
    const invoice = invoiceById(action.target ?? '');
    if (
      !invoice ||
      invoiceStatus(invoice) !== 'Draft' ||
      openSources(invoice).length ||
      val('confirm') !== 'yes'
    )
      return reject('The draft is not eligible for finalization.');
    return ok(`Review issued total ${money(totalFor(invoice))}.`);
  }
  if (action.id === 'reconcile') {
    const p = payments.find((p) => p.id === action.target);
    if (!p || p.status !== 'Recorded' || p.reconciled || !val('reference'))
      return reject(
        'Choose an unreconciled recorded payment and enter a review reference.',
      );
    return ok('Reconciliation review is valid.');
  }
  if (action.id === 'claim-create') {
    const invoice = invoiceById(val('invoice')),
      amount = parsePaise(val('amount'));
    if (
      !invoice?.issued ||
      !amount ||
      amount > outstandingFor(invoice) ||
      claims.some((c) => c.invoice === invoice.id && c.status !== 'Rejected') ||
      !val('provider') ||
      !val('policy')
    )
      return reject(
        'Choose an eligible issued invoice, fictional policy details and an amount within its balance.',
      );
    return ok(`Claim request would be ${money(amount)}.`);
  }
  if (action.id === 'claim-review') {
    const c = claims.find((c) => c.id === action.target),
      approved = parsePaise(val('approved'));
    if (!c || c.status !== 'Submitted' || !val('reason'))
      return reject('Choose a submitted claim and enter a review note.');
    if (val('decision') === 'Approve') {
      if (
        approved === null ||
        approved > c.requested ||
        approved > outstandingFor(invoiceById(c.invoice)!)
      )
        return reject(
          'Approved amount must be positive and within the claim and outstanding balance.',
        );
      return ok(
        `Approval review: ${money(approved)}. Approval is not payment.`,
      );
    }
    if (val('decision') !== 'Reject' || val('approved'))
      return reject('A rejected claim must not include an approved amount.');
    return ok('Rejection review is valid.');
  }
  if (action.id === 'claim-file') {
    if (
      !claims.some((c) => c.id === action.target) ||
      !file ||
      file.type !== 'application/pdf' ||
      !file.name.toLowerCase().endsWith('.pdf') ||
      file.size < 1 ||
      file.size > 5 * 1024 * 1024
    )
      return reject('Select a fictional PDF up to 5 MiB.');
    return ok(
      'PDF metadata passed preview validation. File contents were not uploaded or verified.',
    );
  }
  return reject('Unknown preview action.');
}
