import type { Role } from '@medcore/types';

// One fictional dataset, shared by the clinical previews and dashboard summaries.
// Never use these identifiers as API authorization or a production data fallback.
export const demoDate = '2026-12-09';
export const demoMinute = 615; // 10:15 IST
export const demoHospital = 'City Care Hospital';
export type ClinicalRoute = '/availability' | '/patients' | '/appointments';
export type ClinicalQuery = Record<string, string | string[] | undefined>;
export type Tone = 'neutral' | 'success' | 'warning' | 'info' | 'danger';
export type VisitStatus =
  | 'Pending'
  | 'Confirmed'
  | 'In progress'
  | 'Completed'
  | 'Cancelled'
  | 'No show';
export type SlotStatus = 'Available' | 'Booked' | 'Unavailable' | 'Elapsed';
export type Window = {
  weekday: number;
  start: number;
  end: number;
  duration: number;
};
export type Doctor = {
  id: string;
  name: string;
  department: string;
  fee: number;
  windows: Window[];
  exceptions: { date: string; start: number; end: number; reason: string }[];
};
export type Patient = {
  id: string;
  name: string;
  dob: string;
  sex: string;
  registered: string;
  city: string;
  doctors: string[];
  nurseAssigned: boolean;
  email: string;
};
export type Visit = {
  id: string;
  patient: string;
  doctor: string;
  date: string;
  start: number;
  end: number;
  kind: 'Consultation' | 'Follow-up';
  status: VisitStatus;
  emergency: boolean;
  history: VisitStatus[];
};
const windows = (end: number): Window[] =>
  [1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    start: 540,
    end: weekday === 6 ? 720 : end,
    duration: 30,
  }));
