'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { Pill, RefreshCw } from 'lucide-react';
import type {
  ApiPage,
  CurrentUser,
  MedicalRecordSummary,
  Prescription,
  PrescriptionItemInput,
  PrescriptionMedicine,
  DosageFrequency,
} from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { doseFrequencies, fulfillmentAction, type FulfillmentAction, type PharmacyView } from '../../lib/prescription-wire';
import { validatePrescription } from '../../lib/clinical-validation';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Badge } from '../ui/badge';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { PageHeader } from '../shared/page-header';
import { PharmacyCatalogue } from '../services/pharmacy-catalogue';
import { PharmacyBatches, PharmacyMovements, type MovementFilter } from '../services/pharmacy-batches';
import { canInventory } from '../../lib/inventory-wire';
import { ErrorState, LoadingState } from '../shared/states';

type DraftItem = {
  medicine: PrescriptionMedicine;
  dosage: string;
  frequency: DosageFrequency;
  durationDays: string;
  authorizedQuantity: string;
  instructions: string;
};
function Pager({
  page,
  pages,
  change,
  disabled = false,
}: {
  page: number;
  pages: number;
  change: (p: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>
        Page {page} of {Math.max(1, pages)}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || page <= 1}
          onClick={() => change(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || page >= pages}
          onClick={() => change(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
function Author({
  user,
  record,
  onIssued,
}: {
  user: CurrentUser;
  record: MedicalRecordSummary;
  onIssued: () => void;
}) {
  const [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    [page, setPage] = useState(1),
    [catalogue, setCatalogue] = useState<ApiPage<PrescriptionMedicine> | null>(
      null,
    ),
    [readError, setReadError] = useState(''),
    [epoch, setEpoch] = useState(0),
    [items, setItems] = useState<DraftItem[]>([]),
    [file, setFile] = useState<File | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const saving = useRef(false),
    mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    let live = true;
    setCatalogue(null);
    setReadError('');
    void Promise.resolve()
      .then(() => authClient().medicines(user, page, query))
      .then((data) => {
        if (live) setCatalogue(data);
      })
      .catch((e: unknown) => {
        if (live) setReadError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, query, epoch]);
  function update(id: string, patch: Partial<DraftItem>) {
    setConfirmed(false);
    setItems((prev) =>
      prev.map((i) => (i.medicine.id === id ? { ...i, ...patch } : i)),
    );
  }
  async function saveSignature() {
    if (!file || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await authClient().saveDoctorSignature(user, file);
      if (mounted.current) {
        setFile(null);
        setMessage(
          'Private signature saved. It will be retained on issued prescriptions.',
        );
      }
    } catch (e) {
      if (mounted.current) setError(authErrorMessage(e));
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function issue() {
    if (!confirmed || file || saving.current || uncertain) return;
    const raw: PrescriptionItemInput[] = items.map((i) => ({
      medicineId: i.medicine.id,
      form: i.medicine.form,
      dosage: i.dosage,
      frequency: i.frequency,
      durationDays: Number(i.durationDays),
      authorizedQuantity: Number(i.authorizedQuantity),
      ...(i.instructions.trim() ? { instructions: i.instructions } : {}),
    }));
    const input = validatePrescription({ medicalRecordId: record.id, items: raw });
    if (!input) {
      setError('Check every medicine, dosage, frequency, duration and authorized stock-unit quantity.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await authClient().issuePrescription(user, record, input.items);
      if (mounted.current) onIssued();
    } catch (e) {
      if (mounted.current) {
        setError(
          `${authErrorMessage(e)} Reload prescriptions before another submission.`,
        );
        setUncertain(true);
      }
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-4 rounded-lg border border-border p-3">
      <h4 className="font-semibold">Issue prescription</h4>
      <div className="space-y-2 rounded-lg bg-accent p-3">
        <Label htmlFor="doctor-signature">
          Your visual signature (PNG, up to 1 MB)
        </Label>
        <p className="text-xs text-muted-foreground">
          Upload once or replace your saved signature. Use only your authorized
          fictional demonstration signature. Existing prescriptions retain their
          original signature.
        </p>
        <Input
          id="doctor-signature"
          type="file"
          accept="image/png,.png"
          disabled={busy}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setConfirmed(false);
          }}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={!file || busy}
          onClick={() => void saveSignature()}
        >
          Save signature
        </Button>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(search.trim());
          setPage(1);
        }}
      >
        <div className="min-w-48 flex-1">
          <Label htmlFor="medicine-search">
            Search hospital medicine catalogue
          </Label>
          <Input
            id="medicine-search"
            value={search}
            maxLength={120}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Medicine name or strength"
          />
        </div>
        <Button type="submit" disabled={busy}>
          Search
        </Button>
      </form>
      {readError ? (
        <ErrorState
          description={readError}
          onRetry={() => setEpoch((n) => n + 1)}
        />
      ) : !catalogue ? (
        <LoadingState label="Loading medicine catalogue…" />
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {catalogue.data.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border p-2"
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">
                    {m.name} {m.strength ?? ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {m.form} · {m.availableQuantity} available
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    busy ||
                    items.length >= 12 ||
                    items.some((i) => i.medicine.id === m.id)
                  }
                  onClick={() => {
                    setConfirmed(false);
                    setItems((prev) => [
                      ...prev,
                      {
                        medicine: m,
                        dosage: '',
                        frequency: 'OD',
                        durationDays: '',
                        authorizedQuantity: '',
                        instructions: '',
                      },
                    ]);
                  }}
                >
                  Add
                </Button>
              </div>
            ))}
          </div>
          {catalogue.data.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No active medicines match. Ask your hospital pharmacy to check the catalogue.
            </p>
          )}
          <Pager
            page={page}
            pages={catalogue.meta.totalPages}
            change={setPage}
            disabled={busy}
          />
        </>
      )}
      {items.map((i) => (
        <div
          key={i.medicine.id}
          className="space-y-2 rounded-lg border border-border p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">
              {i.medicine.name} · {i.medicine.form}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirmed(false);
                setItems((prev) =>
                  prev.filter((x) => x.medicine.id !== i.medicine.id),
                );
              }}
            >
              Remove
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Label>
              Dosage
              <Input
                maxLength={80}
                value={i.dosage}
                disabled={busy}
                onChange={(e) =>
                  update(i.medicine.id, { dosage: e.target.value })
                }
              />
            </Label>
            <Label>
              Frequency
              <Select
                value={i.frequency}
                disabled={busy}
                onChange={(e) =>
                  update(i.medicine.id, {
                    frequency: e.target.value as DosageFrequency,
                  })
                }
              >
                {doseFrequencies.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </Select>
            </Label>
            <Label>
              Duration (days)
              <Input
                type="number"
                min={1}
                max={365}
                step={1}
                value={i.durationDays}
                disabled={busy}
                onChange={(e) =>
                  update(i.medicine.id, { durationDays: e.target.value })
                }
              />
            </Label>
          </div>
          <Label>
            Authorized quantity (stock units)
            <Input type="number" min={1} max={100000} step={1} value={i.authorizedQuantity} disabled={busy} onChange={(e) => update(i.medicine.id, { authorizedQuantity: e.target.value })} />
          </Label>
          <Label>
            Special instructions
            <Input
              value={i.instructions}
              maxLength={300}
              disabled={busy}
              onChange={(e) =>
                update(i.medicine.id, { instructions: e.target.value })
              }
            />
          </Label>
        </div>
      ))}
      {items.length > 0 && (
        <>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            I confirm these prescription items and authorize use of my saved
            visual signature.
          </label>
          <Button
            disabled={busy || !!file || !confirmed || uncertain}
            onClick={() => void issue()}
          >
            Issue signed prescription
          </Button>
        </>
      )}
      {message && (
        <p role="status" className="text-sm text-primary">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {uncertain && (
        <Button variant="outline" onClick={onIssued}>
          Reload prescriptions
        </Button>
      )}
    </div>
  );
}
function PrescriptionPdf({
  user,
  prescription,
}: {
  user: CurrentUser;
  prescription: Prescription;
}) {
  const [url, setUrl] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const pending = useRef(false),
    mounted = useRef(false),
    activeUrl = useRef('');
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activeUrl.current) {
        URL.revokeObjectURL(activeUrl.current);
        activeUrl.current = '';
      }
    };
  }, []);
  function clear() {
    if (activeUrl.current) URL.revokeObjectURL(activeUrl.current);
    activeUrl.current = '';
    setUrl('');
  }
  async function prepare() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    clear();
    try {
      const blob = await authClient().downloadPrescriptionPdf(
        user,
        prescription,
      );
      if (!mounted.current || document.visibilityState !== 'visible') return;
      const next = URL.createObjectURL(blob);
      activeUrl.current = next;
      setUrl(next);
    } catch (e) {
      if (mounted.current) setError(authErrorMessage(e));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  if (
    !['DOCTOR', 'PATIENT'].includes(user.role) ||
    !user.permissions.includes('GET /prescriptions/:id/pdf')
  )
    return null;
  if (!prescription.pdfAvailable)
    return (
      <p className="text-xs text-muted-foreground">
        This earlier prescription has no frozen signed PDF snapshot.
      </p>
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void prepare()}
        >
          {busy ? 'Preparing PDF…' : url ? 'Refresh PDF' : 'Prepare signed PDF'}
        </Button>
        {url && (
          <>
            <a
              className="text-sm font-medium text-primary underline"
              href={url}
              download={`prescription-${prescription.id}.pdf`}
            >
              Download PDF
            </a>
            <a
              className="text-sm font-medium text-primary underline"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open / print PDF
            </a>
            <Button size="sm" variant="outline" onClick={clear}>
              Close PDF
            </Button>
          </>
        )}
      </div>
      {url && (
        <p className="text-xs text-muted-foreground">
          Open the document and use its PDF viewer print button.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
export function PrescriptionPanel({
  user,
  record,
  pharmacyView,
  onBusyChange,
}: {
  user: CurrentUser;
  record?: MedicalRecordSummary;
  pharmacyView?: PharmacyView;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [page, setPage] = useState(1),
    [epoch, setEpoch] = useState(0),
    [result, setResult] = useState<ApiPage<Prescription> | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [writeError, setWriteError] = useState(''),
    [message, setMessage] = useState('');
  const mounted = useRef(false), pending = useRef(false), needsReview = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const patientId = record?.patientId,
    recordId = record?.id;
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void Promise.resolve()
      .then(() => authClient().prescriptions(user, page, patientId, recordId, pharmacyView))
      .then((data) => {
        if (live) {
          if (page > Math.max(1, data.meta.totalPages)) { setPage(Math.max(1, data.meta.totalPages)); return; }
          setResult(data);
        }
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, patientId, recordId, epoch, pharmacyView]);
  function refresh() {
    if (pending.current) return;
    needsReview.current = false;
    setWriteError('');
    setMessage('');
    setPage(1);
    setEpoch((n) => n + 1);
  }
  async function process(prescription: Prescription, action: FulfillmentAction) {
    if (pending.current || needsReview.current || fulfillmentAction(user, prescription) !== action) return;
    pending.current = true;
    onBusyChange?.(true);
    setBusy(true);
    setMessage('');
    setWriteError('');
    try {
      const saved = await authClient().processPrescription(user, prescription, action, true);
      if (!mounted.current) return;
      // Do not optimistically modify a clinical record; fetch the committed status.
      setMessage(saved.fulfillmentStatus === 'VERIFIED'
        ? 'Prescription verified. No stock has been reserved.'
        : 'Prescription fulfilled. Stock and invoice charges recorded.');
      setEpoch((n) => n + 1);
    } catch (failure) {
      if (!mounted.current) return;
      needsReview.current = true;
      setWriteError(`${authErrorMessage(failure)} Refresh the queue to confirm the current status before another action.`);
    } finally {
      pending.current = false;
      if (mounted.current) { setBusy(false); onBusyChange?.(false); }
    }
  }
  return (
    <Card>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold">
            {user.role === 'PHARMACIST'
              ? pharmacyView === 'history' ? 'Fulfillment history' : 'Prescription queue'
              : 'Prescriptions'}
          </h3>
          <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>
            <RefreshCw /> Refresh
          </Button>
        </div>
        {message && <p role="status" className="rounded-lg bg-success-surface p-3 text-sm text-success">{message}</p>}
        {writeError && <p role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger">{writeError}</p>}
        {error ? (
          <ErrorState description={error} onRetry={refresh} />
        ) : !result ? (
          <LoadingState label="Loading prescriptions…" />
        ) : (
          <>
            {result.data.map((p) => (
              <article
                key={p.id}
                className="space-y-2 rounded-lg border border-border p-3"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {p.patientName} · {p.patientNumber}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {p.doctorName} ·{' '}
                      {new Date(p.issuedAt).toLocaleString('en-IN')}
                    </p>
                    {pharmacyView === 'history' && p.fulfilledAt && <p className="text-xs text-muted-foreground">Fulfilled (UTC): {p.fulfilledAt.replace('T', ' ').slice(0, 19)}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={p.fulfillmentStatus === 'FULFILLED' ? 'success' : p.fulfillmentStatus === 'VERIFIED' ? 'info' : 'warning'}>
                      {p.fulfillmentStatus === 'FULFILLED' ? 'Fulfilled' : p.fulfillmentStatus === 'VERIFIED' ? 'Verified' : 'Pending verification'}
                    </Badge>
                    <span className="text-xs text-primary">Visual signature recorded</span>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="text-muted-foreground">
                        <th>Medicine</th>
                        <th>Dosage</th>
                        <th>Frequency</th>
                        <th>Days</th>
                        <th>Authorized units</th>
                        <th>Instructions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.items.map((i) => (
                        <tr
                          key={i.medicineId}
                          className="border-t border-border"
                        >
                          <td className="py-2 pr-3">
                            {i.medicineName} {i.strength ?? ''} · {i.form}
                          </td>
                          <td className="pr-3">{i.dosage}</td>
                          <td className="pr-3">{i.frequency}</td>
                          <td className="pr-3">{i.durationDays}</td>
                          <td className="pr-3">{i.authorizedQuantity ?? 'Not recorded'}</td>
                          <td>{i.instructions ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {user.role === 'PHARMACIST' && p.fulfillmentStatus !== 'FULFILLED' && (
                  !p.pdfAvailable || p.items.some((item) => item.authorizedQuantity === undefined)
                    ? <p className="text-sm text-muted-foreground">Legacy prescription without a complete signed quantity snapshot. Dispensing is unavailable.</p>
                    : fulfillmentAction(user, p) === 'verify'
                      ? <ConfirmDialog
                          trigger={<Button size="sm" disabled={busy || !!writeError}>Verify prescription</Button>}
                          title="Verify signed prescription?"
                          description="Confirm that you reviewed the signed medicines and authorized quantities. Verification does not reserve or deduct stock."
                          confirmLabel="Verify prescription"
                          onConfirm={() => void process(p, 'verify')}
                        />
                      : fulfillmentAction(user, p) === 'dispense'
                        ? <ConfirmDialog
                            trigger={<Button size="sm" disabled={busy || !!writeError}>Dispense prescription</Button>}
                            title="Dispense full prescription?"
                            description="Confirm fulfillment of all signed quantities. The server selects eligible FIFO batches and records stock deductions and invoice charges atomically."
                            confirmLabel="Confirm dispensing"
                            onConfirm={() => void process(p, 'dispense')}
                          />
                        : null
                )}
                <PrescriptionPdf user={user} prescription={p} />
              </article>
            ))}
            {result.meta.total === 0 && (
              <p className="text-sm text-muted-foreground">
                {pharmacyView === 'history' ? 'No fulfilled prescriptions.' : pharmacyView === 'queue' ? 'No prescriptions awaiting verification or dispensing.' : 'No accessible prescriptions.'}
              </p>
            )}
            <Pager
              page={page}
              pages={result.meta.totalPages}
              change={setPage}
              disabled={busy || !!writeError}
            />
            {record &&
              user.role === 'DOCTOR' &&
              record.canAddNotes &&
              record.doctorId === user.doctorId &&
              result.meta.total === 0 && (
                <Author
                  key={`${record.id}:${epoch}`}
                  user={user}
                  record={record}
                  onIssued={refresh}
                />
              )}
          </>
        )}
        <p className="text-xs text-muted-foreground">
          {user.role === 'PHARMACIST'
            ? 'Only doctor-authorized quantities can be dispensed. Expired or quarantined batches are excluded; fulfillment records all signed items or none.'
            : 'PDFs preserve the signed encounter snapshot and original visual signature.'}
        </p>
      </CardContent>
    </Card>
  );
}
export function PharmacyPrescriptions({ user }: { user: CurrentUser }) {
  const [tab, setTab] = useState<'prescriptions' | 'catalogue' | 'inventory' | 'expiry' | 'movements' | 'low-stock' | 'fulfillment'>('prescriptions');
  const [batch, setBatch] = useState<MovementFilter | null>(null), [batchBusy, setBatchBusy] = useState(false);
  function showMovements(selected: MovementFilter) {
    setBatch(selected);
    setTab('movements');
  }
  return (
    <div className="space-y-4">
      <PageHeader title="Pharmacy" description="Manage medicine stock and fulfill signed prescriptions within your hospital." icon={Pill} />
      <div className="flex flex-wrap gap-2" aria-label="Pharmacy sections">
        {canInventory(user, 'GET /medicine-batches') && <Button disabled={batchBusy} variant={tab === 'inventory' ? 'default' : 'outline'} aria-pressed={tab === 'inventory'} onClick={() => setTab('inventory')}>Inventory</Button>}
        {canInventory(user, 'GET /medicines') && <Button disabled={batchBusy} variant={tab === 'catalogue' ? 'default' : 'outline'} aria-pressed={tab === 'catalogue'} onClick={() => setTab('catalogue')}>Medicine catalogue</Button>}
        <Button disabled={batchBusy} variant={tab === 'prescriptions' ? 'default' : 'outline'} aria-pressed={tab === 'prescriptions'} onClick={() => setTab('prescriptions')}>Prescription queue</Button>
        {canInventory(user, 'GET /stock-movements') && <Button disabled={batchBusy} variant={tab === 'movements' ? 'default' : 'outline'} aria-pressed={tab === 'movements'} onClick={() => { setBatch(null); setTab('movements'); }}>Stock movements</Button>}
        {canInventory(user, 'GET /medicine-batches') && <Button disabled={batchBusy} variant={tab === 'expiry' ? 'default' : 'outline'} aria-pressed={tab === 'expiry'} onClick={() => setTab('expiry')}>Expiry alerts</Button>}
        {canInventory(user, 'GET /medicines') && <Button disabled={batchBusy} variant={tab === 'low-stock' ? 'default' : 'outline'} aria-pressed={tab === 'low-stock'} onClick={() => setTab('low-stock')}>Low stock</Button>}
        {user.permissions.includes('GET /prescriptions') && <Button disabled={batchBusy} variant={tab === 'fulfillment' ? 'default' : 'outline'} aria-pressed={tab === 'fulfillment'} onClick={() => setTab('fulfillment')}>Fulfillment history</Button>}
      </div>
      {tab === 'catalogue' || tab === 'low-stock' ? <PharmacyCatalogue key={tab} user={user} lowStock={tab === 'low-stock'} onBusyChange={setBatchBusy} /> : tab === 'inventory' || tab === 'expiry' ? <PharmacyBatches key={tab} user={user} expiry={tab === 'expiry'} onMovements={showMovements} onBusyChange={setBatchBusy} /> : tab === 'movements' ? <PharmacyMovements key={batch?.id ?? 'all'} user={user} batch={batch} onClear={() => setBatch(null)} /> : <PrescriptionPanel key={tab} user={user} pharmacyView={tab === 'fulfillment' ? 'history' : 'queue'} onBusyChange={setBatchBusy} />}
    </div>
  );
}
