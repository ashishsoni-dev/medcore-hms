import type { Role } from '@medcore/types';
import {
  demoMedicines,
  demoPrescriptions,
  demoRecords,
} from './care-preview.ts';
import {
  ageAt,
  clock,
  dateLabel,
  dayOffset,
  demoDate,
  doctorById,
  patientById,
  type ClinicalQuery,
  type Tone,
} from './clinical-preview.ts';

// Fictional snapshot only. Never use these fixtures for real healthcare, authentication or authorization.
export type ServiceRoute = '/laboratory' | '/pharmacy';
export const serviceRoles = {
  '/laboratory': 'LAB_TECHNICIAN',
  '/pharmacy': 'PHARMACIST',
} as const;
export function resolveServiceRole(
  environment: string | undefined,
  route: ServiceRoute,
  requested: unknown,
): Role | null {
  return environment === 'development' &&
    (requested === undefined || requested === serviceRoles[route])
    ? serviceRoles[route]
    : null;
}
export type LabStatus =
  | 'Ordered'
  | 'Sample collected'
  | 'Processing'
  | 'Awaiting approval'
  | 'Approved'
  | 'Rejected';
export type LabParameter = {
  name: string;
  unit: string;
  lower: number;
  upper: number;
  femaleLower?: number;
  femaleUpper?: number;
};
export const labTests = [
  {
    id: 'TEST-01',
    name: 'Complete blood count',
    category: 'Haematology',
    fee: 350,
    parameters: [
      {
        name: 'Haemoglobin',
        unit: 'g/dL',
        lower: 13,
        upper: 17,
        femaleLower: 12,
        femaleUpper: 15.5,
      },
      { name: 'White blood cells', unit: '10^9/L', lower: 4, upper: 10 },
      { name: 'Platelets', unit: '10^9/L', lower: 150, upper: 450 },
    ],
  },
  {
    id: 'TEST-02',
    name: 'Blood glucose',
    category: 'Biochemistry',
    fee: 150,
    parameters: [
      { name: 'Glucose (demo)', unit: 'mg/dL', lower: 70, upper: 100 },
    ],
  },
  {
    id: 'TEST-03',
    name: 'Thyroid profile',
    category: 'Biochemistry',
    fee: 450,
    parameters: [{ name: 'TSH (demo)', unit: 'mIU/L', lower: 0.4, upper: 4 }],
  },
] satisfies {
  id: string;
  name: string;
  category: string;
  fee: number;
  parameters: LabParameter[];
}[];
const testById = (id: string) => labTests.find((t) => t.id === id)!;
const recordById = (id: string) => demoRecords.find((r) => r.id === id)!;
const inr = (n: number) =>
  `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}`;
