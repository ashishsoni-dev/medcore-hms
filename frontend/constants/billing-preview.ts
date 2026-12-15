import type { Role } from '@medcore/types';
import {
  demoAppointments,
  demoDate,
  doctorById,
  patientById,
  dateLabel,
  type ClinicalQuery,
  type Tone,
} from './clinical-preview.ts';
import {
  demoAllocations,
  demoPrescriptions,
  demoRecords,
} from './care-preview.ts';
import { labOrders, labTests } from './service-preview.ts';

// Fixed, fictional snapshot. All amounts are integer paise. No actual financial operations.
export const billingRoles = [
  'ACCOUNTANT',
  'RECEPTIONIST',
  'HOSPITAL_ADMIN',
] as const satisfies readonly Role[];
export function resolveBillingRole(
  environment: string | undefined,
  requested: unknown,
): Role | null {
  if (environment !== 'development') return null;
  return requested === undefined
    ? 'ACCOUNTANT'
    : (billingRoles.find((role) => role === requested) ?? null);
}
export const money = (paise: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(paise / 100);
export type InvoiceStatus = 'Draft' | 'Issued' | 'Partially paid' | 'Paid';
export type Line = {
  id: string;
  source: 'Consultation' | 'Laboratory';
  sourceId: string;
  description: string;
  quantity: number;
  unitPaise: number;
};
export type Invoice = {
  id: string;
  appointment: string;
  patient: string;
  date: string;
  issued?: string;
  lines: Line[];
};
export type Payment = {
  id: string;
  invoice: string;
  method: 'Cash' | 'Stripe test example' | 'Razorpay test example';
  status: 'Recorded' | 'Failed' | 'Cancelled';
  amount: number;
  date: string;
  time: string;
  reconciled: boolean;
  reference?: string;
};
export type Claim = {
  id: string;
  invoice: string;
  provider: string;
  policy: string;
  requested: number;
  status: 'Submitted' | 'Draft' | 'Approved' | 'Rejected';
  approved?: number;
  date: string;
};
const visit = (id: string) => demoAppointments.find((v) => v.id === id)!;
const recordFor = (appointment: string) =>
  demoRecords.find((r) => r.appointment === appointment)!;
export const invoiceableVisits = demoAppointments.filter((v) =>
  ['Completed', 'In progress'].includes(v.status),
);
export function eligibleLines(appointment: string): Line[] {
  const v = invoiceableVisits.find((v) => v.id === appointment);
  if (!v) return [];
  const r = recordFor(v.id);
  const consult: Line = {
    id: `CONS-${v.id}`,
    source: 'Consultation',
    sourceId: v.id,
    description: 'Consultation',
    quantity: 1,
    unitPaise: Math.round(doctorById(v.doctor)!.fee * 100),
  };
  return [
    consult,
    ...labOrders
      .filter((o) => o.record === r.id && o.status === 'Approved')
      .flatMap((o) =>
        o.tests.map((id) => {
          const t = labTests.find((t) => t.id === id)!;
          return {
            id: `${o.id}-${id}`,
            source: 'Laboratory' as const,
            sourceId: `${o.id}/${id}`,
            description: t.name,
            quantity: 1,
            unitPaise: Math.round(t.fee * 100),
          };
        }),
      ),
  ];
}
function invoice(n: number, appointment: string, issued?: string): Invoice {
  const v = visit(appointment);
  return {
    id: `INV-DEMO-${n}`,
    appointment,
    patient: v.patient,
    date: v.date,
    issued,
    lines: eligibleLines(appointment),
  };
}
export const invoices: Invoice[] = [
  invoice(152, 'APT-DEMO-017', '2026-12-05'),
  invoice(153, 'APT-DEMO-018', '2026-12-07'),
  invoice(157, 'APT-DEMO-019', '2026-12-08'),
  invoice(154, 'APT-DEMO-001'),
  invoice(155, 'APT-DEMO-002'),
  invoice(156, 'APT-DEMO-004'),
];
export const payments: Payment[] = [
  {
    id: 'PAY-DEMO-001',
    invoice: 'INV-DEMO-152',
    method: 'Cash',
    status: 'Recorded',
    amount: 30000,
    date: demoDate,
    time: '09:10',
    reconciled: false,
    reference: 'RCT-DEMO-001',
  },
  {
    id: 'PAY-DEMO-002',
    invoice: 'INV-DEMO-153',
    method: 'Cash',
    status: 'Recorded',
    amount: 80000,
    date: demoDate,
    time: '09:30',
    reconciled: true,
    reference: 'RCT-DEMO-002',
  },
  {
    id: 'PAY-DEMO-003',
    invoice: 'INV-DEMO-152',
    method: 'Stripe test example',
    status: 'Failed',
    amount: 50000,
    date: demoDate,
    time: '09:40',
    reconciled: false,
  },
  {
    id: 'PAY-DEMO-004',
    invoice: 'INV-DEMO-152',
    method: 'Razorpay test example',
    status: 'Cancelled',
    amount: 50000,
    date: demoDate,
    time: '09:45',
    reconciled: false,
  },
];
export const claims: Claim[] = [
  {
    id: 'CLM-DEMO-031',
    invoice: 'INV-DEMO-152',
    provider: 'Example Health Cover',
    policy: 'DEMO-POL-001',
    requested: 50000,
    status: 'Submitted',
    date: demoDate,
  },
];
export const invoiceById = (id: string) => invoices.find((i) => i.id === id);
export const totalFor = (i: Invoice) =>
  i.lines.reduce((n, l) => n + l.quantity * l.unitPaise, 0);
export const paymentsFor = (i: Invoice) =>
  payments.filter((p) => p.invoice === i.id);
export const paidFor = (i: Invoice) =>
  paymentsFor(i)
    .filter((p) => p.status === 'Recorded')
    .reduce((n, p) => n + p.amount, 0);
export const outstandingFor = (i: Invoice) =>
  i.issued ? totalFor(i) - paidFor(i) : 0;
export const invoiceStatus = (i: Invoice): InvoiceStatus =>
  !i.issued
    ? 'Draft'
    : paidFor(i) === totalFor(i)
      ? 'Paid'
      : paidFor(i) > 0
        ? 'Partially paid'
        : 'Issued';
export const draftInvoices = invoices.filter((i) => !i.issued);
export const unpaidInvoices = invoices.filter((i) => outstandingFor(i) > 0);
export const pendingInvoices = invoices.filter(
  (i) => !i.issued || outstandingFor(i) > 0,
);
export const recordedPayments = payments.filter((p) => p.status === 'Recorded');
export const collectedToday = recordedPayments
  .filter((p) => p.date === demoDate)
  .reduce((n, p) => n + p.amount, 0);
export const outstandingTotal = unpaidInvoices.reduce(
  (n, i) => n + outstandingFor(i),
  0,
);
export const draftTotal = draftInvoices.reduce((n, i) => n + totalFor(i), 0);
export const pendingClaims = claims.filter((c) =>
  ['Draft', 'Submitted'].includes(c.status),
);
export const ownInvoices = invoices.filter(
  (i) => i.patient === 'DEMO-P-001' && !!i.issued,
);
export const ownOutstanding = ownInvoices.reduce(
  (n, i) => n + outstandingFor(i),
  0,
);
export const unbilledVisits = invoiceableVisits.filter(
  (v) => !invoices.some((i) => i.appointment === v.id),
);
export const reconciliationQueue = recordedPayments.filter(
  (p) => !p.reconciled,
);
export const billingTone = (status: string): Tone =>
  ['Paid', 'Recorded', 'Reconciled', 'Approved'].includes(status)
    ? 'success'
    : [
          'Partially paid',
          'Issued',
          'Submitted',
          'Awaiting reconciliation',
        ].includes(status)
      ? 'warning'
      : ['Failed', 'Rejected'].includes(status)
        ? 'danger'
        : 'neutral';
export function openSources(i: Invoice): string[] {
  const r = recordFor(i.appointment),
    out: string[] = [];
  if (visit(i.appointment).status !== 'Completed')
    out.push('Encounter not completed');
  if (demoAllocations.some((a) => a.record === r.id && !a.discharged))
    out.push('Active room allocation; final charge pending discharge');
  if (
    labOrders.some(
      (o) => o.record === r.id && !['Approved', 'Rejected'].includes(o.status),
    )
  )
    out.push('Laboratory work not finalized');
  if (
    demoPrescriptions.some((p) => p.record === r.id && p.status === 'Pending')
  )
    out.push('Prescription not fulfilled; no pharmacy charge');
  return out;
}
export type Field = {
  key: string;
  label: string;
  options?: { value: string; label: string }[];
  type?: 'number' | 'text' | 'textarea' | 'file';
  optional?: boolean;
  value?: string;
  max?: number;
  min?: number;
  step?: number;
};
export type BillingAction = {
  id: string;
  label: string;
  description: string;
  fields: Field[];
  target?: string;
  deferred?: boolean;
};
export type BillingDetail = { label: string; value: string };
export type BillingRow = {
  id: string;
  title: string;
  subtitle?: string;
  values: string[];
  status: string;
  category: string;
  details: BillingDetail[];
  actions: BillingAction[];
  lines?: Line[];
  totals?: BillingDetail[];
  receipt?: BillingDetail[];
  history?: BillingDetail[];
};
export type BillingTab = {
  id: string;
  label: string;
  title: string;
  description: string;
  columns: string[];
  rows: BillingRow[];
  actions: BillingAction[];
};
const d = (label: string, value: string): BillingDetail => ({ label, value });
const a = (
  id: string,
  label: string,
  description: string,
  fields: Field[] = [],
  target?: string,
  deferred = false,
): BillingAction => ({ id, label, description, fields, target, deferred });
const opt = (value: string, label = value) => ({ value, label });
const select = (
  key: string,
  label: string,
  options: Field['options'],
): Field => ({ key, label, options });
const amountField = (
  max: number,
  key = 'amount',
  label = 'Amount (INR)',
): Field => ({
  key,
  label,
  type: 'number',
  min: 0.01,
  max: max / 100,
  step: 0.01,
});
const note = (key: string, label: string, optional = false): Field => ({
  key,
  label,
  type: 'textarea',
  optional,
});
const tab = (
  id: string,
  label: string,
  title: string,
  description: string,
  columns: string[],
  rows: BillingRow[],
  actions: BillingAction[] = [],
): BillingTab => ({ id, label, title, description, columns, rows, actions });
const visitLabel = (id: string) =>
  `${id} · ${patientById(visit(id).patient)!.name} · ${dateLabel(visit(id).date)}`;
const invoiceLabel = (i: Invoice) =>
  `${i.id} · ${patientById(i.patient)!.name} · ${money(outstandingFor(i))} due`;
const createDraft = a(
  'create',
  'Create draft invoice',
  'Select a started or completed encounter without an existing invoice. Consultation charges are derived from the doctor fee.',
  [
    select(
      'appointment',
      'Eligible appointment',
      unbilledVisits.map((v) => opt(v.id, visitLabel(v.id))),
    ),
  ],
);
function invoiceRow(i: Invoice): BillingRow {
  const status = invoiceStatus(i),
    open = openSources(i),
    actions: BillingAction[] = [];
  if (!i.issued) {
    actions.push(
      a(
        'charges',
        'Review charge sources',
        `Consultation and approved laboratory charges derive from the existing records. No fulfilled prescription or discharged room charge is present. ${open.join('. ')}`,
        [],
        i.id,
        true,
      ),
    );
    const removable = i.lines.filter((l) => l.source !== 'Consultation');
    actions.push(
      a(
        'add-line',
        'Add eligible charge',
        'Every available charge source is already included. New charges must originate from an authorized service; arbitrary amounts are not permitted.',
        [],
        i.id,
        true,
      ),
    );
    if (removable.length)
      actions.push(
        a(
          'remove',
          'Review line removal',
          'Review removal of an authorized non-consultation line. No invoice will be changed.',
          [
            select(
              'line',
              'Line item',
              removable.map((l) =>
                opt(
                  l.id,
                  `${l.description} · ${money(l.quantity * l.unitPaise)}`,
                ),
              ),
            ),
            note('reason', 'Removal reason'),
          ],
          i.id,
        ),
      );
    actions.push(
      a(
        'finalize',
        'Review finalization',
        open.length
          ? `Finalization is unavailable in this snapshot: ${open.join('; ')}.`
          : 'Review server-calculated invoice total.',
        open.length
          ? []
          : [
              select('confirm', 'Confirm total', [
                opt('yes', money(totalFor(i))),
              ]),
            ],
        i.id,
        open.length > 0,
      ),
    );
  } else {
    if (outstandingFor(i) > 0)
      actions.push(
        a(
          'cash',
          'Record cash payment',
          'Review a cash amount against the issued invoice balance. This does not record a payment.',
          [amountField(outstandingFor(i))],
          i.id,
        ),
      );
    actions.push(
      a(
        'invoice-document',
        'Invoice document',
        'The line items and total are shown below. Actual invoice printing and private PDF downloads are Phase 3 features.',
        [],
        i.id,
        true,
      ),
    );
  }
  return {
    id: i.id,
    title: i.id,
    subtitle: patientById(i.patient)!.name,
    values: [
      dateLabel(i.date),
      money(totalFor(i)),
      i.issued ? money(outstandingFor(i)) : 'Not issued',
    ],
    status,
    category: doctorById(visit(i.appointment).doctor)!.department,
    details: [
      d('Patient reference', i.patient),
      d('Appointment', i.appointment),
      d('Department', doctorById(visit(i.appointment).doctor)!.department),
      d('Issued date', i.issued ? dateLabel(i.issued) : 'Not issued'),
      d(
        'Pending charge context',
        open.length ? open.join(' · ') : 'No open source in snapshot',
      ),
    ],
    lines: i.lines,
    totals: [
      d('Invoice total', money(totalFor(i))),
      d('Recorded cash', money(paidFor(i))),
      d('Outstanding', i.issued ? money(outstandingFor(i)) : 'Not issued'),
    ],
    history: [
      d('Draft created', dateLabel(i.date)),
      ...(i.issued ? [d('Issued', dateLabel(i.issued))] : []),
      ...paymentsFor(i).map((p) =>
        d(
          `${p.method} · ${p.status}`,
          `${dateLabel(p.date)} ${p.time} · ${money(p.amount)}`,
        ),
      ),
    ],
    actions,
  };
}
function paymentRow(p: Payment, accountant: boolean): BillingRow {
  const i = invoiceById(p.invoice)!,
    recorded = p.status === 'Recorded';
  return {
    id: p.id,
    title: p.id,
    subtitle: i.id,
    values: [
      patientById(i.patient)!.name,
      p.method,
      `${dateLabel(p.date)} · ${p.time}`,
      money(p.amount),
    ],
    status: p.status,
    category: p.method,
    details: [
      d('Invoice', p.invoice),
      d('Payment method', p.method),
      d('Amount', money(p.amount)),
      d('Balance effect', recorded ? money(p.amount) : 'None'),
      d(
        'Verification',
        recorded
          ? 'Fictional authorized cash record'
          : 'Illustrative attempt only; no provider contacted',
      ),
      d(
        'Reconciliation',
        recorded
          ? p.reconciled
            ? 'Reconciled'
            : 'Awaiting reconciliation'
          : 'Not applicable',
      ),
    ],
    receipt: recorded
      ? [
          d('Fictional receipt', p.reference!),
          d('Invoice', i.id),
          d('Paid amount', money(p.amount)),
          d('Recorded at', `${dateLabel(p.date)} ${p.time} IST`),
          d('Method', 'Cash'),
          d('Remaining invoice balance', money(outstandingFor(i))),
        ]
      : undefined,
    actions: [
      ...(recorded
        ? [
            a(
              'receipt',
              'Receipt document',
              'The receipt preview below is fictional. No official receipt or PDF is issued in Phase 1.',
              [],
              p.id,
              true,
            ),
          ]
        : []),
      ...(accountant && recorded && !p.reconciled
        ? [
            a(
              'reconcile',
              'Review reconciliation',
              'Compare the recorded cash payment with a fictional ledger reference.',
              [note('reference', 'Ledger reference / review note')],
              p.id,
            ),
          ]
        : []),
    ],
  };
}
function claimRow(c: Claim): BillingRow {
  const i = invoiceById(c.invoice)!;
  return {
    id: c.id,
    title: c.id,
    subtitle: c.invoice,
    values: [
      patientById(i.patient)!.name,
      c.provider,
      money(c.requested),
      c.approved === undefined ? 'Not decided' : money(c.approved),
    ],
    status: c.status,
    category: c.provider,
    details: [
      d('Invoice', c.invoice),
      d('Fictional policy', c.policy),
      d('Submitted', dateLabel(c.date)),
      d('Supporting documents', 'None uploaded in preview'),
      d(
        'Approved amount',
        c.approved === undefined ? 'Not decided' : money(c.approved),
      ),
      d('Outstanding balance', money(outstandingFor(i))),
      d(
        'Settlement',
        'Approval alone is not a payment; no claim funds received',
      ),
    ],
    actions:
      c.status === 'Submitted'
        ? [
            a(
              'claim-review',
              'Review claim decision',
              'Review an internal TPA decision; no external insurer is contacted.',
              [
                select('decision', 'Decision', [opt('Approve'), opt('Reject')]),
                {
                  ...amountField(
                    c.requested,
                    'approved',
                    'Approved amount (INR)',
                  ),
                  optional: true,
                },
                note('reason', 'Review note'),
              ],
              c.id,
            ),
            a(
              'claim-file',
              'Review supporting document',
              'Check a fictional PDF before future private upload.',
              [{ key: 'attachment', label: 'Fictional PDF', type: 'file' }],
              c.id,
            ),
          ]
        : [],
  };
}
const financeMetrics = [
  {
    label: 'Collected today',
    value: money(collectedToday),
    detail: 'Fictional recorded cash',
  },
  {
    label: 'Outstanding balance',
    value: money(outstandingTotal),
    detail: 'Issued invoices only',
  },
  {
    label: 'Draft invoices',
    value: String(draftInvoices.length),
    detail: `${money(draftTotal)} not yet issued`,
  },
  {
    label: 'Pending claims',
    value: String(pendingClaims.length),
    detail: 'Internal TPA review',
  },
];
export const billingMetricsFor = (role: Role) =>
  role === 'RECEPTIONIST'
    ? [
        ...financeMetrics.slice(0, 3),
        {
          label: 'Unbilled encounters',
          value: String(unbilledVisits.length),
          detail: 'Eligible for draft creation',
        },
      ]
    : financeMetrics;
function billingTabs(role: Role): BillingTab[] {
  if (role === 'HOSPITAL_ADMIN') {
    const statuses: InvoiceStatus[] = [
      'Draft',
      'Issued',
      'Partially paid',
      'Paid',
    ];
    const rows = statuses.map((s) => {
      const items = invoices.filter((i) => invoiceStatus(i) === s);
      return {
        id: s,
        title: s,
        values: [
          String(items.length),
          money(items.reduce((n, i) => n + totalFor(i), 0)),
          s === 'Draft'
            ? 'Not issued'
            : money(items.reduce((n, i) => n + outstandingFor(i), 0)),
        ],
        status: s,
        category: 'Invoice summary',
        details: [],
        actions: [],
      };
    });
    return [
      tab(
        'summary',
        'Billing summary',
        'Hospital billing overview',
        'Aggregate totals only. Patient identities, transaction details, claims and payment actions are not available to this role.',
        ['Invoices', 'Total', 'Outstanding'],
        rows,
      ),
    ];
  }
  const acct = role === 'ACCOUNTANT';
  const cash = a(
    'cash-select',
    'Record cash payment',
    'Choose an issued invoice with an outstanding balance. No payment will be recorded.',
    [
      select(
        'invoice',
        'Invoice',
        unpaidInvoices.map((i) => opt(i.id, invoiceLabel(i))),
      ),
      amountField(Math.max(0, ...unpaidInvoices.map(outstandingFor))),
    ],
  );
  const tabs = [
    tab(
      'invoices',
      'Invoices',
      'Invoice management',
      'One invoice per encounter. Draft totals are not payable until issued.',
      ['Visit date', 'Total', 'Outstanding'],
      invoices.map(invoiceRow),
      [
        ...(unbilledVisits.length ? [createDraft] : []),
        ...(unpaidInvoices.length ? [cash] : []),
      ],
    ),
    tab(
      'payments',
      'Payments',
      'Payment history & receipts',
      'Only recorded fictional cash affects invoice balances. Online examples are unsuccessful simulations.',
      ['Patient', 'Method', 'Date / time', 'Amount'],
      payments.map((p) => paymentRow(p, acct)),
      unpaidInvoices.length ? [cash] : [],
    ),
  ];
  if (acct) {
    const available = unpaidInvoices.filter(
      (i) => !claims.some((c) => c.invoice === i.id && c.status !== 'Rejected'),
    );
    const createClaim = a(
      'claim-create',
      'Create insurance claim',
      'Choose an eligible issued invoice and enter fictional insurance information.',
      [
        select(
          'invoice',
          'Invoice',
          available.map((i) => opt(i.id, invoiceLabel(i))),
        ),
        { key: 'provider', label: 'Fictional insurance provider' },
        { key: 'policy', label: 'Fictional policy reference' },
        amountField(Math.max(0, ...available.map(outstandingFor))),
      ],
    );
    tabs.push(
      tab(
        'claims',
        'Insurance claims',
        'Insurance / TPA workflow',
        'Internal claim review only. Approval does not mark an invoice paid.',
        ['Patient', 'Provider', 'Requested', 'Approved'],
        claims.map(claimRow),
        available.length
          ? [createClaim]
          : [
              a(
                'claim-unavailable',
                'Create insurance claim',
                'No other issued invoice has an eligible outstanding balance without an existing claim in this snapshot.',
                [],
                undefined,
                true,
              ),
            ],
      ),
      tab(
        'reconciliation',
        'Reconciliation',
        'Recorded payment reconciliation',
        'Review recorded cash against the fictional ledger. Failed and cancelled attempts never enter this queue.',
        ['Patient', 'Method', 'Date / time', 'Amount'],
        recordedPayments.map((p) => ({
          ...paymentRow(p, true),
          status: p.reconciled ? 'Reconciled' : 'Awaiting reconciliation',
        })),
      ),
    );
  }
  return tabs;
}
export function buildBillingState(role: Role, query: ClinicalQuery) {
  if (!billingRoles.some((r) => r === role))
    throw new Error('Preview role is not permitted');
  const scalar = (v: unknown) => (typeof v === 'string' ? v : '');
  const tabs = billingTabs(role),
    current = tabs.find((t) => t.id === scalar(query.tab)) ?? tabs[0];
  const statuses = [...new Set(current.rows.map((r) => r.status))],
    categories = [...new Set(current.rows.map((r) => r.category))];
  const q = scalar(query.q).trim().slice(0, 100),
    status = statuses.includes(scalar(query.status))
      ? scalar(query.status)
      : '',
    category = categories.includes(scalar(query.category))
      ? scalar(query.category)
      : '';
  const rows = current.rows.filter(
    (r) =>
      (!status || r.status === status) &&
      (!category || r.category === category) &&
      [r.id, r.title, r.subtitle ?? '', ...r.values]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  const pageSize = 4,
    pageCount = Math.max(1, Math.ceil(rows.length / pageSize)),
    raw = Number(scalar(query.page)),
    page = Math.min(
      pageCount,
      Math.max(1, Number.isSafeInteger(raw) ? raw : 1),
    );
  const selected =
    role === 'HOSPITAL_ADMIN'
      ? undefined
      : rows.find((r) => r.id === scalar(query.item));
  return {
    role,
    route: '/billing' as const,
    tab: {
      id: current.id,
      label: current.label,
      title: current.title,
      description: current.description,
      columns: current.columns,
      actions: current.actions,
    },
    tabs: tabs.map((t) => ({ id: t.id, label: t.label, count: t.rows.length })),
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    selected,
    metrics: billingMetricsFor(role),
    q,
    status,
    category,
    statuses,
    categories,
    page,
    pageCount,
    pageSize,
    total: rows.length,
    state: ['loading', 'empty', 'error'].includes(scalar(query.state))
      ? scalar(query.state)
      : '',
  };
}
export type BillingState = ReturnType<typeof buildBillingState>;
