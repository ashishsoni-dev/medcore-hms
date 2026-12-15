import type { Role } from '@medcore/types';
import {
  demoDate,
  demoMinute,
  demoDates,
  demoHospital,
  demoDoctors,
  demoAppointments,
  patientById,
  doctorById,
  dateLabel,
  clock,
  slotsFor,
  overlaps,
  occupies,
  statusTone,
  type ClinicalQuery,
  type Tone,
  type Visit,
} from './clinical-preview.ts';
import {
  ownReleasedRecords,
  ownPrescriptions,
  demoNotes,
} from './care-preview.ts';
import {
  ownLabReports,
  labOrderLabel,
  labTests,
  referenceRange,
  resultFlag,
} from './service-preview.ts';
import {
  ownInvoices,
  ownOutstanding,
  paymentsFor,
  claims,
  totalFor,
  paidFor,
  outstandingFor,
  invoiceStatus,
  billingTone,
  money,
} from './billing-preview.ts';

import { notificationsFor } from './notification-preview.ts';
import { portalTabs, type PortalTab } from './portal-tabs.ts';
export { portalTabs, type PortalTab } from './portal-tabs.ts';

// Fixed synthetic identity. Query parameters never select a patient, hospital or actual identity.
export const portalPatientId = 'DEMO-P-001';
const patient = patientById(portalPatientId)!;
export type PortalDetail = { label: string; value: string };
export type PortalAction =
  'reschedule' | 'cancel' | 'document' | 'pay' | 'receipt';
export type PortalRow = {
  id: string;
  title: string;
  description: string;
  date: string;
  status: string;
  tone: Tone;
  details: PortalDetail[];
  actions: PortalAction[];
  sections?: { title: string; fields: PortalDetail[] }[];
  target?: { tab: PortalTab; record: string };
};
export type PortalSlot = {
  id: string;
  date: string;
  doctor: string;
  start: number;
  end: number;
  label: string;
};
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const detail = (label: string, value: string): PortalDetail => ({
  label,
  value,
});
const timeRange = (start: number, end: number) =>
  `${clock(start)}–${clock(end)} IST`;
