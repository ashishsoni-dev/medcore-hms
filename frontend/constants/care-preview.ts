import type { Role } from '@medcore/types';
import { adminPreviews } from './admin-preview.ts';
import {
  ageAt,
  clock,
  dateLabel,
  demoAppointments,
  demoDate,
  demoMinute,
  doctorById,
  patientById,
  scopedPatients,
  scopedVisits,
  type ClinicalQuery,
  type Tone,
} from './clinical-preview.ts';

// Synthetic preview fixtures only. They are not a substitute for the authorized APIs.
export type CareRoute = '/medical-records' | '/wards';
export const careRoles: Record<CareRoute, readonly Role[]> = {
  '/medical-records': ['DOCTOR', 'NURSE'],
  '/wards': ['NURSE', 'HOSPITAL_ADMIN', 'DOCTOR'],
};
export function resolveCareRole(
  env: string | undefined,
  route: CareRoute,
  requested: unknown,
): Role | null {
  if (env !== 'development') return null;
  if (requested === undefined) return careRoles[route][0];
  return typeof requested === 'string' &&
    careRoles[route].some((role) => role === requested)
    ? (requested as Role)
    : null;
}

export const demoRecords = demoAppointments
  .filter((v) => ['In progress', 'Completed'].includes(v.status))
  .map((v) => ({
    id: `MR-DEMO-${v.id.slice(-3)}`,
    appointment: v.id,
    patient: v.patient,
    doctor: v.doctor,
    date: v.date,
    start: v.start,
    released: v.status === 'Completed',
    status: v.status as 'In progress' | 'Completed',
  }));
export type DemoRecord = (typeof demoRecords)[number];
const clinicalDepartments = adminPreviews['/hospital-admin'].tabs
  .find((t) => t.id === 'departments')!
  .rows.filter(
    (r) =>
      r.status === 'Active' &&
      ['Cardiology', 'General Medicine', 'Nursing'].includes(r.values[0]),
  )
  .map((r) => r.values[0]);
const recordById = (id: string) => demoRecords.find((r) => r.id === id)!;
export function recordsFor(role: Role) {
  if (role !== 'DOCTOR' && role !== 'NURSE') return [];
  const visits = scopedVisits(role);
  return demoRecords.filter((r) => visits.some((v) => v.id === r.appointment));
}
export const ownReleasedRecords = demoRecords.filter(
  (r) => r.patient === 'DEMO-P-001' && r.released,
);

export const demoNotes = demoRecords.map((r) => ({
  id: `NOTE-${r.id.slice(-3)}`,
  record: r.id,
  author: doctorById(r.doctor)!.name,
  date: r.date,
  minute: r.start + 5,
  title:
    r.status === 'In progress'
      ? 'Follow-up encounter note'
      : 'Consultation note',
  // No clinical assertions or real treatment instructions in the synthetic notes.
  complaint: 'Fictional consultation',
  symptoms: 'Not specified in demo',
  differential: 'Not recorded',
  diagnosis: 'Not recorded',
  treatment: 'Not recorded',
  icd: 'Not recorded',
  note: 'Illustrative encounter documentation. No treatment recommendation.',
}));
export const demoVitals = [
  {
    id: 'V-017',
    record: 'MR-DEMO-017',
    date: '2026-12-05',
    minute: 545,
    systolic: 118,
    diastolic: 76,
    pulse: 78,
    temperature: 36.8,
    spo2: 98,
    height: 170,
    weight: 70,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-018',
    record: 'MR-DEMO-018',
    date: '2026-12-07',
    minute: 605,
    systolic: 120,
    diastolic: 78,
    pulse: 76,
    temperature: 36.7,
    spo2: 98,
    height: 174,
    weight: 72,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-019',
    record: 'MR-DEMO-019',
    date: '2026-12-08',
    minute: 635,
    systolic: 120,
    diastolic: 78,
    pulse: 76,
    temperature: 36.7,
    spo2: 98,
    height: 175,
    weight: 73,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-001',
    record: 'MR-DEMO-001',
    date: '2026-12-07',
    minute: 545,
    systolic: 118,
    diastolic: 76,
    pulse: 78,
    temperature: 36.8,
    spo2: 98,
    height: 170,
    weight: 70,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-002',
    record: 'MR-DEMO-002',
    date: '2026-12-08',
    minute: 575,
    systolic: 122,
    diastolic: 80,
    pulse: 82,
    temperature: 36.7,
    spo2: 98,
    height: 162,
    weight: 60,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-003',
    record: 'MR-DEMO-001',
    date: demoDate,
    minute: 525,
    systolic: 118,
    diastolic: 76,
    pulse: 78,
    temperature: 36.8,
    spo2: 98,
    height: 170,
    weight: 70,
    author: 'Nurse Priya S.',
  },
  {
    id: 'V-004',
    record: 'MR-DEMO-002',
    date: demoDate,
    minute: 530,
    systolic: 122,
    diastolic: 80,
    pulse: 82,
    temperature: 36.7,
    spo2: 98,
    height: 162,
    weight: 60,
    author: 'Nurse Priya S.',
  },
  {
    id: 'V-005',
    record: 'MR-DEMO-004',
    date: demoDate,
    minute: 575,
    systolic: 118,
    diastolic: 76,
    pulse: 78,
    temperature: 36.8,
    spo2: 98,
    height: 170,
    weight: 70,
    author: 'Dr. Arjun Mehta',
  },
  {
    id: 'V-006',
    record: 'MR-DEMO-005',
    date: demoDate,
    minute: 605,
    systolic: 122,
    diastolic: 80,
    pulse: 82,
    temperature: 36.7,
    spo2: 98,
    height: 162,
    weight: 60,
    author: 'Dr. Arjun Mehta',
  },
];
export const bmi = (height: number, weight: number) =>
  (weight / (height / 100) ** 2).toFixed(1);