export const demoDoctors: Doctor[] = [
  {
    id: 'DOC-01',
    name: 'Dr. Arjun Mehta',
    department: 'Cardiology',
    fee: 800,
    windows: windows(780),
    exceptions: [
      {
        date: '2026-12-10',
        start: 600,
        end: 720,
        reason: 'Schedule exception',
      },
    ],
  },
  {
    id: 'DOC-02',
    name: 'Dr. S. Patel',
    department: 'General Medicine',
    fee: 500,
    windows: windows(780),
    exceptions: [
      {
        date: '2026-12-11',
        start: 540,
        end: 600,
        reason: 'Schedule exception',
      },
    ],
  },
];
const p = (
  n: number,
  name: string,
  dob: string,
  sex: string,
  registered: string,
  doctors: string[],
  nurseAssigned = false,
): Patient => ({
  id: `DEMO-P-${String(n).padStart(3, '0')}`,
  name,
  dob,
  sex,
  registered,
  city: 'New Delhi',
  doctors,
  nurseAssigned,
  email: `patient${n}@example.invalid`,
});
export const demoPatients: Patient[] = [
  p(
    1,
    'Rohan Verma',
    '1981-04-18',
    'Male',
    '2026-11-20',
    ['DOC-01', 'DOC-02'],
    true,
  ),
  p(2, 'Nisha Shah', '1992-06-02', 'Female', '2026-11-23', ['DOC-01'], true),
  p(3, 'Arnav Rao', '1988-11-03', 'Male', '2026-12-01', ['DOC-01'], true),
  p(4, 'Kavya Sen', '1995-02-14', 'Female', '2026-12-03', ['DOC-01'], true),
  p(5, 'Dev Joshi', '1975-08-07', 'Male', '2026-12-04', ['DOC-01']),
  p(24, 'Mira Nair', '1986-07-21', 'Female', demoDate, ['DOC-02']),
  p(25, 'Aarav Das', '1999-01-13', 'Male', demoDate, ['DOC-02']),
  p(26, 'Isha Shah', '1997-03-25', 'Female', demoDate, ['DOC-02']),
];
const histories: Record<VisitStatus, VisitStatus[]> = {
  Pending: ['Pending'],
  Confirmed: ['Pending', 'Confirmed'],
  'In progress': ['Pending', 'Confirmed', 'In progress'],
  Completed: ['Pending', 'Confirmed', 'In progress', 'Completed'],
  Cancelled: ['Pending', 'Confirmed', 'Cancelled'],
  'No show': ['Pending', 'Confirmed', 'No show'],
};
const v = (
  n: number,
  patient: number,
  doctor: string,
  date: string,
  start: number,
  status: VisitStatus,
  kind: Visit['kind'] = 'Consultation',
  emergency = false,
): Visit => ({
  id: `APT-DEMO-${String(n).padStart(3, '0')}`,
  patient: `DEMO-P-${String(patient).padStart(3, '0')}`,
  doctor,
  date,
  start,
  end: start + 30,
  kind,
  status,
  emergency,
  history: [...histories[status]],
});
export const demoAppointments: Visit[] = [
  v(17, 1, 'DOC-01', '2026-12-05', 540, 'Completed'),
  v(18, 5, 'DOC-01', '2026-12-07', 600, 'Completed'),
  v(19, 3, 'DOC-01', '2026-12-08', 630, 'Completed'),
  v(1, 1, 'DOC-01', '2026-12-07', 540, 'Completed'),
  v(2, 2, 'DOC-01', '2026-12-08', 570, 'Completed'),
  v(3, 3, 'DOC-01', demoDate, 540, 'No show'),
  v(4, 1, 'DOC-01', demoDate, 570, 'Completed'),
  v(5, 2, 'DOC-01', demoDate, 600, 'In progress', 'Follow-up'),
  v(6, 3, 'DOC-01', demoDate, 630, 'Confirmed'),
  v(7, 4, 'DOC-01', demoDate, 660, 'Confirmed', 'Follow-up'),
  v(8, 5, 'DOC-01', demoDate, 690, 'Pending', 'Follow-up'),
  v(9, 24, 'DOC-02', demoDate, 630, 'Confirmed'),
  v(10, 25, 'DOC-02', demoDate, 660, 'Cancelled'),
  v(11, 26, 'DOC-02', demoDate, 810, 'Pending', 'Consultation', true),
  v(12, 1, 'DOC-01', '2026-12-10', 540, 'Confirmed', 'Follow-up'),
  v(13, 1, 'DOC-02', '2026-12-12', 690, 'Pending'),
  v(14, 2, 'DOC-01', '2026-12-12', 570, 'Confirmed', 'Follow-up'),
  v(15, 4, 'DOC-01', '2026-12-16', 600, 'Confirmed', 'Follow-up'),
  v(16, 5, 'DOC-01', '2026-12-21', 630, 'Pending', 'Follow-up'),
];
export const todayAppointments = demoAppointments.filter(
  (item) => item.date === demoDate,
);
export const doctorToday = todayAppointments.filter(
  (item) => item.doctor === 'DOC-01',
);
export const patientUpcoming = demoAppointments.filter(
  (item) =>
    item.patient === 'DEMO-P-001' &&
    item.date > demoDate &&
    ['Pending', 'Confirmed'].includes(item.status),
);
export const doctorFollowups = demoAppointments.filter(
  (item) =>
    item.doctor === 'DOC-01' &&
    item.date > demoDate &&
    item.kind === 'Follow-up' &&
    ['Pending', 'Confirmed'].includes(item.status),
);
export const registeredToday = demoPatients.filter(
  (item) => item.registered === demoDate,
);
export const statusTone = (status: string): Tone =>
  ['Completed', 'Confirmed', 'Available', 'Active'].includes(status)
    ? 'success'
    : ['Pending'].includes(status)
      ? 'warning'
      : ['In progress', 'Booked'].includes(status)
        ? 'info'
        : status === 'Emergency'
          ? 'danger'
          : 'neutral';
export const patientById = (id: string) =>
  demoPatients.find((item) => item.id === id);
export const doctorById = (id: string) =>
  demoDoctors.find((item) => item.id === id);
