import type { CurrentUser, OperationalDashboard, OperationalDashboardRole, OperationalDashboardRow, OperationalDashboardGroup } from '@medcore/types';
import { appointmentStatuses } from './appointment-wire.ts';
import { slotDate, slotDateAt, shiftSlotDate } from './slot-wire.ts';

const required: Record<OperationalDashboardRole, readonly string[]> = {
  "SUPER_ADMIN": [
    "GET /hospitals",
    "GET /hospitals/:id/subscriptions",
    "GET /audit-logs"
  ],
  "HOSPITAL_ADMIN": [
    "GET /patients",
    "GET /appointments",
    "GET /doctors",
    "GET /wards",
    "GET /rooms",
    "GET /beds",
    "GET /bed-allocations",
    "GET /invoices",
    "GET /analytics/revenue",
    "GET /analytics/operations",
    "GET /audit-logs"
  ],
  "LAB_TECHNICIAN": [
    "GET /lab-orders",
    "GET /lab-tests"
  ],
  "PHARMACIST": [
    "GET /prescriptions",
    "GET /medicines",
    "GET /medicine-batches"
  ],
  "ACCOUNTANT": [
    "GET /invoices",
    "GET /payments/reconciliation",
    "GET /insurance-claims"
  ]
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v) && v.length === 36;
const text = (v: unknown, max: number, blank = false): v is string => typeof v === 'string' && v.length <= max && (blank || !!v.trim()) && !Array.from(v).some(c => { const n = c.charCodeAt(0); return n < 32 || (n >= 127 && n <= 159); });
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const money = (v: unknown): v is string => typeof v === 'string' && /^(?:0|[1-9]\d{0,21})\.\d{2}$(?![\s\S])/.test(v);
const paise = (v: string) => BigInt(v.replace('.', ''));
const keys = (v: Record<string, unknown>, expected: readonly string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.prototype.hasOwnProperty.call(v, k));
export function operationalDashboardRole(user: CurrentUser): OperationalDashboardRole | null {
  if (!user.active || !user.emailVerified || !uuid(user.id) || !Object.prototype.hasOwnProperty.call(required, user.role) || (user.role === 'SUPER_ADMIN' ? user.hospitalId !== null : !uuid(user.hospitalId))) return null;
  const role = user.role as OperationalDashboardRole;
  return ['GET /dashboard', ...required[role]].every(p => user.permissions.includes(p)) ? role : null;
}
export function hasOperationalDashboard(user: CurrentUser): boolean { return operationalDashboardRole(user) !== null; }
type GroupSpec = { statuses: readonly string[]; shape: 'plain' | 'money' | 'invoice' | 'ratio' | 'quantity'; time: 'past' | 'today' | 'none' };
type Spec = { counts: readonly string[]; amounts: readonly string[]; groups: Record<string, GroupSpec> };
const spec: Record<OperationalDashboardRole, Spec> = {
  SUPER_ADMIN: {
    counts: ['registeredHospitals', 'verifiedHospitals', 'pendingHospitals', 'suspendedHospitals', 'activeSubscriptions'], amounts: [],
    groups: {
      hospitals: { statuses: ['VERIFIED','PENDING','SUSPENDED'], shape: 'plain', time: 'past' },
      subscriptions: { statuses: ['ACTIVE','INACTIVE','EXPIRED'], shape: 'money', time: 'past' },
      activity: { statuses: ['RECORDED'], shape: 'plain', time: 'past' },
    },
  },
  HOSPITAL_ADMIN: {
    counts: ['registrationsToday','appointmentsToday','activeBeds','occupiedBeds','activeDoctors','labTestsToday'], amounts: ['cashToday','simulatedToday','providerTestToday'],
    groups: {
      appointments: { statuses: appointmentStatuses, shape: 'plain', time: 'today' },
      wards: { statuses: ['NO_BEDS','FULL','AVAILABLE'], shape: 'ratio', time: 'none' },
      lowStock: { statuses: ['LOW_STOCK'], shape: 'ratio', time: 'none' },
      activity: { statuses: ['RECORDED'], shape: 'plain', time: 'past' },
    },
  },
  LAB_TECHNICIAN: {
    counts: ['ordered','sampleCollected','processing','pendingApproval','approved','rejected'], amounts: [],
    groups: {
      queue: { statuses: ['ORDERED','SAMPLE_COLLECTED','PROCESSING','PENDING_APPROVAL'], shape: 'plain', time: 'past' },
      reviewed: { statuses: ['APPROVED','REJECTED'], shape: 'plain', time: 'past' },
    },
  },
  PHARMACIST: {
    counts: ['pending','verified','fulfilledToday','activeMedicines','expiringBatches','expiredBatches','quarantinedBatches'], amounts: [],
    groups: {
      queue: { statuses: ['PENDING','VERIFIED'], shape: 'plain', time: 'past' },
      lowStock: { statuses: ['LOW_STOCK'], shape: 'ratio', time: 'none' },
      expiry: { statuses: ['EXPIRING','EXPIRED','QUARANTINED'], shape: 'quantity', time: 'none' },
    },
  },
  ACCOUNTANT: {
    counts: ['draftInvoices','outstandingInvoices','pendingClaims','unreconciledPayments'], amounts: ['cashToday','simulatedToday','providerTestToday','outstanding'],
    groups: {
      invoices: { statuses: ['DRAFT','ISSUED','PARTIALLY_PAID','PAID'], shape: 'invoice', time: 'past' },
      payments: { statuses: ['CASH','SIMULATED','TEST_PROVIDER'], shape: 'money', time: 'past' },
      claims: { statuses: ['DRAFT','SUBMITTED','APPROVED','REJECTED'], shape: 'money', time: 'past' },
    },
  },
};
function groupProjection(raw: unknown, config: GroupSpec, user: CurrentUser, context: Pick<OperationalDashboard, 'asOf' | 'today' | 'timeZone'>): OperationalDashboardGroup | null {
  if (!object(raw) || !count(raw.total) || !Array.isArray(raw.rows) || raw.rows.length !== Math.min(8, raw.total)) return null;
  const rows: OperationalDashboardRow[] = [], seen = new Set<string>();
  for (const v of raw.rows) {
    if (!object(v) || !uuid(v.id) || !uuid(v.hospitalId) || (user.role !== 'SUPER_ADMIN' && v.hospitalId !== user.hospitalId) || seen.has(v.id) || !text(v.label, 240) || !text(v.detail, 500, true) || typeof v.status !== 'string' || !config.statuses.includes(v.status)) return null;
    const at = v.at;
    if (config.time === 'none' ? at !== null : !instant(at) || (config.time === 'past' ? at > context.asOf : slotDateAt(context.timeZone, new Date(at)) !== context.today)) return null;
    const {amount, balance, quantity, capacity} = v;
    if (config.shape === 'money' || config.shape === 'invoice') {
      if (!money(amount)) return null;
      if (config.shape === 'invoice') {
        if (v.status === 'DRAFT' ? balance !== null : !money(balance) || paise(balance) > paise(amount) || (v.status === 'PAID' && balance !== '0.00')) return null;
      } else if (balance !== null) return null;
    } else if (amount !== null || balance !== null) return null;
    if (config.shape === 'ratio' || config.shape === 'quantity') {
      if (!count(quantity)) return null;
      if (config.shape === 'ratio') {
        if (!count(capacity) || quantity > capacity || (v.status === 'LOW_STOCK' && quantity >= capacity)) return null;
        if (v.status !== 'LOW_STOCK' && v.status !== (capacity === 0 ? 'NO_BEDS' : quantity === capacity ? 'FULL' : 'AVAILABLE')) return null;
      } else if (capacity !== null || quantity === 0) return null;
    } else if (quantity !== null || capacity !== null) return null;
    if (config.statuses.includes('RECORDED') && !/^[A-Z][A-Z_]{1,79}$/.test(v.label)) return null;
    const previous = rows.at(-1);
    if (previous && ((previous.at ?? '') < (at ?? '') || (previous.at === at && previous.id >= v.id))) return null;
    seen.add(v.id);
    rows.push({ id: v.id, hospitalId: v.hospitalId, label: v.label, detail: v.detail, status: v.status, at: at as string | null, amount: amount as string | null, balance: balance as string | null, quantity: quantity as number | null, capacity: capacity as number | null });
  }
  return { total: raw.total, rows };
}
function matches(group: OperationalDashboardGroup, statuses: Record<string, number>): boolean {
  if (group.total !== Object.values(statuses).reduce((n, v) => n + v, 0)) return false;
  return Object.entries(statuses).every(([status, n]) => group.rows.filter(row => row.status === status).length <= n);
}
export function operationalDashboardProjection(raw: unknown, user: CurrentUser): OperationalDashboard | null {
  const role = operationalDashboardRole(user);
  if (!role || !object(raw) || raw.role !== role || raw.hospitalId !== user.hospitalId || !text(raw.hospitalName, 240) || !text(raw.timeZone, 100) || !slotDate(raw.today) || !instant(raw.asOf) || !object(raw.counts) || !object(raw.amounts) || !object(raw.groups) || !Array.isArray(raw.trend)) return null;
  if (role === 'SUPER_ADMIN' && (raw.hospitalName !== 'Platform workspace' || raw.timeZone !== 'Asia/Kolkata')) return null;
  try { if (slotDateAt(raw.timeZone, new Date(raw.asOf)) !== raw.today) return null; } catch { return null; }
  const rule = spec[role], context = { today: raw.today, asOf: raw.asOf, timeZone: raw.timeZone };
  if (!keys(raw.counts, rule.counts) || !keys(raw.amounts, rule.amounts) || !keys(raw.groups, Object.keys(rule.groups))) return null;
  const counts: Record<string, number> = {}, amounts: Record<string, string> = {}, groups: Record<string, OperationalDashboardGroup> = {};
  for (const key of rule.counts) { const n = raw.counts[key]; if (!count(n)) return null; counts[key] = n; }
  for (const key of rule.amounts) { const n = raw.amounts[key]; if (!money(n)) return null; amounts[key] = n; }
  for (const [key, config] of Object.entries(rule.groups)) { const group = groupProjection(raw.groups[key], config, user, context); if (!group) return null; groups[key] = group; }
  const trend: OperationalDashboard['trend'] = [];
  if (role === 'HOSPITAL_ADMIN') {
    if (raw.trend.length !== 7 || groups.appointments.total !== counts.appointmentsToday || counts.occupiedBeds > counts.activeBeds) return null;
    for (let i = 0; i < 7; i++) { const point = raw.trend[i]; if (!object(point) || point.date !== shiftSlotDate(context.today, i - 6) || !count(point.count)) return null; trend.push({ date: point.date as string, count: point.count }); }
    if (trend[6].count !== counts.appointmentsToday) return null;
    const occupied = groups.wards.rows.reduce((n, r) => n + (r.quantity ?? 0), 0), capacity = groups.wards.rows.reduce((n, r) => n + (r.capacity ?? 0), 0);
    if (occupied > counts.occupiedBeds || capacity > counts.activeBeds || (groups.wards.rows.length === groups.wards.total && (occupied !== counts.occupiedBeds || capacity !== counts.activeBeds))) return null;
  } else if (raw.trend.length !== 0) return null;
  if (role === 'SUPER_ADMIN' && (counts.registeredHospitals !== groups.hospitals.total || !matches(groups.hospitals, { VERIFIED: counts.verifiedHospitals, PENDING: counts.pendingHospitals, SUSPENDED: counts.suspendedHospitals }) || groups.hospitals.rows.some(r => r.id !== r.hospitalId) || counts.activeSubscriptions > groups.subscriptions.total || groups.subscriptions.rows.filter(r => r.status === 'ACTIVE').length > counts.activeSubscriptions)) return null;
  if (role === 'LAB_TECHNICIAN' && (!matches(groups.queue, { ORDERED: counts.ordered, SAMPLE_COLLECTED: counts.sampleCollected, PROCESSING: counts.processing, PENDING_APPROVAL: counts.pendingApproval }) || !matches(groups.reviewed, { APPROVED: counts.approved, REJECTED: counts.rejected }))) return null;
  if (role === 'PHARMACIST' && (!matches(groups.queue, { PENDING: counts.pending, VERIFIED: counts.verified }) || groups.lowStock.total > counts.activeMedicines || groups.expiry.total > counts.expiringBatches + counts.expiredBatches + counts.quarantinedBatches || groups.expiry.total < Math.max(counts.expiringBatches, counts.expiredBatches, counts.quarantinedBatches))) return null;
  if (role === 'ACCOUNTANT' && (counts.draftInvoices + counts.outstandingInvoices > groups.invoices.total || counts.pendingClaims > groups.claims.total || counts.unreconciledPayments > groups.payments.total || groups.invoices.rows.filter(r => r.status === 'DRAFT').length > counts.draftInvoices || groups.invoices.rows.filter(r => r.status === 'ISSUED' || r.status === 'PARTIALLY_PAID').length > counts.outstandingInvoices)) return null;
  return { role, hospitalId: user.hospitalId, hospitalName: raw.hospitalName, ...context, counts, amounts, groups, trend };
}
