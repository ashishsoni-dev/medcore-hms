'use client';

import { useCallback, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { FlaskConical, Plus, RefreshCw } from 'lucide-react';
import type { ApiPage, CurrentUser, LabOrderListItem, LabStatus, MedicalRecordSummary } from '@medcore/types';
import { authClient, authErrorMessage, AuthClientError } from '../../lib/auth-client';
import { canLab, canReadLabReport, canCreateLabOrder, catalogueStatuses, labSampleAction, labStatuses, type CatalogueStatus, type LabCatalogueRow, type LabSampleAction } from '../../lib/lab-wire';
import { validateLabCatalogue } from '../../lib/operations-validation';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { PageHeader } from '../shared/page-header';
import { ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';
import { Input, Select } from '../ui/input';
import { LabReportDialog } from './lab-report-dialog';
import { LabOrderForm } from './lab-order-form';

const statusLabels: Record<LabStatus, string> = { ORDERED: 'Ordered', SAMPLE_COLLECTED: 'Sample collected', PROCESSING: 'Processing', PENDING_APPROVAL: 'Awaiting approval', APPROVED: 'Approved', REJECTED: 'Rejected' };
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1 text-sm font-medium"><span>{label}</span>{children}</label>;
}
function formText(data: FormData, key: string) { return String(data.get(key) ?? '').trim(); }
function optionalAge(v: string) { return v === '' ? null : /^\d{1,3}$/.test(v) ? Number(v) : Number.NaN; }
function timeLabel(v: string | null) { return v ? new Date(v).toLocaleString('en-IN') : 'Not recorded'; }
function rangeLabel(r: LabCatalogueRow['referenceRanges'][number]) {
  return `${r.sex ?? 'All sexes'}; ages ${r.minAgeYears ?? 0}–${r.maxAgeYears ?? 150}: ${r.lower ?? 'No lower bound'} to ${r.upper ?? 'No upper bound'} ${r.unit}`;
}

/** Read and mutation state is intentionally local to a mounted, authorized panel. */
function useLabPage<T>(user: CurrentUser, load: (page: number, query: string, status: string) => Promise<ApiPage<T>>, initialStatus: string) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [status, setStatus] = useState(initialStatus), [page, setPage] = useState(1), [epoch, setEpoch] = useState(0);
  const [data, setData] = useState<ApiPage<T> | null>(null), [error, setError] = useState(''), [writeError, setWriteError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false), mounted = useRef(false), reviewRequired = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    let live = true;
    setData(null); setError('');
    void Promise.resolve().then(() => load(page, query, status)).then(next => {
      if (!live) return;
      if (page > Math.max(1, next.meta.totalPages)) { setPage(Math.max(1, next.meta.totalPages)); return; }
      reviewRequired.current = false; setWriteError(''); setData(next);
    }).catch((e: unknown) => { if (live) setError(authErrorMessage(e)); });
    return () => { live = false; };
  }, [user, load, page, query, status, epoch]);
  function refresh() { if (!pending.current) { setMessage(''); setEpoch(n => n + 1); } }
  function filter(e: FormEvent<HTMLFormElement>) { e.preventDefault(); if (!pending.current && !reviewRequired.current) { setQuery(search.trim()); setPage(1); setEpoch(n => n + 1); } }
  function changeStatus(next: string) { if (!pending.current && !reviewRequired.current) { setStatus(next); setPage(1); } }
  function changePage(next: number) { if (!pending.current && !reviewRequired.current) setPage(next); }
  async function mutate(work: () => Promise<unknown>, success: string, close: () => void, onBusyChange: (busy: boolean) => void) {
    if (!data || pending.current || reviewRequired.current) return;
    pending.current = true; setBusy(true); onBusyChange(true); setMessage('');
    try {
      await work();
      if (!mounted.current) return;
      close(); setData(null); setMessage(success); setEpoch(n => n + 1);
    } catch (e) {
      if (!mounted.current) return;
      reviewRequired.current = true; close(); setData(null);
      setWriteError(`${authErrorMessage(e)} Refresh and review the current record before another change.`);
    } finally {
      pending.current = false;
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }
  function reportChanged(success: string, failure: string) {
    setData(null); setMessage(success);
    if (failure) { reviewRequired.current = true; setWriteError(failure); }
    else setEpoch(n => n + 1);
  }
  return { reportChanged, search, setSearch, status, changeStatus, page, changePage, data, error, writeError, message, busy, disabled: busy || !!writeError || !data, refresh, filter, mutate };
}

