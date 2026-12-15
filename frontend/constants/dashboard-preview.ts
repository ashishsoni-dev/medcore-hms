import type { Role } from '@medcore/types';
import {
  demoDoctors,
  demoAppointments,
  todayAppointments,
  doctorToday,
  doctorFollowups,
  patientUpcoming,
  registeredToday,
  demoPatients,
  patientById,
  doctorById,
  clock,
  dateLabel,
  statusTone,
} from './clinical-preview.ts';

import {
  activeAllocations,
  bedCounts,
  bedsFor,
  careAllocations,
  demoBeds,
  demoCareTasks,
  demoMedicationNotes,
  demoPrescriptions,
  ownPrescriptions,
  ownReleasedRecords,
  occupancyByDepartment,
  wardVitals,
} from './care-preview.ts';

import {
  activeLabOrders,
  approvedLabOrders,
  batches,
  doctorLabOrders,
  labOrderLabel,
  labOrders,
  labTestsToday,
  lowStock,
  ownLabReports,
  pendingLabReview,
  pendingPrescriptions,
  soon,
  expiryAlerts,
  stockFor,
  batchStatus,
  serviceTone,
} from './service-preview.ts';

import {
  invoices,
  payments,
  claims,
  pendingInvoices,
  pendingClaims,
  collectedToday,
  outstandingTotal,
  ownInvoices,
  ownOutstanding,
  invoiceStatus,
  totalFor,
  outstandingFor,
  money,
  billingTone,
  reconciliationQueue,
} from './billing-preview.ts';

export type IconKey =
  | 'users'
  | 'calendar'
  | 'beds'
  | 'lab'
  | 'pill'
  | 'money'
  | 'doctor'
  | 'hospital'
  | 'check'
  | 'clock'
  | 'warning'
  | 'records'
  | 'activity'
  | 'shield'
  | 'chart'
  | 'plus'
  | 'settings'
  | 'package'
  | 'wallet'
  | 'search'
  | 'bell';
export type MetricTone = 'teal' | 'blue' | 'green' | 'gold' | 'violet' | 'rose';
export type StatusTone = 'neutral' | 'success' | 'warning' | 'info' | 'danger';
export type Metric = {
  label: string;
  value: string;
  icon: IconKey;
  tone: MetricTone;
  detail: string;
};
export type Status = { text: string; tone: StatusTone };
export type TableRow = { id: string; cells: string[]; status?: Status };
export type ListEntry = {
  title: string;
  description: string;
  status?: Status;
  value?: string;
  icon?: IconKey;
};
export type QuickAction = {
  label: string;
  description: string;
  icon: IconKey;
  route: string;
  phase: 1 | 2 | 3;
};
export type Panel = { title: string; icon: IconKey; subtitle?: string } & (
  | {
      kind: 'table';
      columns: string[];
      rows: TableRow[];
      statusColumn?: boolean;
    }
  | { kind: 'list'; items: ListEntry[]; note?: string }
  | { kind: 'actions'; actions: QuickAction[] }
  | { kind: 'trend'; points: { day: string; value: number }[]; unit: string }
  | {
      kind: 'occupancy';
      occupied: number;
      available: number;
      unavailable: number;
      label: string;
      occupiedLabel?: string;
      availableLabel?: string;
      unavailableLabel?: string;
    }
  | {
      kind: 'heatmap';
      departments: { name: string; occupied: number; capacity: number }[];
    }
  | {
      kind: 'calendar';
      days: number[];
      events: { day: number; label: string }[];
    }
  | {
      kind: 'lookup';
      patients: { id: string; name: string; context: string }[];
    }
);
export type DashboardDefinition = {
  userName: string;
  hospitalName?: string;
  title: string;
  description: string;
  context: string;
  metrics: Metric[];
  sections: { layout: 'equal' | 'wide' | 'three'; panels: Panel[] }[];
};

