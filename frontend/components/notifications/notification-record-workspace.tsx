'use client';

import type { CurrentUser, NotificationRecordView } from '@medcore/types';
import { FileText } from 'lucide-react';
import Link from 'next/link';
import { useLayoutEffect, useRef, useState } from 'react';
import { authClient, authErrorMessage, onAuthChanged } from '../../lib/auth-client';
import { notificationRecordId, notificationRecordPdf } from '../../lib/notification-record-wire';
import { PageHeader } from '../shared/page-header';
import { ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';

const names = { Appointment: 'Appointment', LabOrder: 'Approved laboratory report', Prescription: 'Signed prescription', Invoice: 'Invoice', Medicine: 'Medicine stock', MedicineBatch: 'Medicine batch' } as const;
const dateTime = (value: string, timeZone = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value)) + ` (${timeZone})`;
function fields(r: NotificationRecordView['record']): [string, string][] {
  switch (r.kind) {
    case 'Appointment': return [['Status', r.status.replaceAll('_', ' ')], ['Doctor', r.doctorName], ['Department', r.departmentName], ['Start', dateTime(r.startsAt, r.timeZone)], ['End', dateTime(r.endsAt, r.timeZone)], ['Emergency', r.emergency ? 'Yes' : 'No']];
    case 'LabOrder': return [['Status', 'Approved'], ['Approved at', dateTime(r.approvedAt)], ['Doctor', r.doctorName], ['Patient number', r.patientNumber]];
    case 'Prescription': return [['Issued at', dateTime(r.issuedAt)], ['Signed at', dateTime(r.signedAt)]];
    case 'Invoice': return [['Invoice number', r.number], ['Status', r.status.replaceAll('_', ' ')], ['Total', `₹${r.total}`], ['Outstanding', `₹${r.outstanding}`], ['Created at', dateTime(r.createdAt)]];
    case 'Medicine': return [['Medicine', r.name], ['Available units', r.availableQuantity], ['Reorder level', String(r.reorderLevel)], ['Current stock', BigInt(r.availableQuantity) < BigInt(r.reorderLevel) ? 'Below reorder level' : 'At or above reorder level']];
    case 'MedicineBatch': return [['Medicine', r.name], ['Batch', r.batchNumber], ['Expiry date', r.expiresOn], ['Physical units', String(r.quantity)], ['Expiry status', r.expired ? 'Expired' : r.expiringSoon ? 'Expiring within 30 days' : 'Not within 30-day expiry window'], ['Quarantined', r.quarantined ? 'Yes' : 'No']];
  }
}

type Cycle = { active: boolean; url: string; pending: boolean };
/** The URL contains only an inbox ID, not a patient/clinical record ID.
 * A navigation hint never substitutes for the destination's server checks. */
export function NotificationRecordWorkspace({ user, path, notification }: { user: CurrentUser; path: string; notification: unknown }) {
  const id = notificationRecordId(notification);
  const [data, setData] = useState<NotificationRecordView | null>(null);
  const [error, setError] = useState('');
  const [pdfError, setPdfError] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const lifecycle = useRef<Cycle | null>(null);
  useLayoutEffect(() => {
    const cycle: Cycle = { active: true, url: '', pending: false };
    lifecycle.current = cycle;
    setData(null); setError(''); setPdfError(''); setUrl(''); setBusy(false);
    function clear() {
      cycle.active = false;
      if (cycle.url) URL.revokeObjectURL(cycle.url);
      cycle.url = '';
    }
    function suspend() { clear(); setData(null); setUrl(''); setError(''); setPdfError(''); setBusy(false); }
    function visibility() {
      if (document.visibilityState === 'hidden') suspend();
      else setEpoch(value => value + 1);
    }
    function pageShow(event: PageTransitionEvent) { if (event.persisted) setEpoch(value => value + 1); }
    const unsubscribe = onAuthChanged(suspend);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', pageShow);
    if (id && document.visibilityState !== 'hidden') void Promise.resolve().then(async () => {
      if (!cycle.active) return;
      try {
        const record = await authClient().notificationRecord(user, id, path);
        if (cycle.active) setData(record);
      } catch (failure) { if (cycle.active) setError(authErrorMessage(failure)); }
    });
    return () => {
      clear(); lifecycle.current = null; unsubscribe();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', pageShow);
    };
  }, [user, path, id, epoch]);
  async function preparePdf() {
    const cycle = lifecycle.current;
    if (!cycle?.active || cycle.pending || !data) return;
    cycle.pending = true; setBusy(true); setPdfError('');
    if (cycle.url) URL.revokeObjectURL(cycle.url);
    cycle.url = ''; setUrl('');
    try {
      const blob = await authClient().downloadNotificationRecord(user, data);
      if (!cycle.active || document.visibilityState !== 'visible') return;
      cycle.url = URL.createObjectURL(blob); setUrl(cycle.url);
    } catch (failure) { if (cycle.active) setPdfError(authErrorMessage(failure)); }
    finally { cycle.pending = false; if (cycle.active) setBusy(false); }
  }
  const refresh = () => setEpoch(value => value + 1);
  return <div className="space-y-5">
    <PageHeader title={data ? names[data.record.kind] : 'Linked record'} description="Current authorized record from your notification history." icon={FileText} actions={<><Button asChild variant="outline"><Link href="/notifications">Back to notifications</Link></Button><Button asChild variant="outline"><Link href={path}>Open workspace</Link></Button></>} />
    {!id ? <ErrorState title="Record unavailable" description="The notification reference is invalid." /> : error ? <ErrorState title="Record unavailable" description={error} onRetry={refresh} /> : !data ? <LoadingState label="Checking linked record access…" /> : <>
      <Card><CardContent className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Current record</h2><Badge tone="neutral">Read-only</Badge></div>
        <dl className="grid gap-3 sm:grid-cols-2">{fields(data.record).map(([label, value]) => <div key={label} className="min-w-0 rounded-lg border border-border p-3"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-medium">{value}</dd></div>)}</dl>
        <p className="break-all text-xs text-muted-foreground">Record reference: {data.record.id}</p>
        {data.record.kind === 'MedicineBatch' && data.record.expired && <p role="status" className="rounded-lg bg-danger-surface p-3 text-sm text-danger">Expired stock must not be dispensed.</p>}
        <div className="flex flex-wrap items-center gap-2"><Button variant="outline" onClick={refresh}>Refresh record</Button>{notificationRecordPdf(user, data, data) && <Button disabled={busy} onClick={() => void preparePdf()}>{busy ? 'Preparing PDF…' : url ? 'Prepare again' : 'Prepare full PDF'}</Button>}{url && <a className="text-sm font-semibold text-primary underline" href={url} download={`${data.record.kind.toLowerCase()}-${data.record.id}.pdf`}>Download PDF</a>}</div>
        {pdfError && <p role="alert" className="text-sm text-danger">{pdfError}</p>}
      </CardContent></Card>
      <Card><CardContent className="space-y-2"><h2 className="font-semibold">Original notification</h2><p className="break-words font-medium">{data.notification.title}</p><p className="break-words text-sm text-muted-foreground">{data.notification.message}</p><p className="text-xs text-muted-foreground">{dateTime(data.notification.createdAt)} · Historical message, not the current record state.</p></CardContent></Card>
    </>}
  </div>;
}
