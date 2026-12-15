import type { Role } from '@medcore/types';
import { adminPreviews } from './admin-preview.ts';
import {
  demoDate,
  demoMinute,
  dateLabel,
  clock,
  doctorById,
  scopedVisits,
  patientUpcoming,
  registeredToday,
  type ClinicalQuery,
  type Visit,
} from './clinical-preview.ts';
import {
  bedCounts,
  demoBeds,
  careAllocations,
  ownPrescriptions,
  recordsFor,
} from './care-preview.ts';
import {
  activeLabOrders,
  approvedLabOrders,
  ownLabReports,
  pendingPrescriptions,
  expiryAlerts,
  lowStock,
  stockFor,
  batchStatus,
} from './service-preview.ts';
import {
  ownInvoices,
  invoiceStatus,
  outstandingFor,
  money,
  pendingClaims,
  reconciliationQueue,
  recordedPayments,
} from './billing-preview.ts';
import { previewNavigationHref, roles } from './navigation.ts';

// All messages are derived from the fixed fictional snapshot, not sent events.
export const notificationCategories = [
  'Appointments',
  'Clinical',
  'Laboratory',
  'Pharmacy',
  'Billing',
  'Administration',
  'Ward care',
] as const;
export type NotificationCategory = (typeof notificationCategories)[number];
export type NotificationTarget = {
  path: string;
  tab?: string;
  record?: string;
  item?: string;
  date?: string;
  q?: string;
  label: string;
};
export type PreviewNotification = {
  id: string;
  category: NotificationCategory;
  title: string;
  description: string;
  date: string;
  time?: string;
  dateKind: 'Snapshot' | 'Source record';
  initiallyUnread: boolean;
  target?: NotificationTarget;
};
const snapshot = {
  date: demoDate,
  time: clock(demoMinute),
  dateKind: 'Snapshot' as const,
};
const sourceDate = (date: string, time?: string) => ({
  date,
  time,
  dateKind: 'Source record' as const,
});
const message = (
  role: Role,
  key: string,
  category: NotificationCategory,
  title: string,
  description: string,
  initiallyUnread: boolean,
  target?: NotificationTarget,
  when: Pick<PreviewNotification, 'date' | 'time' | 'dateKind'> = snapshot,
): PreviewNotification => ({
  id: `${role}:${key}`,
  category,
  title,
  description,
  initiallyUnread,
  target,
  ...when,
});
const portal = (
  tab: string,
  record: string,
  label: string,
): NotificationTarget => ({ path: '/portal', tab, record, label });
const item = (
  path: string,
  tab: string,
  id: string,
  label: string,
): NotificationTarget => ({ path, tab, item: id, label });
const appointment = (v: Visit): NotificationTarget => ({
  path: '/appointments',
  tab: 'list',
  date: v.date,
  q: v.id,
  record: v.id,
  label: 'View appointment',
});
const visitDescription = (v: Visit) =>
  `${doctorById(v.doctor)!.name} · ${dateLabel(v.date)} at ${clock(v.start)} IST.`;

export function resolveNotificationRole(
  environment: string | undefined,
  requested: unknown,
): Role | null {
  if (environment !== 'development') return null;
  if (requested === undefined) return 'PATIENT';
  return roles.find((role) => role === requested) ?? null;
}