export const referenceRange = (p: LabParameter, sex: string) => ({
  lower: sex === 'Female' ? (p.femaleLower ?? p.lower) : p.lower,
  upper: sex === 'Female' ? (p.femaleUpper ?? p.upper) : p.upper,
});
export const resultFlag = (value: number, p: LabParameter, sex: string) => {
  const r = referenceRange(p, sex);
  return value < r.lower
    ? 'Low'
    : value > r.upper
      ? 'High'
      : 'Within demo range';
};
export type LabOrder = {
  id: string;
  record: string;
  patient: string;
  doctor: string;
  date: string;
  minute: number;
  tests: string[];
  status: LabStatus;
  collected?: string;
  processed?: string;
  reviewed?: string;
  values: Record<string, number[]>;
  attachment?: string;
  reason?: string;
};
const order = (
  n: number,
  record: string,
  minute: number,
  tests: string[],
  status: LabStatus,
  extra: Partial<LabOrder> = {},
): LabOrder => {
  const r = recordById(record);
  return {
    id: `LAB-DEMO-${n}`,
    record,
    patient: r.patient,
    doctor: r.doctor,
    date: r.date,
    minute,
    tests,
    status,
    values: {},
    ...extra,
  };
};
export const labOrders: LabOrder[] = [
  order(241, 'MR-DEMO-001', 550, ['TEST-01', 'TEST-02'], 'Approved', {
    collected: '2026-12-07 09:20',
    processed: '2026-12-07 10:15',
    reviewed: '2026-12-07 11:00',
    values: { 'TEST-01': [14.2, 6.8, 145], 'TEST-02': [92] },
    attachment: 'Demo report PDF (not generated)',
  }),
  order(242, 'MR-DEMO-002', 580, ['TEST-02'], 'Processing', {
    collected: '2026-12-08 09:50',
  }),
  order(243, 'MR-DEMO-004', 580, ['TEST-03'], 'Awaiting approval', {
    collected: '2026-12-09 09:50',
    processed: '2026-12-09 10:05',
    values: { 'TEST-03': [4.4] },
  }),
  order(244, 'MR-DEMO-005', 610, ['TEST-01'], 'Ordered'),
  order(245, 'MR-DEMO-002', 585, ['TEST-01'], 'Sample collected', {
    collected: '2026-12-08 10:00',
  }),
  order(246, 'MR-DEMO-001', 555, ['TEST-03'], 'Rejected', {
    collected: '2026-12-07 09:25',
    processed: '2026-12-07 10:20',
    reviewed: '2026-12-07 11:05',
    values: { 'TEST-03': [2.1] },
    reason: 'Fictional sample quality review required.',
  }),
];
export const activeLabOrders = labOrders.filter(
  (o) => !['Approved', 'Rejected'].includes(o.status),
);
export const pendingLabReview = labOrders.filter(
  (o) => o.status === 'Awaiting approval',
);
export const approvedLabOrders = labOrders.filter(
  (o) => o.status === 'Approved',
);
export const ownLabReports = approvedLabOrders.filter(
  (o) => o.patient === 'DEMO-P-001',
);
export const doctorLabOrders = labOrders.filter((o) => o.doctor === 'DOC-01');
export const labTestsToday = labOrders
  .filter((o) => o.date === demoDate)
  .reduce((n, o) => n + o.tests.length, 0);
export const labOrderLabel = (o: LabOrder) =>
  o.tests.map((t) => testById(t).name).join(', ');

export const medicineCatalogue = demoMedicines.map((name, i) => ({
  id: `MED-0${i + 1}`,
  name,
  form: 'Tablet',
  category: ['Example category A', 'Example category B', 'Example category A'][
    i
  ],
  reorder: [20, 15, 10][i],
}));
export type Batch = {
  id: string;
  medicine: string;
  manufactured: string;
  received: string;
  expires: string;
  quantity: number;
  unitCost: number;
  mrp: number;
  quarantined: boolean;
};
export const batches: Batch[] = [
  {
    id: 'DEMO-011',
    medicine: demoMedicines[0],
    manufactured: '2026-07-01',
    received: '2026-09-01',
    expires: '2027-06-15',
    quantity: 5,
    unitCost: 4,
    mrp: 6,
    quarantined: false,
  },
  {
    id: 'DEMO-012',
    medicine: demoMedicines[0],
    manufactured: '2026-08-01',
    received: '2026-10-01',
    expires: '2027-08-20',
    quantity: 3,
    unitCost: 5,
    mrp: 7,
    quarantined: false,
  },
  {
    id: 'DEMO-013',
    medicine: demoMedicines[1],
    manufactured: '2026-06-01',
    received: '2026-08-01',
    expires: '2026-12-20',
    quantity: 18,
    unitCost: 3,
    mrp: 5,
    quarantined: false,
  },
  {
    id: 'DEMO-014',
    medicine: demoMedicines[2],
    manufactured: '2026-06-01',
    received: '2026-09-01',
    expires: '2026-12-01',
    quantity: 4,
    unitCost: 4,
    mrp: 6,
    quarantined: true,
  },
  {
    id: 'DEMO-015',
    medicine: demoMedicines[2],
    manufactured: '2026-09-01',
    received: '2026-11-01',
    expires: '2027-09-01',
    quantity: 6,
    unitCost: 4,
    mrp: 6,
    quarantined: false,
  },
];
export const expired = (b: Batch) => b.expires < demoDate;
export const availableBatch = (b: Batch) =>
  !b.quarantined && !expired(b) && b.quantity > 0;
