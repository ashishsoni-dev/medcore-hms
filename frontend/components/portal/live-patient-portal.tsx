'use client';

import Link from 'next/link';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { Bell, CalendarDays, ChevronRight, ClipboardList, FlaskConical, HeartPulse, Pill, Receipt, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import type { BillingInvoiceSummary, CurrentUser, PatientDashboard } from '@medcore/types';
import { portalTabs, type PortalTab } from '../../constants/portal-tabs';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { statusLabels } from '../../lib/appointment-wire';
import { billingMoney } from '../../lib/invoice-wire';
import { canBookPortalAppointment, canReadPortalCare, canUsePortal, canUsePortalSection, portalCareFor, portalHref, portalSelection, type PortalSelection } from '../../lib/portal-live';
import { AppointmentPanel } from '../clinical/appointment-workspace';
import { MedicalRecordTimeline } from '../clinical/medical-records';
import { PatientPortalProfile } from '../clinical/patient-directory';
import { PrescriptionPanel } from '../clinical/prescriptions';
import { LabOrdersPanel } from '../services/lab-workspace';
import { InvoiceDirectory } from '../billing/live-billing';
import { LiveNotificationWorkspace } from '../notifications/live-notification-workspace';
import { PatientInsuranceHistory } from './patient-insurance-history';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';

const icons = { overview: HeartPulse, appointments: CalendarDays, records: ClipboardList, prescriptions: Pill, reports: FlaskConical, billing: Receipt, insurance: ShieldCheck, profile: UserRound, notifications: Bell };
const stamp = (time: string, zone: string) => new Intl.DateTimeFormat('en-IN', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(time));

type Read<T> = { data: T; error: '' } | { data: undefined; error: string };
function OverviewCard({ title, tab, children }: { title: string; tab: PortalTab; children: ReactNode }) {
  const Icon = icons[tab];
  return <Card className="cl-panel"><div className="po-section-head"><span className="po-icon"><Icon aria-hidden="true" /></span><div><h2>{title}</h2></div><Link prefetch={false} href={portalHref(tab)} className="po-inline-link">View all <ChevronRight aria-hidden="true" /></Link></div>{children}</Card>;
}
function Overview({ user }: { user: CurrentUser }) {
  const [care, setCare] = useState<Read<PatientDashboard>>({ data: undefined, error: '' });
  const [invoice, setInvoice] = useState<Read<BillingInvoiceSummary | null>>({ data: undefined, error: '' });
  const [revision, setRevision] = useState(0);
  const canCare = canReadPortalCare(user), canBilling = canUsePortalSection(user, 'billing');
  const refresh = () => setRevision(n => n + 1);
  useLayoutEffect(() => {
    let active = true;
    setCare({ data: undefined, error: '' });
    setInvoice({ data: undefined, error: '' });
    if (canCare) void Promise.resolve().then(async () => {
      if (!active) return;
      const result = await authClient().dashboard(true);
      const data = portalCareFor(user, result);
      if (!data) throw new Error('Patient summary unavailable');
      if (active) setCare({ data, error: '' });
    }).catch((failure: unknown) => {
      if (active) setCare({ data: undefined, error: authErrorMessage(failure) });
    });
    if (canBilling) void Promise.resolve().then(async () => {
      if (!active) return;
      const result = await authClient().invoices(user, 1);
      // Server returns the issued-only directory in descending creation order.
      if (active) setInvoice({ data: result.data[0] ?? null, error: '' });
    }).catch((failure: unknown) => {
      if (active) setInvoice({ data: undefined, error: authErrorMessage(failure) });
    });
    return () => { active = false; };
  }, [user, canCare, canBilling, revision]);
  const snapshot = care.data, next = snapshot?.appointments[0], latest = invoice.data;
  const actions: { tab: PortalTab; title: string; description: string; book?: boolean }[] = [
    { tab: 'appointments', title: canBookPortalAppointment(user) ? 'Book appointment' : 'Appointments', description: snapshot ? `${snapshot.upcomingAppointments} upcoming appointments` : 'Browse doctors and visits', book: canBookPortalAppointment(user) },
    { tab: 'records', title: 'View medical records', description: snapshot ? `${snapshot.releasedRecords} released encounters` : 'Your released care history' },
    { tab: 'prescriptions', title: 'Prescriptions', description: snapshot ? `${snapshot.releasedPrescriptions} released prescriptions` : 'View your prescriptions' },
    { tab: 'reports', title: 'Lab reports', description: snapshot ? `${snapshot.approvedLabReports} approved reports` : 'View approved reports' },
    { tab: 'billing', title: 'Invoices & payments', description: snapshot ? `${billingMoney(snapshot.outstandingBalance)} total outstanding` : 'Review issued invoices and receipts' },
    { tab: 'insurance', title: 'Insurance details', description: 'View your claim status' },
  ];
  return <>
    <div className="po-actions">{actions.filter(action => canUsePortalSection(user, action.tab)).map(action => { const Icon = icons[action.tab]; return <Link key={action.tab} prefetch={false} href={portalHref(action.tab, action.book)} className="po-action"><span className="po-icon"><Icon aria-hidden="true" /></span><div><strong>{action.title}</strong><small>{action.description}</small></div><ChevronRight className="po-arrow" aria-hidden="true" /></Link>; })}</div>
    <div className="flex justify-end"><Button variant="outline" size="sm" onClick={refresh}><RefreshCw /> Refresh overview</Button></div>
    <div className="po-overview-grid"><div className="po-stack">
      {canUsePortalSection(user, 'appointments') && <OverviewCard title="Upcoming appointment" tab="appointments">{!canCare ? <ErrorState description="Appointment summary is unavailable. Open your appointments to check the current list." /> : care.error ? <ErrorState description={care.error} onRetry={refresh} /> : !snapshot ? <LoadingState label="Loading upcoming appointment…" /> : next ? <div className="po-highlight"><span className="po-calendar-badge"><span>{new Intl.DateTimeFormat('en-IN', { timeZone: snapshot.timeZone, month: 'short' }).format(new Date(next.startsAt))}</span><strong>{new Intl.DateTimeFormat('en-IN', { timeZone: snapshot.timeZone, day: '2-digit' }).format(new Date(next.startsAt))}</strong></span><div><h3>{next.departmentName}</h3><p>{next.doctorName}</p><small>{stamp(next.startsAt, snapshot.timeZone)} · {snapshot.timeZone}</small><Badge tone={next.status === 'CONFIRMED' ? 'success' : 'warning'}>{statusLabels[next.status]}</Badge></div></div> : <EmptyState title="No upcoming appointments" description="Browse doctor availability to plan your next visit." />}</OverviewCard>}
      {canBilling && <OverviewCard title="Latest invoice" tab="billing">{invoice.error ? <ErrorState description={invoice.error} onRetry={refresh} /> : latest === undefined ? <LoadingState label="Loading latest invoice…" /> : latest ? <div className="po-highlight"><span className="po-icon"><Receipt aria-hidden="true" /></span><div><h3>{latest.invoiceNumber}</h3><p>Total {billingMoney(latest.total)}</p><small>Outstanding {billingMoney(latest.outstanding)}</small><Badge tone={latest.status === 'PAID' ? 'success' : latest.status === 'VOID' ? 'neutral' : 'warning'}>{latest.status.replaceAll('_', ' ')}</Badge></div><Button asChild variant="outline" size="sm"><Link prefetch={false} href={portalHref('billing')}>View invoices</Link></Button></div> : <EmptyState title="No issued invoices" description="Issued invoices will appear here when available." />}</OverviewCard>}
    </div><div className="po-stack">
      {canUsePortalSection(user, 'records') && <OverviewCard title="Recent medical records" tab="records">{!canCare ? <ErrorState description="Medical history summary is unavailable. Open your released records to check the current list." /> : care.error ? <ErrorState description={care.error} onRetry={refresh} /> : !snapshot ? <LoadingState label="Loading released encounters…" /> : snapshot.recentRecords.length ? <div className="po-list">{snapshot.recentRecords.map(record => <div className="po-record-link" key={record.id}><span className="po-icon"><ClipboardList aria-hidden="true" /></span><div><strong>{record.doctorName}</strong><small>Encounter · {stamp(record.createdAt, snapshot.timeZone)}</small></div><Badge tone="success">Released</Badge></div>)}</div> : <EmptyState title="No released medical records" description="Completed encounters appear after your doctor releases them." />}</OverviewCard>}
      <Card className="cl-panel"><div className="po-section-head"><span className="po-icon"><ShieldCheck aria-hidden="true" /></span><div><h2>Your privacy matters</h2><p>Only your authorized records are visible. Demo payments and notification delivery can work without external services. No real funds or messages are transferred in demo mode.</p></div></div></Card>
    </div></div>
  </>;
}
function Section({ user, selection }: { user: CurrentUser; selection: PortalSelection }) {
  if (!canUsePortalSection(user, selection.tab) || !user.patientId) return <ErrorState title="Section unavailable" description="This section is not available to your current account." />;
  switch (selection.tab) {
    case 'overview': return <Overview user={user} />;
    case 'appointments': return <AppointmentPanel user={user} initialBooking={selection.booking && canBookPortalAppointment(user)} />;
    case 'records': return <MedicalRecordTimeline user={user} patientId={user.patientId} />;
    case 'prescriptions': return <PrescriptionPanel user={user} />;
    case 'reports': return <LabOrdersPanel user={user} />;
    case 'billing': return <InvoiceDirectory user={user} />;
    case 'insurance': return <PatientInsuranceHistory user={user} />;
    case 'profile': return <PatientPortalProfile user={user} />;
    case 'notifications': return <LiveNotificationWorkspace />;
  }
}
export function LivePatientPortal({ user, selection = portalSelection(undefined) }: { user: CurrentUser; selection?: PortalSelection }) {
  if (!canUsePortal(user)) return <ErrorState title="Patient portal unavailable" description="An active, linked patient account is required." />;
  return <div className="cl-content po-content">
    <PageHeader title="Patient Portal (My Health)" description="Manage your own appointments, released records and hospital bills." icon={UserRound} actions={<Button asChild variant="outline"><Link prefetch={false} href={portalHref('profile')}><UserRound /> My profile</Link></Button>} />
    <nav className="cl-tabs po-tabs" aria-label="Patient portal sections">{portalTabs.filter(t => canUsePortalSection(user, t.id)).map(t => { const Icon = icons[t.id]; return <Link key={t.id} prefetch={false} href={portalHref(t.id)} aria-current={selection.tab === t.id ? 'page' : undefined}><Icon aria-hidden="true" />{t.label}</Link>; })}</nav>
    <Section key={`${selection.tab}:${selection.booking}`} user={user} selection={selection} />
  </div>;
}
