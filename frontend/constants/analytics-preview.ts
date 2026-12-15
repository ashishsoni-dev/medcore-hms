import type { Role } from '@medcore/types';
import { adminPreviews } from './admin-preview.ts';
import {
  demoAppointments,
  demoDate,
  demoDoctors,
  demoPatients,
  dayOffset,
  dateLabel,
  doctorById,
  slotsFor,
  type ClinicalQuery,
} from './clinical-preview.ts';
import { demoBeds, demoRooms, demoWards, bedCounts } from './care-preview.ts';
import {
  invoices,
  recordedPayments,
  totalFor,
  money,
  type Invoice,
} from './billing-preview.ts';

// All reports are deterministic projections of existing fictional fixtures, not a live API.
export const analyticsRoles = [
  'ACCOUNTANT',
  'HOSPITAL_ADMIN',
  'SUPER_ADMIN',
] as const satisfies readonly Role[];
type AnalyticsRole = (typeof analyticsRoles)[number];
export function resolveAnalyticsRole(
  environment: string | undefined,
  requested: unknown,
): AnalyticsRole | null {
  if (environment !== 'development') return null;
  return requested === undefined
    ? 'ACCOUNTANT'
    : (analyticsRoles.find((role) => role === requested) ?? null);
}
export const firstReportDate = dayOffset(demoDate, -29);
const hospitals = adminPreviews['/hospitals'].tabs
  .find((t) => t.id === 'directory')!
  .rows.map((r) => ({ id: r.id, label: r.values[0] }));
export const analyticsDepartments = [
  ...new Set([
    ...demoDoctors.map((d) => d.department),
    ...demoWards.map((w) => w.department),
  ]),
].sort();
const reportDefinitions = {
  revenue: {
    label: 'Revenue summary',
    description:
      'Recorded cash by payment date. Issued totals and balances refer to invoices created within the selected period, as of its end.',
    unit: 'currency',
    department: true,
    snapshot: false,
  },
  invoices: {
    label: 'Invoice status',
    description:
      'Invoice status as of the end of the selected period, for invoices created in that period. Drafts are not payable.',
    unit: 'count',
    department: true,
    snapshot: false,
  },
  services: {
    label: 'Billed services',
    description:
      'Issued invoice line totals by source. This is billed value, not an allocation of cash receipts.',
    unit: 'currency',
    department: true,
    snapshot: false,
  },
  appointments: {
    label: 'Appointment volume',
    description:
      'Appointments scheduled within the period, including cancelled and no-show visits. Status is the fixed demo snapshot status, not reconstructed history.',
    unit: 'count',
    department: true,
    snapshot: false,
  },
  doctors: {
    label: 'Doctor activity & schedules',
    description:
      'Scheduled appointments and configured slot capacity by department, after schedule exceptions. These are not historical free-slot records.',
    unit: 'count',
    department: true,
    snapshot: false,
  },
  occupancy: {
    label: 'Department occupancy',
    description:
      'Occupied, available and unavailable beds at the demo snapshot. Capacity includes every recorded bed, matching the dashboard.',
    unit: 'count',
    department: true,
    snapshot: true,
  },
  beds: {
    label: 'Bed status',
    description:
      'Current bed inventory at the demo snapshot; historical capacity changes are not available.',
    unit: 'count',
    department: true,
    snapshot: true,
  },
  patients: {
    label: 'Patient growth',
    description:
      'New hospital registrations by registration date. No patient identity or diagnosis is included. Registration is hospital-wide, not assigned to a department.',
    unit: 'count',
    department: false,
    snapshot: false,
  },
} as const;
export type ReportId = keyof typeof reportDefinitions;
type ReportUnit = 'currency' | 'count';
type Metric = {
  label: string;
  value: number;
  unit: ReportUnit;
  detail: string;
};
export type ReportPoint = { label: string; value: number };
type ReportRow = { label: string; values: string[] };
export type AnalyticsReport = {
  id: ReportId;
  title: string;
  description: string;
  unit: ReportUnit;
  chartTitle: string;
  points: ReportPoint[];
  metrics: Metric[];
  columns: string[];
  rows: ReportRow[];
  heatmap?: {
    label: string;
    occupied: number;
    available: number;
    unavailable: number;
  }[];
};
type ReportTab = { id: string; label: string; reports: ReportId[] };
const financial: ReportId[] = ['revenue', 'invoices', 'services'];
const operations: ReportId[] = ['appointments', 'doctors', 'occupancy', 'beds'];
export function reportTabs(role: AnalyticsRole): ReportTab[] {
  return [
    { id: 'financial', label: 'Financial reports', reports: financial },
    ...(role === 'ACCOUNTANT'
      ? []
      : [
          { id: 'service', label: 'Service reports', reports: operations },
          {
            id: 'patient',
            label: 'Patient reports',
            reports: ['patients'] as ReportId[],
          },
        ]),
    {
      id: 'custom',
      label: 'Custom report',
      reports:
        role === 'ACCOUNTANT'
          ? financial
          : [...financial, ...operations, 'patients'],
    },
  ];
}
const scalar = (v: unknown) => (typeof v === 'string' ? v : '');
const validDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v &&
  v >= firstReportDate &&
  v <= demoDate;