export const soon = (b: Batch) =>
  !b.quarantined && !expired(b) && b.expires <= dayOffset(demoDate, 30);
export const batchStatus = (b: Batch) =>
  b.quarantined
    ? 'Quarantined'
    : expired(b)
      ? 'Expired'
      : b.quantity === 0
        ? 'Out of stock'
        : soon(b)
          ? 'Expiring soon'
          : 'In stock';
export const stockFor = (medicine: string) =>
  batches
    .filter((b) => b.medicine === medicine && availableBatch(b))
    .reduce((n, b) => n + b.quantity, 0);
export const lowStock = medicineCatalogue.filter(
  (m) => stockFor(m.name) < m.reorder,
);
export const expiryAlerts = batches.filter(
  (b) => soon(b) || expired(b) || b.quarantined,
);
export const stockMovements = batches.map((b) => ({
  id: `MOVE-${b.id}`,
  batch: b.id,
  medicine: b.medicine,
  date: b.received,
  quantity: b.quantity,
  reason: 'Receipt',
}));
export const pendingPrescriptions = demoPrescriptions.filter(
  (p) => p.status === 'Pending',
);
export function planFifo(
  medicine: string,
  quantity: number,
  stock: readonly Batch[] = batches,
) {
  if (
    !medicineCatalogue.some((m) => m.name === medicine) ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  )
    return null;
  let left = quantity;
  const allocations: {
    batch: string;
    quantity: number;
    unitPrice: number;
    amount: number;
  }[] = [];
  const eligible = stock
    .filter((b) => b.medicine === medicine && availableBatch(b))
    .sort(
      (a, b) =>
        a.received.localeCompare(b.received) || a.id.localeCompare(b.id),
    );
  for (const b of eligible) {
    if (!left) break;
    const take = Math.min(b.quantity, left);
    allocations.push({
      batch: b.id,
      quantity: take,
      unitPrice: b.mrp,
      amount: take * b.mrp,
    });
    left -= take;
  }
  return left === 0 ? allocations : null;
}
export type ServiceField = {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'textarea' | 'date' | 'file';
  options?: string[];
  value?: string;
  optional?: boolean;
  step?: number;
  min?: number;
};
export type ServiceAction = {
  id: string;
  label: string;
  description: string;
  fields: ServiceField[];
  kind?: 'lab-results' | 'batch' | 'stock' | 'fifo' | 'catalogue' | 'test';
  testParams?: { key: string; parameter: LabParameter; sex: string }[];
  batch?: Batch;
  medicines?: string[];
  existing?: string[];
  deferred?: boolean;
};
export type ServiceDetail = { label: string; value: string };
export type ServiceRow = {
  id: string;
  title: string;
  subtitle?: string;
  values: string[];
  status: string;
  category: string;
  categories?: string[];
  details: ServiceDetail[];
  actions: ServiceAction[];
  results?: {
    name: string;
    value: string;
    unit: string;
    range: string;
    flag: string;
  }[];
};
export type ServiceTab = {
  id: string;
  label: string;
  title: string;
  description: string;
  columns: string[];
  rows: ServiceRow[];
  actions: ServiceAction[];
};
const fld = (
  key: string,
  label: string,
  type: ServiceField['type'] = 'text',
  value = '',
  optional = false,
): ServiceField => ({ key, label, type, value, optional });
const choose = (
  key: string,
  label: string,
  options: string[],
  value = '',
): ServiceField => ({ ...fld(key, label, 'select', value), options });
const num = (
  key: string,
  label: string,
  value = '',
  step = 1,
  min = 0,
): ServiceField => ({ ...fld(key, label, 'number', value), step, min });
const act = (
  id: string,
  label: string,
  description: string,
  fields: ServiceField[] = [],
  extra: Partial<ServiceAction> = {},
): ServiceAction => ({ id, label, description, fields, ...extra });
const detail = (label: string, value: string): ServiceDetail => ({
  label,
  value,
});
const tab = (
  id: string,
  label: string,
  title: string,
  description: string,
  columns: string[],
  rows: ServiceRow[],
  actions: ServiceAction[] = [],
): ServiceTab => ({ id, label, title, description, columns, rows, actions });
export const serviceTone = (s: string): Tone =>
  ['Approved', 'In stock', 'Active', 'Within demo range', 'Recorded'].includes(
    s,
  )
    ? 'success'
    : [
          'Rejected',
          'Expired',
          'Quarantined',
          'Out of stock',
          'High',
          'Low',
        ].includes(s)
      ? 'danger'
      : [
            'Awaiting approval',
            'Ordered',
            'Expiring soon',
            'Low stock',
            'Pending',
          ].includes(s)
        ? 'warning'
        : ['Processing', 'Sample collected', 'Verified'].includes(s)
          ? 'info'
          : 'neutral';
