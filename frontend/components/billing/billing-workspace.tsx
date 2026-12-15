'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  FileText,
  Info,
  Receipt,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  billingTone,
  money,
  type BillingAction,
  type BillingRow,
  type BillingState,
  type Field,
} from '../../constants/billing-preview';
import { reviewBillingAction } from '../../lib/billing-validation';
import { AppShell } from '../shared/app-shell';
import { DataTable, type DataColumn } from '../shared/data-table';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';
import { Input, Label, Select, Textarea } from '../ui/input';

type Href = (
  changes?: Record<string, string | number | null>,
  reset?: boolean,
) => string;
function PreviewField({ field }: { field: Field }) {
  const id = useId();
  const common = {
    id,
    name: field.key,
    required: !field.optional,
    defaultValue: field.value ?? '',
  };
  return (
    <div
      className={
        field.options || field.type === 'textarea' || field.type === 'file'
          ? 'svc-full'
          : 'min-w-0'
      }
    >
      <Label htmlFor={id}>
        {field.label}
        {field.optional ? ' (optional)' : ''}
      </Label>
      {field.options ? (
        <Select {...common}>
          <option value="">Select an option</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : field.type === 'textarea' ? (
        <Textarea {...common} maxLength={1000} />
      ) : field.type === 'file' ? (
        <Input
          id={id}
          name={field.key}
          type="file"
          accept="application/pdf,.pdf"
          className="h-auto py-2"
          required={!field.optional}
        />
      ) : (
        <Input
          {...common}
          type={field.type ?? 'text'}
          min={field.min}
          max={field.max}
          step={field.step}
          maxLength={200}
          autoComplete="off"
        />
      )}
    </div>
  );
}
function ActionDialog({
  action,
  primary = false,
}: {
  action: BillingAction;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(
      null,
    );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values: Record<string, string> = {};
    let file: { name: string; size: number; type: string } | undefined;
    for (const [key, value] of new FormData(event.currentTarget).entries()) {
      if (typeof value === 'string') values[key] = value;
      else if (value.name)
        file = { name: value.name, size: value.size, type: value.type };
    }
    const result = reviewBillingAction(action, values, file);
    setFeedback({
      error: result.error !== null,
      text: result.error ?? result.message,
    });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        setFeedback(null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant={primary ? 'default' : 'outline'}
          className="h-auto min-h-10 whitespace-normal text-left"
        >
          {action.label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{action.label}</DialogTitle>
        <DialogDescription>{action.description}</DialogDescription>
        {action.target && (
          <p className="mt-3 break-words rounded-lg border border-border p-3 text-sm font-semibold">
            {action.target}
          </p>
        )}
        <p className="svc-note">
          Fictional development preview. No payment, invoice, claim, PDF or
          upload is created. Use example information only.
        </p>
        {action.deferred ? (
          <DialogFooter>
            <DialogClose asChild>
              <Button>Close</Button>
            </DialogClose>
          </DialogFooter>
        ) : (
          <form
            className="mt-5"
            onSubmit={submit}
            onChange={() => setFeedback(null)}
          >
            <div className="svc-form">
              {action.fields.map((f) => (
                <PreviewField key={f.key} field={f} />
              ))}
            </div>
            {feedback && (
              <p
                role={feedback.error ? 'alert' : 'status'}
                className={`svc-note${feedback.error ? ' svc-error' : ''}`}
              >
                {feedback.text}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Cancel</Button>
              </DialogClose>
              <Button type="submit">Review preview</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
function RecordDetails({ row, href }: { row: BillingRow; href: Href }) {
  return (
    <Card
      id="billing-record-details"
      className="cl-panel svc-detail bill-detail"
    >
      <div className="cl-panel-head">
        <div>
          <p className="cl-kicker">Selected record · {row.id}</p>
          <h2>{row.title}</h2>
          {row.subtitle && <p>{row.subtitle}</p>}
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={href({ item: null })}>Close details</Link>
        </Button>
      </div>
      <div className="mb-4">
        <Badge tone={billingTone(row.status)}>{row.status}</Badge>
      </div>
      <dl className="cl-details">
        {row.details.map((d, i) => (
          <div key={i}>
            <dt>{d.label}</dt>
            <dd>{d.value}</dd>
          </div>
        ))}
      </dl>
      {row.lines && (
        <section className="bill-section" aria-label="Invoice line items">
          <h3>Invoice line items</h3>
          <div className="bill-lines">
            <div className="bill-line bill-line-heading">
              <span>Description / source</span>
              <span>Qty</span>
              <span>Unit price</span>
              <span>Amount</span>
            </div>
            {row.lines.map((l) => (
              <div className="bill-line" key={l.id}>
                <div>
                  <strong>{l.description}</strong>
                  <small>
                    {l.source} · {l.sourceId}
                  </small>
                </div>
                <span data-label="Qty">{l.quantity}</span>
                <span data-label="Unit price">{money(l.unitPaise)}</span>
                <strong data-label="Amount">
                  {money(l.quantity * l.unitPaise)}
                </strong>
              </div>
            ))}
          </div>
          <dl className="bill-totals">
            {row.totals?.map((d) => (
              <div key={d.label}>
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {row.receipt && (
        <section
          className="bill-section bill-receipt"
          aria-label="Fictional receipt"
        >
          <div className="bill-receipt-title">
            <Receipt className="size-5 text-primary" />
            <h3>Receipt preview</h3>
            <Badge tone="neutral">Fictional · not issued</Badge>
          </div>
          <dl className="cl-details">
            {row.receipt.map((d) => (
              <div key={d.label}>
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {row.history && (
        <section className="bill-section" aria-label="Invoice history">
          <h3>Invoice history</h3>
          <ul className="cl-history">
            {row.history.map((d, i) => (
              <li key={i}>
                <strong>{d.label}</strong>
                <p>{d.value}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {row.actions.length > 0 && (
        <div className="cl-actions svc-actions">
          {row.actions.map((a, i) => (
            <ActionDialog
              key={a.id}
              action={a}
              primary={i === 0 && !a.deferred}
            />
          ))}
        </div>
      )}
    </Card>
  );
}
function Records({ state, href }: { state: BillingState; href: Href }) {
  const summary = state.role === 'HOSPITAL_ADMIN';
  const columns: DataColumn<BillingRow>[] = [
    {
      key: 'identity',
      header: summary
        ? 'Status group'
        : state.tab.id === 'invoices'
          ? 'Invoice / patient'
          : 'Reference',
      cell: (r) => (
        <div className="cl-identity">
          <span className="cl-row-icon">
            <Receipt />
          </span>
          <div className="min-w-0">
            <strong>{r.title}</strong>
            {r.subtitle && <small>{r.subtitle}</small>}
          </div>
        </div>
      ),
    },
    ...state.tab.columns.map((header, i) => ({
      key: `col-${i}`,
      header,
      cell: (r: BillingRow) => r.values[i],
    })),
    {
      key: 'status',
      header: 'Status',
      cell: (r) => <Badge tone={billingTone(r.status)}>{r.status}</Badge>,
    },
    ...(!summary
      ? [
          {
            key: 'open',
            header: 'Details',
            cell: (r: BillingRow) => (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={`${href({ item: r.id })}#billing-record-details`}
                  aria-label={`View ${r.title}`}
                >
                  View
                </Link>
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <div className="cl-table svc-table bill-table">
        <DataTable
          rows={state.rows}
          columns={columns}
          rowKey={(r) => r.id}
          caption={state.tab.title}
        />
      </div>
      <div className="cl-record-cards bill-record-cards">
        {state.rows.map((r) => (
          <article key={r.id} className="cl-record">
            <div className="cl-record-head">
              <div>
                <strong>{r.title}</strong>
                {r.subtitle && <small>{r.subtitle}</small>}
              </div>
              <Badge tone={billingTone(r.status)}>{r.status}</Badge>
            </div>
            <dl className="svc-mobile-values">
              {state.tab.columns.map((c, i) => (
                <div key={c}>
                  <dt>{c}</dt>
                  <dd>{r.values[i]}</dd>
                </div>
              ))}
            </dl>
            {!summary && (
              <Button asChild variant="outline" className="w-full" size="sm">
                <Link
                  href={`${href({ item: r.id })}#billing-record-details`}
                  aria-label={`View ${r.title}`}
                >
                  View details
                </Link>
              </Button>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
export function BillingWorkspace({
  state,
  userName,
  hospitalName,
}: {
  state: BillingState;
  userName: string;
  hospitalName?: string;
}) {
  const summary = state.role === 'HOSPITAL_ADMIN';
  const href: Href = (changes = {}, reset = false) => {
    const p = new URLSearchParams({ preview: state.role, tab: state.tab.id });
    if (!reset) {
      if (state.q) p.set('q', state.q);
      if (state.category) p.set('category', state.category);
      if (state.status) p.set('status', state.status);
      if (state.page > 1) p.set('page', String(state.page));
      if (state.selected) p.set('item', state.selected.id);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') p.delete(key);
      else p.set(key, String(value));
    }
    return `${state.route}?${p.toString()}`;
  };
  const metricIcons = [Wallet, CircleDollarSign, FileText, ShieldCheck];
  return (
    <AppShell
      user={{ name: userName, role: state.role }}
      hospitalName={hospitalName}
      currentPath={state.route}
      preview
      previewNavigation
    >
      <div className="cl-content svc-content bill-content">
        <div className="cl-preview">
          <div>
            <Info />
            <div>
              <strong>Development preview · 9 December 2026</strong>
              <small>
                Fictional figures only. No signed-in session or real financial
                transactions.
              </small>
            </div>
          </div>
          <Link href={`/dashboard?preview=${state.role}`}>
            <ArrowLeft />
            Dashboard
          </Link>
        </div>
        <PageHeader
          title={
            summary
              ? 'Hospital billing summary'
              : 'Billing, Payments & Insurance'
          }
          description={
            summary
              ? 'Monitor aggregate billing totals and configuration without patient-level financial access.'
              : 'Review visit invoices, payment history and authorized financial operations.'
          }
          icon={Receipt}
        />
        <div className="cl-metrics bill-metrics">
          {state.metrics.map((m, i) => {
            const Icon = metricIcons[i];
            return (
              <Card key={m.label} className="cl-metric">
                <span className="cl-metric-icon">
                  <Icon />
                </span>
                <div>
                  <p>{m.label}</p>
                  <strong>{m.value}</strong>
                  <small>{m.detail}</small>
                </div>
              </Card>
            );
          })}
        </div>
        <div className="bill-safety">
          <ShieldCheck className="size-5 shrink-0 text-primary" />
          <div>
            <strong>Test-mode payments only</strong>
            <p>
              Stripe and Razorpay are not connected. Online checkout is
              unavailable in Phase 1 and will require connectivity. No real
              money is collected.
            </p>
          </div>
          {summary && (
            <Button asChild variant="outline">
              <Link href="/hospital-admin?preview=HOSPITAL_ADMIN&tab=billing">
                Billing configuration
              </Link>
            </Button>
          )}
        </div>
        <nav className="cl-tabs svc-tabs" aria-label="Billing sections">
          {state.tabs.map((t) => (
            <Link
              key={t.id}
              href={href({ tab: t.id }, true)}
              aria-current={state.tab.id === t.id ? 'page' : undefined}
            >
              {t.label}
              <span>{t.count}</span>
            </Link>
          ))}
        </nav>
        <Card className="cl-panel">
          <div className="cl-panel-head">
            <div>
              <h2>{state.tab.title}</h2>
              <p>{state.tab.description}</p>
            </div>
            <div className="svc-actions">
              {state.tab.actions.map((a, i) => (
                <ActionDialog
                  key={a.id}
                  action={a}
                  primary={i === 0 && !a.deferred}
                />
              ))}
            </div>
          </div>
          <form
            key={`${state.tab.id}-${state.q}-${state.status}-${state.category}`}
            className="cl-filters"
            action={state.route}
            method="get"
          >
            <input type="hidden" name="preview" value={state.role} />
            <input type="hidden" name="tab" value={state.tab.id} />
            <div className="cl-filter-item cl-search">
              <Label htmlFor="bill-search">Search records</Label>
              <div className="relative">
                <Search />
                <Input
                  id="bill-search"
                  name="q"
                  type="search"
                  defaultValue={state.q}
                  placeholder={
                    summary
                      ? 'Search status groups…'
                      : 'Invoice, patient or reference…'
                  }
                  maxLength={100}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="cl-filter-item">
              <Label htmlFor="bill-status">Status</Label>
              <Select
                id="bill-status"
                name="status"
                defaultValue={state.status}
              >
                <option value="">All statuses</option>
                {state.statuses.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </div>
            <div className="cl-filter-item">
              <Label htmlFor="bill-category">Category</Label>
              <Select
                id="bill-category"
                name="category"
                defaultValue={state.category}
              >
                <option value="">All categories</option>
                {state.categories.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </div>
            <div className="cl-filter-buttons">
              <Button type="submit">Apply</Button>
              <Button asChild variant="outline">
                <Link href={href({}, true)}>Reset</Link>
              </Button>
            </div>
          </form>
          {state.state === 'loading' ? (
            <LoadingState />
          ) : state.state === 'error' ? (
            <ErrorState
              description="Simulated unavailable billing preview."
              onRetry={() => {
                window.location.href = href();
              }}
            />
          ) : state.state === 'empty' || !state.rows.length ? (
            <EmptyState
              title="No records to display"
              description="There are no matching records in the fictional snapshot."
            />
          ) : (
            <>
              <Records state={state} href={href} />
              <nav className="cl-pagination" aria-label="Billing pagination">
                <span>
                  Showing {(state.page - 1) * state.pageSize + 1}–
                  {Math.min(state.page * state.pageSize, state.total)} of{' '}
                  {state.total}
                </span>
                <div>
                  {state.page > 1 ? (
                    <Button asChild size="icon" variant="outline">
                      <Link
                        href={href({ page: state.page - 1, item: null })}
                        aria-label="Previous page"
                      >
                        <ChevronLeft />
                      </Link>
                    </Button>
                  ) : (
                    <Button
                      size="icon"
                      variant="outline"
                      disabled
                      aria-label="Previous page"
                    >
                      <ChevronLeft />
                    </Button>
                  )}
                  <span>
                    {state.page} / {state.pageCount}
                  </span>
                  {state.page < state.pageCount ? (
                    <Button asChild size="icon" variant="outline">
                      <Link
                        href={href({ page: state.page + 1, item: null })}
                        aria-label="Next page"
                      >
                        <ChevronRight />
                      </Link>
                    </Button>
                  ) : (
                    <Button
                      size="icon"
                      variant="outline"
                      disabled
                      aria-label="Next page"
                    >
                      <ChevronRight />
                    </Button>
                  )}
                </div>
              </nav>
            </>
          )}
        </Card>
        {state.selected && !state.state && (
          <RecordDetails row={state.selected} href={href} />
        )}
        <div className="cl-bottom">
          <p>
            <strong>Financial integrity</strong>
            <br />
            Amounts derive from shared invoice lines and recorded cash. Drafts
            are not collectible; claims and unsuccessful payment attempts never
            reduce balances.
          </p>
          <div>
            <p className="flex items-center gap-2">
              <ClipboardList className="size-4" />
              Preview states
            </p>
            <nav className="cl-state-links" aria-label="Preview states">
              {['', 'loading', 'empty', 'error'].map((s) => (
                <Link
                  key={s || 'normal'}
                  href={href({ state: s || null, item: null })}
                  aria-current={state.state === s ? 'page' : undefined}
                >
                  {s || 'Normal'}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
