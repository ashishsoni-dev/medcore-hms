'use client';

import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ApiPage, CurrentUser, PrescriptionMedicine } from '@medcore/types';
import { Plus, RefreshCw } from 'lucide-react';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { canInventory, MAX_STOCK } from '../../lib/inventory-wire';
import { validateMedicineCreate, validateMedicineUpdate, validateBatchReceipt } from '../../lib/operations-validation';
import { medicineForms } from '../../lib/prescription-wire';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';
import { Input, Select } from '../ui/input';

type Action = { kind: 'create' } | { kind: 'edit' | 'receive'; medicine: PrescriptionMedicine };
const permission = (action: Action) => action.kind === 'create' ? 'POST /medicines' : action.kind === 'edit' ? 'PATCH /medicines/:id' : 'POST /medicine-batches';
const actionTitle = (action: Action) => action.kind === 'create' ? 'Add medicine' : action.kind === 'edit' ? 'Edit medicine' : 'Receive batch';
function formText(data: FormData, key: string) { return String(data.get(key) ?? ''); }
function formInteger(data: FormData, key: string) {
  const raw = formText(data, key);
  return /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1 text-sm font-medium"><span>{label}</span>{children}</label>;
}
export function PharmacyCatalogue({ user, lowStock = false, onBusyChange }: { user: CurrentUser; lowStock?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [page, setPage] = useState(1),
    [epoch, setEpoch] = useState(0), [result, setResult] = useState<ApiPage<PrescriptionMedicine> | null>(null),
    [readError, setReadError] = useState(''), [message, setMessage] = useState(''), [writeError, setWriteError] = useState(''),
    [formError, setFormError] = useState(''), [action, setAction] = useState<Action | null>(null), [busy, setBusy] = useState(false);
  const mounted = useRef(false), pending = useRef(false), reviewRequired = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setReadError('');
    if (!canInventory(user, 'GET /medicines')) return;
    void Promise.resolve().then(() => authClient().medicines(user, page, query, lowStock)).then((data) => {
      if (live) {
        if (page > 1 && page > Math.max(1, data.meta.totalPages)) { setPage(Math.max(1, data.meta.totalPages)); return; }
        reviewRequired.current = false;
        setWriteError('');
        setResult(data);
      }
    }).catch((e: unknown) => { if (live) setReadError(authErrorMessage(e)); });
    return () => { live = false; };
  }, [user, page, query, epoch, lowStock]);
  function refresh() {
    if (pending.current) return;
    setMessage('');
    setEpoch((n) => n + 1);
  }
  function begin(next: Action) {
    if (!result || pending.current || reviewRequired.current || !canInventory(user, permission(next))) return;
    setFormError('');
    setAction(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !result || pending.current || reviewRequired.current || !canInventory(user, permission(action))) return;
    const form = new FormData(event.currentTarget), confirmed = form.get('confirm') === 'on';
    const update = { category: formText(form, 'category'), reorderLevel: formInteger(form, 'reorderLevel') };
    const create = { ...update, name: formText(form, 'name'), strength: formText(form, 'strength'), form: formText(form, 'form') };
    const receipt = { batchNumber: formText(form, 'batchNumber'), manufacturedOn: formText(form, 'manufacturedOn'), expiresOn: formText(form, 'expiresOn'), quantity: formInteger(form, 'quantity'), unitCost: formText(form, 'unitCost'), mrp: formText(form, 'mrp') };
    const valid = action.kind === 'create' ? validateMedicineCreate(create) : action.kind === 'edit' ? validateMedicineUpdate(update) : validateBatchReceipt(receipt, action.medicine.id);
    if (!valid || !confirmed) { setFormError('Check all fields, quantities, dates and prices, then confirm the change.'); return; }
    pending.current = true;
    onBusyChange?.(true);
    setBusy(true);
    setFormError('');
    setMessage('');
    try {
      const client = authClient();
      if (action.kind === 'create') await client.createInventoryMedicine(user, create, confirmed);
      else if (action.kind === 'edit') await client.updateInventoryMedicine(user, action.medicine, update, confirmed);
      else await client.receiveInventoryBatch(user, action.medicine, receipt, confirmed);
      if (!mounted.current) return;
      setAction(null);
      setMessage(action.kind === 'receive' ? 'Batch received. Stock and movement recorded.' : 'Medicine saved.');
      setEpoch((n) => n + 1);
    } catch (error) {
      if (!mounted.current) return;
      reviewRequired.current = true;
      setResult(null);
      setAction(null);
      setWriteError(`${authErrorMessage(error)} Refresh the catalogue and check current stock before making another change.`);
    } finally {
      pending.current = false;
      if (mounted.current) { setBusy(false); onBusyChange?.(false); }
    }
  }
  if (!canInventory(user, 'GET /medicines')) return <ErrorState title="Catalogue unavailable" description="Your account does not have catalogue access." />;
  const disabled = busy || !!writeError || !result;
  const columns: DataColumn<PrescriptionMedicine>[] = [
    { key: 'name', header: 'Medicine', cell: (m) => <div><strong>{m.name}</strong><p className="text-xs text-muted-foreground">{m.strength ?? 'No strength specified'}</p></div> },
    { key: 'form', header: 'Form', cell: (m) => m.form },
    { key: 'category', header: 'Category', cell: (m) => m.category },
    { key: 'stock', header: 'Available units', cell: (m) => m.availableQuantity },
    { key: 'reorder', header: 'Reorder level', cell: (m) => m.reorderLevel },
    { key: 'status', header: 'Status', cell: (m) => <Badge tone={m.availableQuantity === 0 || m.availableQuantity < m.reorderLevel ? 'warning' : 'success'}>{m.availableQuantity === 0 ? 'Out of stock' : m.availableQuantity < m.reorderLevel ? 'Low stock' : 'In stock'}</Badge> },
    { key: 'actions', header: 'Actions', cell: (m) => <div className="flex flex-wrap gap-2">{canInventory(user, 'PATCH /medicines/:id') && <Button size="sm" variant="outline" disabled={disabled} onClick={() => begin({ kind: 'edit', medicine: m })}>Edit</Button>}{canInventory(user, 'POST /medicine-batches') && <Button size="sm" disabled={disabled} onClick={() => begin({ kind: 'receive', medicine: m })}>Receive batch</Button>}</div> },
  ];
  return <Card><CardContent className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">{lowStock ? 'Reorder alerts' : 'Catalogue & reorder levels'}</h2><p className="text-sm text-muted-foreground">{lowStock ? 'Available units below the configured reorder level. Expired and quarantined batches are excluded.' : 'Manage medicine formulations and receive stock for this hospital.'}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={refresh}><RefreshCw /> Refresh</Button>{!lowStock && canInventory(user, 'POST /medicines') && <Button size="sm" disabled={disabled} onClick={() => begin({ kind: 'create' })}><Plus /> Add medicine</Button>}</div></div>
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (!pending.current && !reviewRequired.current) { setQuery(search.trim()); setPage(1); setEpoch((n) => n + 1); } }}><Input className="max-w-sm" type="search" aria-label="Search medicines" placeholder="Search medicines by name or strength" maxLength={120} value={search} disabled={busy || !!writeError} onChange={(e) => setSearch(e.target.value)} /><Button type="submit" variant="outline" disabled={busy || !!writeError}>Search</Button></form>
    {message && <p role="status" className="rounded-lg bg-success-surface p-3 text-sm text-success">{message}</p>}
    {writeError && <p role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger">{writeError}</p>}
    {readError ? <ErrorState description={readError} onRetry={refresh} /> : result ? <><DataTable rows={result.data} columns={columns} rowKey={(m) => m.id} caption={lowStock ? 'Low-stock medicines' : 'Medicine catalogue'} /><fieldset disabled={busy || !!writeError}><Pagination page={page} pageSize={20} total={result.meta.total} onPageChange={setPage} /></fieldset></> : !writeError ? <LoadingState label="Loading medicine catalogue…" /> : null}
    <Dialog open={!!action} onOpenChange={(open) => { if (!open && !pending.current) setAction(null); }}>
      {action && <DialogContent><DialogTitle>{actionTitle(action)}</DialogTitle><DialogDescription>{action.kind === 'create' ? 'Create a new medicine formulation. Stock is added separately.' : action.kind === 'edit' ? 'Only category and reorder level can be edited. Formulation identity is permanent.' : 'Record a received batch and its exact prices. The server validates expiry and stock.'}</DialogDescription>
        {action.kind !== 'create' && <p className="mt-3 rounded-lg border border-border p-3 text-sm font-semibold">{action.medicine.name} {action.medicine.strength ?? ''} · {action.medicine.form}</p>}
        <form className="mt-4" onSubmit={submit}><fieldset disabled={busy} className="space-y-3">
          {action.kind === 'create' && <><Field label="Medicine name"><Input name="name" required maxLength={120} autoComplete="off" /></Field><Field label="Form"><Select name="form" required defaultValue=""><option value="">Select form</option>{medicineForms.map((form) => <option key={form} value={form}>{form}</option>)}</Select></Field><Field label="Strength (optional)"><Input name="strength" maxLength={80} autoComplete="off" /></Field></>}
          {action.kind !== 'receive' ? <><Field label="Category"><Input name="category" required maxLength={120} defaultValue={action.kind === 'edit' ? action.medicine.category : ''} /></Field><Field label="Reorder level (units)"><Input name="reorderLevel" required type="number" min={0} max={MAX_STOCK} step={1} defaultValue={action.kind === 'edit' ? action.medicine.reorderLevel : 0} /></Field></> : <><Field label="Batch number"><Input name="batchNumber" required maxLength={80} autoComplete="off" /></Field><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Manufactured on"><Input name="manufacturedOn" type="date" required /></Field><Field label="Expires on"><Input name="expiresOn" type="date" required /></Field></div><Field label="Quantity received"><Input name="quantity" type="number" min={1} max={MAX_STOCK} step={1} required /></Field><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Unit cost (INR)"><Input name="unitCost" required inputMode="decimal" maxLength={15} /></Field><Field label="MRP per unit (INR)"><Input name="mrp" required inputMode="decimal" maxLength={15} /></Field></div></>}
          <label className="flex items-start gap-2 text-sm"><input className="mt-1 accent-primary" type="checkbox" name="confirm" required />I confirm these details and authorize this inventory change.</label>
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => setAction(null)}>Cancel</Button><Button type="submit">{busy ? 'Saving…' : actionTitle(action)}</Button></DialogFooter>
        </fieldset></form>
      </DialogContent>}
    </Dialog>
  </CardContent></Card>;
}