const approvalAction = (o: LabOrder) =>
  act(
    'review',
    'Review report',
    `Review ${o.id} with the fictional senior approval permission.`,
    [
      choose('decision', 'Decision', ['Approve', 'Reject']),
      fld('reason', 'Review note', 'textarea', '', true),
    ],
  );
function labRow(o: LabOrder, senior: boolean): ServiceRow {
  const p = patientById(o.patient)!,
    tests = o.tests.map(testById),
    actions: ServiceAction[] = [];
  const params = tests.flatMap((t) =>
    t.parameters.map((parameter, i) => ({
      key: `${t.id}-${i}`,
      parameter,
      sex: p.sex,
    })),
  );
  if (o.status === 'Ordered')
    actions.push(
      act(
        'collect',
        'Record collection',
        'Review the sample collection transition.',
        [fld('sample', 'Sample reference')],
      ),
    );
  if (o.status === 'Sample collected')
    actions.push(
      act(
        'process',
        'Start processing',
        'Review the transition to processing.',
      ),
    );
  if (['Sample collected', 'Processing', 'Rejected'].includes(o.status)) {
    actions.push(
      act(
        'results',
        'Enter results / upload',
        'Enter fictional structured results or attach a sample PDF. Numeric flags use example ranges only.',
        [
          ...params.map((x) => ({
            ...num(
              x.key,
              `${x.parameter.name} (${x.parameter.unit})`,
              '',
              0.01,
              0,
            ),
            optional: true,
          })),
          fld('file', 'PDF attachment', 'file', '', true),
          choose('intent', 'Review action', [
            'Save draft',
            'Submit for review',
          ]),
        ],
        { kind: 'lab-results', testParams: params },
      ),
    );
  }
  if (o.status === 'Awaiting approval' && senior)
    actions.push(approvalAction(o));
  if (o.status === 'Approved')
    actions.push(
      act(
        'report',
        'Download approved report',
        'Report generation and authorized download will be implemented in Phase 3.',
        [],
        { deferred: true },
      ),
    );
  const results = tests.flatMap((t) =>
    t.parameters.map((parameter, i) => {
      const value = o.values[t.id]?.[i],
        r = referenceRange(parameter, p.sex);
      return {
        name: parameter.name,
        value: value === undefined ? 'Not entered' : String(value),
        unit: parameter.unit,
        range: `${r.lower}–${r.upper}`,
        flag:
          value === undefined
            ? 'Not entered'
            : resultFlag(value, parameter, p.sex),
      };
    }),
  );
  return {
    id: o.id,
    title: o.id,
    subtitle: labOrderLabel(o),
    values: [
      p.name,
      doctorById(o.doctor)!.name,
      `${dateLabel(o.date)} · ${clock(o.minute)}`,
    ],
    status: o.status,
    category: tests[0].category,
    categories: [...new Set(tests.map((t) => t.category))],
    details: [
      detail('Patient', p.name),
      detail('Ordering doctor', doctorById(o.doctor)!.name),
      detail('Patient reference', p.id),
      detail('Age / sex', `${ageAt(p.dob)} years · ${p.sex}`),
      detail('Encounter', o.record),
      detail('Tests', labOrderLabel(o)),
      detail('Order charges', inr(tests.reduce((n, t) => n + t.fee, 0))),
      detail('Collected', o.collected ?? 'Pending'),
      detail('Result entered', o.processed ?? 'Not recorded'),
      detail('Reviewed', o.reviewed ?? 'Not reviewed'),
      detail('Report attachment', o.attachment ?? 'None'),
      detail(
        'Patient visibility',
        o.status === 'Approved' ? 'Approved / released' : 'Not released',
      ),
      ...(o.reason ? [detail('Review note', o.reason)] : []),
    ],
    actions,
    results,
  };
}
const addTest = act(
  'add-test',
  'Add test',
  'Review a catalogue test and one example reference range.',
  [
    fld('name', 'Test name'),
    fld('category', 'Category'),
    num('fee', 'Charge (₹)', '', 0.01),
    fld('parameter', 'Parameter'),
    fld('unit', 'Unit'),
    num('lower', 'Lower bound', '', 0.01),
    num('upper', 'Upper bound', '', 0.01),
    choose('sex', 'Applies to', ['All adults', 'Male adults', 'Female adults']),
  ],
  { kind: 'test' },
);
function labTabs(senior: boolean): ServiceTab[] {
  const rows = labOrders.map((o) => labRow(o, senior)),
    cols = ['Patient', 'Ordering doctor', 'Ordered at'];
  return [
    tab(
      'orders',
      'Orders',
      'Laboratory order queue',
      'Orders linked to existing fictional encounters. Use details to inspect collection and results.',
      cols,
      rows,
    ),
    tab(
      'catalogue',
      'Test catalogue',
      'Tests & reference ranges',
      'Illustrative catalogue and adult ranges; not clinical reference standards.',
      ['Category', 'Charge', 'Parameters'],
      labTests.map((t) => ({
        id: t.id,
        title: t.name,
        subtitle: t.id,
        values: [t.category, inr(t.fee), String(t.parameters.length)],
        status: 'Active',
        category: t.category,
        details: t.parameters.flatMap((p) => [
          detail(
            p.name,
            `${p.unit} · Male: ${referenceRange(p, 'Male').lower}–${referenceRange(p, 'Male').upper} · Female: ${referenceRange(p, 'Female').lower}–${referenceRange(p, 'Female').upper}`,
          ),
        ]),
        actions: senior
          ? [
              act(
                'edit-test',
                'Edit test charge',
                'Review the catalogue charge change.',
                [num('fee', 'Charge (₹)', String(t.fee), 0.01)],
              ),
            ]
          : [],
      })),
      senior ? [addTest] : [],
    ),
    tab(
      'samples',
      'Sample collection',
      'Collection queue',
      'Record a sample reference or review previously collected specimens.',
      cols,
      rows.filter((r) => ['Ordered', 'Sample collected'].includes(r.status)),
    ),
    tab(
      'results',
      'Results & reports',
      'Structured results and reports',
      'Enter fictional results, check illustrative flags and prepare reports for review.',
      cols,
      rows.filter((r) => !['Ordered', 'Approved'].includes(r.status)),
    ),
    tab(
      'approval',
      'Approval queue',
      'Awaiting authorized review',
      senior
        ? 'Senior review scenario is selected. Decisions are not persisted.'
        : 'Only the senior review scenario exposes approve/reject controls.',
      cols,
      rows.filter((r) => r.status === 'Awaiting approval'),
    ),
    tab(
      'history',
      'Report history',
      'Reviewed reports',
      'Approved reports are released; rejected reports remain private.',
      cols,
      rows.filter((r) => ['Approved', 'Rejected'].includes(r.status)),
    ),
  ];
}
const medicineFields = (
  m?: (typeof medicineCatalogue)[number],
): ServiceField[] => [
  fld('name', 'Medicine name', 'text', m?.name),
  choose(
    'form',
    'Medicine form',
    ['Tablet', 'Capsule', 'Syrup', 'Injection', 'Topical'],
    m?.form,
  ),
  fld('category', 'Category', 'text', m?.category),
  num('reorder', 'Reorder level', m ? String(m.reorder) : ''),
];
const addMedicine = act(
  'add-medicine',
  'Add medicine',
  'Review a new fictional catalogue entry.',
  medicineFields(),
  { kind: 'catalogue', existing: medicineCatalogue.map((m) => m.name) },
);
const batchFields = (b?: Batch): ServiceField[] => [
  choose(
    'medicine',
    'Medicine',
    medicineCatalogue.map((m) => m.name),
    b?.medicine,
  ),
  fld('batch', 'Batch number', 'text', b?.id),
  fld('manufactured', 'Manufactured on', 'date', b?.manufactured),
  fld('received', 'Received on', 'date', b?.received ?? demoDate),
  fld('expires', 'Expires on', 'date', b?.expires),
  num('quantity', 'Quantity', b ? String(b.quantity) : ''),
  num('cost', 'Unit cost (₹)', b ? String(b.unitCost) : '', 0.01),
  num('mrp', 'MRP (₹)', b ? String(b.mrp) : '', 0.01),
];
const addBatch = act(
  'add-batch',
  'Add stock',
  'Review a batch receipt. Expired stock is not eligible for dispensing.',
  batchFields(),
  { kind: 'batch', existing: batches.map((b) => b.id) },
);
const editBatch = (b: Batch) =>
  act(
    'edit-batch',
    'Edit batch details',
    'Review manufacturing, receipt and expiry metadata and prices. Quantity changes use the adjustment action.',
    batchFields(b).filter(
      (f) => !['medicine', 'batch', 'quantity'].includes(f.key),
    ),
    { kind: 'batch', batch: b },
  );
