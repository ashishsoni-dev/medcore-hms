'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  FileText,
  Info,
  Plus,
  Receipt,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  ApiPage,
  BillingInvoice,
  BillingInvoiceSummary,
  BillingPayment,
  InsuranceClaim,
  InsuranceClaimDocument,
  ReconciliationPayment,
  PaymentStatus,
  BillingRoomCandidate,
  BillingVisitCandidate,
  CurrentUser,
  InvoiceItem,
  InvoiceStatus,
} from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import {
  billingMoney,
  canReadInvoice,
  canWriteInvoice,
  canReadPayment,
  issuedInvoice,
  invoiceStatuses,
} from '../../lib/invoice-wire';
import { canFinance, claimStatuses, paymentStatuses, type ReconciliationFilter } from '../../lib/insurance-wire';
import { validateClaimCreate, validateClaimDecision, validateCashAmount } from '../../lib/operations-validation';
import { attachmentFileInfo } from '../../lib/attachment-wire';
import { PageHeader } from '../shared/page-header';
import { DataTable, type DataColumn } from '../shared/data-table';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge, type BadgeTone } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Input, Select } from '../ui/input';
import { PatientDemoCheckout } from './patient-demo-checkout';

const statusLabels: Record<InvoiceStatus, string> = {
  DRAFT: 'Draft',
  ISSUED: 'Unpaid',
  PARTIALLY_PAID: 'Partially paid',
  PAID: 'Paid',
  VOID: 'Void',
};
const statusTones: Record<InvoiceStatus, BadgeTone> = {
  DRAFT: 'neutral',
  ISSUED: 'warning',
  PARTIALLY_PAID: 'warning',
  PAID: 'success',
  VOID: 'neutral',
};
const when = (value: string) =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  return <Badge tone={statusTones[status]}>{statusLabels[status]}</Badge>;
}
function useRead<T>(load: () => Promise<T>) {
  const [value, setValue] = useState<T | null>(null),
    [error, setError] = useState(''),
    [version, setVersion] = useState(0);
  useLayoutEffect(() => {
    let live = true;
    setValue(null);
    setError('');
    void Promise.resolve()
      .then(load)
      .then((data) => {
        if (live) setValue(data);
      })
      .catch((failure: unknown) => {
        if (live) setError(authErrorMessage(failure));
      });
    return () => {
      live = false;
    };
  }, [load, version]);
  return { value, error, refresh: () => setVersion((v) => v + 1) };
}
function Pager<T>({
  result,
  onChange,
  disabled = false,
}: {
  result: ApiPage<T>;
  onChange: (page: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm">
      <span className="text-muted-foreground">
        {result.meta.total} records · Page {result.meta.page} /{' '}
        {Math.max(1, result.meta.totalPages)}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || result.meta.page <= 1}
          onClick={() => onChange(result.meta.page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || result.meta.page >= result.meta.totalPages}
          onClick={() => onChange(result.meta.page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
function useWrite<T>(onSuccess: (value: T) => void) {
  const mounted = useRef(false),
    pending = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [review, setReview] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run(work: () => Promise<T>) {
    if (pending.current || review) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await work();
      if (mounted.current) onSuccess(saved);
    } catch (failure) {
      if (mounted.current) {
        setError(authErrorMessage(failure));
        setReview(true);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return {
    run,
    busy,
    error,
    review,
    reset: () => {
      setError('');
      setReview(false);
    },
  };
}
function SearchBox({
  placeholder,
  value,
  onChange,
  onSubmit,
  disabled = false,
}: {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
}) {
  return (
    <form
      className="flex min-w-0 flex-1 gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <Input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        maxLength={120}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button type="submit" variant="outline" disabled={disabled}>
        <Search />
        Search
      </Button>
    </form>
  );
}
function VisitPicker({
  user,
  onCreated,
  onBack,
}: {
  user: CurrentUser;
  onCreated: (invoice: BillingInvoice) => void;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState(''),
    [query, setQuery] = useState({ search: '', page: 1, revision: 0 }),
    [selected, setSelected] = useState<BillingVisitCandidate | null>(null);
  const load = useCallback(
    () => authClient().billingVisits(user, query.page, query.search),
    [user, query],
  );
  const read = useRead(load);
  const write = useWrite(onCreated);
  function reload() {
    setSelected(null);
    write.reset();
    setQuery((q) => ({ ...q, page: 1, revision: q.revision + 1 }));
  }
  const columns: DataColumn<BillingVisitCandidate>[] = [
    {
      key: 'patient',
      header: 'Patient / UHID',
      cell: (r) => (
        <>
          <p className="font-semibold">{r.patientName}</p>
          <p className="text-xs break-all text-muted-foreground">
            {r.patientNumber}
          </p>
        </>
      ),
    },
    {
      key: 'visit',
      header: 'Consultation',
      cell: (r) => (
        <>
          <p>{r.doctorName}</p>
          <p className="text-xs text-muted-foreground">{when(r.startsAt)}</p>
          <Badge tone="info">
            {r.status === 'COMPLETED' ? 'Completed' : 'In progress'}
          </Badge>
        </>
      ),
    },
    {
      key: 'fee',
      header: 'Consultation fee',
      cell: (r) => billingMoney(r.consultationFee),
    },
    {
      key: 'select',
      header: 'Action',
      cell: (r) => (
        <Button
          size="sm"
          variant="outline"
          disabled={write.busy || write.review}
          onClick={() => setSelected(r)}
        >
          Select visit
        </Button>
      ),
    },
  ];
  const choice = read.value?.data.find((r) => r.id === selected?.id);
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Create draft invoice</h2>
          <Button variant="outline" disabled={write.busy} onClick={onBack}>
            <ArrowLeft />
            Back to invoices
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Choose a started or completed consultation without an existing
          invoice. The server uses the current consultation fee and all
          completed, linked room stays.
        </p>
        <SearchBox
          placeholder="Find patient name, UHID or visit ID"
          value={draft}
          onChange={setDraft}
          disabled={write.busy || write.review}
          onSubmit={() => {
            setSelected(null);
            setQuery((q) => ({
              search: draft.trim(),
              page: 1,
              revision: q.revision + 1,
            }));
          }}
        />
        {read.error ? (
          <ErrorState description={read.error} onRetry={read.refresh} />
        ) : !read.value ? (
          <LoadingState label="Loading eligible consultations…" />
        ) : (
          <>
            <DataTable
              rows={read.value.data}
              columns={columns}
              rowKey={(r) => r.id}
              caption="Eligible consultations"
            />
            <Pager
              result={read.value}
              disabled={write.busy || write.review}
              onChange={(page) => {
                setSelected(null);
                setQuery((q) => ({ ...q, page }));
              }}
            />
          </>
        )}
        {choice && !write.review && (
          <div className="space-y-3 rounded-lg border border-primary/30 bg-accent/40 p-4">
            <h3 className="font-semibold">
              Confirm draft for {choice.patientName}
            </h3>
            <p className="text-sm">
              {choice.patientNumber} · {choice.doctorName} ·{' '}
              {when(choice.startsAt)}
            </p>
            <p className="text-sm">
              Current consultation fee: {billingMoney(choice.consultationFee)}.
              Final draft total is calculated by the server; completed stays may
              add charges. No payment is collected.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={write.busy}
                onClick={() =>
                  void write.run(() => authClient().createInvoice(user, choice))
                }
              >
                {write.busy ? 'Creating…' : 'Confirm draft creation'}
              </Button>
              <Button
                variant="outline"
                disabled={write.busy}
                onClick={() => setSelected(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
        {write.error && (
          <p role="alert" className="text-sm text-destructive">
            {write.error}
          </p>
        )}
        {write.review && (
          <Button variant="outline" onClick={reload}>
            Reload eligible visits before trying again
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
function RoomPicker({
  user,
  invoice,
  onChanged,
  onReview,
}: {
  user: CurrentUser;
  invoice: BillingInvoice;
  onChanged: (value: BillingInvoice) => void;
  onReview: () => void;
}) {
  const [page, setPage] = useState(1),
    [selected, setSelected] = useState<BillingRoomCandidate | null>(null);
  const load = useCallback(
    () => authClient().billingRooms(user, invoice, page),
    [user, invoice, page],
  );
  const read = useRead(load),
    write = useWrite(onChanged);
  const choice = read.value?.data.find((r) => r.id === selected?.id);
  const columns: DataColumn<BillingRoomCandidate>[] = [
    {
      key: 'stay',
      header: 'Completed stay',
      cell: (r) => (
        <>
          <p>{when(r.admittedAt)}</p>
          <p className="text-xs text-muted-foreground">
            Discharged {when(r.dischargedAt)}
          </p>
        </>
      ),
    },
    { key: 'days', header: 'Days', cell: (r) => r.quantity },
    {
      key: 'rate',
      header: 'Saved daily rate',
      cell: (r) => billingMoney(r.unitPrice),
    },
    { key: 'amount', header: 'Charge', cell: (r) => billingMoney(r.amount) },
    {
      key: 'action',
      header: 'Action',
      cell: (r) => (
        <Button
          size="sm"
          variant="outline"
          disabled={write.busy || write.review}
          onClick={() => setSelected(r)}
        >
          Select charge
        </Button>
      ),
    },
  ];
  return (
    <section className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Available room charges</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={write.busy || write.review}
          onClick={() => {
            setSelected(null);
            read.refresh();
          }}
        >
          <RefreshCw />
          Refresh charges
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Only discharged stays for this visit that are not already billed. Open
        stays are excluded.
      </p>
      {read.error ? (
        <ErrorState description={read.error} onRetry={read.refresh} />
      ) : !read.value ? (
        <LoadingState label="Loading room charges…" />
      ) : read.value.meta.total === 0 ? (
        <EmptyState
          title="No unbilled room charges"
          description="Completed stays appear after discharge."
        />
      ) : (
        <>
          <DataTable
            rows={read.value.data}
            columns={columns}
            rowKey={(r) => r.id}
            caption="Eligible room charges"
          />
          <Pager
            result={read.value}
            disabled={write.busy || write.review}
            onChange={(p) => {
              setSelected(null);
              setPage(p);
            }}
          />
        </>
      )}
      {choice && !write.review && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-accent/40 p-3">
          <p className="text-sm font-medium">
            Add {choice.quantity} day(s) at {billingMoney(choice.unitPrice)}:{' '}
            {billingMoney(choice.amount)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={write.busy}
              onClick={() =>
                void write.run(() =>
                  authClient().addInvoiceRoom(user, invoice, choice),
                )
              }
            >
              {write.busy ? 'Adding…' : 'Confirm charge'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={write.busy}
              onClick={() => setSelected(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {write.error && (
        <p role="alert" className="text-sm text-destructive">
          {write.error}
        </p>
      )}
      {write.review && (
        <Button variant="outline" onClick={onReview}>
          Reload invoice and review before trying again
        </Button>
      )}
    </section>
  );
}
function DraftControls({ user, invoice, onChanged, onReview }: { user: CurrentUser; invoice: BillingInvoice; onChanged: (invoice: BillingInvoice) => void; onReview: () => void }) {
  const [choice, setChoice] = useState('');
  const write = useWrite(onChanged);
  const remove = canWriteInvoice(user, 'DELETE /invoices/:id/items/:itemId');
  const finalize = canWriteInvoice(user, 'POST /invoices/:id/finalize');
  if (!remove && !finalize) return null;
  const item = invoice.items.find(i => i.id === choice && i.source === 'ROOM');
  return <section className="space-y-3 border-t border-border pt-4">
    <h3 className="font-semibold">Draft review</h3>
    <p className="text-sm text-muted-foreground">All completed billable services must be included before issuing an invoice. Consultation and automatic lab/pharmacy charges cannot be removed.</p>
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="Draft action" className="w-auto max-w-full" value={choice} disabled={write.busy || write.review} onChange={e => setChoice(e.target.value)}>
        <option value="">Choose an action</option>
        {finalize && <option value="finalize">Finalize invoice</option>}
        {remove && invoice.items.filter(i => i.source === 'ROOM').map(i => <option key={i.id} value={i.id}>Remove {i.description} ({billingMoney(i.amount)})</option>)}
      </Select>
      {(choice === 'finalize' && finalize || item && remove) && <Button disabled={write.busy || write.review} onClick={() => void write.run(() => choice === 'finalize' ? authClient().finalizeInvoice(user, invoice, true) : authClient().removeInvoiceRoom(user, invoice, choice, true))}>
        {write.busy ? 'Saving…' : choice === 'finalize' ? `Confirm issue ${billingMoney(invoice.total)}` : `Confirm removal ${billingMoney(item!.amount)}`}
      </Button>}
    </div>
    {choice === 'finalize' && <p className="text-sm">Issuing freezes the line items. No payment is collected by this action.</p>}
    {item && <p className="text-sm">Remove only the draft line, not the actual room stay. Required room charges must be restored before issuing.</p>}
    {write.error && <p role="alert" className="text-sm text-destructive">{write.error}</p>}
    {write.review && <Button variant="outline" onClick={onReview}>Reload invoice before another action</Button>}
  </section>;
}
function PaymentControls({ user, invoice, refreshInvoice }: { user: CurrentUser; invoice: BillingInvoice; refreshInvoice: () => void }) {
  const [page, setPage] = useState(1), [amount, setAmount] = useState(''), [confirmed, setConfirmed] = useState(false);
  const [downloadError, setDownloadError] = useState(''), [downloading, setDownloading] = useState(false);
  const mounted = useRef(false), downloadPending = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const canList = canReadPayment(user, invoice, 'GET /invoices/:id/payments');
  const canPdf = canReadPayment(user, invoice, 'GET /invoices/:id/pdf');
  const canReceipt = canReadPayment(user, invoice, 'GET /payments/:id/receipt');
  const canCash = canWriteInvoice(user, 'POST /invoices/:id/cash-payments') && ['ISSUED','PARTIALLY_PAID'].includes(invoice.status) && invoice.outstanding !== '0.00';
  const load = useCallback(() => canList ? authClient().invoicePayments(user, invoice, page) : Promise.resolve(null), [canList, user, invoice, page]);
  const read = useRead(load);
  const write = useWrite<BillingPayment>(() => refreshInvoice());
  const validAmount = validateCashAmount(amount, invoice.outstanding);
  // No automatic replay: a failed/uncertain response requires a fresh invoice
  // and payment history review before the operator confirms another payment.
  async function download(payment?: BillingPayment) {
    if (downloadPending.current) return;
    downloadPending.current = true; setDownloading(true); setDownloadError('');
    try {
      const blob = payment ? await authClient().downloadPaymentReceipt(user, invoice, payment) : await authClient().downloadInvoicePdf(user, invoice);
      if (!mounted.current || document.visibilityState !== 'visible') return;
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = payment ? `receipt-${payment.id}.pdf` : `invoice-${invoice.id}.pdf`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) { if (mounted.current) setDownloadError(authErrorMessage(failure)); }
    finally { downloadPending.current = false; if (mounted.current) setDownloading(false); }
  }
  const columns: DataColumn<BillingPayment>[] = [
    { key:'date', header:'Payment date', cell:r => when(r.confirmedAt ?? r.createdAt) },
    { key:'method', header:'Method', cell:r => r.method === 'CASH' ? 'Cash' : `${r.method} (${r.simulated ? 'simulated' : 'test'})` },
    { key:'amount', header:'Amount', cell:r => billingMoney(r.amount) },
    { key:'status', header:'Status', cell:r => <Badge tone={r.status === 'SUCCEEDED' ? 'success' : r.status === 'PENDING' ? 'warning' : 'neutral'}>{r.status === 'SUCCEEDED' ? 'Confirmed' : r.status === 'PENDING' ? 'Pending' : r.status === 'FAILED' ? 'Failed' : 'Cancelled'}</Badge> },
    { key:'receipt', header:'Receipt', cell:r => canReceipt && r.status === 'SUCCEEDED' && ['PARTIALLY_PAID','PAID'].includes(invoice.status) ? <Button size="sm" variant="outline" disabled={downloading || write.busy} onClick={() => void download(r)}>Download receipt</Button> : '—' },
  ];
  if (!canList && !canPdf && !canCash) return null;
  return <section className="space-y-4 border-t border-border pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Payments &amp; receipts</h3>{canPdf && <Button variant="outline" disabled={downloading || write.busy} onClick={() => void download()}><FileText />Download invoice PDF</Button>}</div>
    {downloadError && <p role="alert" className="text-sm text-destructive">{downloadError}</p>}
    {canList && (read.error ? <ErrorState description={read.error} onRetry={read.refresh} /> : !read.value ? <LoadingState label="Loading payment history…" /> : <>
      {read.value.data.length ? <DataTable rows={read.value.data} columns={columns} rowKey={r => r.id} caption="Recorded payments and attempts" /> : <EmptyState title="No recorded payments" description="Confirmed payments will appear here." />}
      <Pager result={read.value} disabled={write.busy || downloading} onChange={setPage} />
    </>)}
    {canCash && <form className="space-y-3 rounded-lg border border-border p-4" onSubmit={e => { e.preventDefault(); if (!validAmount || !confirmed || !canList || !read.value || read.error || write.review) return; void write.run(() => authClient().recordCashPayment(user, invoice, amount, crypto.randomUUID(), true)); }}>
      <h4 className="font-semibold">Record cash payment</h4>
      <p className="text-sm text-muted-foreground">Outstanding: {billingMoney(invoice.outstanding)}. Record cash only after receiving it. Partial payments are allowed.</p>
      <label className="block text-sm font-medium">Amount (INR)<Input value={amount} onChange={e => { setAmount(e.target.value); setConfirmed(false); }} inputMode="decimal" placeholder="0.00" maxLength={15} disabled={write.busy || write.review} required /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={write.busy || write.review} /> I confirm this cash has been received.</label>
      <Button type="submit" disabled={!validAmount || !confirmed || !canList || !read.value || !!read.error || write.busy || write.review || downloading}>{write.busy ? 'Recording…' : 'Confirm cash payment'}</Button>
    </form>}
    {write.error && <p role="alert" className="text-sm text-destructive">{write.error} Check the invoice and payment history for a committed payment before recording cash again.</p>}
    {write.review && <Button variant="outline" onClick={refreshInvoice}>Reload invoice and payment history</Button>}
    {user.role === 'PATIENT' && canList && read.value && !read.error && read.value.meta.page === page && <PatientDemoCheckout key={page} user={user} invoice={invoice} history={read.value} onRefresh={refreshInvoice} />}
    {user.role !== 'PATIENT' && <p className="text-sm text-muted-foreground">Simulated checkout is available only to the linked patient. Only confirmed payments affect the ledger.</p>}
  </section>;
}

function InvoiceDetailPanel({
  user,
  summary,
  onBack,
  onChanged,
}: {
  user: CurrentUser;
  summary: BillingInvoiceSummary;
  onBack: () => void;
  onChanged: (invoice: BillingInvoice) => void;
}) {
  const load = useCallback(
    () => authClient().invoice(user, summary),
    [user, summary],
  );
  const read = useRead(load);
  const detail = read.value;
  const columns: DataColumn<InvoiceItem>[] = [
    { key: 'description', header: 'Description', cell: (r) => r.description },
    { key: 'quantity', header: 'Quantity', cell: (r) => r.quantity },
    {
      key: 'price',
      header: 'Unit price',
      cell: (r) => billingMoney(r.unitPrice),
    },
    {
      key: 'amount',
      header: 'Amount',
      cell: (r) => (
        <span className="font-semibold tabular-nums">
          {billingMoney(r.amount)}
        </span>
      ),
    },
  ];
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Invoice details</h2>
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft />
            Back to invoices
          </Button>
        </div>
        {read.error ? (
          <ErrorState description={read.error} onRetry={read.refresh} />
        ) : !detail ? (
          <LoadingState label="Loading invoice…" />
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border p-3">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold break-all">
                  {detail.invoiceNumber ?? 'Masked invoice summary'}
                </p>
                {detail.patientName && (
                  <p>
                    {detail.patientName} · {detail.patientNumber}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Created {when(detail.createdAt)}
                </p>
              </div>
              <InvoiceStatusBadge status={detail.status} />
            </div>
            {'items' in detail && (
              <DataTable
                rows={detail.items}
                columns={columns}
                rowKey={(r) => r.id}
                caption="Invoice line items"
              />
            )}
            <div className="flex flex-wrap justify-end gap-5 text-sm">
              <div>
                <p className="text-muted-foreground">Total</p>
                <p className="text-xl font-bold tabular-nums">
                  {billingMoney(detail.total)}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Outstanding</p>
                <p className="text-xl font-bold tabular-nums">
                  {billingMoney(detail.outstanding)}
                </p>
              </div>
            </div>
            {detail.status === 'DRAFT' && (
              <p className="rounded-lg bg-accent/50 p-3 text-sm">
                This is a draft, not a payable invoice. Review all charges before finalization.
              </p>
            )}
            {'items' in detail &&
              detail.status === 'DRAFT' &&
              canWriteInvoice(user, 'POST /invoices/:id/items') && (
                <RoomPicker
                  key={
                    detail.id + ':' + detail.total + ':' + detail.items.length
                  }
                  user={user}
                  invoice={detail}
                  onChanged={onChanged}
                  onReview={read.refresh}
                />
              )}
            {'items' in detail && detail.status === 'DRAFT' && <DraftControls key={detail.id + ':' + detail.total + ':' + detail.items.map(i => i.id).join(',')} user={user} invoice={detail} onChanged={onChanged} onReview={read.refresh} />}
            {'items' in detail && issuedInvoice(detail) && <PaymentControls key={detail.id + ':' + detail.status + ':' + detail.outstanding} user={user} invoice={detail} refreshInvoice={read.refresh} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}
export function InvoiceDirectory({ user, paymentMode = false }: { user: CurrentUser; paymentMode?: boolean }) {
  const [draft, setDraft] = useState(''),
    [query, setQuery] = useState<{
      page: number;
      search: string;
      status?: InvoiceStatus;
      revision: number;
    }>({ page: 1, search: '', revision: 0, status: paymentMode ? 'ISSUED' : undefined }),
    [creating, setCreating] = useState(false),
    [selected, setSelected] = useState<BillingInvoiceSummary | null>(null);
  const allowed = canReadInvoice(user),
    admin = user.role === 'HOSPITAL_ADMIN',
    writer = !paymentMode && canWriteInvoice(user);
  const load = useCallback(
    () =>
      allowed
        ? authClient().invoices(user, query.page, query.search, query.status)
        : Promise.reject(new Error('Unauthorized')),
    [user, query, allowed],
  );
  const read = useRead(load);
  function back() {
    setCreating(false);
    setSelected(null);
    setQuery((q) => ({ ...q, page: 1, revision: q.revision + 1 }));
  }
  function saved(invoice: BillingInvoice) {
    setCreating(false);
    setSelected(invoice);
    setQuery((q) => ({ ...q, page: 1, revision: q.revision + 1 }));
  }
  if (!allowed) return null;
  if (creating && writer)
    return <VisitPicker user={user} onCreated={saved} onBack={back} />;
  if (selected)
    return (
      <InvoiceDetailPanel
        user={user}
        summary={selected}
        onBack={back}
        onChanged={saved}
      />
    );
  const columns: DataColumn<BillingInvoiceSummary>[] = [
    {
      key: 'invoice',
      header: admin ? 'Invoice reference' : 'Invoice / Patient',
      cell: (r) => (
        <div className="max-w-xs">
          <p className="font-semibold break-all">{r.invoiceNumber ?? r.id}</p>
          {r.patientName && user.role !== 'PATIENT' && (
            <p>
              {r.patientName}{' '}
              <span className="text-xs text-muted-foreground">
                {r.patientNumber}
              </span>
            </p>
          )}
        </div>
      ),
    },
    { key: 'date', header: 'Date', cell: (r) => when(r.createdAt) },
    { key: 'total', header: 'Total', cell: (r) => billingMoney(r.total) },
    {
      key: 'outstanding',
      header: 'Outstanding',
      cell: (r) => billingMoney(r.outstanding),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => <InvoiceStatusBadge status={r.status} />,
    },
  ];
  if (user.permissions.includes('GET /invoices/:id'))
    columns.push({
      key: 'view',
      header: 'Action',
      cell: (r) => (
        <Button size="sm" variant="outline" onClick={() => setSelected(r)}>
          View {admin ? 'summary' : 'invoice'}
        </Button>
      ),
    });
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <FileText className="size-5 text-primary" />
            {paymentMode ? 'Payments by invoice' : user.role === 'PATIENT' ? 'My issued invoices' : 'Invoice Management'}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={read.refresh}>
              <RefreshCw />
              Refresh
            </Button>
            {writer && (
              <Button onClick={() => setCreating(true)}>
                <Plus />
                Create Invoice
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <SearchBox
            placeholder={
              admin
                ? 'Search masked invoice reference'
                : user.role === 'PATIENT'
                  ? 'Search own invoices'
                  : 'Search invoices by ID or patient'
            }
            value={draft}
            onChange={setDraft}
            onSubmit={() =>
              setQuery((q) => ({
                ...q,
                page: 1,
                search: draft.trim(),
                revision: q.revision + 1,
              }))
            }
          />
          <Select
            className="w-auto"
            aria-label="Invoice status"
            value={query.status ?? ''}
            onChange={(e) =>
              setQuery((q) => ({
                ...q,
                page: 1,
                status: (e.target.value || undefined) as
                  InvoiceStatus | undefined,
              }))
            }
          >
            {!paymentMode && <option value="">All statuses</option>}
            {invoiceStatuses
              .filter(s => paymentMode ? ['ISSUED','PARTIALLY_PAID','PAID'].includes(s) : user.role !== 'PATIENT' || s !== 'DRAFT')
              .map((s) => (
                <option key={s} value={s}>
                  {statusLabels[s]}
                </option>
              ))}
          </Select>
        </div>
        {admin && (
          <p className="text-xs text-muted-foreground">
            Administrative summaries exclude patient identities and clinical
            line items.
          </p>
        )}
        {read.error ? (
          <ErrorState description={read.error} onRetry={read.refresh} />
        ) : !read.value ? (
          <LoadingState label="Loading invoices…" />
        ) : (
          <>
            {read.value.data.length ? (
              <DataTable
                rows={read.value.data}
                columns={columns}
                rowKey={(r) => r.id}
                caption="Invoice directory"
              />
            ) : (
              <EmptyState
                title={
                  user.role === 'PATIENT'
                    ? 'No issued invoices'
                    : 'No matching invoices'
                }
                description={
                  user.role === 'PATIENT'
                    ? 'Only your issued invoices appear here.'
                    : paymentMode ? 'Select a different issued invoice status or search.' : 'Create a draft for an eligible visit or adjust your filters.'
                }
              />
            )}
            <Pager
              result={read.value}
              onChange={(page) => setQuery((q) => ({ ...q, page }))}
            />
          </>
        )}
        <div className="flex items-start gap-2 rounded-lg bg-accent/60 p-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            Drafts are not payable. Select an issued invoice to review recorded payments and download documents. Demo payments are simulated and do not transfer real funds.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
const claimLabels: Record<InsuranceClaim['status'], string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', APPROVED: 'Approved', REJECTED: 'Rejected' };
function ClaimBadge({ status }: { status: InsuranceClaim['status'] }) {
  return <Badge tone={status === 'APPROVED' ? 'success' : status === 'REJECTED' ? 'danger' : status === 'SUBMITTED' ? 'warning' : 'neutral'}>{claimLabels[status]}</Badge>;
}
function ClaimCreator({ user, onSaved, onBack }: { user: CurrentUser; onSaved: (id: string) => void; onBack: () => void }) {
  const [draft, setDraft] = useState(''), [query, setQuery] = useState({ page: 1, search: '', status: 'ISSUED' as InvoiceStatus }), [selected, setSelected] = useState('');
  const [provider, setProvider] = useState(''), [policyNumber, setPolicyNumber] = useState(''), [amount, setAmount] = useState(''), [confirmed, setConfirmed] = useState(false);
  const load = useCallback(() => authClient().invoices(user, query.page, query.search, query.status), [user, query]);
  const read = useRead(load), write = useWrite<InsuranceClaim>(claim => onSaved(claim.id));
  const invoice = read.value?.data.find(r => r.id === selected), input = { provider, policyNumber, requestedAmount: amount };
  const ready = !!invoice && !!validateClaimCreate(user, invoice, input, confirmed);
  const locked = write.busy || write.review;
  function filter(next: typeof query) { setSelected(''); setConfirmed(false); setQuery(next); }
  const columns: DataColumn<BillingInvoiceSummary>[] = [
    { key: 'invoice', header: 'Invoice / Patient', cell: r => <><p className="font-semibold">{r.invoiceNumber}</p><p className="text-xs text-muted-foreground">{r.patientName} · {r.patientNumber}</p></> },
    { key: 'balance', header: 'Outstanding', cell: r => billingMoney(r.outstanding) },
    { key: 'choose', header: 'Action', cell: r => <Button size="sm" variant={selected === r.id ? 'default' : 'outline'} disabled={locked || r.outstanding === '0.00'} onClick={() => { setSelected(r.id); setConfirmed(false); }}>{selected === r.id ? 'Selected' : 'Select invoice'}</Button> },
  ];
  return <Card><CardContent className="space-y-4">
    <Button variant="ghost" disabled={write.busy} onClick={onBack}><ArrowLeft />Back to claims</Button>
    <h2 className="text-lg font-semibold">Create insurance claim</h2>
    <p className="text-sm text-muted-foreground">Select an unpaid or partially paid invoice. The server verifies the current balance and permits only one non-rejected claim per invoice.</p>
    <div className="flex flex-wrap gap-2"><SearchBox placeholder="Search eligible invoices" value={draft} onChange={setDraft} disabled={locked} onSubmit={() => filter({ ...query, page: 1, search: draft.trim() })} /><Select aria-label="Invoice status" className="w-auto" value={query.status} disabled={locked} onChange={e => filter({ ...query, page: 1, status: e.target.value as InvoiceStatus })}><option value="ISSUED">Unpaid</option><option value="PARTIALLY_PAID">Partially paid</option></Select></div>
    {read.error ? <ErrorState description={read.error} onRetry={read.refresh} /> : !read.value ? <LoadingState label="Loading eligible invoices…" /> : <><DataTable rows={read.value.data} columns={columns} rowKey={r => r.id} caption="Invoices eligible for claim review" /><Pager result={read.value} disabled={locked} onChange={page => filter({ ...query, page })} /></>}
    {invoice && !write.review && <form className="space-y-3 rounded-lg border border-border p-4" onSubmit={e => { e.preventDefault(); if (ready && !locked) void write.run(() => authClient().createInsuranceClaim(user, invoice, input, confirmed)); }}>
      <h3 className="font-semibold">Claim for {invoice.invoiceNumber}</h3><p className="text-sm text-muted-foreground">{invoice.patientName} · Outstanding {billingMoney(invoice.outstanding)}</p>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium">Insurance provider / TPA<Input required maxLength={120} value={provider} disabled={locked} onChange={e => { setProvider(e.target.value); setConfirmed(false); }} /></label><label className="text-sm font-medium">Policy number<Input required autoComplete="off" maxLength={120} value={policyNumber} disabled={locked} onChange={e => { setPolicyNumber(e.target.value); setConfirmed(false); }} /></label><label className="text-sm font-medium">Requested amount (INR)<Input required inputMode="decimal" placeholder="0.00" maxLength={15} value={amount} disabled={locked} onChange={e => { setAmount(e.target.value); setConfirmed(false); }} /></label></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={locked} onChange={e => setConfirmed(e.target.checked)} /> Confirm claim details. No payment is recorded.</label><Button type="submit" disabled={!ready || locked}>{write.busy ? 'Creating…' : 'Create draft claim'}</Button>
    </form>}
    {write.error && <p role="alert" className="text-sm text-destructive">{write.error} Check the claims directory before creating another claim.</p>}{write.review && <Button variant="outline" onClick={onBack}>Reload claims before retrying</Button>}
  </CardContent></Card>;
}
function ClaimDetails({ user, claim, reload }: { user: CurrentUser; claim: InsuranceClaim; reload: () => void }) {
  const [file, setFile] = useState<File | null>(null), [decision, setDecision] = useState<'' | 'SUBMITTED' | 'APPROVED' | 'REJECTED'>(''), [amount, setAmount] = useState(''), [reference, setReference] = useState(''), [confirmed, setConfirmed] = useState(false);
  const [downloading, setDownloading] = useState(false), [downloadError, setDownloadError] = useState('');
  const mounted = useRef(false), pending = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const canList = canFinance(user, 'GET /insurance-claims/:id/attachments');
  const canUpload = claim.status === 'DRAFT' && canFinance(user, 'POST /insurance-claims/:id/attachments');
  const canUpdate = canFinance(user, 'PATCH /insurance-claims/:id') && (claim.status === 'DRAFT' || claim.status === 'SUBMITTED');
  const load = useCallback(() => canList ? authClient().insuranceDocuments(user, claim) : Promise.resolve(null), [canList, user, claim]);
  const read = useRead(load), write = useWrite<unknown>(() => reload());
  const locked = write.busy || write.review || downloading;
  const body = { status: decision, ...(decision === 'APPROVED' ? { approvedAmount: amount } : {}), ...(reference.trim() ? { tpaReference: reference } : {}) };
  const validDecision = !!validateClaimDecision(claim, body, confirmed);
  async function download(item: InsuranceClaimDocument) {
    if (pending.current || locked) return;
    pending.current = true; setDownloading(true); setDownloadError('');
    try {
      const blob = await authClient().downloadInsuranceDocument(user, claim, item);
      if (!mounted.current || document.visibilityState !== 'visible') return;
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = item.fileName; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) { if (mounted.current) setDownloadError(authErrorMessage(failure)); }
    finally { pending.current = false; if (mounted.current) setDownloading(false); }
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Claim · {claim.invoiceNumber}</h2><ClaimBadge status={claim.status} /></div>
    <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3"><div><dt className="text-muted-foreground">Patient</dt><dd className="font-medium">{claim.patientName} · {claim.patientNumber}</dd></div><div><dt className="text-muted-foreground">Provider / TPA</dt><dd className="break-words font-medium">{claim.provider}</dd></div><div><dt className="text-muted-foreground">Policy number</dt><dd className="break-all font-medium">{claim.policyNumber}</dd></div><div><dt className="text-muted-foreground">Requested</dt><dd>{billingMoney(claim.requestedAmount)}</dd></div><div><dt className="text-muted-foreground">Approved</dt><dd>{claim.approvedAmount === undefined ? '—' : billingMoney(claim.approvedAmount)}</dd></div><div><dt className="text-muted-foreground">Current invoice balance</dt><dd>{billingMoney(claim.outstanding)}</dd></div><div><dt className="text-muted-foreground">TPA reference</dt><dd className="break-all">{claim.tpaReference ?? '—'}</dd></div><div><dt className="text-muted-foreground">Last updated</dt><dd>{when(claim.updatedAt)}</dd></div></dl>
    <p className="rounded-lg bg-accent/50 p-3 text-sm">Claim approval records the insurer decision only. It does not receive money or reduce the invoice balance.</p>
    {canList && <section className="space-y-3 border-t border-border pt-4"><h3 className="font-semibold">Supporting documents</h3>
      {read.error ? <ErrorState description={read.error} onRetry={reload} /> : !read.value ? <LoadingState label="Loading private documents…" /> : <><p className="text-sm text-muted-foreground">{read.value.length}/10 documents. Submitted claims cannot be changed.</p>{read.value.length ? <DataTable rows={read.value} rowKey={r => r.id} caption="Claim supporting documents" columns={[{ key: 'name', header: 'File', cell: r => <span className="break-all">{r.fileName}</span> }, { key: 'size', header: 'Size', cell: r => `${Math.ceil(r.sizeBytes / 1024)} KiB` }, { key: 'date', header: 'Uploaded', cell: r => when(r.createdAt) }, { key: 'download', header: 'Action', cell: r => <Button size="sm" variant="outline" disabled={locked} onClick={() => void download(r)}>Download</Button> }]} /> : <EmptyState title="No supporting documents" description="Upload only fictional PDF, PNG or JPEG documents." />}</>}
      {downloadError && <p role="alert" className="text-sm text-destructive">{downloadError}</p>}
      {canUpload && read.value && read.value.length < 10 && <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (file && !locked && attachmentFileInfo(file.name, file.type, file.size)) void write.run(() => authClient().uploadInsuranceDocument(user, claim, file, true)); }}><label className="block text-sm font-medium">Select supporting document (max 20 MiB)<Input type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={locked} onChange={e => setFile(e.target.files?.[0] ?? null)} /></label><Button type="submit" variant="outline" disabled={!file || !attachmentFileInfo(file.name, file.type, file.size) || locked}>Confirm private upload</Button>{file && !attachmentFileInfo(file.name, file.type, file.size) && <p className="text-sm text-destructive">Use a safe filename and a PDF, PNG or JPEG under 20 MiB.</p>}</form>}
    </section>}
    {canUpdate && <form className="space-y-3 border-t border-border pt-4" onSubmit={e => { e.preventDefault(); if (validDecision && !locked && (!canList || read.value)) void write.run(() => authClient().updateInsuranceClaim(user, claim, body, confirmed)); }}><h3 className="font-semibold">{claim.status === 'DRAFT' ? 'Submit claim' : 'Record insurer / TPA decision'}</h3>
      <Select aria-label="Claim action" value={decision} disabled={locked} onChange={e => { setDecision(e.target.value as typeof decision); setConfirmed(false); }}><option value="">Choose action</option>{claim.status === 'DRAFT' ? <option value="SUBMITTED">Submit claim</option> : <><option value="APPROVED">Approve claim</option><option value="REJECTED">Reject claim</option></>}</Select>
      {decision === 'APPROVED' && <label className="block text-sm font-medium">Approved amount (INR)<Input required inputMode="decimal" maxLength={15} placeholder="0.00" value={amount} disabled={locked} onChange={e => { setAmount(e.target.value); setConfirmed(false); }} /></label>}
      <label className="block text-sm font-medium">TPA reference (optional)<Input value={reference} maxLength={120} disabled={locked} onChange={e => { setReference(e.target.value); setConfirmed(false); }} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={locked} onChange={e => setConfirmed(e.target.checked)} /> Confirm this decision. {claim.status === 'DRAFT' ? 'Submission freezes supporting documents.' : 'The decision is final; no money is credited.'}</label><Button type="submit" disabled={!validDecision || locked || (canList && !read.value)}>{write.busy ? 'Saving…' : 'Confirm action'}</Button>
    </form>}
    {write.error && <p role="alert" className="text-sm text-destructive">{write.error} Reload the claim and documents before another action.</p>}{write.review && <Button variant="outline" onClick={reload}>Reload claim</Button>}
  </div>;
}
function ClaimDetailPanel({ user, id, onBack }: { user: CurrentUser; id: string; onBack: () => void }) {
  const load = useCallback(() => authClient().insuranceClaims(user, 1, '', { id }), [user, id]);
  const read = useRead(load), claim = read.value?.data[0];
  return <Card><CardContent className="space-y-4"><div className="flex flex-wrap justify-between gap-2"><Button variant="ghost" onClick={onBack}><ArrowLeft />Back to claims</Button><Button variant="outline" onClick={read.refresh}><RefreshCw />Reload claim</Button></div>{read.error ? <ErrorState description={read.error} onRetry={read.refresh} /> : !read.value ? <LoadingState label="Loading claim…" /> : claim ? <ClaimDetails key={claim.id + ':' + claim.updatedAt} user={user} claim={claim} reload={read.refresh} /> : <EmptyState title="Claim not available" description="Return to the claims directory." />}</CardContent></Card>;
}
function ClaimDirectory({ user }: { user: CurrentUser }) {
  const [draft, setDraft] = useState(''), [query, setQuery] = useState<{page: number; search: string; status?: InsuranceClaim['status']}>({page: 1, search: ''}), [creating, setCreating] = useState(false), [selected, setSelected] = useState('');
  const load = useCallback(() => authClient().insuranceClaims(user, query.page, query.search, { status: query.status }), [user, query]);
  const read = useRead(load);
  function back() { setCreating(false); setSelected(''); read.refresh(); }
  if (creating) return <ClaimCreator user={user} onSaved={id => { setCreating(false); setSelected(id); }} onBack={back} />;
  if (selected) return <ClaimDetailPanel user={user} id={selected} onBack={back} />;
  const columns: DataColumn<InsuranceClaim>[] = [
    { key: 'invoice', header: 'Invoice / Patient', cell: r => <><p className="font-semibold">{r.invoiceNumber}</p><p className="text-xs text-muted-foreground">{r.patientName} · {r.patientNumber}</p></> }, { key: 'provider', header: 'Provider / TPA', cell: r => r.provider }, { key: 'requested', header: 'Requested', cell: r => billingMoney(r.requestedAmount) }, { key: 'approved', header: 'Approved', cell: r => r.approvedAmount === undefined ? '—' : billingMoney(r.approvedAmount) }, { key: 'status', header: 'Status', cell: r => <ClaimBadge status={r.status} /> }, { key: 'view', header: 'Action', cell: r => <Button size="sm" variant="outline" onClick={() => setSelected(r.id)}>View claim</Button> },
  ];
  return <Card><CardContent className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">Insurance Claims</h2><div className="flex gap-2"><Button variant="outline" onClick={read.refresh}><RefreshCw />Refresh</Button>{canFinance(user, 'POST /insurance-claims') && canReadInvoice(user) && <Button onClick={() => setCreating(true)}><Plus />Create Claim</Button>}</div></div><div className="flex flex-wrap gap-2"><SearchBox placeholder="Search claims by provider, invoice or patient" value={draft} onChange={setDraft} onSubmit={() => setQuery(q => ({ ...q, page: 1, search: draft.trim() }))} /><Select aria-label="Claim status" className="w-auto" value={query.status ?? ''} onChange={e => setQuery(q => ({ ...q, page: 1, status: (e.target.value || undefined) as InsuranceClaim['status'] | undefined }))}><option value="">All statuses</option>{claimStatuses.map(status => <option key={status} value={status}>{claimLabels[status]}</option>)}</Select></div>{read.error ? <ErrorState description={read.error} onRetry={read.refresh} /> : !read.value ? <LoadingState label="Loading insurance claims…" /> : <><DataTable rows={read.value.data} columns={columns} rowKey={r => r.id} caption="Insurance claim directory" /><Pager result={read.value} onChange={page => setQuery(q => ({ ...q, page }))} /></>}<p className="rounded-lg bg-accent/50 p-3 text-sm">Internal TPA tracking. Approved claims do not change the confirmed-payment ledger.</p></CardContent></Card>;
}
function ReconciliationDirectory({ user }: { user: CurrentUser }) {
  const [search, setSearch] = useState(''), [query, setQuery] = useState({ page: 1, search: '', filter: { status: 'SUCCEEDED' } as ReconciliationFilter }), [from, setFrom] = useState(''), [to, setTo] = useState(''), [selected, setSelected] = useState('');
  const load = useCallback(() => authClient().reconciliationPayments(user, query.page, query.search, query.filter), [user, query]);
  const read = useRead(load), write = useWrite<unknown>(() => { setSelected(''); read.refresh(); });
  const canConfirm = canFinance(user, 'POST /payments/:id/reconcile'), locked = write.busy || write.review;
  const payment = read.value?.data.find(r => r.id === selected && r.status === 'SUCCEEDED' && r.reconciledAt === null);
  function change(filter: ReconciliationFilter, nextSearch = query.search) { setSelected(''); setQuery({ page: 1, search: nextSearch, filter }); }
  function reload() { setSelected(''); write.reset(); read.refresh(); }
  const columns: DataColumn<ReconciliationPayment>[] = [
    { key: 'invoice', header: 'Invoice / Patient', cell: r => <><p className="font-semibold">{r.invoiceNumber}</p><p className="text-xs text-muted-foreground">{r.patientName} · {r.patientNumber}</p></> }, { key: 'date', header: 'Payment date', cell: r => when(r.confirmedAt ?? r.createdAt) }, { key: 'method', header: 'Method', cell: r => r.method === 'CASH' ? 'Cash' : `${r.method} (${r.simulated ? 'simulated' : 'test'})` }, { key: 'amount', header: 'Amount', cell: r => billingMoney(r.amount) }, { key: 'status', header: 'Status', cell: r => <Badge tone={r.status === 'SUCCEEDED' ? 'success' : r.status === 'PENDING' ? 'warning' : 'neutral'}>{r.status === 'SUCCEEDED' ? 'Confirmed' : r.status}</Badge> }, { key: 'review', header: 'Reconciliation', cell: r => r.reconciledAt ? <><Badge tone="success">Reconciled</Badge><p className="text-xs text-muted-foreground">{when(r.reconciledAt)}</p></> : r.status !== 'SUCCEEDED' ? 'Not eligible' : canConfirm ? <Button size="sm" variant="outline" disabled={locked} onClick={() => setSelected(r.id)}>Review</Button> : 'Unreconciled' },
  ];
  return <Card><CardContent className="space-y-4"><div className="flex flex-wrap justify-between gap-3"><h2 className="text-lg font-semibold">Payment Reconciliation</h2><Button variant="outline" disabled={write.busy} onClick={reload}><RefreshCw />Refresh</Button></div><div className="flex flex-wrap gap-2"><SearchBox placeholder="Search by invoice, patient or payment ID" value={search} onChange={setSearch} disabled={locked} onSubmit={() => change(query.filter, search.trim())} /><Select aria-label="Payment status" className="w-auto" value={query.filter.status ?? 'SUCCEEDED'} disabled={locked} onChange={e => change({ ...query.filter, status: e.target.value as PaymentStatus, reconciled: undefined })}>{paymentStatuses.map(status => <option key={status} value={status}>{status === 'SUCCEEDED' ? 'Confirmed' : status}</option>)}</Select>{query.filter.status === 'SUCCEEDED' && <Select aria-label="Reconciliation status" className="w-auto" disabled={locked} value={query.filter.reconciled === undefined ? '' : String(query.filter.reconciled)} onChange={e => change({ ...query.filter, reconciled: e.target.value === '' ? undefined : e.target.value === 'true' })}><option value="">All confirmed</option><option value="false">Unreconciled</option><option value="true">Reconciled</option></Select>}</div>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); if (!locked && (!from || !to || from <= to)) change({ ...query.filter, from: from || undefined, to: to || undefined }); }}><label className="text-sm">From (hospital date)<Input type="date" value={from} disabled={locked} onChange={e => setFrom(e.target.value)} /></label><label className="text-sm">To (hospital date)<Input type="date" value={to} disabled={locked} onChange={e => setTo(e.target.value)} /></label><Button type="submit" variant="outline" disabled={locked || (!!from && !!to && from > to)}>Apply dates</Button></form>
    {read.error ? <ErrorState description={read.error} onRetry={reload} /> : !read.value ? <LoadingState label="Loading reconciliation records…" /> : <><DataTable rows={read.value.data} columns={columns} rowKey={r => r.id} caption="Payment reconciliation directory" /><Pager result={read.value} disabled={locked} onChange={page => { setSelected(''); setQuery(q => ({ ...q, page })); }} /></>}
    {payment && !write.review && <section className="space-y-3 rounded-lg border border-primary/30 bg-accent/40 p-4"><h3 className="font-semibold">Review confirmed payment</h3><p className="text-sm">Invoice {payment.invoiceNumber} · {payment.patientName} · {billingMoney(payment.amount)}</p><p className="text-sm break-all">Payment ID: {payment.id}</p><p className="text-sm">Compare with the cash record or provider statement before confirming. This action does not receive funds again.</p><div className="flex flex-wrap gap-2"><Button disabled={locked} onClick={() => void write.run(() => authClient().reconcilePayment(user, payment, true))}>{write.busy ? 'Saving…' : `Confirm reconciliation ${billingMoney(payment.amount)}`}</Button><Button variant="outline" disabled={locked} onClick={() => setSelected('')}>Cancel</Button></div></section>}
    {write.error && <p role="alert" className="text-sm text-destructive">{write.error} Reload and check reconciliation status before another action.</p>}{write.review && <Button variant="outline" onClick={reload}>Reload reconciliation records</Button>}<p className="rounded-lg bg-accent/50 p-3 text-sm">Only confirmed payments can be reconciled. Pending, failed and cancelled attempts are separate records and never affect balances.</p>
  </CardContent></Card>;
}
export function LiveBillingWorkspace({ user }: { user: CurrentUser }) {
  const [tab, setTab] = useState<'invoices' | 'payments' | 'claims' | 'reconciliation'>('invoices');
  return (
    <div className="space-y-5">
      <PageHeader
        title="Billing, Payments & Insurance"
        description="Manage hospital invoices, payments and insurance claims."
        icon={Receipt}
        actions={canWriteInvoice(user, 'POST /invoices/:id/cash-payments') && tab !== 'payments' ? <Button variant="outline" onClick={() => setTab('payments')}><Receipt />Record Cash Payment</Button> : undefined}
      />
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-2">
        <Button variant={tab === 'invoices' ? 'default' : 'ghost'} onClick={() => setTab('invoices')} aria-pressed={tab === 'invoices'}>Invoices</Button>
        {user.permissions.includes('GET /invoices/:id/payments') && <Button variant={tab === 'payments' ? 'default' : 'ghost'} onClick={() => setTab('payments')} aria-pressed={tab === 'payments'}>Payments</Button>}
        {canFinance(user, 'GET /insurance-claims') && <Button variant={tab === 'claims' ? 'default' : 'ghost'} onClick={() => setTab('claims')} aria-pressed={tab === 'claims'}>Insurance Claims</Button>}
        {canFinance(user, 'GET /payments/reconciliation') && <Button variant={tab === 'reconciliation' ? 'default' : 'ghost'} onClick={() => setTab('reconciliation')} aria-pressed={tab === 'reconciliation'}>Reconciliation</Button>}
      </div>
      {tab === 'claims' ? canFinance(user, 'GET /insurance-claims') && <ClaimDirectory user={user} /> : tab === 'reconciliation' ? canFinance(user, 'GET /payments/reconciliation') && <ReconciliationDirectory user={user} /> : <InvoiceDirectory key={tab} user={user} paymentMode={tab === 'payments'} />}
    </div>
  );
}