const within = (date: string, from: string, to: string) =>
  date >= from && date <= to;
const sum = <T>(items: readonly T[], value: (item: T) => number) =>
  items.reduce((total, item) => total + value(item), 0);
const integer = (n: number) => new Intl.NumberFormat('en-IN').format(n);
const metric = (
  label: string,
  value: number,
  unit: ReportUnit,
  detail: string,
): Metric => ({ label, value, unit, detail });
const fmtShort = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const short = (s: string) => fmtShort.format(new Date(`${s}T00:00:00Z`));
function daysBetween(from: string, to: string) {
  const result: string[] = [];
  for (let d = from; d <= to; d = dayOffset(d, 1)) result.push(d);
  return result;
}
function timeSeries(
  from: string,
  to: string,
  value: (start: string, end: string) => number,
): ReportPoint[] {
  const days = daysBetween(from, to),
    size = days.length <= 7 ? 1 : Math.ceil(days.length / 7);
  return Array.from({ length: Math.ceil(days.length / size) }, (_, index) => {
    const start = days[index * size],
      end = days[Math.min((index + 1) * size, days.length) - 1];
    return {
      label: start === end ? short(start) : `${short(start)} – ${short(end)}`,
      value: value(start, end),
    };
  });
}
function invoiceDepartment(invoice: Invoice) {
  return doctorById(
    demoAppointments.find((a) => a.id === invoice.appointment)!.doctor,
  )!.department;
}
function finance(
  id: ReportId,
  from: string,
  to: string,
  department: string,
): Omit<AnalyticsReport, 'id' | 'title' | 'description' | 'unit'> {
  const allowed = invoices.filter(
    (i) => !department || invoiceDepartment(i) === department,
  );
  const cohort = allowed.filter((i) => within(i.date, from, to));
  const issued = cohort.filter((i) => i.issued && i.issued <= to);
  const draft = cohort.filter((i) => !i.issued || i.issued > to);
  const paid = (i: Invoice) =>
    sum(
      recordedPayments.filter((p) => p.invoice === i.id && p.date <= to),
      (p) => p.amount,
    );
  const balance = sum(issued, (i) => totalFor(i) - paid(i));
  const receipts = recordedPayments.filter(
    (p) => allowed.some((i) => i.id === p.invoice) && within(p.date, from, to),
  );
  const collected = sum(receipts, (p) => p.amount);
  const total = sum(issued, totalFor);
  const common = [
    metric(
      'Cash received',
      collected,
      'currency',
      'Payment date in selected period',
    ),
    metric(
      'Issued invoice value',
      total,
      'currency',
      'Invoice cohort, issued by period end',
    ),
    metric('Outstanding', balance, 'currency', 'Issued cohort at period end'),
    metric(
      'Draft invoices',
      draft.length,
      'count',
      'Not payable at period end',
    ),
  ];
  if (id === 'invoices') {
    const groups = [
      { label: 'Draft', items: draft },
      { label: 'Issued', items: issued.filter((i) => paid(i) === 0) },
      {
        label: 'Partially paid',
        items: issued.filter((i) => paid(i) > 0 && paid(i) < totalFor(i)),
      },
      { label: 'Paid', items: issued.filter((i) => paid(i) === totalFor(i)) },
    ];
    return {
      chartTitle: 'Invoices by status',
      points: groups.map((g) => ({ label: g.label, value: g.items.length })),
      metrics: [
        metric(
          'Total invoices',
          cohort.length,
          'count',
          'Created in selected period',
        ),
        metric(
          'Paid invoices',
          groups[3].items.length,
          'count',
          'Fully paid by period end',
        ),
        metric(
          'Open issued invoices',
          groups[1].items.length + groups[2].items.length,
          'count',
          'Outstanding issued invoices',
        ),
        common[3],
      ],
      columns: ['Invoice count', 'Invoice value', 'Outstanding'],
      rows: groups.map((g) => ({
        label: g.label,
        values: [
          integer(g.items.length),
          money(sum(g.items, totalFor)),
          g.label === 'Draft'
            ? 'Not issued'
            : money(sum(g.items, (i) => totalFor(i) - paid(i))),
        ],
      })),
    };
  }
  if (id === 'services') {
    const sources = ['Consultation', 'Laboratory'] as const;
    const points = sources.map((label) => ({
      label,
      value: sum(
        issued.flatMap((i) => i.lines).filter((l) => l.source === label),
        (l) => l.quantity * l.unitPaise,
      ),
    }));
    return {
      chartTitle: 'Issued value by service',
      points,
      metrics: [
        metric(
          'Issued invoice value',
          total,
          'currency',
          'Issued cohort, not receipts',
        ),
        metric(
          'Consultation value',
          points[0].value,
          'currency',
          'Authorized issued lines',
        ),
        metric(
          'Laboratory value',
          points[1].value,
          'currency',
          'Authorized issued lines',
        ),
        metric(
          'Issued invoices',
          issued.length,
          'count',
          'No duplicate invoices',
        ),
      ],
      columns: ['Issued line count', 'Billed amount'],
      rows: points.map((p) => ({
        label: p.label,
        values: [
          integer(
            issued.flatMap((i) => i.lines).filter((l) => l.source === p.label)
              .length,
          ),
          money(p.value),
        ],
      })),
    };
  }
  const points = timeSeries(from, to, (a, b) =>
    sum(
      receipts.filter((p) => within(p.date, a, b)),
      (p) => p.amount,
    ),
  );
  return {
    chartTitle: 'Recorded cash collections',
    points,
    metrics: common,
    columns: ['Recorded cash'],
    rows: points.map((p) => ({ label: p.label, values: [money(p.value)] })),
  };
}
function operational(
  id: ReportId,
  from: string,
  to: string,
  department: string,
): Omit<AnalyticsReport, 'id' | 'title' | 'description' | 'unit'> {
  const doctors = demoDoctors.filter(
    (d) => !department || d.department === department,
  );
  const visits = demoAppointments.filter(
    (v) => doctors.some((d) => d.id === v.doctor) && within(v.date, from, to),
  );
  if (id === 'appointments') {
    const points = timeSeries(
      from,
      to,
      (a, b) => visits.filter((v) => within(v.date, a, b)).length,
    );
    const statuses = [
      'Pending',
      'Confirmed',
      'In progress',
      'Completed',
      'Cancelled',
      'No show',
    ];
    return {
      chartTitle: 'Appointments by scheduled date',
      points,
      metrics: [
        metric(
          'All appointments',
          visits.length,
          'count',
          'Includes all statuses',
        ),
        metric(
          'Completed',
          visits.filter((v) => v.status === 'Completed').length,
          'count',
          'Status at snapshot',
        ),
        metric(
          'Confirmed or in progress',
          visits.filter((v) => ['Confirmed', 'In progress'].includes(v.status))
            .length,
          'count',
          'Status at snapshot',
        ),
        metric(
          'Cancelled or no show',
          visits.filter((v) => ['Cancelled', 'No show'].includes(v.status))
            .length,
          'count',
          'Status at snapshot',
        ),
      ],
      columns: ['Appointments'],
      rows: statuses.map((label) => ({
        label,
        values: [integer(visits.filter((v) => v.status === label).length)],
      })),
    };
  }
  if (id === 'doctors') {
    const groups = analyticsDepartments
      .filter((d) => !department || d === department)
      .map((label) => {
        const members = doctors.filter((d) => d.department === label),
          slots = members.flatMap((d) =>
            daysBetween(from, to).flatMap((date) => slotsFor(d, date)),
          ),
          groupVisits = visits.filter((v) =>
            members.some((d) => d.id === v.doctor),
          );
        return {
          label,
          doctors: members.length,
          capacity: slots.filter((s) => s.status !== 'Unavailable').length,
          blocked: slots.filter((s) => s.status === 'Unavailable').length,
          visits: groupVisits.length,
          completed: groupVisits.filter((v) => v.status === 'Completed').length,
        };
      });
    return {
      chartTitle: 'Appointment activity by department',
      points: groups.map((g) => ({ label: g.label, value: g.visits })),
      metrics: [
        metric(
          'Doctors in scope',
          doctors.length,
          'count',
          'Current configured directory',
        ),
        metric(
          'Configured slots',
          sum(groups, (g) => g.capacity),
          'count',
          'Excludes blocked slots',
        ),
        metric(
          'Blocked slots',
          sum(groups, (g) => g.blocked),
          'count',
          'Schedule exceptions',
        ),
        metric(
          'Completed visits',
          sum(groups, (g) => g.completed),
          'count',
          'Snapshot status',
        ),
      ],
      columns: [
        'Doctors',
        'Configured slots',
        'Blocked slots',
        'Appointments',
        'Completed',
      ],
      rows: groups.map((g) => ({
        label: g.label,
        values: [g.doctors, g.capacity, g.blocked, g.visits, g.completed].map(
          integer,
        ),
      })),
    };
  }
  if (id === 'patients') {
    const registrations = demoPatients.filter((p) =>
      within(p.registered, from, to),
    );
    const points = timeSeries(
      from,
      to,
      (a, b) => registrations.filter((p) => within(p.registered, a, b)).length,
    );
    const prior = demoPatients.filter((p) => p.registered < from).length;
    return {
      chartTitle: 'New patient registrations',
      points,
      metrics: [
        metric(
          'New registrations',
          registrations.length,
          'count',
          'During selected period',
        ),
        metric('Prior registrations', prior, 'count', 'Before selected period'),
        metric(
          'Registered at period end',
          prior + registrations.length,
          'count',
          'Cumulative fixture registrations',
        ),
      ],
      columns: ['New registrations'],
      rows: points.map((p) => ({ label: p.label, values: [integer(p.value)] })),
    };
  }
  const selected = demoBeds.filter(
    (b) =>
      !department ||
      demoWards.find(
        (w) => w.id === demoRooms.find((r) => r.id === b.room)!.ward,
      )!.department === department,
  );
  const counts = bedCounts(selected);
  const groups = analyticsDepartments
    .filter((d) => !department || d === department)
    .map((label) => {
      const beds = selected.filter(
        (b) =>
          demoWards.find(
            (w) => w.id === demoRooms.find((r) => r.id === b.room)!.ward,
          )!.department === label,
      );
      return { label, ...bedCounts(beds) };
    });
  const points =
    id === 'beds'
      ? [
          { label: 'Occupied', value: counts.occupied },
          { label: 'Available', value: counts.available },
          { label: 'Unavailable', value: counts.unavailable },
        ]
      : groups.map((g) => ({ label: g.label, value: g.occupied }));
  const percent = (occupied: number, capacity: number) =>
    capacity ? `${Math.round((occupied / capacity) * 100)}%` : 'Not applicable';
  return {
    chartTitle:
      id === 'beds' ? 'Bed inventory by status' : 'Occupied beds by department',
    points,
    metrics: [
      metric(
        'Total beds',
        selected.length,
        'count',
        'Recorded capacity at snapshot',
      ),
      metric(
        'Occupied',
        counts.occupied,
        'count',
        `${percent(counts.occupied, selected.length)} of recorded capacity`,
      ),
      metric('Available', counts.available, 'count', 'Active, not occupied'),
      metric(
        'Unavailable',
        counts.unavailable,
        'count',
        'Inactive, not bookable',
      ),
    ],
    columns: [
      'Total beds',
      'Occupied',
      'Available',
      'Unavailable',
      'Occupancy',
    ],
    rows: groups.map((g) => {
      const total = g.occupied + g.available + g.unavailable;
      return {
        label: g.label,
        values: [
          integer(total),
          integer(g.occupied),
          integer(g.available),
          integer(g.unavailable),
          percent(g.occupied, total),
        ],
      };
    }),
    ...(id === 'occupancy' ? { heatmap: groups } : {}),
  };
}
export function buildAnalyticsState(role: AnalyticsRole, query: ClinicalQuery) {
  if (!analyticsRoles.includes(role))
    throw new Error('Preview role is not permitted');
  const tabs = reportTabs(role),
    tab = tabs.find((t) => t.id === scalar(query.tab)) ?? tabs[0];
  const reportId =
      tab.reports.find((id) => id === scalar(query.report)) ?? tab.reports[0],
    def = reportDefinitions[reportId];
  const hospitalOptions =
    role === 'SUPER_ADMIN'
      ? [{ id: 'all', label: 'All hospitals' }, ...hospitals]
      : hospitals.filter((h) => h.id === 'H-01');
  const requestedHospital = scalar(query.hospital),
    hospital =
      hospitalOptions.find((h) => h.id === requestedHospital) ??
      hospitalOptions[0];
  const requestedDepartment = scalar(query.department),
    department =
      def.department && analyticsDepartments.includes(requestedDepartment)
        ? requestedDepartment
        : '';
  const requestedFrom = scalar(query.from) || dayOffset(demoDate, -6),
    requestedTo = scalar(query.to) || demoDate;
  const from = validDate(requestedFrom)
      ? requestedFrom
      : dayOffset(demoDate, -6),
    to = validDate(requestedTo) ? requestedTo : demoDate;
  const error =
    requestedHospital &&
    !hospitalOptions.some((h) => h.id === requestedHospital)
      ? 'This hospital is outside the permitted reporting scope. Reset the filters to continue.'
      : def.department && requestedDepartment && !department
        ? 'This department is not available in the fictional reporting dataset.'
        : !def.snapshot &&
            (!validDate(requestedFrom) || !validDate(requestedTo) || from > to)
          ? 'Choose a valid start and end date within the available 30-day snapshot.'
          : undefined;
  const mode = ['loading', 'empty', 'error'].includes(scalar(query.state))
    ? scalar(query.state)
    : '';
  const noData = hospital.id === 'H-02';
  const report: AnalyticsReport | null =
    error || mode || noData
      ? null
      : {
          id: reportId,
          title: def.label,
          description: def.description,
          unit: def.unit,
          ...(financial.includes(reportId)
            ? finance(reportId, from, to, department)
            : operational(reportId, from, to, department)),
        };
  return {
    role,
    firstDate: firstReportDate,
    snapshotDate: demoDate,
    tab: tab.id,
    tabs: tabs.map(({ id, label }) => ({ id, label })),
    reportId,
    reportOptions: tab.reports.map((id) => ({
      id,
      label: reportDefinitions[id].label,
    })),
    hospitalOptions,
    hospital: hospital.id,
    scopeLabel: hospital.label,
    department,
    departmentOptions: analyticsDepartments,
    snapshot: def.snapshot,
    from,
    to,
    periodLabel: def.snapshot
      ? `Snapshot · ${dateLabel(demoDate)}`
      : `${dateLabel(from)} – ${dateLabel(to)}`,
    coverage:
      hospital.id === 'all'
        ? 'City Care Hospital supplies the clinical and financial fixtures; Maple Grove Hospital is pending onboarding and has no reporting data.'
        : noData
          ? 'Maple Grove Hospital is pending onboarding; no reporting dataset exists.'
          : 'City Care Hospital · fictional reporting dataset.',
    error,
    mode,
    noData,
    report,
  };
}
export type AnalyticsState = ReturnType<typeof buildAnalyticsState>;
