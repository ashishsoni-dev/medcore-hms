'use client';

import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { ApiPage, CurrentUser } from '@medcore/types';
import { RefreshCw } from 'lucide-react';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { canInventory, MAX_STOCK, type BatchStatus, type InventoryBatch, type StockMovementRow } from '../../lib/inventory-wire';
import { validateStockAdjustment, validateBatchQuarantine } from '../../lib/operations-validation';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';
import { Input, Select } from '../ui/input';

type BatchAction = { kind: 'adjust' | 'quarantine'; batch: InventoryBatch };
export type MovementFilter = Pick<InventoryBatch, 'id' | 'medicineId' | 'medicineName' | 'batchNumber'>;
const statuses: { value: BatchStatus | ''; label: string }[] = [
  { value: '', label: 'All batches' }, { value: 'AVAILABLE', label: 'Dispensable' },
  { value: 'EXPIRING', label: 'Expiring within 30 days' }, { value: 'EXPIRED', label: 'Expired with stock' },
  { value: 'QUARANTINED', label: 'Quarantined' }, { value: 'EMPTY', label: 'Empty' },
];
const permission = (action: BatchAction) => action.kind === 'adjust' ? 'POST /medicine-batches/:id/adjust' : 'POST /medicine-batches/:id/quarantine';
function batchStatus(batch: InventoryBatch) {
  if (batch.quarantined) return <Badge tone="danger">Quarantined</Badge>;
  if (batch.expired) return <Badge tone="danger">Expired</Badge>;
  if (!batch.medicineActive) return <Badge tone="neutral">Inactive medicine</Badge>;
  if (batch.quantity === 0) return <Badge tone="neutral">Empty</Badge>;
  return batch.expiringSoon ? <Badge tone="warning">Expiring soon</Badge> : <Badge tone="success">Available</Badge>;
}
function formDelta(form: FormData) {
  const value = String(form.get('quantityDelta') ?? '');
  return /^-?\d+$/.test(value) ? Number(value) : Number.NaN;
}
export function PharmacyBatches({ user, expiry = false, onMovements, onBusyChange }: {
  user: CurrentUser;
  expiry?: boolean;
  onMovements: (batch: MovementFilter) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''),
    [status, setStatus] = useState<BatchStatus | ''>(expiry ? 'EXPIRING' : ''), [page, setPage] = useState(1),
    [epoch, setEpoch] = useState(0), [result, setResult] = useState<ApiPage<InventoryBatch> | null>(null),
    [readError, setReadError] = useState(''), [writeError, setWriteError] = useState(''), [message, setMessage] = useState(''),
    [formError, setFormError] = useState(''), [action, setAction] = useState<BatchAction | null>(null), [busy, setBusy] = useState(false);
  const mounted = useRef(false), pending = useRef(false), reviewRequired = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setReadError('');
    setAction(null);
    if (!canInventory(user, 'GET /medicine-batches')) return;
    void Promise.resolve().then(() => authClient().inventoryBatches(user, page, query, status)).then((data) => {
      if (!live) return;
      if (page > Math.max(1, data.meta.totalPages)) { setPage(Math.max(1, data.meta.totalPages)); return; }
      reviewRequired.current = false;
      setWriteError('');
      setResult(data);
    }).catch((error: unknown) => { if (live) setReadError(authErrorMessage(error)); });
    return () => { live = false; };
  }, [user, page, query, status, epoch]);
  function refresh() { if (!pending.current) { setMessage(''); setEpoch((n) => n + 1); } }
  function begin(next: BatchAction) {
    if (!result || pending.current || reviewRequired.current || !canInventory(user, permission(next))) return;
    setFormError('');
    setAction(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !result || pending.current || reviewRequired.current || !canInventory(user, permission(action))) return;
    const form = new FormData(event.currentTarget), confirmed = form.get('confirm') === 'on';
    const reason = String(form.get('reason') ?? '');
    const adjustment = { quantityDelta: formDelta(form), reason };
    const quarantine = { reason };
    const valid = action.kind === 'adjust' ? validateStockAdjustment(adjustment, action.batch) : validateBatchQuarantine(quarantine, action.batch);
    if (!valid || !confirmed) { setFormError('Check the quantity, reason and batch state, then confirm.'); return; }
    pending.current = true;
    setBusy(true);
    onBusyChange(true);
    setFormError('');
    setMessage('');
    try {
      const client = authClient();
      if (action.kind === 'adjust') await client.adjustInventoryBatch(user, action.batch, adjustment, confirmed);
      else await client.quarantineInventoryBatch(user, action.batch, quarantine, confirmed);
      if (!mounted.current) return;
      setAction(null);
      setMessage(action.kind === 'adjust' ? 'Stock adjusted. Movement recorded.' : 'Batch quarantined. Physical stock is unchanged.');
      setEpoch((n) => n + 1);
    } catch (error) {
      if (!mounted.current) return;
      reviewRequired.current = true;
      setResult(null);
      setAction(null);
      setWriteError(`${authErrorMessage(error)} Refresh and review the current batch and movement history before submitting another change.`);
    } finally {
      pending.current = false;
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }
  if (!canInventory(user, 'GET /medicine-batches')) return <ErrorState title="Inventory unavailable" description="Your account does not have batch access." />;
  const disabled = busy || !!writeError || !result;
  const columns: DataColumn<InventoryBatch>[] = [
    { key: 'medicine', header: 'Medicine / batch', cell: (b) => <div><strong>{b.medicineName}</strong><p className="text-xs text-muted-foreground">{b.form} · {b.strength ?? 'No strength specified'}</p><p className="text-xs text-muted-foreground">{b.batchNumber}</p></div> },
    { key: 'expires', header: 'Expiry date', cell: (b) => <div>{b.expiresOn}<p className="text-xs text-muted-foreground">Mfg. {b.manufacturedOn}</p></div> },
    { key: 'quantity', header: 'Physical units', cell: (b) => b.quantity },
    { key: 'eligible', header: 'Dispensable', cell: (b) => b.eligible ? b.quantity : 0 },
    { key: 'price', header: 'MRP / unit', cell: (b) => <div>₹{b.mrp}<p className="text-xs text-muted-foreground">Cost ₹{b.unitCost}</p></div> },
    { key: 'status', header: 'Status', cell: batchStatus },
    { key: 'actions', header: 'Actions', cell: (b) => <div className="flex flex-wrap gap-2">
      {canInventory(user, 'POST /medicine-batches/:id/adjust') && (b.quantity > 0 || (b.medicineActive && !b.expired && !b.quarantined)) && <Button size="sm" variant="outline" disabled={disabled} onClick={() => begin({ kind: 'adjust', batch: b })}>Adjust stock</Button>}
      {canInventory(user, 'POST /medicine-batches/:id/quarantine') && !b.quarantined && <Button size="sm" variant="outline" disabled={disabled} onClick={() => begin({ kind: 'quarantine', batch: b })}>Quarantine</Button>}
      {canInventory(user, 'GET /stock-movements') && <Button size="sm" variant="outline" disabled={disabled} onClick={() => onMovements(b)}>Movements</Button>}
    </div> },
  ];
  return <Card><CardContent className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">{expiry ? 'Expiry & quarantine' : 'Medicine inventory'}</h2><p className="text-sm text-muted-foreground">{expiry ? 'The next 30 days and expired or quarantined stock, using hospital-local dates.' : 'Batch-level physical stock, expiry and available quantities. Receive new batches through Medicine catalogue.'}</p></div><Button size="sm" variant="outline" disabled={busy} onClick={refresh}><RefreshCw /> Refresh</Button></div>
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (!pending.current && !reviewRequired.current) { setQuery(search.trim()); setPage(1); setEpoch((n) => n + 1); } }}>
      <Input className="max-w-sm" type="search" aria-label="Search batches" placeholder="Medicine or batch number" maxLength={120} value={search} disabled={busy || !!writeError} onChange={(e) => setSearch(e.target.value)} />
      <Button type="submit" variant="outline" disabled={busy || !!writeError}>Search</Button>
      <Select className="max-w-xs" aria-label="Filter batch status" value={status} disabled={busy || !!writeError} onChange={(e) => { setStatus(e.target.value as BatchStatus | ''); setPage(1); setMessage(''); }}>
        {statuses.filter((item) => !expiry || ['EXPIRING', 'EXPIRED', 'QUARANTINED'].includes(item.value)).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
      </Select>
    </form>
    {message && <p role="status" className="rounded-lg bg-success-surface p-3 text-sm text-success">{message}</p>}
    {writeError && <p role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger">{writeError}</p>}
    {readError ? <ErrorState description={readError} onRetry={refresh} /> : result ? <><DataTable rows={result.data} columns={columns} rowKey={(b) => b.id} caption="Medicine batches" /><fieldset disabled={busy || !!writeError}><Pagination page={page} pageSize={20} total={result.meta.total} onPageChange={setPage} /></fieldset></> : !writeError ? <LoadingState label="Loading medicine batches…" /> : null}
    <Dialog open={!!action} onOpenChange={(open) => { if (!open && !pending.current) setAction(null); }}>
      {action && <DialogContent><DialogTitle>{action.kind === 'adjust' ? 'Adjust stock' : 'Quarantine batch'}</DialogTitle><DialogDescription>{action.kind === 'adjust' ? 'Record a signed quantity difference, not a replacement total. The server checks the latest physical stock.' : 'This permanently blocks dispensing from this batch. Physical stock remains recorded.'}</DialogDescription>
        <p className="mt-3 rounded-lg border border-border p-3 text-sm"><strong>{action.batch.medicineName} · {action.batch.batchNumber}</strong><br />Physical stock: {action.batch.quantity} units · Expiry: {action.batch.expiresOn}</p>
        <form className="mt-4" onSubmit={submit}><fieldset disabled={busy} className="space-y-3">
          {action.kind === 'adjust' && <label className="block space-y-1 text-sm font-medium">Quantity change (+ or −)<Input name="quantityDelta" type="number" step={1} min={-action.batch.quantity} max={action.batch.expired || action.batch.quarantined || !action.batch.medicineActive ? 0 : MAX_STOCK - action.batch.quantity} required placeholder="e.g. -2" /></label>}
          <label className="block space-y-1 text-sm font-medium">Reason<Select name="reason" required defaultValue=""><option value="">Select reason</option>{action.kind === 'adjust' ? <><option value="STOCK_COUNT">Stock count correction</option><option value="DAMAGED">Damaged units (decrease)</option><option value="RETURN_TO_SUPPLIER">Return to supplier (decrease)</option></> : <><option value="QUALITY_CONCERN">Quality concern</option>{action.batch.expired && <option value="EXPIRED">Expired</option>}</>}</Select></label>
          <label className="flex items-start gap-2 text-sm"><input className="mt-1 accent-primary" type="checkbox" name="confirm" required />I confirm this inventory change.</label>
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => setAction(null)}>Cancel</Button><Button type="submit" variant={action.kind === 'quarantine' ? 'destructive' : 'default'}>{busy ? 'Saving…' : action.kind === 'adjust' ? 'Record adjustment' : 'Confirm quarantine'}</Button></DialogFooter>
        </fieldset></form>
      </DialogContent>}
    </Dialog>
  </CardContent></Card>;
}
const movementColumns: DataColumn<StockMovementRow>[] = [
  { key: 'batch', header: 'Medicine / batch', cell: (m) => <div><strong>{m.medicineName}</strong><p className="text-xs text-muted-foreground">{m.batchNumber}</p></div> },
  { key: 'date', header: 'Recorded (UTC)', cell: (m) => m.createdAt.replace('T', ' ').slice(0, 19) },
  { key: 'delta', header: 'Quantity change', cell: (m) => <Badge tone={m.quantityDelta > 0 ? 'success' : 'neutral'}>{m.quantityDelta > 0 ? '+' : ''}{m.quantityDelta}</Badge> },
  { key: 'reason', header: 'Reason', cell: (m) => m.reason.replaceAll('_', ' ') },
  { key: 'reference', header: 'Reference', cell: (m) => <span className="break-all text-xs">{m.reference ?? '—'}</span> },
];
export function PharmacyMovements({ user, batch, onClear }: { user: CurrentUser; batch: MovementFilter | null; onClear: () => void }) {
  const [page, setPage] = useState(1), [epoch, setEpoch] = useState(0), [result, setResult] = useState<ApiPage<StockMovementRow> | null>(null), [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    if (!canInventory(user, 'GET /stock-movements')) return;
    void Promise.resolve().then(() => authClient().stockMovements(user, page, batch?.id, batch?.medicineId)).then((data) => {
      if (!live) return;
      if (page > Math.max(1, data.meta.totalPages)) { setPage(Math.max(1, data.meta.totalPages)); return; }
      setResult(data);
    }).catch((e: unknown) => { if (live) setError(authErrorMessage(e)); });
    return () => { live = false; };
  }, [user, batch, page, epoch]);
  if (!canInventory(user, 'GET /stock-movements')) return <ErrorState title="Stock movements unavailable" description="Your account does not have movement history access." />;
  function refresh() { setEpoch((n) => n + 1); }
  return <Card><CardContent className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">Stock movement history</h2><p className="text-sm text-muted-foreground">Read-only record of stock receipts, dispensing, adjustments and returns. Quarantine itself does not change physical quantity.</p></div><Button size="sm" variant="outline" onClick={refresh}><RefreshCw /> Refresh</Button></div>
    {batch && <div className="flex flex-wrap items-center gap-2"><Badge tone="info">{batch.medicineName} · {batch.batchNumber}</Badge><Button size="sm" variant="outline" onClick={() => { setPage(1); onClear(); }}>Show all movements</Button></div>}
    {error ? <ErrorState description={error} onRetry={refresh} /> : result ? <><DataTable rows={result.data} columns={movementColumns} rowKey={(m) => m.id} caption="Stock movements" /><Pagination page={page} pageSize={20} total={result.meta.total} onPageChange={setPage} /></> : <LoadingState label="Loading stock movements…" />}
  </CardContent></Card>;
}