export const vitalValues = (v: (typeof demoVitals)[number]) => [
  { label: 'Blood pressure', value: `${v.systolic}/${v.diastolic} mmHg` },
  { label: 'Pulse', value: `${v.pulse} bpm` },
  { label: 'Temperature', value: `${v.temperature.toFixed(1)} °C` },
  { label: 'SpO₂', value: `${v.spo2}%` },
  { label: 'Height', value: `${v.height} cm` },
  { label: 'Weight', value: `${v.weight} kg` },
  { label: 'BMI', value: bmi(v.height, v.weight) },
];
const latestVitals = (record: string) =>
  demoVitals
    .filter((v) => v.record === record)
    .sort((a, b) => b.date.localeCompare(a.date) || b.minute - a.minute)[0];
export const demoMedicines = [
  'Example medicine A',
  'Example medicine B',
  'Example medicine C',
];
// Nonexistent example products. The structured values are UI test data, never treatment instructions.
const demoItem = (medicine: string) => ({
  medicine,
  form: 'Tablet',
  dosage: '1 demo unit',
  frequency: 'OD',
  duration: 3,
  instructions: 'Fictional display only',
});
export const demoPrescriptions = [
  {
    id: 'RX-DEMO-312',
    record: 'MR-DEMO-001',
    items: [demoItem(demoMedicines[0]), demoItem(demoMedicines[1])],
    status: 'Pending',
    released: true,
  },
  {
    id: 'RX-DEMO-313',
    record: 'MR-DEMO-002',
    items: [demoItem(demoMedicines[1])],
    status: 'Pending',
    released: true,
  },
  {
    id: 'RX-DEMO-316',
    record: 'MR-DEMO-004',
    items: [demoItem(demoMedicines[2])],
    status: 'Pending',
    released: true,
  },
].map((r) => ({
  ...r,
  patient: recordById(r.record).patient,
  doctor: recordById(r.record).doctor,
  date: recordById(r.record).date,
}));
export const ownPrescriptions = demoPrescriptions.filter(
  (r) => r.patient === 'DEMO-P-001' && r.released,
);

export const demoWards = [
  { id: 'WARD-B', name: 'Ward B', department: 'Cardiology' },
  { id: 'WARD-C', name: 'Ward C', department: 'General Medicine' },
];
export const demoRooms = [
  { id: 'ROOM-B201', ward: 'WARD-B', name: 'Room 201', fee: 1200 },
  { id: 'ROOM-B202', ward: 'WARD-B', name: 'Room 202', fee: 1200 },
  { id: 'ROOM-C301', ward: 'WARD-C', name: 'Room 301', fee: 1000 },
  { id: 'ROOM-C302', ward: 'WARD-C', name: 'Room 302', fee: 1000 },
];
export const demoBeds = [
  { id: 'B-201', room: 'ROOM-B201', active: true },
  { id: 'B-204', room: 'ROOM-B201', active: true },
  { id: 'B-206', room: 'ROOM-B202', active: true },
  { id: 'C-301', room: 'ROOM-C301', active: true },
  { id: 'C-302', room: 'ROOM-C301', active: true },
  { id: 'C-303', room: 'ROOM-C302', active: false },
];
export const demoAllocations = [
  {
    id: 'ALLOC-001',
    bed: 'B-204',
    patient: 'DEMO-P-001',
    record: 'MR-DEMO-001',
    admitted: '2026-12-07',
    admittedMinute: 600,
    fee: 1200,
    discharged: null,
  },
  {
    id: 'ALLOC-002',
    bed: 'B-206',
    patient: 'DEMO-P-002',
    record: 'MR-DEMO-002',
    admitted: '2026-12-08',
    admittedMinute: 630,
    fee: 1200,
    discharged: null,
  },
];
export const activeAllocations = demoAllocations.filter((a) => !a.discharged);
export const allocationFor = (bed: string) =>
  activeAllocations.find((a) => a.bed === bed);
const roomById = (id: string) => demoRooms.find((r) => r.id === id)!;
const wardById = (id: string) => demoWards.find((w) => w.id === id)!;
const bedById = (id: string) => demoBeds.find((b) => b.id === id)!;
const wardForBed = (bed: string) => wardById(roomById(bedById(bed).room).ward);
export const bedStatus = (bed: (typeof demoBeds)[number]) =>
  allocationFor(bed.id) ? 'Occupied' : bed.active ? 'Available' : 'Unavailable';