// Development-only fixtures. Do not use these records for authentication, data access or API fallbacks.
export const snapshotDate = '9 December 2026';
const status = (text: string, tone: StatusTone): Status => ({ text, tone });
const metric = (
  label: string,
  value: string,
  icon: IconKey,
  tone: MetricTone,
  detail: string,
): Metric => ({ label, value, icon, tone, detail });
const row = (id: string, cells: string[], state?: Status): TableRow => ({
  id,
  cells,
  status: state,
});
const action = (
  label: string,
  description: string,
  icon: IconKey,
  route: string,
  phase: 1 | 2 | 3,
): QuickAction => ({ label, description, icon, route, phase });
const table = (
  title: string,
  icon: IconKey,
  columns: string[],
  rows: TableRow[],
  subtitle = 'Selected items from the fictional snapshot.',
): Panel => ({
  kind: 'table',
  title,
  icon,
  columns,
  rows,
  statusColumn: rows.some((item) => item.status !== undefined),
  subtitle,
});
const list = (
  title: string,
  icon: IconKey,
  items: ListEntry[],
  note?: string,
): Panel => ({ kind: 'list', title, icon, items, note });
const actions = (...items: QuickAction[]): Panel => ({
  kind: 'actions',
  title: 'Quick actions',
  icon: 'plus',
  actions: items,
});
const city = 'City Care Hospital';
const visitStatus = (visit: (typeof todayAppointments)[number]) =>
  status(visit.status, statusTone(visit.status));
const time = (minute: number) => {
  const hours = Math.floor(minute / 60);
  return `${String(hours % 12 || 12).padStart(2, '0')}:${clock(minute).slice(3)} ${hours < 12 ? 'AM' : 'PM'}`;
};
const capacity = bedCounts(demoBeds);
const nurseCapacity = bedCounts(bedsFor('NURSE'));
const nurseAdmissions = careAllocations('NURSE');
const rxList = (prescriptions: typeof demoPrescriptions): ListEntry[] =>
  prescriptions.map((p) => ({
    title: p.id,
    description: `${doctorById(p.doctor)!.name} · ${dateLabel(p.date)}`,
    status: status(p.released ? 'Released' : 'Issued', 'success'),
  }));
const todaySorted = [...todayAppointments].sort(
  (a, b) => a.start - b.start || a.id.localeCompare(b.id),
);

