'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowLeft,
  BedDouble,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileText,
  Info,
  Search,
  Stethoscope,
  UserRound,
  X,
} from 'lucide-react';
import type {
  CareAction,
  CareField,
  CareRow,
  CareState,
  Detail,
} from '../../constants/care-preview';
import { reviewCareAction } from '../../lib/care-validation';
import { AppShell } from '../shared/app-shell';
import { DataTable, type DataColumn } from '../shared/data-table';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge, type BadgeTone } from '../ui/badge';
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
const tone = (s: string): BadgeTone =>
  ['Available', 'Released', 'Completed', 'Recorded', 'Active'].includes(s)
    ? 'success'
    : ['Occupied', 'In progress', 'Issued'].includes(s)
      ? 'info'
      : ['Pending', 'Review required'].includes(s)
        ? 'warning'
        : 'neutral';

function FieldControl({ field }: { field: CareField }) {
  const id = useId();
  const common = {
    id,
    name: field.key,
    required: !field.optional,
    defaultValue: field.value ?? '',
  };
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>
        {field.label}
        {field.optional ? ' (optional)' : ''}
      </Label>
      {field.type === 'select' ? (
        <Select {...common}>
          <option value="">
            {field.optional ? 'None' : 'Select an option'}
          </option>
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : field.type === 'textarea' ? (
        <Textarea {...common} maxLength={field.maxLength ?? 2000} />
      ) : field.type === 'file' ? (
        <Input
          id={id}
          name={field.key}
          type="file"
          required
          accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
          className="h-auto py-2"
        />
      ) : (
        <Input
          {...common}
          type={field.type ?? 'text'}
          min={field.min}
          max={field.max}
          step={field.step}
          maxLength={field.maxLength ?? 200}
          autoComplete="off"
        />
      )}
    </div>
  );
}
function ReviewDialog({
  action,
  target,
  primary = false,
}: {
  action: CareAction;
  target?: string;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [feedback, setFeedback] = useState<{
      error: boolean;
      message: string;
    } | null>(null);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      values: Record<string, string> = {};
    let file: { name: string; size: number; type: string } | undefined;
    for (const [key, value] of data.entries()) {
      if (typeof value === 'string') values[key] = value;
      else file = { name: value.name, size: value.size, type: value.type };
    }
    const error = reviewCareAction(action, values, file);
    setFeedback(
      error
        ? { error: true, message: error }
        : {
            error: false,
            message:
              'Preview reviewed. No record, file, charge or prescription was created or changed. Live validation and persistence are scheduled for the functional phase.',
          },
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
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
        {target && <p className="care-dialog-target">Selected: {target}</p>}
        <p className="care-preview-note">
          Development preview · Fictional data only. Nothing is submitted or
          stored.
        </p>
        {action.deferred ? (
          <DialogFooter>
            <DialogClose asChild>
              <Button>Close</Button>
            </DialogClose>
          </DialogFooter>
        ) : (
          <form
            className="mt-5 space-y-4"
            onSubmit={submit}
            onChange={() => setFeedback(null)}
          >
            {action.fields.length > 0 && (
              <div className="care-form-grid">
                {action.fields.map((field) => (
                  <div
                    key={field.key}
                    className={
                      field.type === 'textarea' || field.type === 'file'
                        ? 'care-full-field'
                        : ''
                    }
                  >
                    <FieldControl field={field} />
                  </div>
                ))}
              </div>
            )}
            {feedback && (
              <p
                role={feedback.error ? 'alert' : 'status'}
                className={
                  feedback.error
                    ? 'care-feedback care-feedback-error'
                    : 'care-feedback'
                }
              >
                {feedback.message}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Close</Button>
              </DialogClose>
              <Button type="submit">Review preview</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
function Details({ details }: { details: Detail[] }) {
  return (
    <dl className="cl-details care-details">
      {details.map((d, i) => (
        <div key={`${d.label}-${i}`}>
          <dt>{d.label}</dt>
          <dd>{d.value}</dd>
        </div>
      ))}
    </dl>
  );
}
function VitalStrip({
  context,
}: {
  context: NonNullable<CareState['context']>;
}) {
  return (
    <Card className="care-vital-panel">
      <div className="care-vital-head">
        <div>
          <Activity aria-hidden="true" />
          <h2>Latest recorded vitals</h2>
        </div>
        <small>{context.vitalsAt}</small>
      </div>
      {context.vitals.length ? (
        <dl className="care-vitals">
          {context.vitals.map((v) => (
            <div key={v.label}>
              <dt>{v.label}</dt>
              <dd>{v.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <EmptyState
          title="No observation recorded"
          description="The authorized observation history will appear here."
        />
      )}
    </Card>
  );
}
function RecordContext({ state, href }: { state: CareState; href: Href }) {
  const c = state.context;
  return (
    <>
      <Card className="cl-panel care-record-context">
        <form
          action={state.route}
          method="get"
          key={`${state.recordId}-${state.tab.id}-${state.patientFilter}`}
        >
          <input name="preview" type="hidden" value={state.role} />
          <input name="tab" type="hidden" value={state.tab.id} />
          {state.patientFilter && (
            <input name="patient" type="hidden" value={state.patientFilter} />
          )}
          <div className="care-record-picker">
            <div>
              <Label htmlFor="care-record">Authorized encounter</Label>
              <Select
                id="care-record"
                name="record"
                defaultValue={state.recordId}
                required
              >
                <option value="" disabled>
                  Select an encounter
                </option>
                {state.recordOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="submit" disabled={!state.recordOptions.length}>
              Open encounter
            </Button>
            {state.patientFilter && (
              <Button asChild variant="outline">
                <Link
                  href={href({ patient: null, record: null, item: null }, true)}
                >
                  All patients
                </Link>
              </Button>
            )}
          </div>
        </form>
        {c ? (
          <div className="care-identity-band">
            <div className="care-person">
              <span className="care-person-icon">
                <UserRound aria-hidden="true" />
              </span>
              <div>
                <h2>{c.name}</h2>
                <p>
                  {c.id} · {c.ageSex}
                </p>
              </div>
            </div>
            <dl>
              <div>
                <dt>Encounter / appointment</dt>
                <dd>
                  {c.recordId} · {c.appointment}
                </dd>
              </div>
              <div>
                <dt>Attending doctor</dt>
                <dd>{c.doctor}</dd>
              </div>
            </dl>
            <div className="care-context-status">
              <Badge tone={tone(c.status)}>{c.status}</Badge>
              <Badge tone="warning">Allergies: {c.allergy}</Badge>
              {state.role === 'DOCTOR' && c.status === 'In progress' && (
                <Button asChild variant="outline" size="sm">
                  <Link
                    href={`/appointments?preview=DOCTOR&date=${c.date}&record=${c.appointment}`}
                  >
                    Review completion
                    <ChevronRight />
                  </Link>
                </Button>
              )}
            </div>
          </div>
        ) : (
          <EmptyState
            title="No encounter selected"
            description="Choose an authorized record. An unknown or unassigned encounter is not displayed."
          />
        )}
      </Card>
      {c && <VitalStrip context={c} />}
    </>
  );
}
function Directory({ state, href }: { state: CareState; href: Href }) {
  const recordSelect =
    state.route === '/medical-records' && state.tab.id === 'summary';
  const selectHref = (r: CareRow) =>
    recordSelect ? href({ record: r.id, item: null }) : href({ item: r.id });
  const selected = (r: CareRow) =>
    recordSelect ? state.recordId === r.id : state.selected?.id === r.id;
  const columns: DataColumn<CareRow>[] = [
    {
      key: 'identity',
      header: 'Record',
      cell: (r) => (
        <div className="cl-identity">
          <span className="cl-row-icon">
            <FileText aria-hidden="true" />
          </span>
          <div>
            <strong>{r.title}</strong>
            {r.subtitle && <small>{r.subtitle}</small>}
          </div>
        </div>
      ),
    },
    ...state.tab.columns.map((label, i) => ({
      key: `field-${i}`,
      header: label,
      cell: (r: CareRow) => r.values[i],
    })),
    {
      key: 'status',
      header: 'Status',
      cell: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge>,
    },
    {
      key: 'details',
      header: 'Details',
      cell: (r) => (
        <Button
          asChild
          size="sm"
          variant={selected(r) ? 'secondary' : 'outline'}
        >
          <Link href={selectHref(r)}>
            {recordSelect ? 'Open encounter' : 'View details'}
            <ChevronRight />
          </Link>
        </Button>
      ),
    },
  ];
  if (!state.rows.length)
    return (
      <EmptyState
        title="No matching records"
        description="No entries match this view and your permitted sample scope."
      />
    );
  return (
    <>
      <div className="cl-table care-table">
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
              <Badge tone={tone(r.status)}>{r.status}</Badge>
            </div>
            <dl>
              {state.tab.columns.map((label, i) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{r.values[i]}</dd>
                </div>
              ))}
            </dl>
            <Button
              asChild
              variant={selected(r) ? 'secondary' : 'outline'}
              className="w-full"
            >
              <Link href={selectHref(r)}>
                {recordSelect ? 'Open encounter' : 'View details'}
                <ChevronRight />
              </Link>
            </Button>
          </article>
        ))}
      </div>
    </>
  );
}
function BedGrid({ state, href }: { state: CareState; href: Href }) {
  if (!state.rows.length) return <EmptyState title="No matching beds" />;
  const rooms = [...new Set(state.rows.map((r) => r.group ?? 'Room'))];
  return (
    <div className="care-bed-groups">
      {rooms.map((room) => (
        <section className="care-room" key={room}>
          <h3>{room}</h3>
          <div className="care-beds">
            {state.rows
              .filter((r) => r.group === room)
              .map((r) => (
                <article
                  key={r.id}
                  className={`care-bed care-bed-${r.status.toLowerCase()} ${state.selected?.id === r.id ? 'care-bed-selected' : ''}`}
                >
                  <div className="care-bed-head">
                    <span>
                      <BedDouble aria-hidden="true" />
                      <strong>{r.title}</strong>
                    </span>
                    <Badge tone={tone(r.status)}>{r.status}</Badge>
                  </div>
                  <p>
                    {state.role === 'HOSPITAL_ADMIN'
                      ? 'Daily rate: ' + r.values[2]
                      : r.values[2] === '—'
                        ? r.status === 'Available'
                          ? 'Ready for allocation'
                          : 'No assigned patient shown'
                        : r.values[2]}
                  </p>
                  <Button
                    asChild
                    variant={
                      state.selected?.id === r.id ? 'secondary' : 'outline'
                    }
                    size="sm"
                  >
                    <Link href={href({ item: r.id })}>
                      {r.status === 'Occupied' &&
                      state.role !== 'HOSPITAL_ADMIN'
                        ? 'View patient'
                        : 'View bed'}
                      <ChevronRight />
                    </Link>
                  </Button>
                </article>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
function SelectedDetail({ state, href }: { state: CareState; href: Href }) {
  const r = state.selected!;
  return (
    <Card className="cl-panel care-selected">
      <div className="cl-panel-head">
        <div>
          <p className="cl-kicker">{r.id}</p>
          <h2>{r.title}</h2>
          <p>Selected fictional record</p>
        </div>
        <Button asChild size="icon" variant="outline">
          <Link href={href({ item: null })} aria-label="Close details">
            <X />
          </Link>
        </Button>
      </div>
      <div className="mb-4">
        <Badge tone={tone(r.status)}>{r.status}</Badge>
      </div>
      <Details
        details={
          r.details.length
            ? r.details
            : state.tab.columns.map((label, i) => ({
                label,
                value: r.values[i],
              }))
        }
      />
      <div className="cl-actions care-actions">
        {r.recordHref && (
          <Button asChild variant="secondary">
            <Link href={r.recordHref}>
              Open medical record
              <ChevronRight />
            </Link>
          </Button>
        )}
        {r.actions.map((a, i) => (
          <ReviewDialog
            key={a.id}
            action={a}
            target={r.title}
            primary={i === 0 && !r.recordHref}
          />
        ))}
      </div>
    </Card>
  );
}
export function CareWorkspace({
  state,
  userName,
  hospitalName,
}: {
  state: CareState;
  userName: string;
  hospitalName?: string;
}) {
  const emr = state.route === '/medical-records',
    Icon = emr ? ClipboardList : BedDouble;
  const href: Href = (changes = {}, reset = false) => {
    const q = new URLSearchParams({ preview: state.role, tab: state.tab.id });
    if (state.patientFilter) q.set('patient', state.patientFilter);
    if (state.recordId) q.set('record', state.recordId);
    if (!reset) {
      if (state.q) q.set('q', state.q);
      if (state.status) q.set('status', state.status);
      if (state.group) q.set('group', state.group);
      if (state.page > 1) q.set('page', String(state.page));
      if (state.selected) q.set('item', state.selected.id);
      if (state.mode !== 'ready') q.set('state', state.mode);
    }
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') q.delete(k);
      else q.set(k, String(v));
    }
    return `${state.route}?${q}`;
  };
  const bedView = !emr && state.tab.id === 'beds';
  return (
    <AppShell
      user={{ name: userName, role: state.role }}
      hospitalName={hospitalName}
      currentPath={state.route}
      preview
      previewNavigation
    >
      <div className="cl-content care-content">
        <div className="cl-preview">
          <div>
            <Info aria-hidden="true" />
            <span>
              <strong>Development preview</strong>
              <small>
                Fictional data · 9 Dec 2026, 10:15 IST · No live operations
              </small>
            </span>
          </div>
          <Link href={`/dashboard?preview=${state.role}`}>
            <ArrowLeft aria-hidden="true" />
            Back to dashboard
          </Link>
        </div>
        <PageHeader
          title={emr ? 'EMR & prescriptions' : 'Nursing, wards & beds'}
          description={
            emr
              ? 'Review authorized encounters, observations and append-only clinical documentation.'
              : 'Review permitted facilities, bed occupancy, assigned care and room-charge context.'
          }
          icon={Icon}
        />
        <section className="cl-metrics" aria-label="Snapshot summary">
          {state.metrics.map((metric, i) => {
            const I = [Icon, Activity, CalendarDays, Stethoscope][i];
            return (
              <Card key={metric.label} className="cl-metric">
                <span className="cl-metric-icon">
                  <I aria-hidden="true" />
                </span>
                <div>
                  <p>{metric.label}</p>
                  <strong>{metric.value}</strong>
                  <small>{metric.detail}</small>
                </div>
              </Card>
            );
          })}
        </section>
        {emr && <RecordContext state={state} href={href} />}
        <nav className="cl-tabs" aria-label="Workspace views">
          {state.tabs.map((t) => (
            <Link
              key={t.id}
              href={href({ tab: t.id }, true)}
              aria-current={state.tab.id === t.id ? 'page' : undefined}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        <div
          className={
            bedView && state.selected
              ? 'care-workspace-split'
              : 'care-workspace-stack'
          }
        >
          <Card className="cl-panel">
            <div className="cl-panel-head">
              <div>
                <h2>{state.tab.title}</h2>
                <p>{state.tab.description}</p>
              </div>
              <Badge tone="info">Phase 2 integration</Badge>
            </div>
            <div className="care-toolbar">
              {state.tab.actions.map((a, i) => (
                <ReviewDialog
                  key={a.id}
                  action={a}
                  target={
                    state.context
                      ? `${state.context.name} · ${state.context.recordId}`
                      : undefined
                  }
                  primary={i === 0}
                />
              ))}
            </div>
            <form
              className="cl-filters"
              method="get"
              action={state.route}
              key={`${state.tab.id}-${state.recordId}-${state.q}-${state.status}-${state.group}`}
            >
              <input type="hidden" name="preview" value={state.role} />
              <input type="hidden" name="tab" value={state.tab.id} />
              {state.recordId && (
                <input type="hidden" name="record" value={state.recordId} />
              )}{' '}
              {state.patientFilter && (
                <input
                  type="hidden"
                  name="patient"
                  value={state.patientFilter}
                />
              )}
              <div className="cl-search">
                <Search aria-hidden="true" />
                <Input
                  type="search"
                  name="q"
                  aria-label="Search permitted records"
                  placeholder={
                    bedView
                      ? 'Search bed or room…'
                      : 'Search authorized records…'
                  }
                  defaultValue={state.q}
                  maxLength={120}
                  className="pl-9"
                />
              </div>
              {state.groups.length > 0 && (
                <div className="cl-filter-item">
                  <Label htmlFor="care-group">Room</Label>
                  <Select
                    id="care-group"
                    name="group"
                    defaultValue={state.group}
                  >
                    <option value="">All rooms</option>
                    {state.groups.map((g) => (
                      <option key={g}>{g}</option>
                    ))}
                  </Select>
                </div>
              )}
              {state.statuses.length > 1 && (
                <div className="cl-filter-item">
                  <Label htmlFor="care-status">Status</Label>
                  <Select
                    id="care-status"
                    name="status"
                    defaultValue={state.status}
                  >
                    <option value="">All statuses</option>
                    {state.statuses.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </Select>
                </div>
              )}
              <div className="cl-filter-buttons">
                <Button type="submit">Apply filters</Button>
                <Button asChild variant="outline">
                  <Link href={href({}, true)}>Reset</Link>
                </Button>
              </div>
            </form>
            {state.mode === 'loading' ? (
              <LoadingState />
            ) : state.mode === 'empty' ? (
              <EmptyState title="Preview empty state" />
            ) : state.mode === 'error' ? (
              <>
                <ErrorState
                  title="Preview error state"
                  description="This is an illustrative loading failure. No data was changed."
                />
                <Button asChild variant="outline" className="mt-3">
                  <Link href={href({ state: null })}>Retry</Link>
                </Button>
              </>
            ) : (
              <>
                {bedView ? (
                  <BedGrid state={state} href={href} />
                ) : (
                  <Directory state={state} href={href} />
                )}
                <div className="cl-pagination">
                  <p aria-live="polite">
                    Showing{' '}
                    {state.total ? (state.page - 1) * state.size + 1 : 0}–
                    {Math.min(state.page * state.size, state.total)} of{' '}
                    {state.total} records
                  </p>
                  <div>
                    <Button
                      asChild={state.page > 1}
                      size="icon"
                      variant="outline"
                      disabled={state.page === 1}
                      aria-label="Previous page"
                    >
                      {state.page > 1 ? (
                        <Link
                          href={href({ page: state.page - 1, item: null })}
                          aria-label="Previous page"
                        >
                          <ChevronLeft />
                        </Link>
                      ) : (
                        <ChevronLeft />
                      )}
                    </Button>
                    <span>
                      {state.page} / {state.pageCount}
                    </span>
                    <Button
                      asChild={state.page < state.pageCount}
                      size="icon"
                      variant="outline"
                      disabled={state.page >= state.pageCount}
                      aria-label="Next page"
                    >
                      {state.page < state.pageCount ? (
                        <Link
                          href={href({ page: state.page + 1, item: null })}
                          aria-label="Next page"
                        >
                          <ChevronRight />
                        </Link>
                      ) : (
                        <ChevronRight />
                      )}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Card>
          {state.selected && state.mode === 'ready' && (
            <SelectedDetail state={state} href={href} />
          )}
        </div>
        <footer className="cl-bottom">
          <p>
            <strong>Preview states</strong>
            <br />
            Review accessible loading, empty and error layouts.
          </p>
          <nav className="cl-state-links" aria-label="Preview states">
            {['ready', 'loading', 'empty', 'error'].map((mode) => (
              <Link
                key={mode}
                href={href({ state: mode, item: null })}
                aria-current={state.mode === mode ? 'page' : undefined}
              >
                {mode[0].toUpperCase() + mode.slice(1)}
              </Link>
            ))}
          </nav>
          <p>
            Phase 1 layout only. Backend permissions, clinical validation,
            persistence, PDF generation and room billing will be connected in
            the scheduled functional phases.
          </p>
        </footer>
      </div>
    </AppShell>
  );
}