export function careAllocations(role: Role) {
  const patients = scopedPatients(role);
  return role === 'NURSE' || role === 'DOCTOR'
    ? activeAllocations.filter((a) => patients.some((p) => p.id === a.patient))
    : [];
}
const assignedWards = ['WARD-B', 'WARD-C']; // Explicit fictional nurse ward assignment.
export function bedsFor(role: Role) {
  if (role === 'HOSPITAL_ADMIN') return demoBeds;
  if (role === 'NURSE')
    return demoBeds.filter((b) =>
      assignedWards.includes(roomById(b.room).ward),
    );
  if (role === 'DOCTOR')
    return demoBeds.filter((b) =>
      careAllocations(role).some((a) => a.bed === b.id),
    );
  return [];
}
export function bedCounts(beds: typeof demoBeds) {
  return {
    occupied: beds.filter((b) => bedStatus(b) === 'Occupied').length,
    available: beds.filter((b) => bedStatus(b) === 'Available').length,
    unavailable: beds.filter((b) => bedStatus(b) === 'Unavailable').length,
  };
}
export const occupancyByDepartment = demoWards.map((w) => {
  const beds = demoBeds.filter((b) => roomById(b.room).ward === w.id);
  return {
    name: w.department,
    capacity: beds.length,
    occupied: bedCounts(beds).occupied,
  };
});
export const demoCareTasks = activeAllocations.flatMap((a) => [
  {
    id: `TASK-${a.id}-V`,
    patient: a.patient,
    bed: a.bed,
    record: a.record,
    title: 'Record observations',
    minute: 660,
    status: 'Pending',
  },
  {
    id: `TASK-${a.id}-M`,
    patient: a.patient,
    bed: a.bed,
    record: a.record,
    title: 'Medication documentation',
    minute: 690,
    status: 'Pending',
  },
]);
export const demoMedicationNotes = [
  {
    id: 'MEDNOTE-001',
    record: 'MR-DEMO-001',
    patient: 'DEMO-P-001',
    bed: 'B-204',
    date: demoDate,
    minute: 540,
    author: 'Nurse Priya S.',
    medicine: demoMedicines[0],
    dose: '1 demo unit',
    note: 'Fictional documentation only. Not an instruction to administer medication.',
  },
];
export const wardVitals = demoVitals.filter(
  (v) =>
    activeAllocations.some((a) => a.record === v.record) && v.date === demoDate,
);

export type CareField = {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'select' | 'date' | 'time' | 'file';
  options?: { value: string; label: string }[];
  value?: string;
  optional?: boolean;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
};
export type CareAction = {
  id: string;
  label: string;
  description: string;
  fields: CareField[];
  kind?:
    | 'vitals'
    | 'prescription'
    | 'attachment'
    | 'allocate'
    | 'facility'
    | 'medication';
  deferred?: boolean;
  facility?: {
    kind: 'ward' | 'room' | 'bed';
    parent?: string;
    existing: { name: string; parent?: string }[];
  };
  snapshot?: { date: string; time: string };
  earliest?: { date: string; time: string };
};
export type Detail = { label: string; value: string };
export type CareRow = {
  id: string;
  title: string;
  subtitle?: string;
  values: string[];
  status: string;
  details: Detail[];
  actions: CareAction[];
  group?: string;
  recordHref?: string;
};
export type CareTab = {
  id: string;
  label: string;
  title: string;
  description: string;
  columns: string[];
  rows: CareRow[];
  actions: CareAction[];
};
export const careTone = (s: string): Tone =>
  ['Available', 'Released', 'Completed', 'Recorded', 'Active'].includes(s)
    ? 'success'
    : ['Occupied', 'In progress', 'Issued'].includes(s)
      ? 'info'
      : ['Pending', 'Review required'].includes(s)
        ? 'warning'
        : s === 'Unavailable'
          ? 'neutral'
          : 'neutral';
const scalar = (v: unknown) => (typeof v === 'string' ? v : '');
const opt = (value: string, label = value) => ({ value, label });
const text = (
  key: string,
  label: string,
  value = '',
  optional = false,
): CareField => ({ key, label, value, optional, maxLength: 200 });
const area = (key: string, label: string, optional = false): CareField => ({
  key,
  label,
  type: 'textarea',
  optional,
  maxLength: 2000,
});
const select = (
  key: string,
  label: string,
  options: CareField['options'],
  value = '',
  optional = false,
): CareField => ({ key, label, type: 'select', options, value, optional });
const num = (
  key: string,
  label: string,
  min: number,
  max: number,
  step = 1,
  value = '',
): CareField => ({ key, label, type: 'number', min, max, step, value });
const detail = (label: string, value: string) => ({ label, value });
const action = (
  id: string,
  label: string,
  description: string,
  fields: CareField[] = [],
  kind?: CareAction['kind'],
  deferred = false,
): CareAction => ({ id, label, description, fields, kind, deferred });
const row = (
  id: string,
  title: string,
  values: string[],
  status: string,
  details: Detail[],
  actions: CareAction[] = [],
  subtitle?: string,
): CareRow => ({ id, title, values, status, details, actions, subtitle });
const tab = (
  id: string,
  label: string,
  title: string,
  description: string,
  columns: string[],
  rows: CareRow[],
  actions: CareAction[] = [],
): CareTab => ({ id, label, title, description, columns, rows, actions });
const vitalsAction = () =>
  action(
    'vitals',
    'Record vitals',
    'Append an observation to this authorized record. Values are illustrative and are not assessed clinically.',
    [
      num('systolic', 'Systolic (mmHg)', 1, 400),
      num('diastolic', 'Diastolic (mmHg)', 1, 300),
      num('pulse', 'Pulse (bpm)', 1, 350),
      num('temperature', 'Temperature (°C)', 20, 50, 0.1),
      num('spo2', 'SpO₂ (%)', 0, 100, 0.1),
      num('height', 'Height (cm)', 1, 300, 0.1),
      num('weight', 'Weight (kg)', 0.1, 1000, 0.1),
    ],
    'vitals',
  );
