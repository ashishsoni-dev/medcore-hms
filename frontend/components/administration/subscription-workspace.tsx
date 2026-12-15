'use client';

import { validateSubscriptionForm } from '../../lib/administration-validation';

import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { ApiPage, CurrentUser, Hospital, Subscription, SubscriptionInput, SubscriptionStatus } from '@medcore/types';
import { authClient, authErrorMessage, AuthClientError } from '../../lib/auth-client';
import { billingMoney } from '../../lib/invoice-wire';
import { canManageSubscriptions, subscriptionActions, subscriptionStatusAllowed, subscriptionStatuses } from '../../lib/subscription-wire';
import { createWorkspaceReads } from '../../lib/workspace-reads';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { EmptyState, LoadingState } from '../shared/states';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Card } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input, Label, Select } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';

const labels: Record<SubscriptionStatus, string> = { ACTIVE: 'Active', INACTIVE: 'Inactive', EXPIRED: 'Expired' };
const actionLabels: Record<SubscriptionStatus, string> = { ACTIVE: 'Activate', INACTIVE: 'Deactivate', EXPIRED: 'Record expiry' };
function SubscriptionBadge({ status }: { status: SubscriptionStatus }) {
  return <Badge tone={status === 'ACTIVE' ? 'success' : status === 'EXPIRED' ? 'warning' : 'neutral'}>{labels[status]}</Badge>;
}
function dateLabel(value: string) {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
}
function timestamp(value: string) {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value)) + ' UTC';
}
function subscriptionError(error: unknown, write = false) {
  if (error instanceof AuthClientError && error.code === 'SUBSCRIPTION_CONFLICT') return 'The period overlaps an existing record, or its status or revision is no longer valid. Refresh and review.';
  if (write) return 'The change could not be confirmed. Refresh the records before attempting another change.';
  return authErrorMessage(error);
}
function SubscriptionEditor({ hospital, today, rows, busy, close, save }: { hospital: Hospital; today?: string; rows: readonly Subscription[]; busy: boolean; close: () => void; save: (input: SubscriptionInput) => Promise<void> }) {
  const [input, setInput] = useState<SubscriptionInput>({ periodStart: '', periodEnd: '', amount: '', status: 'INACTIVE' });
  const [confirmed, setConfirmed] = useState(false);
  const body = validateSubscriptionForm(input, true);
  const dateConflict = !!body && rows.some(row => body.periodStart <= row.periodEnd && body.periodEnd >= row.periodStart);
  const invalidStatus = !!body && !!today && !subscriptionStatusAllowed(body, today);
  function change<K extends keyof SubscriptionInput>(key: K, value: SubscriptionInput[K]) {
    setInput(current => ({ ...current, [key]: value }));
    setConfirmed(false);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && body && confirmed && !dateConflict && !invalidStatus) await save(input);
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="max-w-xl">
      <DialogTitle>Add subscription record</DialogTitle>
      <DialogDescription>Record a new billing period for {hospital.name}. This is administrative history, not a purchase or payment. Dates and amount cannot be changed after recording.</DialogDescription>
      <form className="mt-5 space-y-4" onSubmit={event => void submit(event)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="subscription-start">Period start</Label><Input id="subscription-start" type="date" required min="1000-01-01" max={input.periodEnd || '9999-12-31'} value={input.periodStart} disabled={busy} onChange={event => change('periodStart', event.target.value)} /></div>
          <div><Label htmlFor="subscription-end">Period end (inclusive)</Label><Input id="subscription-end" type="date" required min={input.periodStart || '1000-01-01'} max="9999-12-31" value={input.periodEnd} disabled={busy} onChange={event => change('periodEnd', event.target.value)} /></div>
          <div><Label htmlFor="subscription-amount">Recorded amount (INR)</Label><Input id="subscription-amount" required inputMode="decimal" maxLength={15} placeholder="5000.00" value={input.amount} disabled={busy} onChange={event => change('amount', event.target.value)} /><p className="mt-1 text-xs text-muted-foreground">Use exactly two decimal places, e.g. 0.00.</p></div>
          <div><Label htmlFor="subscription-status">Recorded status</Label><Select id="subscription-status" value={input.status} disabled={busy} onChange={event => change('status', event.target.value as SubscriptionStatus)}>{subscriptionStatuses.map(status => <option key={status} value={status}>{labels[status]}</option>)}</Select></div>
        </div>
        <p className="text-xs text-muted-foreground">Active periods must include today; expired periods must have ended. All dates are hospital-local. {today ? `Last verified date: ${dateLabel(today)}.` : 'The server validates the current date.'}</p>
        {dateConflict && <p role="alert" className="text-sm text-destructive">This period overlaps a displayed record. Choose a different period.</p>}
        {invalidStatus && <p role="alert" className="text-sm text-destructive">The selected status does not match the hospital-local period.</p>}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /><span>I confirm the hospital, dates, recorded amount and status. This does not change hospital access.</span></label>
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || !body || !confirmed || dateConflict || invalidStatus}>{busy ? 'Recording…' : 'Record subscription'}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Mounted under the approved hospital tabs; key by hospital and mode. */
export function SubscriptionWorkspace({ user, hospital, historyOnly, onBusyChange }: { user: CurrentUser; hospital: Hospital; historyOnly: boolean; onBusyChange: (busy: boolean) => void }) {
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<ApiPage<Subscription> | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editor, setEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewRequired, setReviewRequired] = useState(false);
  const [reads] = useState(() => createWorkspaceReads<ApiPage<Subscription>>());
  const live = useRef(false);
  const writing = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    let active = true;
    setResult(null);
    setError('');
    void reads.run(JSON.stringify([user.id, hospital.id, page, version]), () => authClient().subscriptions(user, hospital.id, page)).then(data => {
      if (!active) return;
      if (data.meta.page > Math.max(1, data.meta.totalPages)) { setPage(Math.max(1, data.meta.totalPages)); return; }
      setResult(data);
      setReviewRequired(false);
    }).catch(failure => { if (active) setError(subscriptionError(failure)); });
    return () => { active = false; };
  }, [user, hospital.id, page, version, reads]);
  const canCreate = !historyOnly && canManageSubscriptions(user, 'POST /hospitals/:id/subscriptions');
  const canUpdate = !historyOnly && canManageSubscriptions(user, 'PATCH /subscriptions/:id');
  const locked = busy || editor || reviewRequired || !result;
  async function mutate(work: () => Promise<Subscription>, success: string) {
    if (writing.current || !live.current || !result || reviewRequired) return;
    writing.current = true;
    setBusy(true);
    onBusyChange(true);
    setMessage('');
    setError('');
    try {
      await work();
      if (!live.current) return;
      setEditor(false);
      setResult(null);
      setPage(1);
      setMessage(success);
      setVersion(value => value + 1);
    } catch (failure) {
      if (!live.current) return;
      setEditor(false);
      setResult(null);
      setReviewRequired(true);
      setError(subscriptionError(failure, true));
    } finally {
      writing.current = false;
      if (live.current) { setBusy(false); onBusyChange(false); }
    }
  }
  function refresh() {
    if (busy || editor) return;
    setMessage('');
    setVersion(value => value + 1);
  }
  function actions(row: Subscription) {
    const choices = canUpdate ? subscriptionActions(row) : [];
    return choices.length ? <div className="flex flex-wrap gap-2">{choices.map(next => <ConfirmDialog key={next} trigger={<Button size="sm" variant="outline" disabled={locked}>{actionLabels[next]}</Button>} title={`${actionLabels[next]} subscription?`} description={`${hospital.name}: ${dateLabel(row.periodStart)} – ${dateLabel(row.periodEnd)}. Change recorded status from ${labels[row.status]} to ${labels[next]}. This does not change hospital access or record a payment.`} confirmLabel={actionLabels[next]} onConfirm={() => void mutate(() => authClient().updateSubscription(user, hospital.id, row, next, true), 'Subscription status updated.')} />)}</div> : <span className="text-xs text-muted-foreground">No status change available</span>;
  }
  const columns: DataColumn<Subscription>[] = [
    { key: 'period', header: 'Billing period', cell: row => <div className="whitespace-nowrap"><strong>{dateLabel(row.periodStart)}</strong><p className="text-xs text-muted-foreground">to {dateLabel(row.periodEnd)}</p></div> },
    { key: 'amount', header: 'Recorded amount', cell: row => billingMoney(row.amount) },
    { key: 'status', header: 'Effective status', cell: row => <div className="space-y-1"><SubscriptionBadge status={row.effectiveStatus} />{row.effectiveStatus !== row.status && <p className="text-xs text-muted-foreground">Recorded: {labels[row.status]}</p>}</div> },
    { key: 'created', header: 'Recorded at (UTC)', cell: row => timestamp(row.createdAt) },
    ...(historyOnly ? [] : [{ key: 'actions', header: 'Actions', cell: actions }]),
  ];
  return <Card className="adm-panel">
    <div className="space-y-4">
      <div className="adm-panel-heading"><div><h2>{historyOnly ? 'Subscription billing history' : 'Subscription records'}</h2><p className="break-words">{hospital.name} · {historyOnly ? 'Read-only recorded periods, not patient invoices or payment receipts.' : 'Administrative records only. No paywall or change to hospital access.'}</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || editor} onClick={refresh}><RefreshCw />Refresh</Button>{canCreate && <Button disabled={locked} onClick={() => setEditor(true)}><Plus />Add record</Button>}</div></div>
      {result?.data[0] && <p className="text-sm text-muted-foreground">Effective status as of {dateLabel(result.data[0].asOfDate)} (hospital-local date).</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-success-surface p-3 text-sm text-success">{message}</p>}
      {reviewRequired && <p className="text-sm text-muted-foreground">Refresh before making another change.</p>}
      {result ? <>
        {result.data.length ? <><div className="adm-table"><DataTable rows={result.data} columns={columns} rowKey={row => row.id} caption={historyOnly ? 'Subscription billing history' : 'Subscription records'} /></div>
        <div className="adm-record-cards">{result.data.map(row => <article className="adm-record-card" key={row.id}><div className="adm-record-card-head"><strong>{dateLabel(row.periodStart)} – {dateLabel(row.periodEnd)}</strong><SubscriptionBadge status={row.effectiveStatus} /></div><dl><div><dt>Recorded amount</dt><dd>{billingMoney(row.amount)}</dd></div><div><dt>Recorded status</dt><dd>{labels[row.status]}</dd></div><div><dt>Recorded at</dt><dd>{timestamp(row.createdAt)}</dd></div></dl>{!historyOnly && actions(row)}</article>)}</div></> : <EmptyState title="No subscription records" description="No billing periods have been recorded for this hospital." />}
        {!(busy || editor) && <Pagination page={page} pageSize={result.meta.limit} total={result.meta.total} onPageChange={next => { setMessage(''); setPage(next); }} />}
      </> : !error && <LoadingState label="Loading subscription records…" />}
      {editor && result && <SubscriptionEditor hospital={hospital} today={result.data[0]?.asOfDate} rows={result.data} busy={busy} close={() => setEditor(false)} save={input => mutate(() => authClient().createSubscription(user, hospital.id, input, true), 'Subscription period recorded.')} />}
    </div>
  </Card>;
}