function Feedback({ error, writeError, message, busy, refresh }: { error: string; writeError: string; message: string; busy: boolean; refresh: () => void }) {
  return <>{message && <p role="status" className="rounded-lg bg-success-surface p-3 text-sm text-success">{message}</p>}{writeError && <p role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger">{writeError}</p>}{error && <ErrorState description={error} onRetry={busy ? undefined : refresh} />}</>;
}
function RangeFields({ initial, index }: { initial?: LabCatalogueRow['referenceRanges'][number]; index: number }) {
  return <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2"><legend className="px-1 text-sm font-medium">Range {index + 1}</legend>
    <Field label="Unit"><Input name={`unit-${index}`} required maxLength={40} defaultValue={initial?.unit ?? ''} /></Field>
    <Field label="Applicable sex"><Select name={`sex-${index}`} defaultValue={initial?.sex ?? ''}><option value="">All sexes</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="unknown">Unknown</option></Select></Field>
    <Field label="Lower bound (optional)"><Input name={`lower-${index}`} inputMode="decimal" maxLength={14} defaultValue={initial?.lower ?? ''} /></Field>
    <Field label="Upper bound (optional)"><Input name={`upper-${index}`} inputMode="decimal" maxLength={14} defaultValue={initial?.upper ?? ''} /></Field>
    <Field label="Minimum age (years)"><Input name={`min-${index}`} type="number" min={0} max={150} step={1} defaultValue={initial?.minAgeYears ?? ''} /></Field>
    <Field label="Maximum age (years)"><Input name={`max-${index}`} type="number" min={0} max={150} step={1} defaultValue={initial?.maxAgeYears ?? ''} /></Field>
  </fieldset>;
}
function CatalogueForm({ row, busy, onSubmit, close }: { row: LabCatalogueRow | null; busy: boolean; onSubmit: (raw: unknown) => void; close: () => void }) {
  const [replace, setReplace] = useState(!row), [count, setCount] = useState(row?.referenceRanges.length ?? 0), [error, setError] = useState('');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (busy) return;
    const form = new FormData(e.currentTarget);
    const referenceRanges = Array.from({ length: count }, (_, i) => ({ unit: formText(form, `unit-${i}`), sex: formText(form, `sex-${i}`) || null, lower: formText(form, `lower-${i}`) || null, upper: formText(form, `upper-${i}`) || null, minAgeYears: optionalAge(formText(form, `min-${i}`)), maxAgeYears: optionalAge(formText(form, `max-${i}`)) }));
    const common = { category: formText(form, 'category'), charge: formText(form, 'charge') };
    const raw = row ? { ...common, active: form.get('active') === 'on', ...(replace ? { referenceRanges } : {}) } : { ...common, name: formText(form, 'name'), referenceRanges };
    if (!validateLabCatalogue(raw, !!row) || form.get('confirm') !== 'on') { setError('Check the charge, units, bounds and demographic ranges, then confirm. Ranges must not overlap.'); return; }
    setError(''); onSubmit(raw);
  }
  return <form onSubmit={submit} className="mt-4 space-y-3"><fieldset disabled={busy} className="space-y-3">
    <Field label="Test name"><Input name="name" required maxLength={120} defaultValue={row?.name ?? ''} disabled={!!row} /></Field>
    <Field label="Category"><Input name="category" required maxLength={120} defaultValue={row?.category ?? ''} /></Field>
    <Field label="Charge (₹)"><Input name="charge" required inputMode="decimal" maxLength={15} defaultValue={row?.charge ?? ''} /></Field>
    {row && <><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={row.active} /> Active for new orders</label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> Replace reference ranges (only before first use)</label></>}
    {replace && <><p className="text-sm text-muted-foreground">Configure applicable demographic ranges. Leave no range when none is defined; use fictional demonstration values only.</p>{Array.from({ length: count }, (_, i) => <RangeFields key={i} index={i} initial={row?.referenceRanges[i]} />)}<div className="flex gap-2"><Button type="button" variant="outline" size="sm" disabled={count >= 30} onClick={() => setCount(n => n + 1)}><Plus /> Add range</Button><Button type="button" variant="outline" size="sm" disabled={count === 0} onClick={() => setCount(n => n - 1)}>Remove last range</Button></div></>}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirm" required /> I confirm this catalogue change for my hospital.</label>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <DialogFooter><Button type="button" variant="outline" onClick={close}>Cancel</Button><Button type="submit">{busy ? 'Saving…' : 'Save test'}</Button></DialogFooter>
  </fieldset></form>;
}