const noteAction = () =>
  action(
    'note',
    'Append clinical note',
    'Append-only clinical documentation. Existing notes are never edited or deleted.',
    [
      text('complaint', 'Chief complaint'),
      area('symptoms', 'Symptoms', true),
      area('differential', 'Differential diagnosis', true),
      area('diagnosis', 'Confirmed diagnosis', true),
      area('plan', 'Treatment plan / instructions', true),
      text('icd', 'ICD-10 code', '', true),
    ],
  );
const historyAction = () =>
  action(
    'history',
    'Append history',
    'Review a new entry without altering historical records.',
    [
      select(
        'category',
        'History category',
        ['Allergy', 'Medication', 'Vaccination', 'Family history'].map((s) =>
          opt(s),
        ),
      ),
      area('entry', 'History entry'),
    ],
  );
const prescriptionAction = () =>
  action(
    'prescription',
    'Create prescription',
    'Review a multi-item fictional prescription. The backend will validate stock and issue the signed PDF in Phase 2.',
    [
      select(
        'medicine',
        'Medicine',
        demoMedicines.map((s) => opt(s)),
      ),
      select(
        'form',
        'Form',
        ['Tablet', 'Capsule', 'Syrup', 'Injection', 'Topical'].map((s) =>
          opt(s),
        ),
      ),
      text('dose', 'Dosage'),
      select(
        'frequency',
        'Frequency',
        ['OD', 'BD', 'TDS', 'QID', 'SOS'].map((s) => opt(s)),
      ),
      num('duration', 'Duration (days)', 1, 365),
      area('instructions', 'Instructions', true),
      select(
        'medicine2',
        'Second medicine (optional)',
        demoMedicines.map((s) => opt(s)),
        '',
        true,
      ),
      select(
        'form2',
        'Second form',
        ['Tablet', 'Capsule', 'Syrup', 'Injection', 'Topical'].map((s) =>
          opt(s),
        ),
        '',
        true,
      ),
      text('dose2', 'Second dosage', '', true),
      select(
        'frequency2',
        'Second frequency',
        ['OD', 'BD', 'TDS', 'QID', 'SOS'].map((s) => opt(s)),
        '',
        true,
      ),
      { ...num('duration2', 'Second duration (days)', 1, 365), optional: true },
    ],
    'prescription',
  );
const attachmentAction = () =>
  action(
    'attachment',
    'Review attachment',
    'Choose a fictional sample file. No file is read, uploaded or stored.',
    [
      {
        key: 'file',
        label: 'File (PDF, PNG, JPEG; up to 20 MB)',
        type: 'file',
      },
    ],
    'attachment',
  );
const medNoteAction = (allocation: (typeof demoAllocations)[number]) => ({
  ...action(
    'medication',
    'Record medication note',
    'Review an append-only medication administration entry, not a prescription.',
    [
      select(
        'medicine',
        'Medicine',
        demoMedicines.map((s) => opt(s)),
      ),
      text('dose', 'Documented dose'),
      {
        key: 'date',
        label: 'Administration date',
        type: 'date',
        value: demoDate,
      },
      {
        key: 'time',
        label: 'Administration time (IST)',
        type: 'time',
        value: clock(demoMinute),
      },
      area('note', 'Administration note'),
    ],
    'medication',
  ),
  snapshot: { date: demoDate, time: clock(demoMinute) },
  earliest: {
    date: allocation.admitted,
    time: clock(allocation.admittedMinute),
  },
});
const pdfAction = () =>
  action(
    'pdf',
    'View signed PDF workflow',
    'Signed prescription PDF generation, private download and print will be connected in Phase 2. No document is fabricated.',
    [],
    undefined,
    true,
  );
const labAction = () =>
  action(
    'lab',
    'Order lab test',
    'Laboratory order creation and approved reports are connected in Phase 3.',
    [],
    undefined,
    true,
  );