function batchRow(b: Batch): ServiceRow {
  const actions = [
    editBatch(b),
    act(
      'adjust',
      'Adjust stock',
      'Review an audited increase or decrease in recorded stock.',
      [
        num('delta', 'Quantity change', '', 1, -100000),
        fld('reason', 'Reason', 'textarea'),
      ],
      { kind: 'stock', batch: b },
    ),
  ];
  if (!b.quarantined)
    actions.push(
      act(
        'quarantine',
        'Quarantine batch',
        'Review making this batch unavailable for dispensing.',
        [fld('reason', 'Reason', 'textarea')],
      ),
    );
  return {
    id: b.id,
    title: b.medicine,
    subtitle: b.id,
    values: [
      dateLabel(b.expires),
      String(b.quantity),
      String(availableBatch(b) ? b.quantity : 0),
      inr(b.mrp),
    ],
    category: medicineCatalogue.find((m) => m.name === b.medicine)!.category,
    status: batchStatus(b),
    details: [
      detail('Batch', b.id),
      detail('Manufactured', dateLabel(b.manufactured)),
      detail('Received', dateLabel(b.received)),
      detail('Expiry', dateLabel(b.expires)),
      detail('Physical quantity', String(b.quantity)),
      detail(
        'Dispensable quantity',
        String(availableBatch(b) ? b.quantity : 0),
      ),
      detail('Unit cost', inr(b.unitCost)),
      detail('MRP', inr(b.mrp)),
      detail('Quarantine', b.quarantined ? 'Quarantined' : 'Not quarantined'),
    ],
    actions,
  };
}
function pharmacyTabs(): ServiceTab[] {
  const catalogueRows: ServiceRow[] = medicineCatalogue.map((m) => ({
    id: m.id,
    title: m.name,
    subtitle: m.id,
    values: [m.form, m.category, String(stockFor(m.name)), String(m.reorder)],
    status: stockFor(m.name) < m.reorder ? 'Low stock' : 'In stock',
    category: m.category,
    details: [
      detail('Form', m.form),
      detail('Category', m.category),
      detail('Dispensable units', String(stockFor(m.name))),
      detail('Reorder level', String(m.reorder)),
      ...batches
        .filter((b) => b.medicine === m.name)
        .map((b) =>
          detail(b.id, `${b.quantity} physical units · ${batchStatus(b)}`),
        ),
    ],
    actions: [
      act(
        'edit-medicine',
        'Edit medicine',
        'Review catalogue and reorder threshold changes.',
        medicineFields(m),
        {
          kind: 'catalogue',
          existing: medicineCatalogue
            .filter((o) => o.id !== m.id)
            .map((o) => o.name),
        },
      ),
    ],
  }));
  const batchRows = batches.map(batchRow),
    batchCols = ['Expiry date', 'Physical units', 'Dispensable', 'MRP'];
  const rxRows: ServiceRow[] = pendingPrescriptions.map((p) => ({
    id: p.id,
    title: p.id,
    subtitle: patientById(p.patient)!.name,
    values: [
      doctorById(p.doctor)!.name,
      dateLabel(p.date),
      String(p.items.length),
    ],
    status: p.status,
    category: 'Prescription',
    details: [
      detail('Patient reference', p.patient),
      detail('Prescribing doctor', doctorById(p.doctor)!.name),
      detail('Issued', dateLabel(p.date)),
      ...p.items.map((m, i) =>
        detail(
          `Medicine ${i + 1}`,
          `${m.medicine} · ${m.form} · ${m.dosage} · ${m.frequency} · ${m.duration} demo days`,
        ),
      ),
      detail('Verification', 'Pending · no stock reserved'),
    ],
    actions: [
      act(
        'verify',
        'Verify prescription',
        'Review the existing fictional prescription before dispensing.',
      ),
      act(
        'dispense',
        'Preview FIFO dispensing',
        'Enter fictional quantities for this prescription. A valid plan does not reserve stock or create a charge.',
        p.items.map((m, i) =>
          num(`qty-${i}`, `${m.medicine} — units`, '', 1, 1),
        ),
        { kind: 'fifo', medicines: p.items.map((m) => m.medicine) },
      ),
    ],
  }));
  return [
    tab(
      'inventory',
      'Inventory',
      'Medicine inventory',
      'Batch-level stock, expiry and dispensable quantities.',
      batchCols,
      batchRows,
      [addMedicine, addBatch],
    ),
    tab(
      'catalogue',
      'Medicine catalogue',
      'Catalogue & reorder levels',
      'Manage fictional product names, forms, categories and stock thresholds.',
      ['Form', 'Category', 'Available', 'Reorder level'],
      catalogueRows,
      [addMedicine],
    ),
    tab(
      'prescriptions',
      'Prescription queue',
      'Prescription verification and dispensing',
      'Only the fulfillment projection is displayed; no clinical diagnoses or notes.',
      ['Prescribed by', 'Issued', 'Items'],
      rxRows,
    ),
    tab(
      'movements',
      'Stock movements',
      'Stock movement history',
      'The current snapshot contains receipts only. No dispensing has been recorded.',
      ['Medicine', 'Date', 'Quantity'],
      stockMovements.map((m) => ({
        id: m.id,
        title: m.batch,
        subtitle: m.id,
        values: [m.medicine, dateLabel(m.date), `+${m.quantity}`],
        status: 'Recorded',
        category: 'Receipt',
        details: [
          detail('Movement', m.id),
          detail('Reason', m.reason),
          detail('Recorded by', 'Amit P.'),
        ],
        actions: [],
      })),
    ),
    tab(
      'expiry',
      'Expiry alerts',
      'Expiry & quarantine',
      'Expired or quarantined stock is excluded from available quantities. The 30-day window uses the demo snapshot.',
      batchCols,
      batchRows.filter((r) => expiryAlerts.some((b) => b.id === r.id)),
    ),
    tab(
      'low-stock',
      'Low stock',
      'Reorder alerts',
      'Dispensable stock compared with the configured threshold.',
      ['Form', 'Category', 'Available', 'Reorder level'],
      catalogueRows.filter((r) => r.status === 'Low stock'),
    ),
    tab(
      'fulfillment',
      'Fulfillment history',
      'Dispensed prescriptions',
      'No prescriptions have been fulfilled in this snapshot. This history will populate through Phase 3 transactions.',
      ['Patient', 'Date', 'Items'],
      [],
    ),
  ];
}
export function buildServiceState(
  route: ServiceRoute,
  role: Role,
  query: ClinicalQuery,
) {
  if (role !== serviceRoles[route])
    throw new Error('Preview role is not permitted');
  const scalar = (v: unknown) => (typeof v === 'string' ? v : '');
  const lab = route === '/laboratory',
    senior = lab && query.review === 'senior';
  const tabs = lab ? labTabs(senior) : pharmacyTabs();
  const current = tabs.find((t) => t.id === scalar(query.tab)) ?? tabs[0];
  const statuses = [...new Set(current.rows.map((r) => r.status))],
    categories = [
      ...new Set(current.rows.flatMap((r) => r.categories ?? [r.category])),
    ];
  const q = scalar(query.q).slice(0, 100),
    status = statuses.includes(scalar(query.status))
      ? scalar(query.status)
      : '',
    category = categories.includes(scalar(query.category))
      ? scalar(query.category)
      : '';
  const rows = current.rows.filter(
    (r) =>
      (!status || r.status === status) &&
      (!category || (r.categories ?? [r.category]).includes(category)) &&
      [r.id, r.title, r.subtitle ?? '', ...r.values]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const pageSize = 5,
    pageCount = Math.max(1, Math.ceil(rows.length / pageSize)),
    raw = Number(scalar(query.page));
  const page = Math.min(
    pageCount,
    Math.max(1, Number.isSafeInteger(raw) ? raw : 1),
  );
  const selected = rows.find((r) => r.id === scalar(query.item));
  const metrics = lab
    ? [
        {
          label: 'Open orders',
          value: activeLabOrders.length,
          detail: 'Not yet reviewed',
        },
        {
          label: 'Awaiting samples',
          value: labOrders.filter((o) => o.status === 'Ordered').length,
          detail: 'Collection queue',
        },
        {
          label: 'Awaiting approval',
          value: pendingLabReview.length,
          detail: 'Senior review required',
        },
        {
          label: 'Approved reports',
          value: approvedLabOrders.length,
          detail: 'Released reports',
        },
      ]
    : [
        {
          label: 'Pending prescriptions',
          value: pendingPrescriptions.length,
          detail: 'Verification and dispensing',
        },
        {
          label: 'Available units',
          value: medicineCatalogue.reduce((n, m) => n + stockFor(m.name), 0),
          detail: 'Excludes quarantined stock',
        },
        {
          label: 'Low-stock medicines',
          value: lowStock.length,
          detail: 'Below reorder threshold',
        },
        {
          label: 'Expiring within 30 days',
          value: batches.filter(soon).length,
          detail: 'Eligible batches',
        },
      ];
  return {
    route,
    role,
    senior,
    tab: current,
    tabs: tabs.map((t) => ({ id: t.id, label: t.label, count: t.rows.length })),
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    selected,
    metrics,
    q,
    status,
    category,
    statuses,
    categories,
    page,
    pageCount,
    total: rows.length,
    pageSize,
    state: ['loading', 'empty', 'error'].includes(scalar(query.state))
      ? scalar(query.state)
      : '',
  };
}
export type ServiceState = ReturnType<typeof buildServiceState>;
