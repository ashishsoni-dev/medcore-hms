'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FlaskConical,
  Info,
  Package,
  Pill,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  serviceTone,
  type ServiceAction,
  type ServiceField,
  type ServiceRow,
  type ServiceState,
} from '../../constants/service-preview';
import { reviewServiceAction } from '../../lib/service-validation';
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
function Field({ field }: { field: ServiceField }) {
  const id = useId(),
    common = {
      id,
      name: field.key,
      required: !field.optional,
      defaultValue: field.value ?? '',
    };
  return (
    <div
      className={
        field.type === 'textarea' || field.type === 'file'
          ? 'svc-full'
          : 'min-w-0'
      }
    >
      <Label htmlFor={id}>
        {field.label}
        {field.optional ? ' (optional)' : ''}
      </Label>
      {field.type === 'select' ? (
        <Select {...common}>
          <option value="">Select an option</option>
          {field.options?.map((v) => (
            <option key={v} value={v}>
              {v}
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
          step={field.step}
          min={field.min}
          maxLength={200}
          autoComplete="off"
        />
      )}
    </div>
  );
}
function ActionDialog({
  action,
  target,
  primary = false,
}: {
  action: ServiceAction;
  target?: string;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(
      null,
    );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget),
      values: Record<string, string> = {};
    let file: { name: string; size: number; type: string } | undefined;
    for (const [key, value] of data.entries()) {
      if (typeof value === 'string') values[key] = value;
      else file = { name: value.name, size: value.size, type: value.type };
    }
    const result = reviewServiceAction(action, values, file);
    setFeedback(
      result.error
        ? { error: true, text: result.error }
        : {
            error: false,
            text: `${result.message ? result.message + ' ' : ''}Preview reviewed. Nothing was saved, uploaded, released, reserved or billed.`,
          },
    );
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
          {primary && <Plus />}
          {action.label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{action.label}</DialogTitle>
        <DialogDescription>{action.description}</DialogDescription>
        {target && (
          <p className="mt-3 break-words rounded-lg border border-border p-3 text-sm font-semibold">
            {target}
          </p>
        )}
        <p className="svc-note">
          Development preview · No actual data changes. The live workflow is
          scheduled for Phase 3.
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
                <Field key={f.key} field={f} />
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
function ResultDetails({ row }: { row: ServiceRow }) {
  if (!row.results?.length) return null;
  return (
    <div className="svc-results">
      <h3 className="mb-3 font-semibold">Test results</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        Illustrative result values and adult ranges only, not clinical guidance.
      </p>
      <div className="svc-result-grid">
        {row.results.map((r, i) => (
          <div key={i} className="svc-result">
            <div>
              <strong>{r.name}</strong>
              <small>
                Demo range: {r.range} {r.unit}
              </small>
            </div>
            <div>
              <strong>
                {r.value}
                {r.value === 'Not entered' ? '' : ` ${r.unit}`}
              </strong>
              <Badge tone={serviceTone(r.flag)}>{r.flag}</Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
function RecordDetails({ row, href }: { row: ServiceRow; href: Href }) {
  return (
    <Card id="service-record-details" className="cl-panel svc-detail">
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
        <Badge tone={serviceTone(row.status)}>{row.status}</Badge>
      </div>
      <dl className="cl-details">
        {row.details.map((d, i) => (
          <div key={i}>
            <dt>{d.label}</dt>
            <dd>{d.value}</dd>
          </div>
        ))}
      </dl>
      <ResultDetails row={row} />
      {row.actions.length > 0 && (
        <div className="cl-actions svc-actions">
          {row.actions.map((a, i) => (
            <ActionDialog
              key={a.id}
              action={a}
              target={row.id}
              primary={i === 0 && !a.deferred}
            />
          ))}
        </div>
      )}
    </Card>
  );
}
function Records({ state, href }: { state: ServiceState; href: Href }) {
  const columns: DataColumn<ServiceRow>[] = [
    {
      key: 'identity',
      header:
        state.route === '/laboratory' ? 'Test / order' : 'Medicine / reference',
      cell: (r) => (
        <div className="cl-identity">
          <span className="cl-row-icon">
            {state.route === '/laboratory' ? <FlaskConical /> : <Package />}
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
      cell: (r: ServiceRow) => r.values[i],
    })),
    {
      key: 'status',
      header: 'Status',
      cell: (r) => <Badge tone={serviceTone(r.status)}>{r.status}</Badge>,
    },
    {
      key: 'open',
      header: 'Details',
      cell: (r) => (
        <Button asChild variant="outline" size="sm">
          <Link
            href={`${href({ item: r.id })}#service-record-details`}
            aria-label={`View ${r.title} ${r.id}`}
          >
            View
          </Link>
        </Button>
      ),
    },
  ];
  return (
    <>
      <div className="cl-table svc-table">
        <DataTable
          rows={state.rows}
          columns={columns}
          rowKey={(r) => r.id}
          caption={state.tab.title}
        />
      </div>
      <div className="cl-record-cards">
        {state.rows.map((r) => (
          <article key={r.id} className="cl-record">
            <div className="cl-record-head">
              <div>
                <strong>{r.title}</strong>
                {r.subtitle && <small>{r.subtitle}</small>}
              </div>
              <Badge tone={serviceTone(r.status)}>{r.status}</Badge>
            </div>
            <dl className="svc-mobile-values">
              {state.tab.columns.map((c, i) => (
                <div key={c}>
                  <dt>{c}</dt>
                  <dd>{r.values[i]}</dd>
                </div>
              ))}
            </dl>
            <Button asChild variant="outline" className="w-full" size="sm">
              <Link
                href={`${href({ item: r.id })}#service-record-details`}
                aria-label={`View ${r.title} ${r.id}`}
              >
                View details
              </Link>
            </Button>
          </article>
        ))}
      </div>
    </>
  );
}
export function ServiceWorkspace({
  state,
  userName,
  hospitalName,
}: {
  state: ServiceState;
  userName: string;
  hospitalName?: string;
}) {
  const lab = state.route === '/laboratory',
    Icon = lab ? FlaskConical : Pill;
  const href: Href = (changes = {}, reset = false) => {
    const p = new URLSearchParams({ preview: state.role, tab: state.tab.id });
    if (state.senior) p.set('review', 'senior');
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
  return (
    <AppShell
      user={{ name: userName, role: state.role }}
      hospitalName={hospitalName}
      currentPath={state.route}
      preview
      previewNavigation
    >
      <div className="cl-content svc-content">
        <div className="cl-preview">
          <div>
            <Info />
            <div>
              <strong>Development preview · 9 December 2026</strong>
              <small>
                Fictional data only. No signed-in session, stock transaction or
                report release.
              </small>
            </div>
          </div>
          <Link href={`/dashboard?preview=${state.role}`}>
            <ArrowLeft />
            Dashboard
          </Link>
        </div>
        <PageHeader
          title={lab ? 'Laboratory Management' : 'Pharmacy Management'}
          description={
            lab
              ? 'Manage test orders, sample tracking, structured results and authorized review.'
              : 'Manage inventory, batch availability, stock alerts and prescription fulfillment.'
          }
          icon={Icon}
        />
        <div className="cl-metrics">
          {state.metrics.map((m) => (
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
          ))}
        </div>
        {lab && (
          <Card className="svc-permission">
            <div>
              <ShieldCheck className="size-5 text-primary" />
              <div>
                <strong>
                  {state.senior
                    ? 'Senior review scenario'
                    : 'Standard technician scenario'}
                </strong>
                <p>
                  Development-only role simulation; this control grants no real
                  permission.
                </p>
              </div>
            </div>
            <Button asChild variant="outline">
              <Link
                href={href({
                  review: state.senior ? null : 'senior',
                  item: null,
                })}
              >
                {state.senior ? 'Standard preview' : 'Senior review preview'}
              </Link>
            </Button>
          </Card>
        )}
        <nav
          className="cl-tabs svc-tabs"
          aria-label={lab ? 'Laboratory sections' : 'Pharmacy sections'}
        >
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
                  primary={i === state.tab.actions.length - 1}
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
            {state.senior && (
              <input type="hidden" name="review" value="senior" />
            )}
            <div className="cl-filter-item cl-search">
              <Label htmlFor="svc-search">Search records</Label>
              <div className="relative">
                <Search />
                <Input
                  id="svc-search"
                  name="q"
                  type="search"
                  defaultValue={state.q}
                  placeholder={
                    lab
                      ? 'Order, test or patient…'
                      : 'Medicine, batch or prescription…'
                  }
                  maxLength={100}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="cl-filter-item">
              <Label htmlFor="svc-status">Status</Label>
              <Select id="svc-status" name="status" defaultValue={state.status}>
                <option value="">All statuses</option>
                {state.statuses.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </div>
            <div className="cl-filter-item">
              <Label htmlFor="svc-category">Category</Label>
              <Select
                id="svc-category"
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
              description="Simulated unavailable preview."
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
              <div className="cl-pagination">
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
              </div>
            </>
          )}
        </Card>
        {state.selected && !state.state && (
          <RecordDetails row={state.selected} href={href} />
        )}
        <div className="cl-bottom">
          <p>
            <strong>{lab ? 'Release control' : 'Stock safety'}</strong>
            <br />
            {lab
              ? 'Only approved reports are released to patients. All ranges are illustrative.'
              : 'Expired and quarantined batches are excluded from dispensing; no quantities are changed by previews.'}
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
