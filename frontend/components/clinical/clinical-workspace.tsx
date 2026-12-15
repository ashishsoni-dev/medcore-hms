'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Info,
  Plus,
  Search,
  Stethoscope,
  Users,
  X,
} from 'lucide-react';
import type {
  Action,
  ClinicalState,
  Field,
  RecordRow,
} from '../../constants/clinical-preview';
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
import { Input, Label, Select } from '../ui/input';

// Presentation helpers deliberately do not import the raw fixture collections.
const dateLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
const shortDate = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minutes = (value: string) => {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
};
const overlap = (a: number, b: number, c: number, d: number) => a < d && c < b;
const tone = (status: string): BadgeTone =>
  ['Completed', 'Confirmed', 'Available', 'Active'].includes(status)
    ? 'success'
    : status === 'Pending'
      ? 'warning'
      : ['In progress', 'Booked'].includes(status)
        ? 'info'
        : status === 'Emergency'
          ? 'danger'
          : 'neutral';
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const demoDate = '2026-12-09',
  demoMinute = 615;
const dates = Array.from(
  { length: 19 },
  (_, i) => `2026-12-${String(i + 9).padStart(2, '0')}`,
);
const firstWeek = '2026-12-07',
  lastWeek = '2026-12-21';
const shiftDay = (day: string, offset: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
type Href = (
  changes?: Record<string, string | number | null>,
  reset?: boolean,
) => string;

function FormField({ field, index }: { field: Field; index: number }) {
  const id = `clinical-field-${index}`;
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>
        {field.label}
        {field.optional ? ' (optional)' : ''}
      </Label>
      {field.type === 'select' ? (
        <Select
          id={id}
          name={field.label}
          required={!field.optional}
          defaultValue={field.value ?? ''}
        >
          <option value="" disabled>
            Select an option
          </option>
          {field.options?.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </Select>
      ) : (
        <Input
          id={id}
          name={field.label}
          type={field.type ?? 'text'}
          defaultValue={field.value}
          required={!field.optional}
          min={
            field.type === 'date' && field.label === 'Date of birth'
              ? undefined
              : field.min
          }
          max={
            field.type === 'date' && field.label === 'Date of birth'
              ? demoDate
              : field.max
          }
          maxLength={200}
          autoComplete="off"
        />
      )}
    </div>
  );
}

function ActionDialog({
  action,
  state,
  primary = false,
}: {
  action: Action;
  state: ClinicalState;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [message, setMessage] = useState(''),
    [isError, setIsError] = useState(false);
  const [patient, setPatient] = useState(action.patient ?? ''),
    [doctor, setDoctor] = useState(action.doctor ?? ''),
    [date, setDate] = useState(
      state.selectedDate < demoDate ? demoDate : state.selectedDate,
    ),
    [slot, setSlot] = useState(''),
    [emergencyTime, setEmergencyTime] = useState('13:30');
  const isBooking =
    action.kind === 'booking' ||
    action.kind === 'reschedule' ||
    action.kind === 'emergency';
  const doctorInfo = state.bookingDoctors.find((item) => item.id === doctor);
  const slots = state.bookingOptions.filter(
    (item) =>
      item.doctor === doctor &&
      item.date === date &&
      (!patient || !item.blockedPatients.includes(patient)),
  );
  const review = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const fail = (text: string) => {
      setMessage(text);
      setIsError(true);
    };
    if (isBooking) {
      if (
        !state.bookingPatients.some((item) => item.id === patient) ||
        !doctorInfo ||
        !dates.includes(date)
      )
        return fail(
          'Select a patient, doctor and date from the sample directory.',
        );
      if (action.kind === 'emergency') {
        const start = minutes(emergencyTime),
          end = start + 30;
        if (
          !Number.isFinite(start) ||
          end > 1440 ||
          date < demoDate ||
          (date === demoDate && start <= demoMinute)
        )
          return fail('Choose a future time within the selected date.');
        if (
          state.busy.some(
            (item) =>
              item.date === date &&
              (item.doctor === doctor || item.patient === patient) &&
              overlap(start, end, item.start, item.end),
          )
        )
          return fail(
            'The selected patient or doctor already has a conflicting appointment.',
          );
      } else if (!slots.some((item) => String(item.start) === slot))
        return fail('Select an available, conflict-free slot.');
    }
    if (action.kind === 'schedule' || action.kind === 'exception') {
      const start = minutes(String(data.get('Start time'))),
        end = minutes(String(data.get('End time')));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
        return fail('End time must be later than start time.');
      if (action.kind === 'schedule') {
        const day = weekdays.indexOf(String(data.get('Weekday'))),
          duration = Number(data.get('Slot duration (minutes)'));
        if (
          day < 0 ||
          !Number.isInteger(duration) ||
          duration < 5 ||
          duration > 120 ||
          (end - start) % duration !== 0
        )
          return fail(
            'Choose a weekday and a slot duration that divides the time window evenly.',
          );
        if (
          state.scheduleWindows.some(
            (item) =>
              item.weekday === day &&
              !(
                action.originalWindow &&
                item.weekday === action.originalWindow.weekday &&
                item.start === action.originalWindow.start
              ) &&
              overlap(start, end, item.start, item.end),
          )
        )
          return fail('This time window overlaps another recurring schedule.');
      } else {
        const chosen = String(data.get('Date'));
        if (
          state.scheduleExceptions.some(
            (item) =>
              item.date === chosen &&
              !(
                action.originalException &&
                item.date === action.originalException.date &&
                item.start === action.originalException.start
              ) &&
              overlap(start, end, item.start, item.end),
          )
        )
          return fail('This exception overlaps an existing date exception.');
      }
    }
    setIsError(false);
    setMessage(
      'Preview form reviewed. No data was saved or sent. Live validation, authorization and persistence will be connected in Phase 2.',
    );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setMessage('');
        setIsError(false);
        if (value) {
          setPatient(action.patient ?? '');
          setDoctor(action.doctor ?? '');
          setDate(
            state.selectedDate < demoDate ? demoDate : state.selectedDate,
          );
          setSlot('');
          setEmergencyTime('13:30');
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant={primary ? 'default' : 'outline'}>
          {primary && <Plus />}
          {action.label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{action.label}</DialogTitle>
        <DialogDescription>{action.description}</DialogDescription>
        <p className="mt-4 rounded-lg bg-secondary/60 p-3 text-xs leading-5 text-secondary-foreground">
          Development preview · Fictional data only. Nothing is submitted to the
          server.
        </p>
        <form
          className="mt-5 space-y-4"
          onSubmit={review}
          onChange={() => setMessage('')}
        >
          {isBooking ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="booking-patient">Patient</Label>
                  <Select
                    id="booking-patient"
                    required
                    value={patient}
                    disabled={Boolean(action.patient)}
                    onChange={(e) => {
                      setPatient(e.target.value);
                      setSlot('');
                    }}
                  >
                    <option value="">Select patient</option>
                    {state.bookingPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.id}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="booking-doctor">Doctor / department</Label>
                  <Select
                    id="booking-doctor"
                    required
                    value={doctor}
                    onChange={(e) => {
                      setDoctor(e.target.value);
                      setSlot('');
                    }}
                  >
                    <option value="">Select doctor</option>
                    {state.bookingDoctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} · {d.department}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="booking-date">Date (IST)</Label>
                  <Select
                    id="booking-date"
                    value={date}
                    onChange={(e) => {
                      setDate(e.target.value);
                      setSlot('');
                    }}
                    required
                  >
                    {dates.map((d) => (
                      <option key={d} value={d}>
                        {dateLabel(d)}
                      </option>
                    ))}
                  </Select>
                </div>
                {action.kind === 'emergency' ? (
                  <div>
                    <Label htmlFor="emergency-time">
                      Requested time (30 min)
                    </Label>
                    <Input
                      id="emergency-time"
                      type="time"
                      required
                      value={emergencyTime}
                      onChange={(e) => setEmergencyTime(e.target.value)}
                    />
                  </div>
                ) : (
                  <div>
                    <Label htmlFor="booking-slot">Available slot</Label>
                    <Select
                      id="booking-slot"
                      value={slot}
                      required
                      disabled={!doctor || !patient || !slots.length}
                      onChange={(e) => setSlot(e.target.value)}
                    >
                      <option value="">
                        {!doctor || !patient
                          ? 'Select patient and doctor'
                          : slots.length
                            ? 'Select a time'
                            : 'No available slots'}
                      </option>
                      {slots.map((s) => (
                        <option key={s.start} value={s.start}>
                          {clock(s.start)}–{clock(s.end)}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
              </div>
              {doctorInfo && (
                <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
                  City Care Hospital · Consultation fee:{' '}
                  <strong>₹{doctorInfo.fee}</strong>
                </p>
              )}
              {action.kind === 'emergency' && (
                <div>
                  <Label htmlFor="emergency-reason">
                    Reason for emergency booking
                  </Label>
                  <Input id="emergency-reason" required maxLength={200} />
                </div>
              )}
            </>
          ) : null}
          {action.fields && (
            <div className="grid gap-4 sm:grid-cols-2">
              {action.fields.map((field, i) => (
                <FormField key={field.label} field={field} index={i} />
              ))}
            </div>
          )}
          {action.sensitive && (
            <label className="flex items-start gap-2 text-sm">
              <input className="mt-1" type="checkbox" required />I understand
              this is a preview of a sensitive action and no record will be
              changed.
            </label>
          )}
          {message && (
            <p
              role={isError ? 'alert' : 'status'}
              className={`rounded-lg p-3 text-sm ${isError ? 'bg-danger-surface text-danger' : 'bg-muted text-muted-foreground'}`}
            >
              {message}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={
                isBooking && action.kind !== 'emergency' && !slots.length
              }
            >
              Review preview
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Calendar({ state, href }: { state: ClinicalState; href: Href }) {
  const availability = state.route === '/availability';
  const prev = shiftDay(state.weekDates[0], -7),
    next = shiftDay(state.weekDates[0], 7);
  return (
    <div className="cl-calendar-wrap">
      <div className="cl-calendar-top">
        <div className="cl-week-controls">
          <Button
            asChild={prev >= firstWeek}
            disabled={prev < firstWeek}
            variant="outline"
            size="icon"
            aria-label="Previous week"
          >
            {prev >= firstWeek ? (
              <Link
                href={href({ date: prev, page: null, record: null })}
                aria-label="Previous week"
              >
                <ChevronLeft />
              </Link>
            ) : (
              <ChevronLeft />
            )}
          </Button>
          <strong>
            {shortDate(state.weekDates[0])} – {shortDate(state.weekDates[6])}{' '}
            2026
          </strong>
          <Button
            asChild={next <= lastWeek}
            disabled={next > lastWeek}
            variant="outline"
            size="icon"
            aria-label="Next week"
          >
            {next <= lastWeek ? (
              <Link
                href={href({ date: next, page: null, record: null })}
                aria-label="Next week"
              >
                <ChevronRight />
              </Link>
            ) : (
              <ChevronRight />
            )}
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href={href({ date: demoDate, page: null, record: null })}>
              Demo today
            </Link>
          </Button>
        </div>
        {availability && (
          <div className="cl-legend">
            {['Available', 'Booked', 'Unavailable', 'Elapsed'].map((label) => (
              <span key={label}>
                <i className={`cl-dot cl-${label.toLowerCase()}`} />
                {label}
              </span>
            ))}
          </div>
        )}
      </div>
      <div
        className={`cl-week ${availability ? 'cl-availability-week' : 'cl-appointment-week'}`}
      >
        {state.weekDates.map((day) => {
          const slots =
            state.tab.calendar?.find((item) => item.date === day)?.slots ?? [];
          const count =
            state.appointmentsByDate.find((item) => item.date === day)?.count ??
            0;
          return (
            <article
              className={`cl-day ${day === state.selectedDate ? 'cl-selected-day' : ''}`}
              key={day}
            >
              <Link
                aria-current={day === state.selectedDate ? 'date' : undefined}
                className="cl-day-heading"
                href={href({ date: day, page: null, record: null })}
              >
                <strong>{shortDate(day)}</strong>
                {day === demoDate && <small>Demo today</small>}
              </Link>
              {availability ? (
                <div className="cl-day-slots">
                  {slots.length ? (
                    slots.map((s) => (
                      <div
                        key={s.start}
                        className={`cl-slot cl-${s.status.toLowerCase()}`}
                      >
                        <strong>
                          {clock(s.start)}–{clock(s.end)}
                        </strong>
                        <span>{s.status}</span>
                      </div>
                    ))
                  ) : (
                    <p className="cl-day-empty">No working window</p>
                  )}
                </div>
              ) : (
                <Link
                  className="cl-day-count"
                  href={href({ date: day, page: null, record: null })}
                >
                  <strong>{count}</strong>
                  <span>{count === 1 ? 'appointment' : 'appointments'}</span>
                </Link>
              )}
            </article>
          );
        })}
      </div>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        Time zone: Asia/Kolkata · Sample dates 7–27 December 2026.{' '}
        {availability
          ? 'Emergency visits outside normal windows appear in Appointment Management.'
          : 'Choose a day to see the corresponding filtered appointment list.'}
      </p>
    </div>
  );
}

function Directory({ state, href }: { state: ClinicalState; href: Href }) {
  const { tab, rows, selected, page, pageCount, total, size } = state;
  const columns: DataColumn<RecordRow>[] = [
    {
      key: 'identity',
      header:
        state.route === '/availability'
          ? 'Schedule'
          : state.route === '/patients'
            ? 'Patient / UHID'
            : 'Patient / appointment',
      cell: (row) => (
        <div className="cl-identity">
          <span className="cl-row-icon">
            {state.route === '/availability' ? (
              <Clock3 aria-hidden="true" />
            ) : (
              <Users aria-hidden="true" />
            )}
          </span>
          <div>
            <strong>{row.title}</strong>
            {row.subtitle && <small>{row.subtitle}</small>}
          </div>
        </div>
      ),
    },
    ...tab.columns.map((header, i) => ({
      key: `field-${i}`,
      header,
      cell: (row: RecordRow) =>
        header === 'Priority' && row.values[i] === 'Emergency' ? (
          <Badge tone="danger">Emergency</Badge>
        ) : (
          <span>{row.values[i]}</span>
        ),
    })),
    {
      key: 'status',
      header: 'Status',
      cell: (row) =>
        row.status ? <Badge tone={tone(row.status)}>{row.status}</Badge> : '—',
    },
    ...(state.route !== '/availability' ||
    rows.some((row) => row.actions?.length)
      ? [
          {
            key: 'actions',
            header: 'Actions',
            cell: (row: RecordRow) => (
              <Button
                asChild
                size="sm"
                variant={selected?.id === row.id ? 'secondary' : 'outline'}
              >
                <Link href={href({ record: row.id, profile: null })}>
                  {state.route === '/patients' ? 'Profile' : 'Details'}
                  <ChevronRight />
                </Link>
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <div className="cl-table">
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(row) => row.id}
          caption={tab.title}
        />
      </div>
      <div className="cl-record-cards">
        {rows.length ? (
          rows.map((row) => (
            <article className="cl-record" key={row.id}>
              <div className="cl-record-head">
                <div>
                  <strong>{row.title}</strong>
                  {row.subtitle && <small>{row.subtitle}</small>}
                </div>
                {row.status && (
                  <Badge tone={tone(row.status)}>{row.status}</Badge>
                )}
              </div>
              <dl>
                {tab.columns.map((label, i) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {label === 'Priority' && row.values[i] === 'Emergency' ? (
                        <Badge tone="danger">Emergency</Badge>
                      ) : (
                        row.values[i]
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {(state.route !== '/availability' || row.actions?.length) && (
                <Button asChild variant="outline" size="sm" className="w-full">
                  <Link href={href({ record: row.id, profile: null })}>
                    {state.route === '/patients'
                      ? 'View profile'
                      : 'View details'}
                    <ChevronRight />
                  </Link>
                </Button>
              )}
            </article>
          ))
        ) : (
          <EmptyState />
        )}
      </div>
      <div className="cl-pagination">
        <p aria-live="polite">
          Showing {total ? (page - 1) * size + 1 : 0}–
          {Math.min(page * size, total)} of {total} records
        </p>
        <div>
          <Button
            asChild={page > 1}
            disabled={page <= 1}
            size="icon"
            variant="outline"
            aria-label="Previous page"
          >
            {page > 1 ? (
              <Link
                href={href({ page: page - 1, record: null, profile: null })}
                aria-label="Previous page"
              >
                <ChevronLeft />
              </Link>
            ) : (
              <ChevronLeft />
            )}
          </Button>
          <span>
            Page {page} of {pageCount}
          </span>
          <Button
            asChild={page < pageCount}
            disabled={page >= pageCount}
            size="icon"
            variant="outline"
            aria-label="Next page"
          >
            {page < pageCount ? (
              <Link
                href={href({ page: page + 1, record: null, profile: null })}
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
  );
}

function Detail({ state, href }: { state: ClinicalState; href: Href }) {
  const row = state.selected!;
  return (
    <Card className="cl-panel cl-detail">
      <div className="cl-panel-head">
        <div>
          <p className="cl-kicker">{row.id}</p>
          <h2>{row.title}</h2>
          <p>
            Selected fictional record ·{' '}
            {state.route === '/patients' ? 'Patient profile' : 'Details'}
          </p>
        </div>
        <Button asChild variant="outline" size="icon">
          <Link
            href={href({ record: null, profile: null })}
            aria-label="Close details"
          >
            <X />
          </Link>
        </Button>
      </div>
      {row.profileTabs && row.profileTabs.length > 1 && (
        <nav aria-label="Patient profile sections" className="cl-subtabs">
          {row.profileTabs.map((label) => (
            <Link
              key={label}
              href={href({ profile: label })}
              aria-current={state.profileTab === label ? 'page' : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
      )}
      {state.profileTab === 'Profile' ? (
        <dl className="cl-details">
          {(row.detail ?? tabDetails(state, row)).map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
          {row.status && (
            <div>
              <dt>Status</dt>
              <dd>
                <Badge tone={tone(row.status)}>{row.status}</Badge>
              </dd>
            </div>
          )}
        </dl>
      ) : state.profileTab === 'Encounter history' ? (
        <>
          <h3 className="cl-section-title">Completed encounters</h3>
          {row.history?.length ? (
            <ol className="cl-history">
              {row.history.map((item, i) => (
                <li key={i}>
                  <strong>{item.title}</strong>
                  <p>{item.description}</p>
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState
              title="No completed encounters in this sample"
              description="Only assigned, permitted clinical history will be shown."
            />
          )}
        </>
      ) : (
        <>
          <h3 className="cl-section-title">Medical summary</h3>
          <p className="text-sm leading-6 text-muted-foreground">
            Allergies, medications, vaccinations and family history will be
            retrieved from the authorized EMR in Phase 2. No clinical findings
            are fabricated in this preview.
          </p>
        </>
      )}
      {state.route === '/appointments' && row.history && (
        <>
          <h3 className="cl-section-title mt-5">Status history</h3>
          <ol className="cl-history">
            {row.history.map((item, i) => (
              <li key={i}>
                <Badge tone={tone(item.status ?? '')}>{item.title}</Badge>
                <p>{item.description}</p>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="cl-actions">
        {row.actions?.map((action) => (
          <ActionDialog
            key={`${row.id}-${action.label}`}
            action={action}
            state={state}
          />
        ))}
        {state.route === '/patients' &&
          ['DOCTOR', 'NURSE'].includes(state.role) && (
            <Button asChild variant="outline">
              <Link
                href={`/medical-records?preview=${state.role}&patient=${encodeURIComponent(row.id)}`}
              >
                Open medical records
                <ChevronRight />
              </Link>
            </Button>
          )}
        {state.route === '/appointments' &&
          state.role === 'DOCTOR' &&
          ['In progress', 'Completed'].includes(row.status ?? '') && (
            <Button asChild variant="outline">
              <Link
                href={`/medical-records?preview=DOCTOR&record=MR-DEMO-${row.id.slice(-3)}`}
              >
                Open encounter
                <ChevronRight />
              </Link>
            </Button>
          )}
        {state.route === '/appointments' && (
          <p className="text-xs text-muted-foreground">
            Invoice links will be connected when billing layouts are available.
          </p>
        )}
      </div>
    </Card>
  );
}
function tabDetails(state: ClinicalState, row: RecordRow) {
  return state.tab.columns.map((label, i) => ({ label, value: row.values[i] }));
}

export function ClinicalWorkspace({
  state,
  userName,
  hospitalName,
}: {
  state: ClinicalState;
  userName: string;
  hospitalName?: string;
}) {
  const availability = state.route === '/availability',
    patients = state.route === '/patients';
  const title = availability
    ? 'Doctor availability'
    : patients
      ? 'Patient management'
      : 'Appointment management';
  const description = availability
    ? 'Manage recurring schedules, date exceptions and bookable time windows.'
    : patients
      ? 'Find, review and manage permitted patient records.'
      : 'Review appointment bookings, status and scheduling across permitted patients.';
  const Icon = availability ? Stethoscope : patients ? Users : CalendarDays;
  const href: Href = (changes = {}, reset = false) => {
    const q = new URLSearchParams({ preview: state.role, tab: state.tab.id });
    if (availability) q.set('doctor', state.selectedDoctor.id);
    if (!patients) q.set('date', state.selectedDate);
    if (!reset) {
      if (state.search) q.set('q', state.search);
      if (state.status) q.set('status', state.status);
      if (state.group) q.set('group', state.group);
      if (state.registered) q.set('registered', state.registered);
      if (state.doctorFilter) q.set('doctor', state.doctorFilter);
      if (state.page > 1) q.set('page', String(state.page));
      if (state.selected) q.set('record', state.selected.id);
      if (state.profileTab !== 'Profile') q.set('profile', state.profileTab);
      if (state.mode !== 'ready') q.set('state', state.mode);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') q.delete(key);
      else q.set(key, String(value));
    }
    return `${state.route}?${q.toString()}`;
  };
  const isCalendar = state.tab.id === 'calendar';
  return (
    <AppShell
      user={{ name: userName, role: state.role }}
      hospitalName={hospitalName}
      currentPath={state.route}
      preview
      previewNavigation
    >
      <div className="cl-content">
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
          title={title}
          description={description}
          icon={Icon}
          actions={
            <>
              {state.primary.map((action, i) => (
                <ActionDialog
                  key={action.label}
                  action={action}
                  state={state}
                  primary={i === 0}
                />
              ))}
            </>
          }
        />
        <section className="cl-metrics" aria-label="Snapshot summary">
          {state.metrics.map((metric, i) => {
            const I = [Icon, Clock3, ClipboardList, CalendarDays][i];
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
        {state.tabs.length > 1 && (
          <nav aria-label="Workspace views" className="cl-tabs">
            {state.tabs.map((tab) => (
              <Link
                key={tab.id}
                href={href({ tab: tab.id }, true)}
                aria-current={state.tab.id === tab.id ? 'page' : undefined}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
        )}
        <Card className="cl-panel">
          <div className="cl-panel-head">
            <div>
              <h2>{state.tab.title}</h2>
              <p>{state.tab.description}</p>
            </div>
            <Badge tone="info">Phase 2 integration</Badge>
          </div>
          <form
            className="cl-filters"
            method="get"
            action={state.route}
            key={`${state.tab.id}-${state.search}-${state.group}-${state.status}-${state.doctorFilter}-${state.selectedDoctor.id}-${state.registered}-${state.selectedDate}`}
          >
            <input type="hidden" name="preview" value={state.role} />
            <input type="hidden" name="tab" value={state.tab.id} />
            {!availability && (
              <div className="cl-search">
                <Search aria-hidden="true" />
                <Input
                  type="search"
                  name="q"
                  aria-label="Search records"
                  placeholder={
                    patients
                      ? 'Search name or UHID…'
                      : 'Search patient, doctor or ID…'
                  }
                  defaultValue={state.search}
                  className="pl-9"
                  maxLength={120}
                />
              </div>
            )}
            {availability && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-doctor">Doctor / department</Label>
                <Select
                  id="filter-doctor"
                  name="doctor"
                  defaultValue={state.selectedDoctor.id}
                >
                  {state.bookingDoctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.department}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            {!patients && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-date">Date</Label>
                <Input
                  id="filter-date"
                  name="date"
                  type="date"
                  min="2026-12-07"
                  max="2026-12-27"
                  required
                  defaultValue={state.selectedDate}
                />
              </div>
            )}
            {!patients && !availability && state.role !== 'DOCTOR' && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-provider">Doctor</Label>
                <Select
                  id="filter-provider"
                  name="doctor"
                  defaultValue={state.doctorFilter}
                >
                  <option value="">All doctors</option>
                  {state.bookingDoctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            {state.groups.length > 0 && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-group">{state.tab.groupLabel}</Label>
                <Select
                  id="filter-group"
                  name="group"
                  defaultValue={state.group}
                >
                  <option value="">
                    {patients ? 'All sexes' : 'All departments'}
                  </option>
                  {state.groups.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </Select>
              </div>
            )}
            {patients && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-registered">Registration date</Label>
                <Select
                  id="filter-registered"
                  name="registered"
                  defaultValue={state.registered}
                >
                  <option value="">Any date</option>
                  <option value="today">Demo today</option>
                  <option value="earlier">Earlier</option>
                </Select>
              </div>
            )}
            {state.statuses.length > 1 && (
              <div className="cl-filter-item">
                <Label htmlFor="filter-status">Status</Label>
                <Select
                  id="filter-status"
                  name="status"
                  defaultValue={state.status}
                >
                  <option value="">All statuses</option>
                  {state.statuses.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </Select>
              </div>
            )}
            <div className="cl-filter-buttons">
              <Button type="submit">Apply filters</Button>
              <Button variant="outline" asChild>
                <Link href={href({}, true)}>Reset</Link>
              </Button>
            </div>
          </form>
          {state.mode === 'loading' ? (
            <LoadingState label="Illustrative loading state" />
          ) : state.mode === 'error' ? (
            <>
              <ErrorState
                title="Example error state"
                description="Simulated error only, not a failed server request."
              />
              <Button asChild variant="outline" className="mt-3">
                <Link href={href({ state: null })}>Return to sample data</Link>
              </Button>
            </>
          ) : state.mode === 'empty' ? (
            <EmptyState
              title="Example empty state"
              description="No records are shown in this simulated state."
            />
          ) : (
            <>
              {isCalendar && <Calendar state={state} href={href} />}{' '}
              {!(availability && isCalendar) && (
                <Directory state={state} href={href} />
              )}
            </>
          )}
        </Card>
        {state.selected && state.mode === 'ready' && (
          <Detail state={state} href={href} />
        )}
        <div className="cl-bottom">
          <div>
            <strong>Component states</strong>
            <div className="cl-state-links">
              {['ready', 'loading', 'empty', 'error'].map((mode) => (
                <Link
                  key={mode}
                  href={href({
                    state: mode === 'ready' ? null : mode,
                    record: null,
                    profile: null,
                  })}
                  aria-current={state.mode === mode ? 'page' : undefined}
                >
                  {mode === 'ready'
                    ? 'Sample data'
                    : mode[0].toUpperCase() + mode.slice(1)}
                </Link>
              ))}
            </div>
          </div>
          <p>
            All totals are calculated from the visible role scope or selected
            schedule period. Live data is not connected.
          </p>
        </div>
      </div>
    </AppShell>
  );
}