export function resolvePortalRole(
  environment: string | undefined,
  requested: unknown,
): Role | null {
  return environment === 'development' &&
    (requested === undefined || requested === 'PATIENT')
    ? 'PATIENT'
    : null;
}
export const ownVisits = demoAppointments.filter(
  (v) => v.patient === portalPatientId,
);
export function mayManageVisit(v: Visit) {
  return (
    v.patient === portalPatientId &&
    ['Pending', 'Confirmed'].includes(v.status) &&
    (v.date > demoDate || (v.date === demoDate && v.start > demoMinute))
  );
}
export function portalSlots(
  doctorId: string,
  date: string,
  rescheduleId = '',
): PortalSlot[] {
  const doctor = demoDoctors.find((d) => d.id === doctorId);
  const original = rescheduleId
    ? ownVisits.find((v) => v.id === rescheduleId && mayManageVisit(v))
    : undefined;
  if (
    !doctor ||
    !demoDates.includes(date) ||
    date < demoDate ||
    (rescheduleId && (!original || original.doctor !== doctorId))
  )
    return [];
  return slotsFor(doctor, date)
    .filter(
      (s) =>
        s.status === 'Available' &&
        !ownVisits.some(
          (v) =>
            v.id !== original?.id &&
            v.date === date &&
            occupies(v) &&
            overlaps(v.start, v.end, s.start, s.end),
        ),
    )
    .map((s) => ({
      id: `${doctor.id}/${date}/${s.start}`,
      doctor: doctor.id,
      date,
      start: s.start,
      end: s.end,
      label: timeRange(s.start, s.end),
    }));
}
export function reviewPortalBooking(
  doctor: string,
  date: string,
  slot: string,
  rescheduleId = '',
): string | null {
  return portalSlots(doctor, date, rescheduleId).some((s) => s.id === slot)
    ? null
    : 'Select an available, conflict-free slot in the displayed schedule.';
}
export function reviewPortalContact(
  email: string,
  city: string,
  mobile: string,
): string | null {
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return 'Enter a valid fictional email address.';
  if (!city.trim() || city.trim().length > 100)
    return 'Enter a city of up to 100 characters.';
  if (mobile && !/^\+?[0-9]{7,15}$/.test(mobile))
    return 'Enter a fictional mobile number using 7–15 digits.';
  return null;
}
const sortRecent = (rows: PortalRow[]) =>
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
function visitRow(v: Visit): PortalRow {
  const doctor = doctorById(v.doctor)!;
  return {
    id: v.id,
    title: v.kind,
    description: `${doctor.name} · ${doctor.department}`,
    date: v.date,
    status: v.status,
    tone: statusTone(v.status),
    details: [
      detail('Appointment', v.id),
      detail('Doctor', doctor.name),
      detail('Department', doctor.department),
      detail('Date', dateLabel(v.date)),
      detail('Time', timeRange(v.start, v.end)),
      detail('Consultation fee', money(doctor.fee * 100)),
      detail('Priority', v.emergency ? 'Emergency' : 'Routine'),
    ],
    actions: mayManageVisit(v) ? ['reschedule', 'cancel'] : [],
  };
}
export function portalRows(tab: PortalTab): PortalRow[] {
  switch (tab) {
    case 'appointments':
      return [...ownVisits]
        .sort((a, b) => b.date.localeCompare(a.date) || b.start - a.start)
        .map(visitRow);
    case 'records':
      return sortRecent(
        ownReleasedRecords.map((r) => ({
          id: r.id,
          title: 'Consultation record',
          description: `${doctorById(r.doctor)!.name} · ${doctorById(r.doctor)!.department}`,
          date: r.date,
          status: 'Released',
          tone: 'success',
          details: [
            detail('Record', r.id),
            detail('Appointment', r.appointment),
            detail('Doctor', doctorById(r.doctor)!.name),
            detail('Date', dateLabel(r.date)),
            detail('Encounter', r.status),
          ],
          sections: demoNotes
            .filter((n) => n.record === r.id)
            .map((n) => ({
              title: n.title,
              fields: [
                detail('Author', n.author),
                detail('Consultation summary', n.note),
              ],
            })),
          actions: ['document'],
        })),
      );
    case 'prescriptions':
      return sortRecent(
        ownPrescriptions.map((r) => ({
          id: r.id,
          title: 'Prescription',
          description: `${doctorById(r.doctor)!.name} · ${r.items.length} example item(s)`,
          date: r.date,
          status: 'Released',
          tone: 'success',
          details: [
            detail('Prescription', r.id),
            detail('Medical record', r.record),
            detail('Prescriber', doctorById(r.doctor)!.name),
            detail('Date', dateLabel(r.date)),
          ],
          sections: r.items.map((i) => ({
            title: i.medicine,
            fields: [
              detail('Form', i.form),
              detail('Example quantity', i.dosage),
              detail('Example frequency', i.frequency),
              detail('Example duration', `${i.duration} demo days`),
              detail('Fictional display', i.instructions),
            ],
          })),
          actions: ['document'],
        })),
      );
    case 'reports':
      return sortRecent(
        ownLabReports.map((o) => ({
          id: o.id,
          title: labOrderLabel(o),
          description: `Laboratory report · ${doctorById(o.doctor)!.name}`,
          date: o.date,
          status: 'Approved',
          tone: 'success',
          details: [
            detail('Report', o.id),
            detail('Medical record', o.record),
            detail('Ordered', dateLabel(o.date)),
            detail('Approved (IST)', o.reviewed ?? 'Not recorded'),
          ],
          sections: o.tests.map((id) => {
            const t = labTests.find((t) => t.id === id)!;
            return {
              title: t.name,
              fields: t.parameters.map((p, i) => {
                const range = referenceRange(p, patient.sex);
                const value = o.values[id][i];
                return detail(
                  p.name,
                  `${value} ${p.unit} · demo range ${range.lower}–${range.upper} · ${resultFlag(value, p, patient.sex)}`,
                );
              }),
            };
          }),
          actions: ['document'],
        })),
      );
    case 'billing':
      return sortRecent(
        ownInvoices.map((i) => ({
          id: i.id,
          title: 'Hospital invoice',
          description: `${i.id} · ${money(totalFor(i))} total`,
          date: i.issued!,
          status: invoiceStatus(i),
          tone: billingTone(invoiceStatus(i)),
          details: [
            detail('Invoice', i.id),
            detail('Appointment', i.appointment),
            detail('Issued', dateLabel(i.issued!)),
            detail('Total', money(totalFor(i))),
            detail('Recorded payments', money(paidFor(i))),
            detail('Outstanding', money(outstandingFor(i))),
          ],
          sections: [
            {
              title: 'Itemized charges',
              fields: i.lines.map((l) =>
                detail(
                  l.description,
                  `${l.quantity} × ${money(l.unitPaise)} = ${money(l.quantity * l.unitPaise)}`,
                ),
              ),
            },
            {
              title: 'Payment history',
              fields: paymentsFor(i).map((p) =>
                detail(
                  `${p.method} · ${p.status}`,
                  `${money(p.amount)} · ${dateLabel(p.date)}${p.reference ? ` · ${p.reference}` : ''}`,
                ),
              ),
            },
            ...paymentsFor(i)
              .filter((p) => p.status === 'Recorded' && p.reference)
              .map((p) => ({
                title: 'Recorded receipt preview',
                fields: [
                  detail('Receipt', p.reference!),
                  detail('Received', money(p.amount)),
                  detail('Date', dateLabel(p.date)),
                  detail('Method', p.method),
                ],
              })),
          ],
          actions: [
            ...(outstandingFor(i) > 0 ? ['pay' as const] : []),
            ...(paymentsFor(i).some(
              (p) => p.status === 'Recorded' && p.reference,
            )
              ? ['receipt' as const]
              : []),
          ],
        })),
      );
    case 'insurance':
      return sortRecent(
        claims
          .filter((c) => ownInvoices.some((i) => i.id === c.invoice))
          .map((c) => ({
            id: c.id,
            title: 'Insurance claim',
            description: c.provider,
            date: c.date,
            status: c.status,
            tone: billingTone(c.status),
            details: [
              detail('Claim', c.id),
              detail('Provider', c.provider),
              detail('Policy reference', c.policy),
              detail('Invoice', c.invoice),
              detail('Requested', money(c.requested)),
              detail('Status', c.status),
              detail(
                'Approved amount',
                c.approved === undefined ? 'Not confirmed' : money(c.approved),
              ),
            ],
            actions: [],
            target: { tab: 'billing', record: c.invoice },
          })),
      );
    case 'notifications': {
      // The shared inbox controls read/unread status. This tab is the same source activity projection.
      return notificationsFor('PATIENT').map((n) => ({
        id: n.id,
        title: n.title,
        description: n.description,
        date: n.date,
        status: 'Activity preview',
        tone: 'info' as const,
        details: [
          detail('Event type', n.category),
          detail('Date type', n.dateKind),
        ],
        actions: [],
        ...(n.target?.record
          ? {
              target: {
                tab: n.target.tab as PortalTab,
                record: n.target.record,
              },
            }
          : {}),
      }));
    }
    default:
      return [];
  }
}
export const portalSummary = {
  upcoming: ownVisits.filter(mayManageVisit).length,
  records: ownReleasedRecords.length,
  prescriptions: ownPrescriptions.length,
  reports: ownLabReports.length,
  outstanding: ownOutstanding,
};
export const portalPageSize = 5;
export function buildPortalState(role: Role, query: ClinicalQuery) {
  if (role !== 'PATIENT') throw new Error('Portal is patient-only');
  const tab =
    portalTabs.find((t) => t.id === text(query.tab))?.id ?? 'overview';
  const search = text(query.q).trim().slice(0, 100);
  const allRows = portalRows(tab);
  const filtered = allRows.filter((r) =>
    `${r.id} ${r.title} ${r.description} ${r.status}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / portalPageSize));
  const requestedPage = /^\d{1,5}$/.test(text(query.page))
    ? Number(query.page)
    : 1;
  const page = Math.max(1, Math.min(pageCount, requestedPage));
  const selected = allRows.find((r) => r.id === text(query.record));
  const reschedule =
    tab === 'appointments'
      ? ownVisits.find(
          (v) => v.id === text(query.reschedule) && mayManageVisit(v),
        )
      : undefined;
  const bookingError =
    tab === 'appointments' && !!text(query.reschedule) && !reschedule;
  const doctor =
    reschedule?.doctor ??
    demoDoctors.find((d) => d.id === text(query.doctor))?.id ??
    demoDoctors[0].id;
  const dates = demoDates.filter((d) => d >= demoDate);
  const date = dates.includes(text(query.date)) ? text(query.date) : demoDate;
  const next = ownVisits
    .filter(mayManageVisit)
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)[0];
  const mode = ['loading', 'empty', 'error'].includes(text(query.state))
    ? text(query.state)
    : 'normal';
  return {
    tab,
    search,
    page,
    pageCount,
    count: filtered.length,
    rows: filtered.slice((page - 1) * portalPageSize, page * portalPageSize),
    selected,
    unavailable: !!text(query.record) && !selected,
    mode,
    profile: {
      id: patient.id,
      name: patient.name,
      email: patient.email,
      city: patient.city,
      dob: dateLabel(patient.dob),
      sex: patient.sex,
      hospital: demoHospital,
      registered: dateLabel(patient.registered),
    },
    summary: portalSummary,
    next: next ? visitRow(next) : null,
    latestInvoice: portalRows('billing')[0] ?? null,
    recent: [
      ...portalRows('records').map((r) => ({
        ...r,
        target: { tab: 'records' as const, record: r.id },
      })),
      ...portalRows('reports').map((r) => ({
        ...r,
        target: { tab: 'reports' as const, record: r.id },
      })),
    ]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 4),
    doctor,
    date,
    dates,
    doctors: demoDoctors.map((d) => ({
      id: d.id,
      name: d.name,
      department: d.department,
      fee: money(d.fee * 100),
    })),
    slots: bookingError ? [] : portalSlots(doctor, date, reschedule?.id),
    bookingError,
    reschedule: reschedule?.id ?? '',
  };
}
export type PortalState = ReturnType<typeof buildPortalState>;