const scalar = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export function dateLabel(date: string) {
  return dateFormat.format(new Date(`${date}T00:00:00Z`));
}
export function clock(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}
export function ageAt(dob: string) {
  const [y, m, d] = dob.split('-').map(Number);
  const [year, month, day] = demoDate.split('-').map(Number);
  return year - y - (m > month || (m === month && d > day) ? 1 : 0);
}
export function dayOffset(date: string, offset: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
export function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
export const demoDates = Array.from({ length: 23 }, (_, i) =>
  dayOffset('2026-12-05', i),
);
export const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const overlaps = (a: number, b: number, c: number, d: number) =>
  a < d && c < b;
export const occupies = (visit: Visit) =>
  !['Cancelled', 'No show'].includes(visit.status);
export type Slot = {
  date: string;
  start: number;
  end: number;
  status: SlotStatus;
};
export function slotsFor(doctor: Doctor, date: string): Slot[] {
  const result: Slot[] = [];
  for (const window of doctor.windows.filter(
    (item) => item.weekday === weekday(date),
  )) {
    for (
      let start = window.start;
      start + window.duration <= window.end;
      start += window.duration
    ) {
      const end = start + window.duration;
      const booked = demoAppointments.some(
        (item) =>
          item.doctor === doctor.id &&
          item.date === date &&
          occupies(item) &&
          overlaps(start, end, item.start, item.end),
      );
      const blocked = doctor.exceptions.some(
        (item) =>
          item.date === date && overlaps(start, end, item.start, item.end),
      );
      const elapsed =
        date < demoDate || (date === demoDate && start <= demoMinute);
      result.push({
        date,
        start,
        end,
        status: blocked
          ? 'Unavailable'
          : booked
            ? 'Booked'
            : elapsed
              ? 'Elapsed'
              : 'Available',
      });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}
export const clinicalRoles: Record<ClinicalRoute, readonly Role[]> = {
  '/availability': ['HOSPITAL_ADMIN', 'DOCTOR'],
  '/patients': ['RECEPTIONIST', 'HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'],
  '/appointments': ['RECEPTIONIST', 'HOSPITAL_ADMIN', 'DOCTOR'],
};
export function resolveClinicalRole(
  env: string | undefined,
  route: ClinicalRoute,
  requested: unknown,
): Role | null {
  if (env !== 'development') return null;
  if (requested === undefined) return clinicalRoles[route][0];
  return typeof requested === 'string' &&
    clinicalRoles[route].some((role) => role === requested)
    ? (requested as Role)
    : null;
}
export function scopedDoctors(role: Role) {
  return role === 'DOCTOR'
    ? demoDoctors.filter((item) => item.id === 'DOC-01')
    : demoDoctors;
}
export function scopedPatients(role: Role) {
  if (role === 'DOCTOR')
    return demoPatients.filter((item) => item.doctors.includes('DOC-01'));
  if (role === 'NURSE')
    return demoPatients.filter((item) => item.nurseAssigned);
  if (role === 'HOSPITAL_ADMIN' || role === 'RECEPTIONIST') return demoPatients;
  return [];
}
export function scopedVisits(role: Role) {
  const patients = scopedPatients(role);
  return demoAppointments.filter(
    (item) =>
      patients.some((p) => p.id === item.patient) &&
      (role !== 'DOCTOR' || item.doctor === 'DOC-01'),
  );
}
export function visitActions(role: Role, visit: Visit): string[] {
  const pending = visit.status === 'Pending';
  const confirmed = visit.status === 'Confirmed';
  const future =
    visit.date > demoDate ||
    (visit.date === demoDate && visit.start > demoMinute);
  const started =
    visit.date < demoDate ||
    (visit.date === demoDate && visit.start <= demoMinute);
  if (role === 'DOCTOR' && visit.doctor === 'DOC-01')
    return confirmed && started
      ? ['Start encounter']
      : visit.status === 'In progress'
        ? ['Complete encounter']
        : [];
  if (role !== 'RECEPTIONIST') return [];
  return [
    ...(pending ? ['Confirm'] : []),
    ...((pending || confirmed) && future ? ['Reschedule', 'Cancel'] : []),
    ...(confirmed && started ? ['Mark no-show'] : []),
    ...(['Cancelled', 'No show'].includes(visit.status) ? ['Soft delete'] : []),
  ];
}
export type Field = {
  label: string;
  type?: 'text' | 'date' | 'time' | 'number' | 'email' | 'select';
  value?: string;
  options?: string[];
  optional?: boolean;
  min?: number;
  max?: number;
};
export type Action = {
  label: string;
  description: string;
  fields?: Field[];
  kind?: 'booking' | 'emergency' | 'reschedule' | 'schedule' | 'exception';
  patient?: string;
  doctor?: string;
  appointment?: string;
  originalWindow?: Window;
  originalException?: { date: string; start: number; end: number };
  sensitive?: boolean;
};
export type RecordRow = {
  id: string;
  title: string;
  subtitle?: string;
  values: string[];
  status?: string;
  detail?: { label: string; value: string }[];
  actions?: Action[];
  history?: { title: string; description: string; status?: string }[];
  profileTabs?: string[];
};
export type Tab = {
  id: string;
  label: string;
  title: string;
  description: string;
  columns: string[];
  rows: RecordRow[];
  groupLabel?: string;
  groupIndex?: number;
  calendar?: { date: string; slots: Slot[] }[];
};
export type BookingOption = {
  doctor: string;
  date: string;
  start: number;
  end: number;
  blockedPatients: string[];
};
const field = (
  label: string,
  value = '',
  type: Field['type'] = 'text',
): Field => ({ label, value, type });
const select = (label: string, options: string[], value = ''): Field => ({
  label,
  type: 'select',
  options,
  value,
});
const booking = (patient?: string): Action => ({
  label: 'Book appointment',
  description:
    'Review a normal appointment using available slots in the fictional schedule.',
  kind: 'booking',
  patient,
});
const patientFields = (patient?: Patient): Field[] => [
  field('Full name', patient?.name),
  field('Date of birth', patient?.dob, 'date'),
  select('Sex', ['Male', 'Female', 'Other', 'Prefer not to say'], patient?.sex),
  { ...field('Email address', patient?.email, 'email'), optional: true },
  { ...field('Mobile number'), optional: true },
  field('Address'),
  field('City', patient?.city),
  field('State'),
  field('Postal code'),
  field('Emergency contact name'),
  field('Emergency contact phone'),
  field('Relationship'),
];
function visitRow(visit: Visit, role: Role): RecordRow {
  const patient = patientById(visit.patient)!;
  const doctor = doctorById(visit.doctor)!;
  const actions: Action[] = visitActions(role, visit).map((label) => ({
    label,
    description: `Review the proposed ${label.toLowerCase()} action. The appointment remains unchanged.`,
    sensitive: [
      'Cancel',
      'Soft delete',
      'Mark no-show',
      'Complete encounter',
    ].includes(label),
    ...(label === 'Reschedule'
      ? {
          kind: 'reschedule' as const,
          patient: patient.id,
          doctor: doctor.id,
          appointment: visit.id,
        }
      : {}),
  }));
  return {
    id: visit.id,
    title: patient.name,
    subtitle: `${visit.id} · ${patient.id}`,
    values: [
      `${clock(visit.start)}–${clock(visit.end)}`,
      doctor.name,
      doctor.department,
      visit.emergency ? 'Emergency' : 'Routine',
    ],
    status: visit.status,
    detail: [
      { label: 'Appointment ID', value: visit.id },
      { label: 'Patient', value: patient.name },
      { label: 'Patient ID', value: patient.id },
      { label: 'Doctor', value: doctor.name },
      { label: 'Department', value: doctor.department },
      { label: 'Date', value: dateLabel(visit.date) },
      {
        label: 'Time (IST)',
        value: `${clock(visit.start)}–${clock(visit.end)}`,
      },
      { label: 'Visit category', value: visit.kind },
      { label: 'Priority', value: visit.emergency ? 'Emergency' : 'Routine' },
    ],
    actions,
    history: visit.history.map((status, index) => ({
      title: status,
      description: `Lifecycle step ${index + 1} · fictional status history`,
      status,
    })),
  };
}
function patientRow(patient: Patient, role: Role): RecordRow {
  const clinical = role === 'DOCTOR' || role === 'NURSE';
  const demographicEdit = role === 'RECEPTIONIST';
  const history = clinical
    ? scopedVisits(role)
        .filter((v) => v.patient === patient.id && v.status === 'Completed')
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((v) => ({
          title: `${v.kind} · ${doctorById(v.doctor)!.name}`,
          description: `${dateLabel(v.date)} · ${v.id}`,
          status: v.status,
        }))
    : undefined;
  return {
    id: patient.id,
    title: patient.name,
    subtitle: patient.id,
    values: demographicEdit
      ? [
          `${ageAt(patient.dob)} years · ${patient.sex}`,
          patient.email,
          dateLabel(patient.registered),
        ]
      : [
          `${ageAt(patient.dob)} years · ${patient.sex}`,
          dateLabel(patient.registered),
        ],
    status: 'Active',
    detail: [
      { label: 'Patient ID', value: patient.id },
      { label: 'Full name', value: patient.name },
      {
        label: 'Age / sex',
        value: `${ageAt(patient.dob)} years · ${patient.sex}`,
      },
      { label: 'Registered', value: dateLabel(patient.registered) },
      ...(role === 'HOSPITAL_ADMIN'
        ? []
        : [
            { label: 'Date of birth', value: dateLabel(patient.dob) },
            { label: 'City', value: patient.city },
          ]),
      ...(demographicEdit
        ? [
            { label: 'Email', value: patient.email },
            {
              label: 'Phone / emergency contact',
              value: 'Not provided in this sample',
            },
            { label: 'Address', value: 'Not provided in this sample' },
          ]
        : []),
    ],
    profileTabs: clinical
      ? ['Profile', 'Encounter history', 'Medical summary']
      : ['Profile'],
    history,
    actions: demographicEdit
      ? [
          {
            label: 'Edit patient',
            description: 'Review permitted demographic and contact changes.',
            fields: patientFields(patient),
          },
          booking(patient.id),
          {
            label: 'Soft delete',
            description:
              'Review archival of the patient record. Clinical records are preserved.',
            sensitive: true,
          },
        ]
      : [],
  };
}
export function buildClinicalState(
  route: ClinicalRoute,
  role: Role,
  query: ClinicalQuery,
) {
  const doctors = scopedDoctors(role),
    patients = scopedPatients(role),
    visits = scopedVisits(role);
  const selectedDoctor =
    doctors.find((item) => item.id === scalar(query.doctor)) ?? doctors[0];
  const selectedDate = demoDates.includes(scalar(query.date))
    ? scalar(query.date)
    : demoDate;
  const weekStart = dayOffset(selectedDate, -((weekday(selectedDate) + 6) % 7));
  const weekDates = Array.from({ length: 7 }, (_, i) =>
    dayOffset(weekStart, i),
  );
  let tabs: Tab[] = [],
    primary: Action[] = [],
    metrics: { label: string; value: string; detail: string }[] = [];
  if (route === '/availability') {
    const schedule = selectedDoctor.windows;
    const calendar = weekDates.map((date) => ({
      date,
      slots: slotsFor(selectedDoctor, date),
    }));
    const allSlots = calendar.flatMap((day) => day.slots);
    const windowFields = (item?: Window): Field[] => [
      select('Weekday', weekdays, item ? weekdays[item.weekday] : ''),
      field('Start time', item ? clock(item.start) : '09:00', 'time'),
      field('End time', item ? clock(item.end) : '12:00', 'time'),
      {
        label: 'Slot duration (minutes)',
        type: 'number',
        value: String(item?.duration ?? 30),
        min: 5,
        max: 120,
      },
    ];
    const exceptionFields = (item?: Doctor['exceptions'][number]): Field[] => [
      field('Date', item?.date ?? selectedDate, 'date'),
      field('Start time', item ? clock(item.start) : '09:00', 'time'),
      field('End time', item ? clock(item.end) : '12:00', 'time'),
      field('Reason', item?.reason ?? ''),
    ];
    const scheduleAction = (item?: Window): Action => ({
      label: item ? 'Edit availability' : 'Add availability',
      description:
        'Review a recurring weekly time window. Overlaps and slot duration must be validated before saving in Phase 2.',
      kind: 'schedule',
      doctor: selectedDoctor.id,
      originalWindow: item,
      fields: windowFields(item),
    });
    const exceptionAction = (item?: Doctor['exceptions'][number]): Action => ({
      label: item ? 'Edit date exception' : 'Add date exception',
      description:
        'Review a date-specific unavailable period. Existing appointments must be reconciled before applying a change.',
      kind: 'exception',
      doctor: selectedDoctor.id,
      originalException: item,
      fields: exceptionFields(item),
    });
    primary = [
      scalar(query.tab) === 'exceptions' ? exceptionAction() : scheduleAction(),
    ];
    tabs = [
      {
        id: 'calendar',
        label: 'Calendar',
        title: 'Availability calendar',
        description:
          'One week of scheduled time slots, bookings and exceptions.',
        columns: [],
        rows: [],
        calendar,
      },
      {
        id: 'weekly',
        label: 'Weekly schedule',
        title: 'Recurring weekly schedule',
        description:
          'Configured working windows for this doctor. Time zone: Asia/Kolkata.',
        columns: ['Working window', 'Slot length', 'Slots per window'],
        rows: schedule.map((item) => ({
          id: `window-${item.weekday}-${item.start}`,
          title: weekdays[item.weekday],
          values: [
            `${clock(item.start)}–${clock(item.end)}`,
            `${item.duration} min`,
            String(Math.floor((item.end - item.start) / item.duration)),
          ],
          status: 'Active',
          actions: [scheduleAction(item)],
        })),
      },
      {
        id: 'exceptions',
        label: 'Date exceptions',
        title: 'Schedule exceptions',
        description:
          'Temporary unavailability takes precedence over recurring schedule.',
        columns: ['Time window', 'Reason'],
        rows: selectedDoctor.exceptions.map((item, i) => ({
          id: `exception-${i}`,
          title: dateLabel(item.date),
          values: [`${clock(item.start)}–${clock(item.end)}`, item.reason],
          status: 'Unavailable',
          actions: [exceptionAction(item)],
        })),
      },
      {
        id: 'slots',
        label: 'Time slots',
        title: 'Generated time slots',
        description:
          'Open, occupied and unavailable slots on the selected date. Past slots cannot be booked.',
        columns: ['Date', 'Duration'],
        rows: slotsFor(selectedDoctor, selectedDate).map((item) => ({
          id: `slot-${item.start}`,
          title: `${clock(item.start)}–${clock(item.end)}`,
          values: [dateLabel(item.date), `${item.end - item.start} min`],
          status: item.status,
        })),
      },
    ];
    metrics = [
      {
        label: 'Available slots',
        value: String(allSlots.filter((s) => s.status === 'Available').length),
        detail: 'Selected week · future only',
      },
      {
        label: 'Booked slots',
        value: String(allSlots.filter((s) => s.status === 'Booked').length),
        detail: 'Selected week · occupying visits',
      },
      {
        label: 'Blocked slots',
        value: String(
          allSlots.filter((s) => s.status === 'Unavailable').length,
        ),
        detail: 'Selected week · exceptions',
      },
    ];
  } else if (route === '/patients') {
    const rows = patients.map((item) => patientRow(item, role));
    tabs = [
      {
        id: 'directory',
        label: 'Patient directory',
        title: 'Patient directory',
        description:
          role === 'DOCTOR' || role === 'NURSE'
            ? 'Assigned patients only.'
            : 'Authorized hospital demographic directory.',
        columns:
          role === 'RECEPTIONIST'
            ? ['Age / sex', 'Contact', 'Registered']
            : ['Age / sex', 'Registered'],
        rows,
        groupLabel: 'Sex',
        groupIndex: 0,
      },
    ];
    if (role === 'RECEPTIONIST')
      primary = [
        {
          label: 'Register patient',
          description:
            'Review patient demographics and emergency contact information. A unique UHID will be assigned by the backend.',
          fields: patientFields(),
        },
      ];
    metrics = [
      {
        label: 'Patients in scope',
        value: String(patients.length),
        detail: 'Fictional directory',
      },
      {
        label: 'Registered today',
        value: String(patients.filter((p) => p.registered === demoDate).length),
        detail: '9 December 2026',
      },
      {
        label: 'Registered earlier',
        value: String(patients.filter((p) => p.registered < demoDate).length),
        detail: 'Existing records',
      },
    ];
  } else {
    const rows = visits
      .filter((item) => item.date === selectedDate)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
      .map((item) => visitRow(item, role));
    const description =
      'All statuses use the approved appointment lifecycle. Emergency is a separate priority flag.';
    tabs = [
      {
        id: 'list',
        label: 'List',
        title: 'Appointments',
        description,
        columns: ['Time (IST)', 'Doctor', 'Department', 'Priority'],
        rows,
        groupLabel: 'Department',
        groupIndex: 2,
      },
      {
        id: 'calendar',
        label: 'Calendar',
        title: 'Weekly appointment calendar',
        description:
          'Choose a day to inspect its appointments. All displayed visits are within the selected role scope.',
        columns: ['Time (IST)', 'Doctor', 'Department', 'Priority'],
        rows,
        groupLabel: 'Department',
        groupIndex: 2,
      },
    ];
    if (role === 'RECEPTIONIST')
      primary = [
        booking(),
        {
          label: 'Emergency booking',
          description:
            'Review an emergency appointment outside normal slot selection. The backend must enforce patient conflict protection and audit the reason.',
          kind: 'emergency',
        },
      ];
    const day = visits.filter((item) => item.date === selectedDate);
    metrics = [
      {
        label: 'Appointments',
        value: String(day.length),
        detail: 'Selected day · all statuses',
      },
      {
        label: 'Pending / confirmed',
        value: String(
          day.filter((v) => v.status === 'Pending' || v.status === 'Confirmed')
            .length,
        ),
        detail: 'Awaiting visit',
      },
      {
        label: 'Completed',
        value: String(day.filter((v) => v.status === 'Completed').length),
        detail: 'Completed encounters',
      },
      {
        label: 'Emergency',
        value: String(day.filter((v) => v.emergency).length),
        detail: 'Separate priority flag',
      },
    ];
  }
  const tab = tabs.find((item) => item.id === scalar(query.tab)) ?? tabs[0];
  const search = scalar(query.q).trim().slice(0, 120);
  const statuses =
    route === '/appointments'
      ? [...new Set(visits.map((v) => v.status))]
      : [
          ...new Set(
            tab.rows
              .map((row) => row.status)
              .filter((s): s is string => Boolean(s)),
          ),
        ];
  const status = statuses.some((s) => s === scalar(query.status))
    ? scalar(query.status)
    : '';
  const groups =
    route === '/patients'
      ? [...new Set(patients.map((p) => p.sex))]
      : route === '/appointments'
        ? [...new Set(doctors.map((d) => d.department))]
        : tab.groupIndex === undefined
          ? []
          : [...new Set(tab.rows.map((row) => row.values[tab.groupIndex!]))];
  const group = groups.includes(scalar(query.group)) ? scalar(query.group) : '';
  const doctorFilter =
    route === '/appointments' &&
    doctors.some((d) => d.id === scalar(query.doctor))
      ? scalar(query.doctor)
      : '';
  const registered =
    route === '/patients' &&
    ['today', 'earlier'].includes(scalar(query.registered))
      ? scalar(query.registered)
      : '';
  const filtered = tab.rows.filter(
    (row) =>
      (!search ||
        [row.id, row.title, row.subtitle, ...row.values, row.status]
          .join(' ')
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (!status || row.status === status) &&
      (!group ||
        (route === '/patients'
          ? patientById(row.id)?.sex === group
          : row.values[tab.groupIndex!] === group)) &&
      (!doctorFilter ||
        demoAppointments.find((v) => v.id === row.id)?.doctor ===
          doctorFilter) &&
      (!registered ||
        (registered === 'today'
          ? patientById(row.id)?.registered === demoDate
          : patientById(row.id)!.registered < demoDate)),
  );
  const size = 5,
    pageCount = Math.max(1, Math.ceil(filtered.length / size)),
    requested = Number(scalar(query.page));
  const page =
    Number.isSafeInteger(requested) && requested > 0
      ? Math.min(requested, pageCount)
      : 1;
  const rows = filtered.slice((page - 1) * size, page * size);
  const selected =
    rows.find((item) => item.id === scalar(query.record)) ?? null;
  const profileTab = selected?.profileTabs?.includes(scalar(query.profile))
    ? scalar(query.profile)
    : 'Profile';
  const mode = ['loading', 'empty', 'error'].includes(scalar(query.state))
    ? scalar(query.state)
    : 'ready';
  // Only send permitted, minimal booking options to the client; no clinical data is needed.
  const bookingOptions: BookingOption[] =
    role === 'RECEPTIONIST'
      ? demoDoctors.flatMap((d) =>
          demoDates.flatMap((date) =>
            slotsFor(d, date)
              .filter((s) => s.status === 'Available')
              .map((s) => ({
                doctor: d.id,
                date,
                start: s.start,
                end: s.end,
                blockedPatients: demoAppointments
                  .filter(
                    (v) =>
                      v.date === date &&
                      occupies(v) &&
                      overlaps(s.start, s.end, v.start, v.end),
                  )
                  .map((v) => v.patient),
              })),
          ),
        )
      : [];
  const bookingPatients =
    role === 'RECEPTIONIST'
      ? patients.map((p) => ({ id: p.id, name: p.name }))
      : [];
  const bookingDoctors = doctors.map((d) => ({
    id: d.id,
    name: d.name,
    department: d.department,
    fee: d.fee,
  }));
  const appointmentsByDate = weekDates.map((date) => ({
    date,
    count: visits.filter(
      (v) =>
        v.date === date &&
        (!doctorFilter || v.doctor === doctorFilter) &&
        (!group || doctorById(v.doctor)?.department === group) &&
        (!status || v.status === status) &&
        (!search ||
          [
            v.id,
            patientById(v.patient)?.name,
            v.patient,
            doctorById(v.doctor)?.name,
            doctorById(v.doctor)?.department,
            v.status,
            v.emergency ? 'Emergency' : 'Routine',
            `${clock(v.start)}–${clock(v.end)}`,
          ]
            .join(' ')
            .toLowerCase()
            .includes(search.toLowerCase())),
    ).length,
  }));
  const busy =
    role === 'RECEPTIONIST'
      ? demoAppointments
          .filter(occupies)
          .map(({ id, doctor, patient, date, start, end }) => ({
            id,
            doctor,
            patient,
            date,
            start,
            end,
          }))
      : [];
  const scheduleWindows =
    route === '/availability' ? selectedDoctor.windows : [];
  const scheduleExceptions =
    route === '/availability' ? selectedDoctor.exceptions : [];
  return {
    route,
    role,
    tab,
    tabs: tabs.map(({ id, label }) => ({ id, label })),
    primary,
    metrics,
    rows,
    selected,
    profileTab,
    search,
    status,
    statuses,
    group,
    groups,
    registered,
    doctorFilter,
    selectedDoctor: bookingDoctors.find((d) => d.id === selectedDoctor.id)!,
    selectedDate,
    weekDates,
    appointmentsByDate,
    total: filtered.length,
    page,
    pageCount,
    size,
    mode,
    bookingPatients,
    bookingDoctors,
    bookingOptions,
    busy,
    scheduleWindows,
    scheduleExceptions,
  };
}
export type ClinicalState = ReturnType<typeof buildClinicalState>;
