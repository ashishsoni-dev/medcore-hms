'use client';

import Link from 'next/link';
import { Activity, BedDouble, Building2, CalendarDays, BarChart3, ChevronRight, ClipboardList, FlaskConical, Package, Receipt, RefreshCw, ShieldCheck, Stethoscope, Users, Wallet, type LucideIcon } from 'lucide-react';
import type { CurrentUser, OperationalDashboard as OperationalData, OperationalDashboardRow } from '@medcore/types';
import { billingMoney } from '../../lib/invoice-wire';
import { canOpenWorkspace } from '../../lib/auth-client';
import { PageHeader, StatCard } from '../shared/page-header';
import { Card, CardContent } from '../ui/card';
import { Badge, type BadgeTone } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../shared/data-table';
import { EmptyState } from '../shared/states';
import { NavigationPending } from '../shared/navigation-pending';
import { OccupancyChart, TrendChart } from './dashboard-charts';

function stamp(at: string, zone: string) {
  return new Intl.DateTimeFormat('en-IN', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
}
function pretty(value: string) {
  return value === 'TEST_PROVIDER' ? 'Provider test' : value === 'SIMULATED' ? 'Simulated - no funds' : value === 'CASH' ? 'Recorded cash' : value.replaceAll('_', ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
}
function tone(status: string): BadgeTone {
  if (['VERIFIED','ACTIVE','APPROVED','PAID','AVAILABLE','COMPLETED'].includes(status)) return 'success';
  if (['EXPIRED','QUARANTINED','REJECTED','SUSPENDED','CANCELLED','NO_SHOW'].includes(status)) return 'danger';
  if (['PENDING','PENDING_APPROVAL','ORDERED','LOW_STOCK','EXPIRING','SUBMITTED','ISSUED','PARTIALLY_PAID','FULL'].includes(status)) return 'warning';
  if (['SIMULATED','TEST_PROVIDER','PROCESSING','SAMPLE_COLLECTED','CONFIRMED','IN_PROGRESS'].includes(status)) return 'info';
  return 'neutral';
}
type Metric = { label: string; value: string | number; icon: LucideIcon; detail?: string; tone?: 'teal'|'green'|'gold'|'blue'|'violet' };
type GroupView = { key: string; title: string; label: string; detail: string; href?: string; money?: string; ratio?: 'beds'|'stock'; quantity?: boolean; balance?: boolean };
type DashboardView = { title: string; description: string; icon: LucideIcon; metrics: Metric[]; groups: GroupView[]; actions: { title: string; href: string }[] };
function collections(data: OperationalData): Metric {
  const { cashToday, simulatedToday, providerTestToday } = data.amounts;
  const total = [cashToday, simulatedToday, providerTestToday].reduce((n, v) => n + BigInt(v.replace('.', '')), BigInt(0)).toString().padStart(3, '0');
  return { label: 'Ledger collections today', value: billingMoney(total.slice(0, -2) + '.' + total.slice(-2)), icon: Wallet, tone: 'gold', detail: `Recorded cash ${billingMoney(cashToday)} / Simulated ${billingMoney(simulatedToday)} / Provider test ${billingMoney(providerTestToday)} (no funds from test payments)` };
}
function view(data: OperationalData): DashboardView {
  const c = data.counts, g = data.groups;
  switch (data.role) {
    case 'SUPER_ADMIN': return { title: 'Platform overview', description: 'Hospital onboarding, subscriptions and platform administration.', icon: Building2,
      metrics: [
        { label: 'Registered hospitals', value: c.registeredHospitals, icon: Building2 },
        { label: 'Verified hospitals', value: c.verifiedHospitals, icon: ShieldCheck, tone: 'green' },
        { label: 'Pending verification', value: c.pendingHospitals, icon: ClipboardList, tone: 'gold' },
        { label: 'Active subscriptions', value: c.activeSubscriptions, icon: Wallet, tone: 'blue', detail: 'Effective dates in each hospital time zone' },
      ], groups: [
        { key: 'hospitals', title: 'Hospital verification', label: 'Hospital', detail: 'Verification', href: '/hospitals' },
        { key: 'subscriptions', title: 'Subscription overview', label: 'Hospital', detail: 'Period', money: 'Amount', href: '/hospitals' },
        { key: 'activity', title: 'Recent platform activity', label: 'Action', detail: 'Hospital', href: '/hospitals' },
      ], actions: [{ title: 'Review hospitals / onboarding', href: '/hospitals' }, { title: 'Manage subscriptions', href: '/hospitals' }] };
    case 'HOSPITAL_ADMIN': return { title: 'Hospital overview', description: 'Today’s operations, capacity and financial activity.', icon: Building2,
      metrics: [
        { label: 'New patients today', value: c.registrationsToday, icon: Users, detail: 'Current non-archived registrations' },
        { label: 'Appointments today', value: c.appointmentsToday, icon: CalendarDays, tone: 'blue' },
        { label: 'Occupied beds', value: `${c.occupiedBeds}/${c.activeBeds}`, icon: BedDouble, tone: 'green', detail: 'Active wards and rooms' },
        { label: 'Active doctors', value: c.activeDoctors, icon: Stethoscope, tone: 'violet' },
        { label: 'Lab tests ordered today', value: c.labTestsToday, icon: FlaskConical, tone: 'blue' },
        collections(data),
      ], groups: [
        { key: 'appointments', title: 'Today’s appointments', label: 'Patient number', detail: 'Department', href: '/appointments' },
        { key: 'wards', title: 'Ward occupancy', label: 'Ward', detail: 'Capacity', ratio: 'beds', href: '/wards' },
        { key: 'lowStock', title: 'Low-stock alerts', label: 'Medicine', detail: 'Eligible stock', ratio: 'stock' },
        { key: 'activity', title: 'Recent administrative activity', label: 'Action', detail: 'Entity', href: '/hospital-admin' },
      ], actions: [{ title: 'Manage staff and departments', href: '/hospital-admin' }, { title: 'View appointments', href: '/appointments' }, { title: 'View invoices', href: '/billing' }] };
    case 'LAB_TECHNICIAN': return { title: 'Laboratory dashboard', description: 'Sample collection, processing, results and review.', icon: FlaskConical,
      metrics: [
        { label: 'Open lab orders', value: g.queue.total, icon: ClipboardList, tone: 'blue' },
        { label: 'Awaiting samples', value: c.ordered, icon: FlaskConical, tone: 'green' },
        { label: 'Results in progress', value: c.sampleCollected + c.processing, icon: Activity, tone: 'violet', detail: `${c.sampleCollected} collected / ${c.processing} processing` },
        { label: 'Awaiting approval', value: c.pendingApproval, icon: ShieldCheck, tone: 'gold', detail: 'Senior review required' },
      ], groups: [
        { key: 'queue', title: 'Laboratory orders', label: 'Patient', detail: 'Order summary', href: '/laboratory' },
        { key: 'reviewed', title: 'Recently reviewed reports', label: 'Patient', detail: 'Order summary', href: '/laboratory' },
      ], actions: [{ title: 'Collection, processing and results', href: '/laboratory' }, { title: 'View approved and rejected reports', href: '/laboratory' }] };
    case 'PHARMACIST': return { title: 'Pharmacy dashboard', description: 'Signed prescription queue, eligible stock and batch safety.', icon: Package,
      metrics: [
        { label: 'Pending prescriptions', value: g.queue.total, icon: ClipboardList, tone: 'blue', detail: `${c.pending} awaiting verification / ${c.verified} verified` },
        { label: 'Low-stock medicines', value: g.lowStock.total, icon: Package, tone: 'green', detail: `${c.activeMedicines} active medicines` },
        { label: 'Expiring in 30 days', value: c.expiringBatches, icon: CalendarDays, tone: 'gold', detail: 'Eligible batches only' },
        { label: 'Quarantined with stock', value: c.quarantinedBatches, icon: ShieldCheck, tone: 'violet', detail: `${c.expiredBatches} expired with stock (may overlap)` },
      ], groups: [
        { key: 'queue', title: 'Prescription queue', label: 'Patient', detail: 'Signed prescription', href: '/pharmacy' },
        { key: 'lowStock', title: 'Low-stock medicines', label: 'Medicine', detail: 'Eligible stock', ratio: 'stock', href: '/pharmacy' },
        { key: 'expiry', title: 'Expiry and quarantine alerts', label: 'Medicine', detail: 'Batch / expiry', quantity: true, href: '/pharmacy' },
      ], actions: [{ title: 'Verify and dispense prescriptions', href: '/pharmacy' }, { title: 'Manage medicine inventory', href: '/pharmacy' }] };
    case 'ACCOUNTANT': return { title: 'Finance dashboard', description: 'Invoices, confirmed collections, reconciliation and insurance.', icon: Wallet,
      metrics: [
        collections(data),
        { label: 'Outstanding balance', value: billingMoney(data.amounts.outstanding), icon: Wallet, tone: 'green', detail: 'Issued invoices only' },
        { label: 'Pending invoices', value: c.draftInvoices + c.outstandingInvoices, icon: Receipt, tone: 'gold', detail: `${c.draftInvoices} drafts / ${c.outstandingInvoices} issued or partial` },
        { label: 'Pending claims', value: c.pendingClaims, icon: ShieldCheck, tone: 'violet', detail: `${c.unreconciledPayments} confirmed payments awaiting reconciliation` },
      ], groups: [
        { key: 'invoices', title: 'Recent invoices', label: 'Invoice', detail: 'Patient number', money: 'Total', balance: true, href: '/billing' },
        { key: 'payments', title: 'Confirmed payments', label: 'Invoice', detail: 'Method / reconciliation', money: 'Amount', href: '/billing' },
        { key: 'claims', title: 'Insurance claims', label: 'Invoice', detail: 'Claim', money: 'Requested', href: '/billing' },
      ], actions: [{ title: 'Record cash payment', href: '/billing' }, { title: 'Reconcile payments', href: '/billing' }, { title: 'Review insurance claims', href: '/billing' }] };
  }
}
function Group({ group, data, user }: { group: GroupView; data: OperationalData; user: CurrentUser }) {
  const result = data.groups[group.key];
  const columns: DataColumn<OperationalDashboardRow>[] = [
    { key: 'label', header: group.label, cell: r => <span className="font-semibold break-words">{group.key === 'activity' ? pretty(r.label) : r.label}</span> },
    { key: 'detail', header: group.detail, cell: r => group.ratio === 'stock' ? `${r.quantity} units / reorder ${r.capacity}` : group.ratio === 'beds' ? `${r.quantity}/${r.capacity} beds` : r.detail },
    ...(group.money ? [{ key: 'amount', header: group.money, cell: (r: OperationalDashboardRow) => r.amount === null ? '—' : billingMoney(r.amount) }] : []),
    ...(group.balance ? [{ key: 'balance', header: 'Outstanding', cell: (r: OperationalDashboardRow) => r.balance === null ? 'Not issued' : billingMoney(r.balance) }] : []),
    ...(group.quantity ? [{ key: 'quantity', header: 'Units', cell: (r: OperationalDashboardRow) => r.quantity }] : []),
    ...(result.rows.some(r => r.at !== null) ? [{ key: 'at', header: group.key === 'appointments' ? 'Scheduled at' : 'Recorded at', cell: (r: OperationalDashboardRow) => r.at ? stamp(r.at, data.timeZone) : '—' }] : []),
    { key: 'status', header: 'Status', cell: r => <Badge tone={tone(r.status)}>{pretty(r.status)}</Badge> },
  ];
  return <Card><CardContent className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{group.title} ({result.total})</h2>
      {group.href && canOpenWorkspace(user, group.href) && <Button size="sm" variant="outline" asChild><Link href={group.href} prefetch={false}>View workspace<NavigationPending /></Link></Button>}
    </div>
    {result.rows.length ? group.ratio === 'beds' ? <ul className="space-y-3">{result.rows.map(r => {
      const percent = r.capacity ? Math.round((r.quantity ?? 0) / r.capacity * 100) : 0;
      return <li key={r.id}><div className="flex justify-between gap-2 text-sm"><strong>{r.label}</strong><span>{r.quantity}/{r.capacity} beds</span></div><div className="mt-1 h-2 overflow-hidden rounded-full bg-accent" role="meter" aria-label={`${r.label} occupancy`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><div className="h-full rounded-full bg-primary" style={{width: `${percent}%`}} /></div><p className="mt-1 text-xs text-muted-foreground">{r.capacity ? `${percent}% occupied` : 'No active beds'}</p></li>;
    })}</ul> : <DataTable rows={result.rows} columns={columns} rowKey={r => r.id} caption={group.title} /> : <EmptyState title="No records yet" description="Current matching records will appear here." />}
    {result.total > result.rows.length && <p className="text-xs text-muted-foreground">Showing {result.rows.length} of {result.total} records. Open the authorized workspace for details.</p>}
  </CardContent></Card>;
}
export function OperationalDashboard({ user, data, onRefresh }: { user: CurrentUser; data: OperationalData; onRefresh: () => void }) {
  const definition = view(data), c = data.counts;
  return <div className="space-y-5">
    <PageHeader title={definition.title} description={definition.description} icon={definition.icon} actions={<Button variant="outline" onClick={onRefresh}><RefreshCw /> Refresh</Button>} />
    <p className="text-xs text-muted-foreground">Updated {stamp(data.asOf, data.timeZone)} · {data.hospitalName}</p>
    <div className={`grid grid-cols-2 gap-3 ${definition.metrics.length === 6 ? 'xl:grid-cols-3 2xl:grid-cols-6' : 'xl:grid-cols-4'}`}>{definition.metrics.map(metric => <StatCard key={metric.label} {...metric} />)}</div>
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      {data.role === 'HOSPITAL_ADMIN' && <Card><CardContent className="space-y-3"><h2 className="font-semibold">Appointment volume · last 7 days</h2><TrendChart live panel={{ kind: 'trend', title: 'Appointment volume', icon: 'chart', unit: 'Appointments', points: data.trend.map(p => ({ day: new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(p.date + 'T00:00:00.000Z')), value: p.count })) }} /></CardContent></Card>}
      {data.role === 'HOSPITAL_ADMIN' && <Card><CardContent className="space-y-3"><h2 className="font-semibold">Bed status</h2><OccupancyChart panel={{ kind: 'occupancy', title: 'Bed status', icon: 'beds', occupied: c.occupiedBeds, available: c.activeBeds-c.occupiedBeds, unavailable: 0, label: 'Active beds' }} /></CardContent></Card>}
      {data.role === 'SUPER_ADMIN' && <Card><CardContent className="space-y-3"><h2 className="font-semibold">Hospital verification status</h2><OccupancyChart panel={{ kind: 'occupancy', title: 'Verification', icon: 'shield', occupied: c.verifiedHospitals, available: c.pendingHospitals, unavailable: c.suspendedHospitals, label: 'Hospitals', occupiedLabel: 'Verified', availableLabel: 'Pending', unavailableLabel: 'Suspended' }} /></CardContent></Card>}
      {data.role === 'LAB_TECHNICIAN' && <Card><CardContent className="space-y-3"><h2 className="font-semibold">Laboratory workflow</h2><div className="flex flex-wrap gap-2">{[['Ordered', c.ordered], ['Collected', c.sampleCollected], ['Processing', c.processing], ['Awaiting review', c.pendingApproval], ['Approved', c.approved], ['Rejected', c.rejected]].map(([label,n]) => <Badge key={label} tone="info">{label}: {n}</Badge>)}</div></CardContent></Card>}
      {data.role === 'PHARMACIST' && <Card><CardContent className="space-y-3"><h2 className="font-semibold">Fulfillment and inventory</h2><p className="text-sm text-muted-foreground">{c.fulfilledToday} prescriptions fulfilled today. Expired or quarantined stock is not eligible for dispensing.</p></CardContent></Card>}
      {data.role === 'ACCOUNTANT' && <Card><CardContent className="space-y-3"><h2 className="flex items-center gap-2 font-semibold"><BarChart3 className="size-5 text-primary" /> Payment reconciliation</h2><p className="text-sm text-muted-foreground">{c.unreconciledPayments} confirmed payments awaiting review. Simulated and provider-test amounts do not represent real funds.</p></CardContent></Card>}
      <Card><CardContent className="space-y-3"><h2 className="font-semibold">Quick actions</h2>{definition.actions.filter(a => canOpenWorkspace(user, a.href)).map(a => <Link key={a.title} href={a.href} prefetch={false} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-accent/50 p-3 text-sm font-semibold text-primary hover:bg-accent">{a.title}<ChevronRight className="size-4 shrink-0" /><NavigationPending /></Link>)}</CardContent></Card>
    </div>
    <div className="grid items-start gap-4 xl:grid-cols-2">{definition.groups.map(group => <Group key={group.key} group={group} data={data} user={user} />)}</div>
  </div>;
}