export function notificationsFor(role: Role): PreviewNotification[] {
  const m = (
    key: string,
    category: NotificationCategory,
    title: string,
    description: string,
    unread: boolean,
    target?: NotificationTarget,
    when?: Pick<PreviewNotification, 'date' | 'time' | 'dateKind'>,
  ) => message(role, key, category, title, description, unread, target, when);
  let list: PreviewNotification[];
  switch (role) {
    case 'SUPER_ADMIN':
      list = adminPreviews['/hospitals'].tabs[0].rows.map((h) =>
        m(
          h.id,
          'Administration',
          h.status === 'Pending'
            ? 'Hospital verification pending'
            : 'Hospital verified',
          `${h.values[0]} · ${h.status}.`,
          h.status === 'Pending',
          {
            path: '/hospitals',
            tab: 'directory',
            record: h.id,
            label: 'View hospital',
          },
        ),
      );
      break;
    case 'HOSPITAL_ADMIN': {
      const counts = bedCounts(demoBeds);
      list = [
        m(
          'beds',
          'Ward care',
          'Bed occupancy snapshot',
          `${counts.occupied} occupied, ${counts.available} available and ${counts.unavailable} unavailable beds.`,
          false,
          { path: '/wards', tab: 'beds', label: 'View beds' },
        ),
        ...adminPreviews['/hospital-admin'].tabs
          .find((t) => t.id === 'activity')!
          .rows.map((r, i) =>
            m(
              r.id,
              'Administration',
              r.values[0],
              'Administrative activity in your hospital.',
              i === 0,
              {
                path: '/hospital-admin',
                tab: 'activity',
                record: r.id,
                label: 'View activity',
              },
            ),
          ),
        m(
          'expiry-summary',
          'Pharmacy',
          'Inventory requires review',
          `${expiryAlerts.length} batches are expiring, expired or quarantined in this snapshot. Review with the pharmacy team.`,
          true,
        ),
      ];
      break;
    }
    case 'DOCTOR':
      list = [
        ...scopedVisits(role)
          .filter(
            (v) =>
              v.date >= demoDate && ['Pending', 'Confirmed'].includes(v.status),
          )
          .map((v) =>
            m(
              v.id,
              'Appointments',
              `Appointment ${v.status.toLowerCase()}`,
              visitDescription(v),
              v.status === 'Pending',
              appointment(v),
            ),
          ),
        ...approvedLabOrders
          .filter((o) => recordsFor(role).some((r) => r.id === o.record))
          .map((o) =>
            m(
              o.id,
              'Laboratory',
              'Approved laboratory result',
              'A report for an assigned encounter has been approved. Full report integration is deferred to Phase 3.',
              true,
              {
                path: '/medical-records',
                tab: 'summary',
                record: o.record,
                label: 'View encounter',
              },
              sourceDate(o.reviewed!.slice(0, 10), o.reviewed!.slice(11)),
            ),
          ),
      ];
      break;
    case 'NURSE':
      list = careAllocations(role).map((a) =>
        m(
          a.id,
          'Ward care',
          'Assigned bed care',
          `Bed ${a.bed} has an active admission in your assignment.`,
          true,
          item('/wards', 'beds', a.bed, 'View bed'),
        ),
      );
      break;
    case 'RECEPTIONIST':
      list = [
        ...scopedVisits(role)
          .filter((v) => v.date === demoDate && v.status === 'Pending')
          .map((v) =>
            m(
              v.id,
              'Appointments',
              'Booking awaiting confirmation',
              visitDescription(v),
              true,
              appointment(v),
            ),
          ),
        ...registeredToday.map((p) =>
          m(
            p.id,
            'Administration',
            'Patient registration recorded',
            `Registration ${p.id} is in today's directory.`,
            false,
            {
              path: '/patients',
              tab: 'directory',
              record: p.id,
              q: p.id,
              label: 'View registration',
            },
          ),
        ),
      ];
      break;
    case 'LAB_TECHNICIAN':
      list = activeLabOrders.map((o) =>
        m(
          o.id,
          'Laboratory',
          o.status === 'Awaiting approval'
            ? 'Report awaiting authorized review'
            : 'Laboratory order update',
          `${o.id} · ${o.status}.`,
          ['Ordered', 'Awaiting approval'].includes(o.status),
          item('/laboratory', 'orders', o.id, 'View order'),
        ),
      );
      break;
    case 'PHARMACIST':
      list = [
        ...pendingPrescriptions.map((p) =>
          m(
            p.id,
            'Pharmacy',
            'Prescription awaiting fulfillment',
            `${p.id} · ${p.items.length} example medicine item(s).`,
            true,
            item('/pharmacy', 'prescriptions', p.id, 'View prescription'),
          ),
        ),
        ...lowStock.map((p) =>
          m(
            p.id,
            'Pharmacy',
            'Low stock alert',
            `${p.name} · ${stockFor(p.name)} dispensable units; reorder level ${p.reorder}.`,
            true,
            item('/pharmacy', 'low-stock', p.id, 'View stock'),
          ),
        ),
        ...expiryAlerts.map((b) =>
          m(
            b.id,
            'Pharmacy',
            `Batch ${batchStatus(b).toLowerCase()}`,
            `${b.medicine} · ${b.id} · expiry ${dateLabel(b.expires)}.`,
            true,
            item('/pharmacy', 'expiry', b.id, 'View batch'),
          ),
        ),
      ];
      break;
    case 'ACCOUNTANT':
      list = [
        ...pendingClaims.map((c) =>
          m(
            c.id,
            'Billing',
            'Insurance claim awaiting review',
            `${c.id} · ${c.status}. No payment has been inferred from this claim.`,
            true,
            item('/billing', 'claims', c.id, 'View claim'),
          ),
        ),
        ...reconciliationQueue.map((p) =>
          m(
            p.id,
            'Billing',
            'Recorded payment awaiting reconciliation',
            `${p.reference ?? p.id} · ${money(p.amount)} recorded cash.`,
            true,
            item('/billing', 'reconciliation', p.id, 'View payment'),
            sourceDate(p.date, p.time),
          ),
        ),
      ];
      break;
    case 'PATIENT':
      list = [
        ...patientUpcoming.map((v) =>
          m(
            v.id,
            'Appointments',
            `Appointment ${v.status.toLowerCase()}`,
            visitDescription(v),
            v.status === 'Confirmed',
            portal('appointments', v.id, 'View appointment'),
          ),
        ),
        ...ownLabReports.map((o) =>
          m(
            o.id,
            'Laboratory',
            'Approved report available',
            'Your laboratory report has been approved and is available to review.',
            true,
            portal('reports', o.id, 'View report'),
            sourceDate(o.reviewed!.slice(0, 10), o.reviewed!.slice(11)),
          ),
        ),
        ...ownPrescriptions.map((p) =>
          m(
            p.id,
            'Clinical',
            'Prescription available',
            'A released prescription is available in your patient portal.',
            false,
            portal('prescriptions', p.id, 'View prescription'),
            sourceDate(p.date),
          ),
        ),
        ...ownInvoices.map((i) =>
          m(
            i.id,
            'Billing',
            'Invoice available',
            `${i.id} · ${invoiceStatus(i)} · ${money(outstandingFor(i))} outstanding.`,
            true,
            portal('billing', i.id, 'View invoice'),
            sourceDate(i.issued!),
          ),
        ),
        ...recordedPayments
          .filter((p) => ownInvoices.some((i) => i.id === p.invoice))
          .map((p) =>
            m(
              p.id,
              'Billing',
              'Recorded payment',
              `${money(p.amount)} recorded against your invoice.`,
              false,
              portal('billing', p.invoice, 'View receipt'),
              sourceDate(p.date, p.time),
            ),
          ),
      ];
      break;
    default:
      return [];
  }
  return list.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.time ?? '').localeCompare(a.time ?? '') ||
      a.id.localeCompare(b.id),
  );
}