function recordDetails(r: DemoRecord): Detail[] {
  const p = patientById(r.patient)!;
  return [
    detail('Patient', p.name),
    detail('Patient ID', p.id),
    detail('Age / sex', `${ageAt(p.dob)} years · ${p.sex}`),
    detail('Appointment', r.appointment),
    detail('Doctor', doctorById(r.doctor)!.name),
    detail('Encounter date', dateLabel(r.date)),
    detail('Release state', r.released ? 'Released' : 'Not released'),
  ];
}
function vitalRow(v: (typeof demoVitals)[number]): CareRow {
  return row(
    v.id,
    `${dateLabel(v.date)} · ${clock(v.minute)}`,
    [
      v.author,
      `${v.systolic}/${v.diastolic}`,
      String(v.pulse),
      `${v.temperature.toFixed(1)} °C`,
      `${v.spo2}%`,
      bmi(v.height, v.weight),
    ],
    'Recorded',
    [detail('Recorded by', v.author), ...vitalValues(v)],
    [],
    v.id,
  );
}
function recordTabs(
  r: DemoRecord | undefined,
  role: Role,
  records: DemoRecord[],
): CareTab[] {
  const doc = role === 'DOCTOR';
  const overview = records.map((item) =>
    row(
      item.id,
      patientById(item.patient)!.name,
      [dateLabel(item.date), item.appointment, doctorById(item.doctor)!.name],
      item.status,
      recordDetails(item),
      [],
      item.id,
    ),
  );
  const vital = demoVitals
    .filter((v) => v.record === r?.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.minute - a.minute)
    .map(vitalRow);
  const notes = doc
    ? demoNotes
        .filter((n) => n.record === r?.id)
        .map((n) =>
          row(
            n.id,
            n.title,
            [`${dateLabel(n.date)} · ${clock(n.minute)}`, n.author],
            'Recorded',
            [
              detail('Chief complaint', n.complaint),
              detail('Symptoms', n.symptoms),
              detail('Differential diagnosis', n.differential),
              detail('Confirmed diagnosis', n.diagnosis),
              detail('Treatment plan', n.treatment),
              detail('ICD-10', n.icd),
              detail('Note', n.note),
            ],
            [],
            n.id,
          ),
        )
    : [];
  const rx = doc
    ? demoPrescriptions
        .filter((p) => p.record === r?.id)
        .map((p) =>
          row(
            p.id,
            p.id,
            [
              dateLabel(p.date),
              String(p.items.length),
              p.released ? 'Released' : 'Not released',
            ],
            p.status,
            [
              detail('Prescribing doctor', doctorById(p.doctor)!.name),
              ...p.items.map((m, i) =>
                detail(
                  `Item ${i + 1}`,
                  `${m.medicine} · ${m.form} · ${m.dosage} · ${m.frequency} · ${m.duration} days · ${m.instructions}`,
                ),
              ),
              detail('Signature / PDF', 'Not generated in preview'),
            ],
            [pdfAction()],
          ),
        )
    : [];
  const history = records
    .filter((x) => x.patient === r?.patient && x.status === 'Completed')
    .map((x) =>
      row(
        x.id,
        dateLabel(x.date),
        [x.appointment, doctorById(x.doctor)!.name],
        'Completed',
        [
          detail('Record ID', x.id),
          detail('Appointment', x.appointment),
          detail('Release state', x.released ? 'Released' : 'Not released'),
        ],
        [],
        x.id,
      ),
    );
  return [
    tab(
      'summary',
      'Encounter summary',
      'Authorized encounter directory',
      'Select an existing started or completed encounter. No record exists for a pending, cancelled or no-show appointment.',
      ['Date', 'Appointment', 'Doctor'],
      overview,
    ),
    tab(
      'vitals',
      'Vitals & BMI',
      'Observation history',
      'Recorded observations for the selected encounter. BMI is calculated from height and weight; no medical interpretation.',
      ['Recorded by', 'BP (mmHg)', 'Pulse', 'Temp.', 'SpO₂', 'BMI'],
      vital,
      r ? [vitalsAction()] : [],
    ),
    ...(doc
      ? [
          tab(
            'notes',
            'Clinical notes',
            'Append-only notes',
            'Review the selected encounter notes. Prior notes are immutable.',
            ['Recorded at', 'Author'],
            notes,
            r ? [noteAction()] : [],
          ),
          tab(
            'prescriptions',
            'Prescriptions',
            'Prescriptions',
            'Medicine items and authorized document actions. Example names are not medication instructions.',
            ['Issued', 'Items', 'Release'],
            rx,
            r?.status === 'In progress' ? [prescriptionAction()] : [],
          ),
        ]
      : []),
    tab(
      'history',
      'History',
      'Encounter and patient history',
      'Completed encounters for the selected authorized patient. No allergy, medication, vaccination or family-history findings have been entered in this sample.',
      ['Reference', 'Context'],
      r
        ? [
            ...history,
            ...['Allergy', 'Medication', 'Vaccination', 'Family history'].map(
              (label) =>
                row(
                  `history-${label.toLowerCase().replaceAll(' ', '-')}`,
                  label,
                  ['—', 'No entry in sample'],
                  'Not recorded',
                  [
                    detail('History category', label),
                    detail(
                      'Recorded information',
                      'Not recorded; absence of documentation does not mean absence of a condition.',
                    ),
                  ],
                ),
            ),
          ]
        : [],
      doc && r ? [historyAction()] : [],
    ),
    tab(
      'attachments',
      doc ? 'Labs & attachments' : 'Attachments',
      doc ? 'Laboratory & attachments' : 'Authorized attachments',
      'No files have been attached to this fictional encounter. Lab results and order integration are scheduled for Phase 3.',
      ['Type', 'Added'],
      [],
      doc && r ? [attachmentAction(), labAction()] : [],
    ),
  ];
}
const freeBedOptions = (role: Role) =>
  bedsFor(role)
    .filter((b) => bedStatus(b) === 'Available')
    .map((b) =>
      opt(
        b.id,
        `${b.id} · ${wardForBed(b.id).name} · ${roomById(b.room).name}`,
      ),
    );
