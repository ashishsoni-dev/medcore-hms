import type { Role } from '@medcore/types';

export type AdminRoute = '/hospitals' | '/hospital-admin';
export type PreviewTone = 'neutral' | 'success' | 'warning' | 'info' | 'danger';
export type AdminField = {
  label: string;
  type?: 'text' | 'email' | 'number' | 'select';
  options?: string[];
  value?: string;
};
export type AdminAction = {
  label: string;
  phase: 1 | 3;
  description: string;
  fields?: AdminField[];
};
export type AdminRecord = {
  id: string;
  values: string[];
  status: string;
  tone: PreviewTone;
  details?: { label: string; value: string }[];
};
export type AdminTab = {
  id: string;
  label: string;
  title: string;
  description: string;
  columns: string[];
  rows: AdminRecord[];
  phase: 1 | 3;
  filterColumn?: number;
  create?: AdminAction;
  edit?: AdminAction;
  extra?: AdminAction[];
};
export type AdminDefinition = {
  route: AdminRoute;
  role: Role;
  title: string;
  description: string;
  defaultTab: string;
  scope: string;
  metrics: { label: string; value: string; detail: string }[];
  tabs: AdminTab[];
};
export type AdminQuery = Record<string, string | string[] | undefined>;

const field = (
  label: string,
  value = '',
  type: AdminField['type'] = 'text',
): AdminField => ({ label, value, type });
const select = (label: string, options: string[]): AdminField => ({
  label,
  type: 'select',
  options,
});
const action = (
  label: string,
  description: string,
  fields?: AdminField[],
  phase: 1 | 3 = 1,
): AdminAction => ({ label, description, fields, phase });
const row = (
  id: string,
  values: string[],
  status: string,
  tone: PreviewTone,
  details?: AdminRecord['details'],
): AdminRecord => ({ id, values, status, tone, details });
const hospitalFields = [
  field('Hospital name'),
  field('Address'),
  field('City'),
  field('State'),
  field('Postal code'),
  field('Time zone', 'Asia/Kolkata'),
];
const staffFields = [
  field('Full name'),
  field('Email address', '', 'email'),
  field('Phone (optional)'),
  select('Staff role', [
    'Doctor',
    'Nurse',
    'Receptionist',
    'Lab Technician',
    'Pharmacist',
    'Accountant',
  ]),
  select('Department', [
    'General Medicine',
    'Cardiology',
    'Nursing',
    'Front Desk',
    'Laboratory',
    'Pharmacy',
    'Finance',
  ]),
];
const departmentFields = [
  field('Department name'),
  field('Consultation fee (INR)', '0', 'number'),
];
const doctorFields = [
  select('Doctor user', ['Dr. Arjun Mehta', 'Dr. S. Patel']),
  field('Specialisation'),
  field('License number'),
  select('Department', ['Cardiology', 'General Medicine']),
  field('Consultation fee (INR)', '0', 'number'),
];
const hospitals = [
  row(
    'H-01',
    ['City Care Hospital', 'New Delhi', 'Hospital Admin'],
    'Verified',
    'success',
    [
      { label: 'Workspace reference', value: 'H-01' },
      { label: 'Time zone', value: 'Asia/Kolkata' },
      { label: 'Verification', value: 'Documents reviewed' },
    ],
  ),
  row(
    'H-02',
    ['Maple Grove Hospital', 'Pune', 'Not assigned'],
    'Pending',
    'warning',
    [
      { label: 'Workspace reference', value: 'H-02' },
      { label: 'Time zone', value: 'Asia/Kolkata' },
      { label: 'Verification', value: 'Review required' },
    ],
  ),
];
const staff = [
  row(
    'ST-1001',
    ['Dr. Arjun Mehta', 'Doctor', 'Cardiology', 'arjun@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1002',
    ['Dr. S. Patel', 'Doctor', 'General Medicine', 'patel@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1003',
    ['Nurse Priya S.', 'Nurse', 'Nursing', 'priya@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1004',
    ['Neha S.', 'Receptionist', 'Front Desk', 'neha@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1005',
    ['Riya K.', 'Lab Technician', 'Laboratory', 'riya@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1006',
    ['Amit P.', 'Pharmacist', 'Pharmacy', 'amit@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1007',
    ['Karan S.', 'Accountant', 'Finance', 'karan@example.invalid'],
    'Active',
    'success',
  ),
  row(
    'ST-1008',
    ['Tara M.', 'Receptionist', 'Front Desk', 'tara@example.invalid'],
    'Inactive',
    'neutral',
  ),
];
const departments = [
  row(
    'DEP-01',
    ['General Medicine', 'Dr. S. Patel', '₹500'],
    'Active',
    'success',
  ),
  row('DEP-02', ['Cardiology', 'Dr. Arjun Mehta', '₹800'], 'Active', 'success'),
  row('DEP-03', ['Nursing', 'Nurse Priya S.', '—'], 'Active', 'success'),
  row('DEP-04', ['Front Desk', 'Neha S.', '—'], 'Active', 'success'),
  row('DEP-05', ['Laboratory', 'Riya K.', '—'], 'Active', 'success'),
  row('DEP-06', ['Pharmacy', 'Amit P.', '—'], 'Active', 'success'),
  row('DEP-07', ['Finance', 'Karan S.', '—'], 'Active', 'success'),
];

// Fictional visual fixtures only, independent of the seeded database.
export const adminPreviews: Record<AdminRoute, AdminDefinition> = {
  '/hospitals': {
    route: '/hospitals',
    role: 'SUPER_ADMIN',
    title: 'Hospitals & subscriptions',
    description:
      'Onboard hospitals, review verification requests and manage platform administration.',
    defaultTab: 'directory',
    scope: 'Platform workspace',
    metrics: [
      {
        label: 'Registered hospitals',
        value: '2',
        detail: 'Fictional platform directory',
      },
      { label: 'Verified hospitals', value: '1', detail: 'Ready for access' },
      { label: 'Pending verification', value: '1', detail: 'Awaiting review' },
    ],
    tabs: [
      {
        id: 'directory',
        label: 'Hospitals',
        title: 'Hospital directory',
        description:
          'Review hospital identity, verification and assigned administrators.',
        columns: ['Hospital', 'Location', 'Administrator'],
        rows: hospitals,
        phase: 1,
        filterColumn: 1,
        create: action(
          'Add hospital',
          'Create a pending hospital workspace. Verification and administrator provisioning are separate authorized actions.',
          hospitalFields,
        ),
        edit: action(
          'Edit hospital',
          'Update hospital configuration without silently changing verification status.',
          hospitalFields,
        ),
        extra: [
          action(
            'Review verification',
            'Review the selected hospital and confirm a status change. Suspension will revoke affected sessions when the API is connected.',
            [
              select('Requested status', ['Verified', 'Suspended']),
              field('Review reason'),
            ],
          ),
          action(
            'Provision administrator',
            'Create a hospital administrator for this hospital only. The server will assign the role; invitation delivery is not connected.',
            [
              field('Full name'),
              field('Email address', '', 'email'),
              field('Phone (optional)'),
            ],
          ),
          action(
            'Manage administrator',
            'Review the assigned administrator and permitted activation changes.',
            [select('Account status', ['Active', 'Inactive'])],
          ),
        ],
      },
      {
        id: 'subscriptions',
        label: 'Subscription records',
        title: 'Subscription records',
        description:
          'Review example subscription periods and status. No commercial paywall is implemented.',
        columns: ['Hospital', 'Period', 'Amount'],
        rows: [
          row(
            'SUB-01',
            ['City Care Hospital', 'Dec 2026', '₹5,000'],
            'Active',
            'success',
          ),
          row(
            'SUB-02',
            ['Maple Grove Hospital', 'Not started', '—'],
            'Inactive',
            'neutral',
          ),
        ],
        phase: 3,
      },
      {
        id: 'billing-history',
        label: 'Billing history',
        title: 'Subscription billing history',
        description:
          'Platform subscription records only, not patient invoices.',
        columns: ['Hospital', 'Period', 'Amount', 'Recorded date'],
        rows: [
          row(
            'SUB-BILL-01',
            ['City Care Hospital', 'Nov 2026', '₹5,000', '30 Nov 2026'],
            'Recorded',
            'info',
          ),
        ],
        phase: 3,
      },
    ],
  },
  '/hospital-admin': {
    route: '/hospital-admin',
    role: 'HOSPITAL_ADMIN',
    title: 'Hospital administration',
    description:
      'Manage your hospital profile, departments, staff and operational configuration.',
    defaultTab: 'staff',
    scope: 'City Care Hospital',
    metrics: [
      {
        label: 'Staff in preview',
        value: String(staff.length),
        detail: `${staff.filter((item) => item.status === 'Active').length} active · ${staff.filter((item) => item.status === 'Inactive').length} inactive`,
      },
      {
        label: 'Departments',
        value: String(departments.length),
        detail: 'Fictional department directory',
      },
      {
        label: 'Doctor profiles',
        value: '2',
        detail: 'Assigned to this hospital',
      },
    ],
    tabs: [
      {
        id: 'profile',
        label: 'Hospital profile',
        title: 'Hospital settings',
        description:
          'Hospital identity and contact information. Platform verification cannot be changed here.',
        columns: ['Hospital', 'Location', 'Time zone'],
        rows: [
          row(
            'H-01',
            ['City Care Hospital', 'New Delhi', 'Asia/Kolkata'],
            'Verified',
            'success',
            [
              { label: 'Address', value: 'Fictional demonstration address' },
              { label: 'Country', value: 'India' },
            ],
          ),
        ],
        phase: 1,
        edit: action(
          'Edit profile',
          'Update only your hospital’s permitted configuration fields.',
          hospitalFields,
        ),
      },
      {
        id: 'departments',
        label: 'Departments',
        title: 'Department directory',
        description:
          'Organize staff and department-level consultation charges.',
        columns: ['Department', 'Primary staff contact', 'Consultation fee'],
        rows: departments,
        phase: 1,
        create: action(
          'Add department',
          'Create a department within the authenticated hospital.',
          departmentFields,
        ),
        edit: action(
          'Edit department',
          'Review department information and charges.',
          departmentFields,
        ),
        extra: [
          action(
            'Change department status',
            'Review the status change before saving. The backend must enforce dependency and audit rules.',
            [select('Status', ['Active', 'Inactive'])],
          ),
        ],
      },
      {
        id: 'staff',
        label: 'Staff & users',
        title: 'Staff directory',
        description:
          'Manage staff roles, departmental assignments and account status.',
        columns: ['Staff member', 'Role', 'Department', 'Email address'],
        rows: staff,
        phase: 1,
        filterColumn: 1,
        create: action(
          'Add staff',
          'Provision non-administrator staff in your own hospital. No public staff registration or password assignment.',
          staffFields,
        ),
        edit: action(
          'Edit staff',
          'Review authorized staff profile and department changes.',
          [
            field('Full name'),
            field('Email address', '', 'email'),
            field('Phone (optional)'),
            select('Department', [
              'General Medicine',
              'Cardiology',
              'Nursing',
              'Front Desk',
              'Laboratory',
              'Pharmacy',
              'Finance',
            ]),
          ],
        ),
        extra: [
          action(
            'Change staff access',
            'Review permitted role, department and activation changes. The backend will revoke sessions when access changes.',
            [
              select('Staff role', [
                'Doctor',
                'Nurse',
                'Receptionist',
                'Lab Technician',
                'Pharmacist',
                'Accountant',
              ]),
              select('Account status', ['Active', 'Inactive']),
            ],
          ),
        ],
      },
      {
        id: 'doctors',
        label: 'Doctor profiles',
        title: 'Doctor directory',
        description:
          'Maintain doctor profiles, department assignments and consultation charges.',
        columns: ['Doctor', 'Specialisation', 'Department', 'Consultation fee'],
        rows: [
          row(
            'DOC-01',
            ['Dr. Arjun Mehta', 'Cardiology', 'Cardiology', '₹800'],
            'Active',
            'success',
          ),
          row(
            'DOC-02',
            ['Dr. S. Patel', 'General Medicine', 'General Medicine', '₹500'],
            'Active',
            'success',
          ),
        ],
        phase: 1,
        filterColumn: 2,
        create: action(
          'Add doctor profile',
          'Link a profile to an existing authorized doctor account.',
          doctorFields,
        ),
        edit: action(
          'Edit doctor profile',
          'Review the doctor’s profile without changing the linked user identity.',
          doctorFields.slice(1),
        ),
        extra: [
          action(
            'Change doctor status',
            'Review a change to the doctor’s availability in the directory.',
            [select('Status', ['Active', 'Inactive'])],
          ),
        ],
      },
      {
        id: 'billing',
        label: 'Billing configuration',
        title: 'Billing configuration',
        description:
          'Consultation and department charges are shown separately from later billing workflows.',
        columns: ['Charge category', 'Basis', 'Example amount'],
        rows: [
          row(
            'FEE-01',
            ['General Medicine', 'Consultation', '₹500'],
            'Configured',
            'success',
          ),
          row(
            'FEE-02',
            ['Cardiology', 'Consultation', '₹800'],
            'Configured',
            'success',
          ),
          row('FEE-03', ['Room charge', 'Per day', '—'], 'Deferred', 'neutral'),
        ],
        phase: 3,
      },
      {
        id: 'activity',
        label: 'Activity history',
        title: 'Administrative activity',
        description:
          'Administrative audit metadata only. No secrets or clinical record contents.',
        columns: ['Event', 'Actor', 'Timestamp'],
        rows: [
          row(
            'AUD-01',
            [
              'Department roster updated',
              'Hospital Admin',
              '9 Dec 2026 · 10:10 AM',
            ],
            'Recorded',
            'info',
          ),
          row(
            'AUD-02',
            [
              'Staff access reviewed',
              'Hospital Admin',
              '9 Dec 2026 · 09:40 AM',
            ],
            'Recorded',
            'info',
          ),
        ],
        phase: 1,
      },
    ],
  },
};

export function resolveAdminRole(
  environment: string | undefined,
  route: AdminRoute,
  requested: unknown,
): Role | null {
  if (environment !== 'development') return null;
  const expected = adminPreviews[route].role;
  return requested === undefined || requested === expected ? expected : null;
}

const scalar = (value: unknown): string =>
  typeof value === 'string' ? value : '';
export function resolveAdminState(
  definition: AdminDefinition,
  query: AdminQuery,
) {
  const tab =
    definition.tabs.find((item) => item.id === scalar(query.tab)) ??
    definition.tabs.find((item) => item.id === definition.defaultTab)!;
  const search = scalar(query.q).trim().slice(0, 120);
  const statuses = [...new Set(tab.rows.map((item) => item.status))];
  const status = statuses.includes(scalar(query.status))
    ? scalar(query.status)
    : '';
  const groups =
    tab.filterColumn === undefined
      ? []
      : [...new Set(tab.rows.map((item) => item.values[tab.filterColumn!]))];
  const group = groups.includes(scalar(query.group)) ? scalar(query.group) : '';
  const filtered = tab.rows.filter(
    (item) =>
      (!status || item.status === status) &&
      (!group ||
        (tab.filterColumn !== undefined &&
          item.values[tab.filterColumn] === group)) &&
      (!search ||
        [item.id, ...item.values, item.status]
          .join(' ')
          .toLowerCase()
          .includes(search.toLowerCase())),
  );
  const size = 4;
  const requestedPage = Number(scalar(query.page));
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? Math.min(requestedPage, pageCount)
      : 1;
  const rows = filtered.slice((page - 1) * size, page * size);
  const selected =
    rows.find((item) => item.id === scalar(query.record)) ?? null;
  const state = scalar(query.state);
  const mode =
    state === 'loading' || state === 'empty' || state === 'error'
      ? state
      : 'ready';
  return {
    tab,
    search,
    status,
    statuses,
    group,
    groups,
    rows,
    selected,
    total: filtered.length,
    page,
    pageCount,
    size,
    mode,
  };
}
export type AdminState = ReturnType<typeof resolveAdminState>;