// No caller-supplied href is accepted. Only a notification in the current role's fixture may resolve a link.
export function notificationHref(role: Role, id: string): string | null {
  const target = notificationsFor(role).find((n) => n.id === id)?.target;
  if (!target || !previewNavigationHref(role, target.path)) return null;
  const params = new URLSearchParams({ preview: role });
  for (const key of ['tab', 'record', 'item', 'date', 'q'] as const) {
    const value = target[key];
    if (value) params.set(key, value);
  }
  const anchor =
    target.path === '/portal' && target.record
      ? '#portal-detail'
      : (target.path === '/laboratory' || target.path === '/pharmacy') &&
          target.item
        ? '#service-record-details'
        : target.path === '/billing' && target.item
          ? '#billing-record-details'
          : '';
  return `${target.path}?${params}${anchor}`;
}

export function defaultReadIds(role: Role): string[] {
  return notificationsFor(role)
    .filter((n) => !n.initiallyUnread)
    .map((n) => n.id)
    .sort();
}
export function sanitizeReadIds(role: Role, value: unknown): string[] {
  if (!Array.isArray(value)) return defaultReadIds(role);
  const allowed = new Set(notificationsFor(role).map((n) => n.id));
  return [
    ...new Set(
      value.filter(
        (id): id is string => typeof id === 'string' && allowed.has(id),
      ),
    ),
  ].sort();
}
export function changeReadIds(
  role: Role,
  current: unknown,
  id: string,
  read: boolean,
): string[] {
  const ids = new Set(sanitizeReadIds(role, current));
  if (notificationsFor(role).some((n) => n.id === id)) {
    if (read) ids.add(id);
    else ids.delete(id);
  }
  return [...ids].sort();
}
const scalar = (v: unknown) => (typeof v === 'string' ? v : '');
export function buildNotificationView(
  role: Role,
  query: ClinicalQuery,
  readIds: unknown,
) {
  const all = notificationsFor(role);
  const read = new Set(sanitizeReadIds(role, readIds));
  const categories = notificationCategories.filter((c) =>
    all.some((n) => n.category === c),
  );
  const filter = ['unread', 'read'].includes(scalar(query.filter))
    ? scalar(query.filter)
    : 'all';
  const category = categories.find((c) => c === scalar(query.category)) ?? '';
  const search = scalar(query.q).trim().slice(0, 100);
  const rows = all.filter(
    (n) =>
      (filter === 'all' ||
        (filter === 'read' ? read.has(n.id) : !read.has(n.id))) &&
      (!category || n.category === category) &&
      `${n.title} ${n.description} ${n.category}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const size = 6,
    pageCount = Math.max(1, Math.ceil(rows.length / size));
  const requested = /^\d{1,5}$/.test(scalar(query.page))
    ? Number(query.page)
    : 1;
  const page = Math.max(1, Math.min(pageCount, requested));
  const mode = ['loading', 'empty', 'error'].includes(scalar(query.state))
    ? scalar(query.state)
    : 'ready';
  return {
    rows: rows.slice((page - 1) * size, page * size),
    all: all.length,
    unread: all.length - read.size,
    read: read.size,
    count: rows.length,
    page,
    pageCount,
    size,
    filter,
    category,
    categories,
    search,
    mode,
  };
}
