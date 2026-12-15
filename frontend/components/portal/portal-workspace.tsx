'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Download,
  FileText,
  FlaskConical,
  HeartPulse,
  Info,
  Pencil,
  Pill,
  Receipt,
  ShieldCheck,
  UserRound,
  Wallet,
} from 'lucide-react';
import {
  portalTabs,
  reviewPortalBooking,
  reviewPortalContact,
  type PortalAction,
  type PortalRow,
  type PortalState,
  type PortalTab,
} from '../../constants/portal-preview';
import { dateLabel } from '../../constants/clinical-preview';
import { money } from '../../constants/billing-preview';
import { AppShell } from '../shared/app-shell';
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
import { Input, Label, Select } from '../ui/input';

const tabIcons = {
  overview: HeartPulse,
  appointments: CalendarDays,
  records: ClipboardList,
  prescriptions: Pill,
  reports: FlaskConical,
  billing: Receipt,
  insurance: ShieldCheck,
  profile: UserRound,
  notifications: Bell,
};
const actionLabels: Record<PortalAction, string> = {
  reschedule: 'Reschedule',
  cancel: 'Cancel appointment',
  document: 'Download document',
  pay: 'Pay online (test)',
  receipt: 'Download receipt',
};
function url(
  tab: PortalTab,
  changes: Record<string, string> = {},
  anchor = '',
) {
  const p = new URLSearchParams({ preview: 'PATIENT', tab });
  Object.entries(changes).forEach(([k, v]) => {
    if (v) p.set(k, v);
  });
  return `/portal?${p.toString()}${anchor}`;
}
function DetailGrid({
  fields,
}: {
  fields: { label: string; value: string }[];
}) {
  return (
    <dl className="po-detail-grid">
      {fields.map((f, i) => (
        <div key={`${f.label}-${i}`}>
          <dt>{f.label}</dt>
          <dd>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
function SectionHead({
  title,
  description,
  tab,
}: {
  title: string;
  description?: string;
  tab?: PortalTab;
}) {
  const Icon = tab ? tabIcons[tab] : FileText;
  return (
    <div className="po-section-head">
      <span className="po-icon">
        <Icon aria-hidden="true" />
      </span>
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {tab && (
        <Link className="po-inline-link" href={url(tab)}>
          View all <ChevronRight aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
function Overview({ state }: { state: PortalState }) {
  const tiles = [
    {
      tab: 'appointments' as const,
      title: 'Book appointment',
      description: `${state.summary.upcoming} upcoming appointments`,
      icon: CalendarDays,
    },
    {
      tab: 'records' as const,
      title: 'Medical records',
      description: `${state.summary.records} released encounters`,
      icon: ClipboardList,
    },
    {
      tab: 'billing' as const,
      title: 'Invoices & payments',
      description: `${money(state.summary.outstanding)} outstanding`,
      icon: Wallet,
    },
    {
      tab: 'insurance' as const,
      title: 'Insurance details',
      description: 'View your claim status',
      icon: ShieldCheck,
    },
  ];
  return (
    <>
      <div className="po-actions">
        {tiles.map((t) => (
          <Link
            key={t.tab}
            href={url(t.tab) + (t.tab === 'appointments' ? '#booking' : '')}
            className="po-action"
          >
            <span className="po-icon">
              <t.icon aria-hidden="true" />
            </span>
            <div>
              <strong>{t.title}</strong>
              <small>{t.description}</small>
            </div>
            <ChevronRight className="po-arrow" aria-hidden="true" />
          </Link>
        ))}
      </div>
      <div className="po-overview-grid">
        <div className="po-stack">
          <Card className="cl-panel">
            <SectionHead title="Upcoming appointment" tab="appointments" />
            {state.next ? (
              <div className="po-highlight">
                <div className="po-calendar-badge">
                  <span>{dateLabel(state.next.date).split(' ')[1]}</span>
                  <strong>{state.next.date.slice(-2)}</strong>
                </div>
                <div>
                  <h3>{state.next.title}</h3>
                  <p>{state.next.description}</p>
                  <small>
                    {state.next.details.find((d) => d.label === 'Time')?.value}
                  </small>
                  <Badge tone={state.next.tone}>{state.next.status}</Badge>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link
                    href={url(
                      'appointments',
                      { record: state.next.id },
                      '#portal-detail',
                    )}
                  >
                    View details
                  </Link>
                </Button>
              </div>
            ) : (
              <EmptyState
                title="No upcoming appointments"
                description="Review the available doctor schedules to plan a visit."
              />
            )}
          </Card>
          <Card className="cl-panel">
            <SectionHead title="Latest invoice" tab="billing" />
            {state.latestInvoice ? (
              <div className="po-highlight">
                <span className="po-icon">
                  <Receipt aria-hidden="true" />
                </span>
                <div>
                  <h3>{state.latestInvoice.id}</h3>
                  <p>
                    {
                      state.latestInvoice.details.find(
                        (d) => d.label === 'Total',
                      )?.value
                    }{' '}
                    total
                  </p>
                  <small>
                    {
                      state.latestInvoice.details.find(
                        (d) => d.label === 'Outstanding',
                      )?.value
                    }{' '}
                    outstanding
                  </small>
                  <Badge tone={state.latestInvoice.tone}>
                    {state.latestInvoice.status}
                  </Badge>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link
                    href={url(
                      'billing',
                      { record: state.latestInvoice.id },
                      '#portal-detail',
                    )}
                  >
                    View invoice
                  </Link>
                </Button>
              </div>
            ) : (
              <EmptyState
                title="No issued invoices"
                description="Issued invoices will appear here."
              />
            )}
          </Card>
        </div>
        <Card className="cl-panel">
          <SectionHead title="Recent medical records" tab="records" />
          <div className="po-list">
            {state.recent.map((r) => (
              <Link
                key={r.id}
                href={url(r.target.tab, { record: r.id }, '#portal-detail')}
                className="po-record-link"
              >
                <span className="po-icon">
                  <FileText aria-hidden="true" />
                </span>
                <div>
                  <strong>{r.title}</strong>
                  <small>{r.description}</small>
                  <small>{dateLabel(r.date)}</small>
                </div>
                <Badge tone={r.tone}>{r.status}</Badge>
                <ChevronRight aria-hidden="true" />
              </Link>
            ))}
          </div>
          <div className="po-other-links">
            <Button asChild variant="outline" size="sm">
              <Link href={url('prescriptions')}>
                Prescriptions ({state.summary.prescriptions})
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={url('reports')}>
                Lab reports ({state.summary.reports})
              </Link>
            </Button>
          </div>
        </Card>
      </div>
    </>
  );
}
function Booking({ state }: { state: PortalState }) {
  const [doctor, setDoctor] = useState(state.doctor);
  const [date, setDate] = useState(state.date);
  const [slot, setSlot] = useState('');
  const [review, setReview] = useState('');
  const changed = doctor !== state.doctor || date !== state.date;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (changed) {
      setReview('Show slots for the selected doctor and date first.');
      return;
    }
    const error = reviewPortalBooking(doctor, date, slot, state.reschedule);
    setReview(
      error ??
        'Slot is available in this fictional snapshot. No appointment has been created or changed.',
    );
  }
  if (state.bookingError)
    return (
      <Card className="cl-panel" id="booking">
        <ErrorState
          title="Appointment unavailable"
          description="This booking cannot be rescheduled in your preview."
        />
        <Button asChild variant="outline" className="mt-3">
          <Link href={url('appointments')}>Return to appointments</Link>
        </Button>
      </Card>
    );
  return (
    <Card className="cl-panel po-booking" id="booking">
      <SectionHead
        title={
          state.reschedule
            ? `Reschedule ${state.reschedule}`
            : 'Find a doctor & book a visit'
        }
        description="Browse the same fictional doctor schedules used by staff. Times are in IST."
      />
      {state.reschedule && (
        <div className="po-info">
          <Info />{' '}
          <span>
            Rescheduling keeps the existing doctor. The original booking will
            not change in this preview.
          </span>
          <Link href={url('appointments')}>Exit reschedule</Link>
        </div>
      )}
      <form action="/portal" method="get" className="po-filter-form">
        <input type="hidden" name="preview" value="PATIENT" />
        <input type="hidden" name="tab" value="appointments" />
        {state.reschedule && (
          <input type="hidden" name="reschedule" value={state.reschedule} />
        )}
        <div>
          <Label htmlFor="po-doctor">Doctor</Label>
          {state.reschedule ? (
            <>
              <Input
                id="po-doctor"
                readOnly
                value={state.doctors.find((d) => d.id === doctor)?.name ?? ''}
              />
              <input type="hidden" name="doctor" value={doctor} />
            </>
          ) : (
            <Select
              name="doctor"
              id="po-doctor"
              value={doctor}
              onChange={(e) => {
                setDoctor(e.target.value);
                setReview('');
              }}
            >
              {state.doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.department}
                </option>
              ))}
            </Select>
          )}
        </div>
        <div>
          <Label htmlFor="po-date">Appointment date</Label>
          <Select
            name="date"
            id="po-date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setReview('');
            }}
          >
            {state.dates.map((d) => (
              <option key={d} value={d}>
                {dateLabel(d)}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit">Show slots</Button>
      </form>
      <form onSubmit={submit} className="po-slot-form">
        <div className="po-slot-heading">
          <strong>Available times · {dateLabel(state.date)}</strong>
          <span>
            {state.doctors.find((d) => d.id === state.doctor)?.fee} consultation
            fee
          </span>
        </div>
        {changed ? (
          <p className="po-note">Select Show slots to refresh availability.</p>
        ) : state.slots.length ? (
          <fieldset className="po-slots">
            <legend className="sr-only">Select an appointment slot</legend>
            {state.slots.map((s) => (
              <label className="po-slot" key={s.id}>
                <input
                  type="radio"
                  name="slot"
                  value={s.id}
                  checked={slot === s.id}
                  onChange={() => {
                    setSlot(s.id);
                    setReview('');
                  }}
                  required
                />
                <span>{s.label}</span>
              </label>
            ))}
          </fieldset>
        ) : (
          <EmptyState
            title="No available times"
            description="Try another date or doctor. Conflicting, elapsed and unavailable slots are excluded."
          />
        )}
        <div className="po-other-links">
          <Button
            type="submit"
            disabled={
              changed || !slot || !state.slots.some((s) => s.id === slot)
            }
          >
            Review {state.reschedule ? 'new time' : 'booking'}
          </Button>
          {review && (
            <p role="status" className="po-note">
              {review}
            </p>
          )}
        </div>
      </form>
    </Card>
  );
}
function ReviewAction({
  action,
  row,
}: {
  action: PortalAction;
  row: PortalRow;
}) {
  const [confirmed, setConfirmed] = useState(false);
  if (action === 'reschedule')
    return (
      <Button asChild variant="outline">
        <Link href={url('appointments', { reschedule: row.id }, '#booking')}>
          Reschedule
        </Link>
      </Button>
    );
  const isPay = action === 'pay',
    isCancel = action === 'cancel';
  const description = isCancel
    ? 'Review cancellation of this fictional booking. No appointment will change.'
    : isPay
      ? 'Test-mode checkout is not connected. Online access and a verified payment provider will be required. No payment will be initiated.'
      : 'Document generation and authorized downloads will be connected in the scheduled implementation phase. No file is currently generated.';
  return (
    <Dialog onOpenChange={() => setConfirmed(false)}>
      <DialogTrigger asChild>
        <Button variant={isPay ? 'default' : 'outline'}>
          {action === 'document' || action === 'receipt' ? <Download /> : null}
          {actionLabels[action]}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{actionLabels[action]}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <div className="po-dialog-record">
          <strong>{row.id}</strong>
          <p>
            {row.title} · {row.status}
          </p>
          {isPay && (
            <p>
              Outstanding:{' '}
              {row.details.find((d) => d.label === 'Outstanding')?.value}
            </p>
          )}
        </div>
        {isPay && (
          <p className="po-note">
            Offline / preview mode: Stripe and Razorpay test checkout are
            unavailable. Never enter real card information.
          </p>
        )}
        {isCancel && confirmed && (
          <p role="status" className="po-info">
            <CheckCircle2 /> Cancellation reviewed only. The booking remains
            unchanged.
          </p>
        )}
        <DialogFooter>
          {isCancel && !confirmed && (
            <Button onClick={() => setConfirmed(true)}>
              Review cancellation
            </Button>
          )}
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function Profile({ state }: { state: PortalState }) {
  const [review, setReview] = useState('');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setReview(
      reviewPortalContact(
        String(f.get('email') ?? ''),
        String(f.get('city') ?? ''),
        String(f.get('mobile') ?? ''),
      ) ?? 'Contact fields reviewed. No changes have been saved.',
    );
  }
  const p = state.profile;
  return (
    <div className="po-overview-grid">
      <Card className="cl-panel">
        <SectionHead
          title="Patient profile"
          description="Identity fields are read-only in self-service."
        />
        <div className="po-person">
          <span className="po-avatar">
            {p.name
              .split(' ')
              .map((w) => w[0])
              .slice(0, 2)
              .join('')}
          </span>
          <div>
            <h3>{p.name}</h3>
            <p>
              {p.id} · {p.hospital}
            </p>
          </div>
        </div>
        <DetailGrid
          fields={[
            { label: 'Date of birth', value: p.dob },
            { label: 'Sex', value: p.sex },
            { label: 'Registered', value: p.registered },
            { label: 'Hospital', value: p.hospital },
            { label: 'Email', value: p.email },
            { label: 'City', value: p.city },
          ]}
        />
      </Card>
      <Card className="cl-panel">
        <SectionHead
          title="Contact information"
          description="Review permitted contact changes using fictional details only. Login credentials are not changed."
        />
        <form onSubmit={submit} className="po-profile-form">
          <div>
            <Label htmlFor="po-email">Contact email (preview)</Label>
            <Input
              id="po-email"
              name="email"
              type="email"
              defaultValue={p.email}
              maxLength={254}
              required
            />
          </div>
          <div>
            <Label htmlFor="po-city">City</Label>
            <Input
              id="po-city"
              name="city"
              defaultValue={p.city}
              maxLength={100}
              required
            />
          </div>
          <div>
            <Label htmlFor="po-mobile">Mobile number (optional)</Label>
            <Input
              id="po-mobile"
              name="mobile"
              type="tel"
              placeholder="Not provided"
              maxLength={16}
            />
          </div>
          <Button type="submit">
            <Pencil />
            Review contact changes
          </Button>
          {review && (
            <p role="status" className="po-note">
              {review}
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}
function Records({ state }: { state: PortalState }) {
  const label = portalTabs.find((t) => t.id === state.tab)!.label;
  const Icon = tabIcons[state.tab];
  const selected = state.selected;
  return (
    <>
      <Card className="cl-panel">
        <SectionHead
          title={
            state.tab === 'notifications' ? 'Recent account activity' : label
          }
          description={
            state.tab === 'notifications'
              ? 'Shared fictional activity from appointments, released records and billing. Manage read status in the notification inbox.'
              : 'Only records belonging to the fictional patient account appear here.'
          }
        />
        {state.tab === 'notifications' && (
          <Button asChild variant="outline">
            <Link href="/notifications?preview=PATIENT">
              <Bell />
              Open notification inbox
            </Link>
          </Button>
        )}
        <form
          className="po-filter-form po-search"
          method="get"
          action="/portal"
        >
          <input type="hidden" name="preview" value="PATIENT" />
          <input type="hidden" name="tab" value={state.tab} />
          <div>
            <Label htmlFor="po-search">Search {label.toLowerCase()}</Label>
            <Input
              id="po-search"
              name="q"
              type="search"
              defaultValue={state.search}
              maxLength={100}
              placeholder="Search reference, title or status"
            />
          </div>
          <Button type="submit">Search</Button>
          <Button asChild variant="outline">
            <Link href={url(state.tab)}>Reset</Link>
          </Button>
        </form>
        {state.rows.length ? (
          <div className="po-list">
            {state.rows.map((r) => (
              <Link
                className="po-record-link"
                aria-current={selected?.id === r.id ? 'true' : undefined}
                key={r.id}
                href={url(
                  state.tab,
                  { q: state.search, page: String(state.page), record: r.id },
                  '#portal-detail',
                )}
              >
                <span className="po-icon">
                  <Icon aria-hidden="true" />
                </span>
                <div>
                  <strong>{r.title}</strong>
                  <small>{r.description}</small>
                  <small>
                    {r.id} · {dateLabel(r.date)}
                  </small>
                </div>
                <Badge tone={r.tone}>{r.status}</Badge>
                <ChevronRight aria-hidden="true" />
              </Link>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No matching records"
            description="Try another search or reset the filter."
          />
        )}
        <div className="cl-pagination">
          <span>{state.count} matching record(s)</span>
          <div>
            {state.page > 1 ? (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={url(state.tab, {
                    q: state.search,
                    page: String(state.page - 1),
                  })}
                >
                  Previous
                </Link>
              </Button>
            ) : (
              <Button disabled size="sm" variant="outline">
                Previous
              </Button>
            )}
            <span>
              {state.page} / {state.pageCount}
            </span>
            {state.page < state.pageCount ? (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={url(state.tab, {
                    q: state.search,
                    page: String(state.page + 1),
                  })}
                >
                  Next
                </Link>
              </Button>
            ) : (
              <Button disabled size="sm" variant="outline">
                Next
              </Button>
            )}
          </div>
        </div>
      </Card>
      {state.unavailable ? (
        <Card className="cl-panel" id="portal-detail">
          <ErrorState
            title="Record unavailable"
            description="This record is unavailable in your preview. Select a record from the list."
          />
        </Card>
      ) : selected ? (
        <Card className="cl-panel po-record-detail" id="portal-detail">
          <SectionHead
            title={`${selected.title} details`}
            description={selected.id}
          />
          <Badge tone={selected.tone}>{selected.status}</Badge>
          <DetailGrid fields={selected.details} />
          {selected.sections?.map((section, i) => (
            <section
              className="po-detail-section"
              key={`${section.title}-${i}`}
            >
              <h3>{section.title}</h3>
              {section.fields.length ? (
                <DetailGrid fields={section.fields} />
              ) : (
                <p className="po-note">No entries recorded.</p>
              )}
            </section>
          ))}
          <div className="po-other-links">
            {selected.actions.map((a) => (
              <ReviewAction
                key={`${selected.id}-${a}`}
                action={a}
                row={selected}
              />
            ))}
            {selected.target && (
              <Button asChild variant="outline">
                <Link
                  href={url(
                    selected.target.tab,
                    { record: selected.target.record },
                    '#portal-detail',
                  )}
                >
                  Open related record <ArrowRight />
                </Link>
              </Button>
            )}
          </div>
        </Card>
      ) : null}
    </>
  );
}
export function PortalWorkspace({ state }: { state: PortalState }) {
  return (
    <AppShell
      user={{ name: state.profile.name, role: 'PATIENT' }}
      hospitalName={state.profile.hospital}
      currentPath="/portal"
      preview
      previewNavigation
    >
      <div className="cl-content po-content">
        <div className="cl-preview">
          <div>
            <Info />
            <div>
              <strong>Development preview · 9 December 2026</strong>
              <small>
                Fictional patient account only. No signed-in session, live
                records or payments.
              </small>
            </div>
          </div>
          <Link href="/dashboard?preview=PATIENT">
            <ArrowLeft /> Dashboard
          </Link>
        </div>
        <PageHeader
          title="Patient Portal"
          description="Manage your own appointments, released records and hospital bills in one place."
          icon={HeartPulse}
          actions={
            <Button asChild variant="outline">
              <Link href={url('profile')}>
                <UserRound />
                My profile
              </Link>
            </Button>
          }
        />
        <nav className="cl-tabs po-tabs" aria-label="Patient portal sections">
          {portalTabs.map((t) => {
            const Icon = tabIcons[t.id];
            return (
              <Link
                href={url(t.id)}
                key={t.id}
                aria-current={state.tab === t.id ? 'page' : undefined}
              >
                <Icon aria-hidden="true" />
                {t.label}
              </Link>
            );
          })}
        </nav>
        {state.mode === 'loading' ? (
          <Card className="cl-panel">
            <LoadingState label="Loading portal preview" />
          </Card>
        ) : state.mode === 'empty' ? (
          <Card className="cl-panel">
            <EmptyState
              title="No records available"
              description="This is a simulated empty state."
            />
          </Card>
        ) : state.mode === 'error' ? (
          <Card className="cl-panel">
            <ErrorState description="Simulated service error." />
            <Button asChild variant="outline" className="mt-3">
              <Link href={url(state.tab)}>Retry</Link>
            </Button>
          </Card>
        ) : state.tab === 'overview' ? (
          <Overview state={state} />
        ) : state.tab === 'profile' ? (
          <Profile state={state} />
        ) : (
          <>
            {state.tab === 'appointments' && (
              <Booking
                key={`${state.doctor}-${state.date}-${state.reschedule}`}
                state={state}
              />
            )}
            <Records
              key={`${state.tab}-${state.search}-${state.page}-${state.selected?.id ?? ''}`}
              state={state}
            />
          </>
        )}
        <div className="cl-bottom">
          <p>
            <strong>Your privacy matters</strong>
            <br />
            This preview uses only fictional own-account records. Actual server
            authorization and document delivery are not connected yet.
          </p>
          <div>
            <p>Preview states</p>
            <nav className="cl-state-links" aria-label="Portal preview states">
              {['normal', 'loading', 'empty', 'error'].map((s) => (
                <Link
                  key={s}
                  href={url(state.tab, { state: s === 'normal' ? '' : s })}
                  aria-current={state.mode === s ? 'page' : undefined}
                >
                  {s}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
