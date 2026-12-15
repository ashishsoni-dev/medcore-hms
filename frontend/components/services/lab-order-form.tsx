'use client';

import { useLayoutEffect, useState, type FormEvent } from 'react';
import type { ApiPage, CurrentUser, MedicalRecordSummary } from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { labOrderCreationBody, type LabCatalogueRow } from '../../lib/lab-wire';
import { Pagination } from '../shared/data-table';
import { ErrorState, LoadingState } from '../shared/states';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DialogFooter } from '../ui/dialog';

export function LabOrderForm({ user, record, busy, close, onSubmit }: {
  user: CurrentUser;
  record: MedicalRecordSummary;
  busy: boolean;
  close: () => void;
  onSubmit: (tests: readonly LabCatalogueRow[]) => void;
}) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [page, setPage] = useState(1), [epoch, setEpoch] = useState(0);
  const [data, setData] = useState<ApiPage<LabCatalogueRow> | null>(null), [error, setError] = useState(''), [formError, setFormError] = useState('');
  const [selected, setSelected] = useState<LabCatalogueRow[]>([]);
  useLayoutEffect(() => {
    let live = true;
    setData(null); setError('');
    void Promise.resolve().then(() => authClient().labTests(user, page, query, 'ACTIVE')).then(result => {
      if (!live) return;
      if (page > Math.max(1, result.meta.totalPages)) { setPage(Math.max(1, result.meta.totalPages)); return; }
      setData(result);
    }).catch((e: unknown) => { if (live) setError(authErrorMessage(e)); });
    return () => { live = false; };
  }, [user, page, query, epoch]);
  function searchTests(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setQuery(search.trim()); setPage(1); setEpoch(n => n + 1);
  }
  function toggle(row: LabCatalogueRow) {
    if (busy || !data) return;
    setSelected(previous => previous.some(t => t.id === row.id) ? previous.filter(t => t.id !== row.id) : previous.length < 30 ? [...previous, row] : previous);
    setFormError('');
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (new FormData(e.currentTarget).get('confirm') !== 'on' || !labOrderCreationBody(user, record, selected)) {
      setFormError('Select 1–30 distinct active tests and confirm the patient and encounter.'); return;
    }
    setFormError(''); onSubmit(selected);
  }
  return <div className="mt-4 space-y-4 text-sm">
    <div className="rounded-lg border border-border p-3"><strong>{record.patientName}</strong> · {record.patientNumber}<p className="break-all text-muted-foreground">Encounter: {record.id}</p></div>
    <form onSubmit={searchTests} className="flex flex-wrap gap-2"><Input className="min-w-0 flex-1" type="search" aria-label="Search active lab tests" placeholder="Search test name or category" maxLength={120} value={search} onChange={e => setSearch(e.target.value)} disabled={busy} /><Button type="submit" variant="outline" disabled={busy}>Search</Button></form>
    {error ? <ErrorState description={error} onRetry={busy ? undefined : () => setEpoch(n => n + 1)} /> : !data ? <LoadingState label="Loading active laboratory tests…" /> : <div className="space-y-2">
      {data.data.length ? data.data.map(row => { const checked = selected.some(t => t.id === row.id); return <label key={row.id} className="flex items-start gap-3 rounded-lg border border-border p-3"><input type="checkbox" className="mt-1 accent-primary" checked={checked} disabled={busy || (!checked && selected.length >= 30)} onChange={() => toggle(row)} /><span className="min-w-0 flex-1"><strong>{row.name}</strong><span className="block text-muted-foreground">{row.category}</span></span><span>₹{row.charge}</span></label>; }) : <p className="text-muted-foreground">No active tests match. Ask the laboratory to configure its catalogue if needed.</p>}
      <Pagination page={page} pageSize={20} total={data.meta.total} onPageChange={next => { if (!busy) setPage(next); }} />
    </div>}
    <form onSubmit={submit} className="space-y-3"><fieldset disabled={busy} className="space-y-2"><legend className="font-semibold">Selected tests ({selected.length}/30)</legend>
      {selected.map(row => <div key={row.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2"><span>{row.name} · ₹{row.charge}</span><Button size="sm" variant="outline" type="button" onClick={() => setSelected(previous => previous.filter(t => t.id !== row.id))}>Remove</Button></div>)}
      <p className="text-muted-foreground">Charges are catalogue estimates until the server creates the order. An outstanding duplicate test cannot be ordered again.</p>
      <label className="flex items-start gap-2"><input type="checkbox" name="confirm" className="mt-1 accent-primary" required /> I confirm these tests are for the selected patient and encounter.</label>
    </fieldset>{formError && <p role="alert" className="text-danger">{formError}</p>}<DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy || !selected.length}>{busy ? 'Creating…' : 'Create laboratory order'}</Button></DialogFooter></form>
  </div>;
}