const freePatientOptions = (role: Role) =>
  scopedPatients(role)
    .filter((p) => !activeAllocations.some((a) => a.patient === p.id))
    .map((p) => opt(p.id, `${p.name} · ${p.id}`));
const allocateAction = (role: Role, bed = '') =>
  action(
    'allocate',
    'Allocate bed',
    'Review an available bed and an unallocated assigned patient. The live service must atomically prevent conflicting allocations.',
    [
      select('patient', 'Assigned patient', freePatientOptions(role)),
      select('bed', 'Available bed', freeBedOptions(role), bed),
    ],
    'allocate',
  );
const dischargeAction = (a: (typeof demoAllocations)[number]) =>
  action(
    'discharge',
    'Review discharge',
    `Review release of bed ${a.bed}. The current room rate is ₹${a.fee.toLocaleString('en-IN')}/day. Actual discharge and charge calculation will be performed by the authorized backend.`,
    [area('reason', 'Discharge note', true)],
  );
function facilityAction(
  kind: 'ward' | 'room' | 'bed',
  id?: string,
): CareAction {
  const ward = demoWards.find((w) => w.id === id),
    room = demoRooms.find((r) => r.id === id),
    bed = demoBeds.find((b) => b.id === id);
  const fields =
    kind === 'ward'
      ? [
          text('name', 'Ward name', ward?.name),
          select(
            'department',
            'Department',
            clinicalDepartments.map((d) => opt(d)),
            ward?.department,
          ),
        ]
      : kind === 'room'
        ? [
            select(
              'ward',
              'Ward',
              demoWards.map((w) => opt(w.id, w.name)),
              room?.ward,
            ),
            text('name', 'Room name', room?.name),
            num(
              'fee',
              'Daily room charge (₹)',
              0,
              1000000,
              0.01,
              room ? String(room.fee) : '',
            ),
          ]
        : [
            select(
              'room',
              'Room',
              demoRooms.map((r) =>
                opt(r.id, `${wardById(r.ward).name} · ${r.name}`),
              ),
              bed?.room,
            ),
            text('name', 'Bed reference', bed?.id),
          ];
  // Parent changes/deactivation are intentionally not editable for an existing facility in this preview.
  return {
    ...action(
      `facility-${kind}-${id ?? 'new'}`,
      `${id ? 'Review edit' : 'Create'} ${kind}`,
      'Review a facility record. Changes cannot invalidate active allocations; no changes are applied in this preview.',
      fields,
      'facility',
    ),
    facility: {
      kind,
      parent: room?.ward ?? bed?.room,
      existing:
        kind === 'ward'
          ? demoWards.filter((w) => w.id !== id).map((w) => ({ name: w.name }))
          : kind === 'room'
            ? demoRooms
                .filter((r) => r.id !== id)
                .map((r) => ({ name: r.name, parent: r.ward }))
            : demoBeds.filter((b) => b.id !== id).map((b) => ({ name: b.id })),
    },
  };
}
function wardTabs(role: Role): CareTab[] {
  const admin = role === 'HOSPITAL_ADMIN',
    nurse = role === 'NURSE';
  const beds = bedsFor(role),
    allocations = careAllocations(role);
  const bedRows = beds.map((b) => {
    const room = roomById(b.room),
      ward = wardById(room.ward),
      a = allocations.find((x) => x.bed === b.id),
      status = bedStatus(b),
      v = a ? latestVitals(a.record) : undefined;
    const actions = admin
      ? [facilityAction('bed', b.id)]
      : nurse && status === 'Available' && freePatientOptions(role).length
        ? [allocateAction(role, b.id)]
        : nurse && a
          ? [vitalsAction(), medNoteAction(a), dischargeAction(a)]
          : [];
    return {
      ...row(
        b.id,
        `Bed ${b.id}`,
        [
          ward.name,
          room.name,
          admin
            ? `₹${room.fee.toLocaleString('en-IN')}/day`
            : a
              ? patientById(a.patient)!.name
              : '—',
        ],
        status,
        [
          detail('Ward', ward.name),
          detail('Room', room.name),
          detail('Daily room rate', `₹${room.fee.toLocaleString('en-IN')}`),
          ...(a
            ? [
                detail('Assigned patient', patientById(a.patient)!.name),
                detail('Patient ID', a.patient),
                detail(
                  'Admitted',
                  `${dateLabel(a.admitted)} · ${clock(a.admittedMinute)}`,
                ),
                ...(v ? vitalValues(v) : []),
              ]
            : []),
        ],
        actions,
        `${ward.name} · ${room.name}`,
      ),
      group: `${ward.name} · ${room.name}`,
      recordHref: a
        ? `/medical-records?preview=${role}&record=${a.record}`
        : undefined,
    };
  });
  const wards = demoWards.filter((w) =>
    beds.some((b) => roomById(b.room).ward === w.id),
  );
  const rooms = demoRooms.filter((r) => beds.some((b) => b.room === r.id));
  const makeCounts = (list: typeof demoBeds) => {
    const c = bedCounts(list);
    return [
      String(list.length),
      String(c.occupied),
      String(c.available),
      String(c.unavailable),
    ];
  };
  const wardRows = wards.map((w) =>
    row(
      w.id,
      w.name,
      [
        w.department,
        ...makeCounts(beds.filter((b) => roomById(b.room).ward === w.id)),
      ],
      'Active',
      [
        detail('Department', w.department),
        detail('Scope', 'Beds visible to the selected role'),
      ],
      admin ? [facilityAction('ward', w.id)] : [],
    ),
  );
  const roomRows = rooms.map((r) =>
    row(
      r.id,
      r.name,
      [
        wardById(r.ward).name,
        `₹${r.fee.toLocaleString('en-IN')}`,
        ...makeCounts(beds.filter((b) => b.room === r.id)),
      ],
      'Active',
      [
        detail('Ward', wardById(r.ward).name),
        detail('Daily room rate', `₹${r.fee.toLocaleString('en-IN')}`),
      ],
      admin ? [facilityAction('room', r.id)] : [],
    ),
  );
  const patientRows = allocations.map((a) => ({
    ...row(
      a.id,
      patientById(a.patient)!.name,
      [a.bed, dateLabel(a.admitted), `₹${a.fee.toLocaleString('en-IN')}/day`],
      'Occupied',
      [
        detail('Patient ID', a.patient),
        detail('Bed', a.bed),
        detail('Ward', wardForBed(a.bed).name),
        ...(latestVitals(a.record) ? vitalValues(latestVitals(a.record)!) : []),
      ],
      nurse ? [vitalsAction(), medNoteAction(a), dischargeAction(a)] : [],
      a.patient,
    ),
    recordHref: `/medical-records?preview=${role}&record=${a.record}`,
  }));
  const careRows = wardVitals
    .filter((v) => allocations.some((a) => a.record === v.record))
    .map((v) => {
      const a = allocations.find((a) => a.record === v.record)!;
      return row(
        v.id,
        patientById(a.patient)!.name,
        [
          a.bed,
          `${dateLabel(v.date)} · ${clock(v.minute)}`,
          'Vitals',
          v.author,
        ],
        'Recorded',
        vitalValues(v),
        [],
        v.id,
      );
    });
  const medRows = demoMedicationNotes
    .filter((n) => allocations.some((a) => a.record === n.record))
    .map((n) =>
      row(
        n.id,
        patientById(n.patient)!.name,
        [
          n.bed,
          `${dateLabel(n.date)} · ${clock(n.minute)}`,
          'Medication note',
          n.author,
        ],
        'Recorded',
        [
          detail('Medicine', n.medicine),
          detail('Documented dose', n.dose),
          detail('Documentation', n.note),
        ],
        [],
        n.id,
      ),
    );
  const chargeRows = beds
    .filter((b) => bedStatus(b) === 'Occupied')
    .map((b) => {
      const a = activeAllocations.find((a) => a.bed === b.id)!;
      return row(
        b.id,
        b.id,
        [
          wardForBed(b.id).name,
          ...(admin ? [] : [dateLabel(a.admitted)]),
          `₹${a.fee.toLocaleString('en-IN')}/day`,
        ],
        'Occupied',
        [
          detail('Daily rate', `₹${a.fee.toLocaleString('en-IN')}`),
          detail(
            'Invoice',
            'Not calculated; live charge rules apply at discharge',
          ),
        ],
      );
    });
  return [
    tab(
      'beds',
      'Beds & occupancy',
      'Bed inventory',
      'Grouped by room. Only the selected role’s permitted facilities and patient context are shown.',
      ['Ward', 'Room', admin ? 'Daily rate' : 'Patient'],
      bedRows,
      admin
        ? [facilityAction('bed')]
        : nurse &&
            freeBedOptions(role).length &&
            freePatientOptions(role).length
          ? [allocateAction(role)]
          : [],
    ),
    tab(
      'wards',
      'Wards',
      'Ward directory',
      'Capacity within the permitted facility scope.',
      ['Department', 'Beds', 'Occupied', 'Available', 'Unavailable'],
      wardRows,
      admin ? [facilityAction('ward')] : [],
    ),
    tab(
      'rooms',
      'Rooms',
      'Room directory',
      'Room capacity and daily charge context.',
      [
        'Ward',
        'Daily charge (₹)',
        'Beds',
        'Occupied',
        'Available',
        'Unavailable',
      ],
      roomRows,
      admin ? [facilityAction('room')] : [],
    ),
    ...(!admin
      ? [
          tab(
            'patients',
            'Assigned admissions',
            'Assigned admitted patients',
            'Only active allocations for assigned patients. Other care assignments may be outpatient.',
            ['Bed', 'Admitted', 'Daily rate'],
            patientRows,
          ),
          tab(
            'history',
            'Care history',
            'Vitals & medication administration',
            'Append-only recorded observations for authorized ward patients.',
            ['Bed', 'Recorded at', 'Type', 'Recorded by'],
            [...medRows, ...careRows],
          ),
        ]
      : []),
    tab(
      'charges',
      'Room charges',
      'Room-charge context',
      'Daily rate snapshots only. The billing service will calculate charges from actual admission/discharge dates and policy.',
      admin ? ['Ward', 'Daily rate'] : ['Ward', 'Admitted', 'Daily rate'],
      chargeRows,
    ),
  ];
}
export function buildCareState(
  route: CareRoute,
  role: Role,
  query: ClinicalQuery,
) {
  if (!careRoles[route].includes(role))
    throw new Error('Unpermitted care preview');
  const records = route === '/medical-records' ? recordsFor(role) : [];
  const requestedRecord = Array.isArray(query.record)
      ? 'invalid-record'
      : scalar(query.record),
    requestedPatient = Array.isArray(query.patient)
      ? 'invalid-patient'
      : scalar(query.patient);
  const filteredRecords = requestedPatient
    ? records.filter((r) => r.patient === requestedPatient)
    : records;
  // An explicitly invalid ID never silently selects a different patient's record.
  const record = requestedRecord
    ? filteredRecords.find((r) => r.id === requestedRecord)
    : (filteredRecords.find((r) => r.status === 'In progress') ??
      filteredRecords.at(-1));
  const tabs =
    route === '/medical-records'
      ? recordTabs(record, role, filteredRecords)
      : wardTabs(role);
  const activeTab = tabs.find((t) => t.id === scalar(query.tab)) ?? tabs[0];
  const q = scalar(query.q).trim().slice(0, 120),
    statuses = [...new Set(activeTab.rows.map((r) => r.status))];
  const status = statuses.includes(scalar(query.status))
    ? scalar(query.status)
    : '';
  const groups = [
    ...new Set(
      activeTab.rows.map((r) => r.group).filter((v): v is string => !!v),
    ),
  ];
  const group = groups.includes(scalar(query.group)) ? scalar(query.group) : '';
  const filtered = activeTab.rows.filter(
    (r) =>
      (!status || r.status === status) &&
      (!group || r.group === group) &&
      (!q ||
        [r.id, r.title, r.subtitle, ...r.values]
          .join(' ')
          .toLowerCase()
          .includes(q.toLowerCase())),
  );
  const size = 6,
    pageCount = Math.max(1, Math.ceil(filtered.length / size)),
    raw = Number(scalar(query.page));
  const page = Number.isSafeInteger(raw)
    ? Math.min(pageCount, Math.max(1, raw))
    : 1;
  const selected = filtered.find((r) => r.id === scalar(query.item)) ?? null;
  const counts = bedCounts(bedsFor(role));
  const currentVital = record ? latestVitals(record.id) : undefined;
  const metrics =
    route === '/medical-records'
      ? [
          {
            label: 'Encounters in scope',
            value: String(filteredRecords.length),
            detail: 'Started and completed',
          },
          {
            label: 'Active encounters',
            value: String(
              filteredRecords.filter((r) => r.status === 'In progress').length,
            ),
            detail: 'In progress',
          },
          {
            label: 'Completed encounters',
            value: String(
              filteredRecords.filter((r) => r.status === 'Completed').length,
            ),
            detail: 'Historical records',
          },
        ]
      : [
          {
            label: 'Beds in scope',
            value: String(
              counts.occupied + counts.available + counts.unavailable,
            ),
            detail: 'Role-scoped capacity',
          },
          {
            label: 'Occupied',
            value: String(counts.occupied),
            detail: 'Active allocations',
          },
          {
            label: 'Available',
            value: String(counts.available),
            detail: 'Ready for allocation',
          },
          {
            label: 'Unavailable',
            value: String(counts.unavailable),
            detail: 'Not allocatable',
          },
        ];
  return {
    route,
    role,
    recordId: record?.id ?? '',
    patientFilter: requestedPatient,
    recordOptions: filteredRecords.map((r) => ({
      value: r.id,
      label: `${patientById(r.patient)!.name} · ${dateLabel(r.date)} · ${r.appointment}`,
    })),
    context: record
      ? {
          name: patientById(record.patient)!.name,
          id: record.patient,
          recordId: record.id,
          ageSex: `${ageAt(patientById(record.patient)!.dob)} years · ${patientById(record.patient)!.sex}`,
          appointment: record.appointment,
          date: record.date,
          status: record.status,
          doctor: doctorById(record.doctor)!.name,
          vitals: currentVital ? vitalValues(currentVital) : [],
          vitalsAt: currentVital
            ? `${dateLabel(currentVital.date)} · ${clock(currentVital.minute)} IST`
            : 'No observation in this sample',
          allergy: 'Not recorded',
        }
      : null,
    tabs: tabs.map((t) => ({ id: t.id, label: t.label })),
    tab: {
      id: activeTab.id,
      label: activeTab.label,
      title: activeTab.title,
      description: activeTab.description,
      columns: activeTab.columns,
      actions: activeTab.actions,
    },
    rows: filtered.slice((page - 1) * size, page * size),
    selected,
    total: filtered.length,
    size,
    page,
    pageCount,
    q,
    status,
    statuses,
    group,
    groups,
    metrics,
    mode: ['ready', 'loading', 'empty', 'error'].includes(scalar(query.state))
      ? scalar(query.state)
      : 'ready',
  };
}
export type CareState = ReturnType<typeof buildCareState>;