export const dashboardPreviews: Record<Role, DashboardDefinition> = {
  SUPER_ADMIN: {
    userName: 'Platform Admin',
    title: 'Platform overview',
    description:
      'Monitor hospital onboarding, verification and platform operations.',
    context: 'Platform workspace',
    metrics: [
      metric(
        'Registered hospitals',
        '2',
        'hospital',
        'teal',
        'Fictional platform total',
      ),
      metric(
        'Verified hospitals',
        '1',
        'shield',
        'green',
        'Ready for hospital access',
      ),
      metric('Pending verification', '1', 'clock', 'gold', 'Awaiting review'),
      metric(
        'Active subscriptions',
        '1',
        'wallet',
        'blue',
        'Example subscription',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Hospital verification',
            'hospital',
            ['Hospital', 'Location', 'Onboarding'],
            [
              row(
                'H-01',
                [city, 'New Delhi', 'Documents reviewed'],
                status('Verified', 'success'),
              ),
              row(
                'H-02',
                ['Maple Grove Hospital', 'Pune', 'Review required'],
                status('Pending', 'warning'),
              ),
            ],
            'All fictional hospitals in this snapshot.',
          ),
          actions(
            action(
              'Review hospitals',
              'Inspect onboarding requests',
              'shield',
              '/hospitals',
              1,
            ),
            action(
              'Hospital onboarding',
              'Create a hospital workspace',
              'hospital',
              '/hospitals',
              1,
            ),
            action(
              'Platform reports',
              'Review aggregate performance',
              'chart',
              '/analytics',
              3,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          {
            kind: 'occupancy',
            title: 'Hospital verification status',
            icon: 'shield',
            occupied: 1,
            available: 1,
            unavailable: 0,
            label: 'Hospitals',
            occupiedLabel: 'Verified',
            availableLabel: 'Pending',
            unavailableLabel: 'Suspended',
          },
          list(
            'Subscription overview',
            'wallet',
            [
              {
                title: city,
                description: 'Example monthly subscription',
                value: '₹5,000',
                status: status('Active', 'success'),
              },
              {
                title: 'Maple Grove Hospital',
                description: 'Awaiting onboarding',
                status: status('Inactive', 'neutral'),
              },
            ],
            'Subscription functionality is scheduled for Phase 3.',
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list('Recent platform activity', 'activity', [
            {
              title: 'Hospital onboarding submitted',
              description: 'Maple Grove Hospital · 09:45 AM',
              icon: 'hospital',
            },
            {
              title: 'Hospital verified',
              description: 'City Care Hospital · 08:30 AM',
              icon: 'shield',
            },
          ]),
        ],
      },
    ],
  },
  HOSPITAL_ADMIN: {
    userName: 'Hospital Admin',
    hospitalName: city,
    title: 'Hospital overview',
    description:
      'A clear view of today’s hospital operations, capacity and activity.',
    context: 'Hospital administration',
    metrics: [
      metric(
        'Patient directory',
        String(demoPatients.length),
        'users',
        'teal',
        'Fictional registered patients',
      ),
      metric(
        'Appointments today',
        String(todayAppointments.length),
        'calendar',
        'blue',
        'All statuses in demo schedule',
      ),
      metric(
        'Occupied beds',
        `${capacity.occupied}/${demoBeds.length}`,
        'beds',
        'green',
        `${Math.round((capacity.occupied / demoBeds.length) * 100)}% occupancy`,
      ),
      metric(
        'Active doctors',
        String(demoDoctors.length),
        'doctor',
        'violet',
        'Fictional doctor directory',
      ),
      metric(
        'Lab tests today',
        String(labTestsToday),
        'lab',
        'blue',
        'Tests ordered in the snapshot',
      ),
      metric(
        'Revenue today',
        money(collectedToday),
        'money',
        'gold',
        'Fictional recorded cash collections',
      ),
    ],
    sections: [
      {
        layout: 'equal',
        panels: [
          {
            kind: 'trend',
            title: 'Appointment volume',
            icon: 'chart',
            subtitle: 'Last seven days · fictional activity',
            unit: 'Appointments',
            points: ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed'].map(
              (day, i) => ({
                day,
                value: demoAppointments.filter(
                  (v) => v.date === `2026-12-${String(i + 3).padStart(2, '0')}`,
                ).length,
              }),
            ),
          },
          {
            kind: 'heatmap',
            title: 'Department occupancy',
            icon: 'beds',
            subtitle: 'Occupied beds relative to capacity',
            departments: occupancyByDepartment,
          },
        ],
      },
      {
        layout: 'wide',
        panels: [
          table(
            'Today’s appointments',
            'calendar',
            ['Time', 'Patient', 'Department'],
            todaySorted
              .slice(0, 4)
              .map((v) =>
                row(
                  v.id,
                  [
                    time(v.start),
                    patientById(v.patient)!.name,
                    doctorById(v.doctor)!.department,
                  ],
                  visitStatus(v),
                ),
              ),
          ),
          {
            kind: 'occupancy',
            title: 'Bed status',
            icon: 'beds',
            ...capacity,
            label: 'Beds',
          },
        ],
      },
      {
        layout: 'three',
        panels: [
          list(
            'Low-stock alerts',
            'package',
            lowStock.map((m) => ({
              title: m.name,
              description: `${stockFor(m.name)} units · reorder level ${m.reorder}`,
              status: status('Low stock', 'warning'),
            })),
            'Aggregate stock alerts only.',
          ),
          list('Recent activity', 'activity', [
            {
              title: 'Department roster updated',
              description: 'General medicine · 10:10 AM',
            },
            {
              title: 'New appointment scheduled',
              description: 'Reception · 09:55 AM',
            },
            {
              title: 'Latest bed allocation',
              description: 'Ward B · 8 Dec, 10:30 AM',
            },
          ]),
          actions(
            action(
              'Manage staff',
              'Departments and doctor profiles',
              'users',
              '/hospital-admin',
              1,
            ),
            action(
              'Manage appointments',
              'Hospital schedule',
              'calendar',
              '/appointments',
              2,
            ),
            action(
              'View reports',
              'Hospital performance',
              'chart',
              '/analytics',
              3,
            ),
          ),
        ],
      },
    ],
  },
  DOCTOR: {
    userName: 'Dr. Arjun Mehta',
    hospitalName: city,
    title: 'Doctor dashboard',
    description:
      'Review your appointments, patient care and clinical follow-ups.',
    context: 'Clinical workspace',
    metrics: [
      metric(
        'Appointments today',
        String(doctorToday.length),
        'calendar',
        'teal',
        'Your appointments · all statuses',
      ),
      metric(
        'Follow-ups',
        String(doctorFollowups.length),
        'users',
        'green',
        'Upcoming reviews',
      ),
      metric(
        'Admitted patients',
        String(careAllocations('DOCTOR').length),
        'beds',
        'blue',
        'Assigned care only',
      ),
      metric(
        'Pending lab reports',
        String(
          doctorLabOrders.filter((o) => o.status === 'Awaiting approval')
            .length,
        ),
        'lab',
        'violet',
        'Awaiting approval',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Today’s appointment timeline',
            'calendar',
            ['Time', 'Patient', 'Visit type'],
            doctorToday.map((v) =>
              row(
                v.id,
                [time(v.start), patientById(v.patient)!.name, v.kind],
                visitStatus(v),
              ),
            ),
          ),
          actions(
            action(
              'Patient lookup',
              'Find an assigned patient',
              'search',
              '/patients',
              2,
            ),
            action(
              'Record a visit',
              'Clinical notes and prescription',
              'records',
              '/medical-records',
              2,
            ),
            action(
              'Order lab test',
              'Within the medical record',
              'lab',
              '/medical-records',
              3,
            ),
            action(
              'Review admissions',
              'View assigned ward context',
              'beds',
              '/wards',
              2,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          {
            kind: 'lookup',
            title: 'Patient lookup',
            icon: 'search',
            subtitle: 'Search the assigned fictional patient list.',
            patients: demoPatients
              .filter((p) => p.doctors.includes('DOC-01'))
              .map((p) => ({
                id: p.id,
                name: p.name,
                context: 'Assigned patient',
              })),
          },
          {
            kind: 'calendar',
            title: 'Upcoming follow-ups',
            icon: 'calendar',
            days: doctorFollowups.map((v) => Number(v.date.slice(-2))),
            events: doctorFollowups.map((v) => ({
              day: Number(v.date.slice(-2)),
              label: '1 scheduled follow-up',
            })),
          },
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Laboratory status',
            'lab',
            doctorLabOrders.map((o) => ({
              title: o.id,
              description: `${patientById(o.patient)!.name} · ${labOrderLabel(o)}`,
              status: status(o.status, serviceTone(o.status)),
            })),
            'Results are available only after authorized approval.',
          ),
          list(
            'Recent prescriptions',
            'records',
            rxList(demoPrescriptions.filter((p) => p.doctor === 'DOC-01')),
          ),
        ],
      },
    ],
  },
  NURSE: {
    userName: 'Nurse Priya S.',
    hospitalName: city,
    title: 'Nurse dashboard',
    description:
      'Coordinate assigned patient care, ward activity and scheduled tasks.',
    context: 'Morning shift · 07:00 AM – 03:00 PM',
    metrics: [
      metric(
        'Assigned patients',
        String(demoPatients.filter((p) => p.nurseAssigned).length),
        'users',
        'blue',
        'Your care assignment',
      ),
      metric(
        'Pending care tasks',
        String(demoCareTasks.length),
        'check',
        'green',
        'This shift',
      ),
      metric(
        'Medications due',
        String(
          demoCareTasks.filter((t) => t.title === 'Medication documentation')
            .length,
        ),
        'pill',
        'violet',
        'Scheduled documentation',
      ),
      metric('Vitals alerts', '0', 'warning', 'rose', 'No demo alerts defined'),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'My assigned patients',
            'users',
            ['Patient', 'Bed', 'Next care'],
            demoPatients
              .filter((p) => p.nurseAssigned)
              .map((p) => {
                const a = nurseAdmissions.find((a) => a.patient === p.id);
                return row(
                  p.id,
                  [
                    p.name,
                    a?.bed ?? 'Outpatient',
                    a ? '11:00 AM · Observations' : 'No ward task',
                  ],
                  status(a ? 'Admitted' : 'Assigned', a ? 'info' : 'neutral'),
                );
              }),
          ),
          list(
            'Vitals alerts',
            'warning',
            [],
            'No alerts have been defined in this fictional snapshot. No clinical interpretation is performed.',
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Today’s care tasks',
            'check',
            demoCareTasks.map((t) => ({
              title: t.title,
              description: `${patientById(t.patient)!.name} · ${t.bed}`,
              value: time(t.minute),
              status: status(t.status, 'warning'),
            })),
          ),
          {
            kind: 'occupancy',
            title: 'Assigned ward overview',
            icon: 'beds',
            ...nurseCapacity,
            label: 'Beds',
          },
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Medication schedule',
            'pill',
            demoCareTasks
              .filter((t) => t.title === 'Medication documentation')
              .map((t) => ({
                title: t.title,
                description: `${patientById(t.patient)!.name} · ${t.bed}`,
                value: time(t.minute),
                status: status('Upcoming', 'info'),
              })),
            'Preview documentation schedule only. No medicine instructions.',
          ),
          actions(
            action(
              'Record vitals',
              'Assigned patient record',
              'activity',
              '/medical-records',
              2,
            ),
            action(
              'Record medication',
              'Authorized care task',
              'pill',
              '/wards',
              2,
            ),
            action('Review ward', 'Beds and assignments', 'beds', '/wards', 2),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Recent care notes',
            'records',
            demoMedicationNotes.map((n) => ({
              title: 'Medication note recorded',
              description: `${patientById(n.patient)!.name} · ${n.bed} · ${time(n.minute)}`,
            })),
            'Illustrative nursing record summaries.',
          ),
          list(
            'Recent vitals',
            'activity',
            wardVitals.map((v) => {
              const a = activeAllocations.find((a) => a.record === v.record)!;
              return {
                title: `${patientById(a.patient)!.name} · ${a.bed}`,
                description: `${time(v.minute)} · BP ${v.systolic}/${v.diastolic} · Pulse ${v.pulse}`,
                status: status('Recorded', 'success'),
              };
            }),
            'Fictional observations, not medical advice.',
          ),
        ],
      },
    ],
  },
  RECEPTIONIST: {
    userName: 'Neha S.',
    hospitalName: city,
    title: 'Receptionist dashboard',
    description:
      'Manage patient registrations, appointment bookings and initial invoices.',
    context: 'Front desk workspace',
    metrics: [
      metric(
        'Appointments today',
        String(todayAppointments.length),
        'calendar',
        'blue',
        'Daily schedule · all statuses',
      ),
      metric(
        'Confirmed bookings',
        String(
          todayAppointments.filter((v) => v.status === 'Confirmed').length,
        ),
        'check',
        'green',
        'Confirmed visits',
      ),
      metric(
        'New patients today',
        String(registeredToday.length),
        'users',
        'violet',
        'New registrations',
      ),
      metric(
        'Pending invoices',
        String(pendingInvoices.length),
        'records',
        'rose',
        'Draft and outstanding items',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Today’s appointments',
            'calendar',
            ['Time', 'Patient', 'Doctor / department'],
            todaySorted
              .slice(0, 5)
              .map((v) =>
                row(
                  v.id,
                  [
                    time(v.start),
                    patientById(v.patient)!.name,
                    `${doctorById(v.doctor)!.name} · ${doctorById(v.doctor)!.department}`,
                  ],
                  visitStatus(v),
                ),
              ),
          ),
          actions(
            action(
              'Register patient',
              'Create a patient record',
              'users',
              '/patients',
              2,
            ),
            action(
              'Book appointment',
              'Check available slots',
              'calendar',
              '/appointments',
              2,
            ),
            action(
              'Create draft invoice',
              'Consultation charges',
              'money',
              '/billing',
              2,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Recent registrations',
            'users',
            registeredToday.map((p) => ({
              title: p.name,
              description: p.id,
              value: '9 Dec 2026',
            })),
          ),
          list(
            'Pending invoices',
            'money',
            pendingInvoices.map((i) => ({
              title: i.id,
              description: patientById(i.patient)!.name,
              value: money(i.issued ? outstandingFor(i) : totalFor(i)),
              status: status(invoiceStatus(i), billingTone(invoiceStatus(i))),
            })),
          ),
        ],
      },
    ],
  },
  LAB_TECHNICIAN: {
    userName: 'Riya K.',
    hospitalName: city,
    title: 'Laboratory dashboard',
    description:
      'Track orders, sample collection, results and authorized approval.',
    context: 'Laboratory workspace',
    metrics: [
      metric(
        'Pending orders',
        String(activeLabOrders.length),
        'calendar',
        'blue',
        'Open laboratory workflow',
      ),
      metric(
        'Awaiting samples',
        String(labOrders.filter((o) => o.status === 'Ordered').length),
        'lab',
        'green',
        'Collection pending',
      ),
      metric(
        'Results in progress',
        String(labOrders.filter((o) => o.status === 'Processing').length),
        'settings',
        'violet',
        'Processing',
      ),
      metric(
        'Awaiting approval',
        String(pendingLabReview.length),
        'records',
        'gold',
        'Senior review required',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Laboratory orders',
            'lab',
            ['Order', 'Patient', 'Test'],
            labOrders.map((o) =>
              row(
                o.id,
                [o.id, patientById(o.patient)!.name, labOrderLabel(o)],
                status(o.status, serviceTone(o.status)),
              ),
            ),
          ),
          actions(
            action(
              'Record collection',
              'Update sample status',
              'lab',
              '/laboratory',
              3,
            ),
            action(
              'Enter results',
              'Record structured findings',
              'records',
              '/laboratory',
              3,
            ),
            action(
              'Upload report',
              'Attach laboratory document',
              'plus',
              '/laboratory',
              3,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Results awaiting approval',
            'shield',
            pendingLabReview.map((o) => ({
              title: o.id,
              description: `${labOrderLabel(o)} · ${patientById(o.patient)!.name}`,
              status: status('Awaiting approval', 'warning'),
            })),
            'Only an authorized senior laboratory approver can approve results.',
          ),
          list(
            'Recently approved',
            'check',
            approvedLabOrders.map((o) => ({
              title: o.id,
              description: `${labOrderLabel(o)} · ${patientById(o.patient)!.name}`,
              status: status('Approved', 'success'),
            })),
          ),
        ],
      },
    ],
  },
  PHARMACIST: {
    userName: 'Amit P.',
    hospitalName: city,
    title: 'Pharmacy dashboard',
    description:
      'Review prescription queues, medicine stock and batch expiry alerts.',
    context: 'Pharmacy workspace',
    metrics: [
      metric(
        'Pending prescriptions',
        String(pendingPrescriptions.length),
        'records',
        'blue',
        'Awaiting review',
      ),
      metric(
        'Low-stock medicines',
        String(lowStock.length),
        'package',
        'green',
        'Below reorder level',
      ),
      metric(
        'Expiring in 30 days',
        String(batches.filter(soon).length),
        'calendar',
        'gold',
        'Upcoming expiry',
      ),
      metric(
        'Quarantined batches',
        String(batches.filter((b) => b.quarantined).length),
        'warning',
        'rose',
        'Unavailable for dispensing',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Prescription queue',
            'records',
            ['Prescription', 'Patient', 'Items'],
            demoPrescriptions.map((p) =>
              row(
                p.id,
                [
                  p.id,
                  patientById(p.patient)!.name,
                  `${p.items.length} ${p.items.length === 1 ? 'medicine' : 'medicines'}`,
                ],
                status(p.status, 'warning'),
              ),
            ),
          ),
          actions(
            action(
              'Review prescriptions',
              'Verify and dispense',
              'records',
              '/pharmacy',
              3,
            ),
            action('Add medicine', 'Manage catalogue', 'pill', '/pharmacy', 3),
            action(
              'Add stock',
              'Receive a medicine batch',
              'package',
              '/pharmacy',
              3,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Low-stock medicines',
            'package',
            lowStock.map((m) => ({
              title: m.name,
              description: `Reorder level: ${m.reorder} units`,
              value: `${stockFor(m.name)} units`,
              status: status('Low stock', 'warning'),
            })),
          ),
          list(
            'Expiry alerts',
            'calendar',
            expiryAlerts.map((b) => ({
              title: b.medicine,
              description: `Batch ${b.id} · expires ${dateLabel(b.expires)}`,
              status: status(batchStatus(b), serviceTone(batchStatus(b))),
            })),
            'Expired and quarantined batches cannot be dispensed.',
          ),
        ],
      },
    ],
  },
  ACCOUNTANT: {
    userName: 'Karan S.',
    hospitalName: city,
    title: 'Finance dashboard',
    description:
      'Review hospital invoices, collections, reconciliation and insurance claims.',
    context: 'Accounts workspace',
    metrics: [
      metric(
        'Collected today',
        money(collectedToday),
        'money',
        'blue',
        'Fictional recorded cash',
      ),
      metric(
        'Outstanding balance',
        money(outstandingTotal),
        'wallet',
        'green',
        'Issued invoices only',
      ),
      metric(
        'Pending invoices',
        String(pendingInvoices.length),
        'records',
        'gold',
        'Draft or outstanding',
      ),
      metric(
        'Pending claims',
        String(pendingClaims.length),
        'shield',
        'rose',
        'Insurance review',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Recent invoices',
            'records',
            ['Invoice / patient', 'Total', 'Outstanding'],
            invoices.map((i) =>
              row(
                i.id,
                [
                  `${i.id} · ${patientById(i.patient)!.name}`,
                  money(totalFor(i)),
                  i.issued ? money(outstandingFor(i)) : 'Not issued',
                ],
                status(invoiceStatus(i), billingTone(invoiceStatus(i))),
              ),
            ),
          ),
          actions(
            action(
              'Record cash payment',
              'Apply an invoice payment',
              'money',
              '/billing',
              3,
            ),
            action(
              'Reconcile payments',
              'Review payment records',
              'check',
              '/billing',
              3,
            ),
            action(
              'Review claims',
              'Insurance workflow',
              'shield',
              '/billing',
              3,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Recent payments',
            'wallet',
            payments.map((p) => ({
              title: p.invoice,
              description: p.method,
              value: money(p.amount),
              status: status(p.status, billingTone(p.status)),
            })),
            `${reconciliationQueue.length} recorded cash payment awaiting reconciliation. Online attempts are illustrative only.`,
          ),
          list(
            'Insurance claims',
            'shield',
            claims.map((c) => ({
              title: c.id,
              description: c.invoice,
              status: status(c.status, billingTone(c.status)),
              value: money(c.requested),
            })),
          ),
        ],
      },
    ],
  },
  PATIENT: {
    userName: 'Rohan Verma',
    hospitalName: city,
    title: 'Your care overview',
    description:
      'Find your appointments, released records, prescriptions and hospital invoices.',
    context: 'Personal patient workspace',
    metrics: [
      metric(
        'Upcoming appointments',
        String(patientUpcoming.length),
        'calendar',
        'teal',
        'Your bookings',
      ),
      metric(
        'Prescriptions',
        String(ownPrescriptions.length),
        'records',
        'green',
        'Your released prescriptions',
      ),
      metric(
        'Available lab reports',
        String(ownLabReports.length),
        'lab',
        'blue',
        'Approved reports only',
      ),
      metric(
        'Outstanding balance',
        money(ownOutstanding),
        'wallet',
        'gold',
        'Your issued invoices',
      ),
    ],
    sections: [
      {
        layout: 'wide',
        panels: [
          table(
            'Upcoming appointments',
            'calendar',
            ['Date & time', 'Doctor', 'Department'],
            patientUpcoming.map((v) =>
              row(
                v.id,
                [
                  `${dateLabel(v.date)} · ${time(v.start)}`,
                  doctorById(v.doctor)!.name,
                  doctorById(v.doctor)!.department,
                ],
                visitStatus(v),
              ),
            ),
            'Your fictional bookings.',
          ),
          actions(
            action(
              'Book appointment',
              'Find a doctor and slot',
              'calendar',
              '/portal',
              2,
            ),
            action(
              'View my records',
              'Your released medical history',
              'records',
              '/portal',
              2,
            ),
            action(
              'View my invoices',
              'Your hospital billing',
              'money',
              '/portal',
              3,
            ),
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list('Recent prescriptions', 'records', rxList(ownPrescriptions)),
          list(
            'Available lab reports',
            'lab',
            ownLabReports.map((o) => ({
              title: labOrderLabel(o),
              description: `${o.id} · ${dateLabel(o.date)}`,
              status: status('Approved', 'success'),
            })),
            'Only released reports are shown. Downloads will be connected in Phase 3.',
          ),
        ],
      },
      {
        layout: 'equal',
        panels: [
          list(
            'Medical history',
            'records',
            ownReleasedRecords.map((r) => ({
              title: r.id,
              description: `${dateLabel(r.date)} · ${doctorById(r.doctor)!.department}`,
              status: status('Released', 'success'),
            })),
          ),
          list(
            'My invoices',
            'wallet',
            ownInvoices.map((i) => ({
              title: i.id,
              description: `${dateLabel(i.date)} · ${money(totalFor(i))} total`,
              value: money(outstandingFor(i)),
              status: status(invoiceStatus(i), billingTone(invoiceStatus(i))),
            })),
          ),
        ],
      },
    ],
  },
};

// A preview parameter is not an identity or authorization input. Production fails closed.
export function resolvePreviewRole(
  environment: string | undefined,
  requested: unknown,
): Role | null {
  if (environment !== 'development') return null;
  if (requested === undefined) return 'HOSPITAL_ADMIN';
  return typeof requested === 'string' &&
    Object.prototype.hasOwnProperty.call(dashboardPreviews, requested)
    ? (requested as Role)
    : null;
}