function LabCatalogue({ user, onBusyChange }: { user: CurrentUser; onBusyChange: (busy: boolean) => void }) {
  const load = useCallback((page: number, query: string, status: string) => authClient().labTests(user, page, query, status as CatalogueStatus), [user]);
  const state = useLabPage(user, load, 'ALL');
  const [edit, setEdit] = useState<{ row: LabCatalogueRow | null } | null>(null);
  const [detail, setDetail] = useState<LabCatalogueRow | null>(null);
  const columns: DataColumn<LabCatalogueRow>[] = [
    { key: 'name', header: 'Test', cell: r => <strong>{r.name}</strong> }, { key: 'category', header: 'Category', cell: r => r.category },
    { key: 'charge', header: 'Charge', cell: r => `₹${r.charge}` }, { key: 'ranges', header: 'Ranges', cell: r => r.referenceRanges.length },
    { key: 'status', header: 'Status', cell: r => <Badge tone={r.active ? 'success' : 'neutral'}>{r.active ? 'Active' : 'Inactive'}</Badge> },
    { key: 'action', header: 'Actions', cell: r => <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={state.disabled} onClick={() => setDetail(r)}>Details</Button>{canLab(user, 'PATCH /lab-tests/:id') && <Button size="sm" variant="outline" disabled={state.disabled} onClick={() => setEdit({ row: r })}>Edit</Button>}</div> },
  ];
  if (!canLab(user, 'GET /lab-tests')) return <ErrorState description="Test catalogue access is not available." />;
  return <Card><CardContent className="space-y-4">
    <div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-lg font-semibold">Tests & reference ranges</h2><p className="text-sm text-muted-foreground">Manage hospital test definitions and charges.</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={state.busy} onClick={state.refresh}><RefreshCw /> Refresh</Button>{canLab(user, 'POST /lab-tests') && <Button size="sm" disabled={state.disabled} onClick={() => setEdit({ row: null })}><Plus /> Add test</Button>}</div></div>
    <form className="flex flex-wrap gap-2" onSubmit={state.filter}><Input type="search" className="max-w-sm" aria-label="Search laboratory tests" placeholder="Search test or category" maxLength={120} value={state.search} disabled={state.busy || !!state.writeError} onChange={e => state.setSearch(e.target.value)} /><Select className="w-auto" aria-label="Test status" disabled={state.busy || !!state.writeError} value={state.status} onChange={e => state.changeStatus(e.target.value)}>{catalogueStatuses.map(s => <option key={s} value={s}>{s === 'ALL' ? 'All statuses' : s === 'ACTIVE' ? 'Active' : 'Inactive'}</option>)}</Select><Button type="submit" variant="outline" disabled={state.busy || !!state.writeError}>Search</Button></form>
    <Feedback {...state} />
    {state.data ? <><DataTable rows={state.data.data} columns={columns} rowKey={r => r.id} caption="Laboratory test catalogue" /><Pagination page={state.page} pageSize={20} total={state.data.meta.total} onPageChange={state.changePage} /></> : !state.error && !state.writeError && <LoadingState label="Loading laboratory tests…" />}
    <Dialog open={!!detail} onOpenChange={open => { if (!open) setDetail(null); }}><DialogContent><DialogTitle>{detail?.name ?? 'Test details'}</DialogTitle><DialogDescription>Configured reference ranges for this test.</DialogDescription>{detail && <div className="mt-4 space-y-2 text-sm">{detail.referenceRanges.length ? detail.referenceRanges.map(r => <p key={r.id} className="rounded-lg border border-border p-2">{rangeLabel(r)}</p>) : <p>No reference ranges configured.</p>}</div>}</DialogContent></Dialog>
    <Dialog open={!!edit} onOpenChange={open => { if (!open && !state.busy) setEdit(null); }}><DialogContent className="max-w-2xl"><DialogTitle>{edit?.row ? 'Edit test' : 'Add test'}</DialogTitle><DialogDescription>Changes affect future orders only; used ranges cannot be replaced.</DialogDescription>{edit && <CatalogueForm key={edit.row?.id ?? 'new'} row={edit.row} busy={state.busy} close={() => setEdit(null)} onSubmit={raw => { if (!state.disabled) void state.mutate(() => authClient().saveLabTest(user, edit.row, raw, true), 'Laboratory test saved.', () => setEdit(null), onBusyChange); }} />}</DialogContent></Dialog>
  </CardContent></Card>;
}
type LabQueueView = 'orders' | 'samples' | 'results' | 'approval' | 'history';
const ignoreBusy = () => {};
export function LabOrdersPanel({ user, view = 'orders', record, onBusyChange = ignoreBusy }: { user: CurrentUser; view?: LabQueueView; record?: MedicalRecordSummary; onBusyChange?: (busy: boolean) => void }) {
  const patientView = user.role === 'PATIENT';
  const statuses: readonly LabStatus[] = patientView ? ['APPROVED'] : view === 'samples' ? ['ORDERED', 'SAMPLE_COLLECTED'] : view === 'results' ? ['PROCESSING', 'REJECTED', 'PENDING_APPROVAL', 'SAMPLE_COLLECTED'] : view === 'approval' ? ['PENDING_APPROVAL'] : view === 'history' ? ['APPROVED', 'REJECTED'] : labStatuses;
  const samplesOnly = view === 'samples';
  const recordId = record?.id, patientId = record?.patientId;
  const load = useCallback(async (page: number, query: string, status: string) => {
    const result = await authClient().labOrders(user, page, query, patientView ? 'APPROVED' : status as LabStatus | '', recordId);
    if (patientId && result.data.some(order => order.patientId !== patientId)) throw new AuthClientError(503, 'INVALID_RESPONSE');
    return result;
  }, [user, recordId, patientId, patientView]);
  const state = useLabPage(user, load, patientView ? 'APPROVED' : view === 'orders' ? '' : statuses[0]);
  const [selected, setSelected] = useState<{ order: LabOrderListItem; action: LabSampleAction | null } | null>(null);
  const [reportOrder, setReportOrder] = useState<LabOrderListItem | null>(null), [reportBusy, setReportBusy] = useState(false), [create, setCreate] = useState(false);
  function reportActivity(next: boolean) { setReportBusy(next); onBusyChange(next); }
  const columns: DataColumn<LabOrderListItem>[] = [
    { key: 'order', header: 'Order / Tests', cell: r => <div><strong>{r.tests.map(t => t.name).join(', ')}</strong><p className="break-all text-xs text-muted-foreground">{r.id}</p></div> },
    { key: 'patient', header: 'Patient', cell: r => <div>{r.patientName}<p className="text-xs text-muted-foreground">{r.patientNumber}</p></div> },
    { key: 'doctor', header: 'Ordering doctor', cell: r => r.doctorName }, { key: 'created', header: 'Ordered at', cell: r => timeLabel(r.createdAt) },
    { key: 'status', header: 'Status', cell: r => <Badge tone={r.status === 'APPROVED' ? 'success' : r.status === 'REJECTED' ? 'danger' : r.status === 'PENDING_APPROVAL' ? 'warning' : 'info'}>{statusLabels[r.status]}</Badge> },
    { key: 'actions', header: 'Actions', cell: r => { const action = labSampleAction(user, r); return <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={state.disabled} onClick={() => setSelected({ order: r, action: null })}>Details</Button>{!samplesOnly && canReadLabReport(user, r) && <Button size="sm" variant="outline" disabled={state.disabled || reportBusy} onClick={() => setReportOrder(r)}>{r.status === 'APPROVED' ? 'View report' : r.status === 'PENDING_APPROVAL' ? 'Review results' : 'Results'}</Button>}{action && <Button size="sm" disabled={state.disabled} onClick={() => setSelected({ order: r, action })}>{action === 'collect' ? 'Collect sample' : 'Start processing'}</Button>}</div>; } },
  ];
  if (!canLab(user, 'GET /lab-orders')) return <ErrorState description="Laboratory order access is not available." />;
  const action = selected?.action;
  return <Card><CardContent className="space-y-4">
    <div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-lg font-semibold">{patientView ? 'My approved laboratory reports' : record ? 'Laboratory orders & reports' : { orders: 'Laboratory order queue', samples: 'Sample collection', results: 'Results & reports', approval: 'Approval queue', history: 'Report history' }[view]}</h2><p className="text-sm text-muted-foreground">{patientView ? "Only your approved reports are shown." : "Review encounter-linked orders and recorded sample status."}</p></div><div className="flex flex-wrap gap-2">{record && canCreateLabOrder(user, record) && <Button size="sm" disabled={state.disabled || reportBusy} onClick={() => setCreate(true)}><Plus /> Order tests</Button>}<Button size="sm" variant="outline" disabled={state.busy || reportBusy} onClick={state.refresh}><RefreshCw /> Refresh</Button></div></div>
    <form className="flex flex-wrap gap-2" onSubmit={state.filter}><Input type="search" className="max-w-sm" aria-label="Search orders" placeholder="Search patient, order or test" maxLength={120} value={state.search} disabled={state.busy || !!state.writeError} onChange={e => state.setSearch(e.target.value)} /><Select className="w-auto" aria-label="Order status" disabled={state.busy || !!state.writeError} value={state.status} onChange={e => state.changeStatus(e.target.value)}>{!patientView && view === 'orders' && <option value="">All statuses</option>}{statuses.map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}</Select><Button type="submit" variant="outline" disabled={state.busy || !!state.writeError}>Search</Button></form>
    <Feedback {...state} />
    {state.data ? <><DataTable rows={state.data.data} columns={columns} rowKey={r => r.id} caption="Laboratory orders" /><Pagination page={state.page} pageSize={20} total={state.data.meta.total} onPageChange={state.changePage} /></> : !state.error && !state.writeError && <LoadingState label="Loading laboratory orders…" />}
    <Dialog open={!!selected} onOpenChange={open => { if (!open && !state.busy) setSelected(null); }}><DialogContent><DialogTitle>{action === 'collect' ? 'Confirm sample collection' : action === 'process' ? 'Confirm processing' : 'Order details'}</DialogTitle><DialogDescription>{action === 'collect' ? 'Confirm the sample has actually been collected. The server records the time.' : action === 'process' ? 'Confirm processing of the collected specimen.' : 'Order metadata only; results are handled separately.'}</DialogDescription>{selected && <div className="mt-4 space-y-3 text-sm"><p><strong>{selected.order.patientName}</strong> · {selected.order.patientNumber}</p><p className="break-all">Order: {selected.order.id}</p><p>Ordered by {selected.order.doctorName}</p><p>Status: {statusLabels[selected.order.status]}</p><p>Collected: {timeLabel(selected.order.sampleCollectedAt)}</p><p>Approved: {timeLabel(selected.order.approvedAt)}</p>{selected.order.tests.map(t => <div className="flex justify-between gap-3 rounded-lg border border-border p-2" key={t.id}><span>{t.name}</span><span>₹{t.charge}</span></div>)}<DialogFooter><Button variant="outline" disabled={state.busy} onClick={() => setSelected(null)}>{action ? 'Cancel' : 'Close'}</Button>{action && <Button disabled={state.disabled || labSampleAction(user, selected.order) !== action} onClick={() => void state.mutate(() => authClient().processLabSample(user, selected.order, action, true), action === 'collect' ? 'Sample collection recorded.' : 'Processing started.', () => setSelected(null), onBusyChange)}>{state.busy ? 'Saving…' : 'Confirm'}</Button>}</DialogFooter></div>}</DialogContent></Dialog>
    {create && record && canCreateLabOrder(user, record) && <Dialog open onOpenChange={open => { if (!open && !state.busy) setCreate(false); }}><DialogContent className="max-w-2xl"><DialogTitle>Create laboratory order</DialogTitle><DialogDescription>Select active tests for the current encounter. Results require senior approval before release.</DialogDescription><LabOrderForm user={user} record={record} busy={state.busy} close={() => setCreate(false)} onSubmit={tests => { if (!state.disabled) void state.mutate(() => authClient().createLabOrder(user, record, tests, true), 'Laboratory order created.', () => setCreate(false), onBusyChange); }} /></DialogContent></Dialog>}
    {reportOrder && <LabReportDialog key={reportOrder.id} user={user} order={reportOrder} close={() => setReportOrder(null)} onBusyChange={reportActivity} onChanged={(message, error) => { setReportOrder(null); state.reportChanged(message, error); }} />}
  </CardContent></Card>;
}
export function LabWorkspace({ user }: { user: CurrentUser }) {
  const [tab, setTab] = useState<LabQueueView | 'catalogue'>('orders'), [busy, setBusy] = useState(false);
  const tabs: { id: LabQueueView | 'catalogue'; label: string }[] = [{ id: 'orders', label: 'Orders' }, ...(canLab(user, 'GET /lab-tests') ? [{ id: 'catalogue' as const, label: 'Test catalogue' }] : []), { id: 'samples', label: 'Sample collection' }, ...(canLab(user, 'GET /lab-orders/:id/report') ? [{ id: 'results' as const, label: 'Results & reports' }, { id: 'approval' as const, label: 'Approval queue' }, { id: 'history' as const, label: 'Report history' }] : [])];
  return <div className="space-y-4"><PageHeader title="Laboratory" description="Manage tests, orders, samples and reports within your hospital." icon={FlaskConical} /><div className="flex flex-wrap gap-2" aria-label="Laboratory sections">{tabs.map(t => <Button key={t.id} disabled={busy} variant={tab === t.id ? 'default' : 'outline'} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</Button>)}</div>{tab === 'catalogue' ? <LabCatalogue user={user} onBusyChange={setBusy} /> : <LabOrdersPanel key={tab} user={user} view={tab} onBusyChange={setBusy} />}</div>;
}
