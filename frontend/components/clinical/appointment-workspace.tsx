'use client';
import { LabOrdersPanel } from '../services/lab-workspace';

import { useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, Plus, RefreshCw, AlertTriangle } from 'lucide-react';
import type {
  AppointmentDetail,
  AppointmentFilterOptions,
  AppointmentSlot,
  AppointmentStatus,
  AppointmentSummary,
  CurrentUser,
  PatientDirectoryEntry,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  type PatientPage,
} from '../../lib/auth-client';
import {
  appointmentActions,
  appointmentStatuses,
  appointmentWeek,
  groupAppointmentWeek,
  emergencyReason,
  historyLabels,
  statusLabels,
  type AppointmentAction,
} from '../../lib/appointment-wire';
import { slotDate, shiftSlotDate } from '../../lib/slot-wire';
import {
  BookableAvailability,
  SlotCalendar,
  type EmergencyDoctorChoice,
} from './bookable-availability';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input, Label, Select } from '../ui/input';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { PageHeader } from '../shared/page-header';

type SelectedSlot = {
  slot: AppointmentSlot;
  timeZone: string;
  doctorName: string;
  departmentName: string;
};
type AppointmentPage = Awaited<
  ReturnType<ReturnType<typeof authClient>['appointments']>
>;
function dateTime(time: string, zone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(time));
}
function Pager({
  page,
  totalPages,
  change,
}: {
  page: number;
  totalPages: number;
  change: (page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Button
        size="sm"
        variant="outline"
        disabled={page <= 1}
        onClick={() => change(page - 1)}
      >
        Previous
      </Button>
      <span className="text-xs text-muted-foreground">
        Page {page} of {Math.max(totalPages, 1)}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={page >= totalPages}
        onClick={() => change(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}
function AppointmentBadge({ status }: { status: AppointmentStatus }) {
  return (
    <Badge
      tone={
        status === 'COMPLETED' || status === 'CONFIRMED'
          ? 'success'
          : status === 'PENDING'
            ? 'warning'
            : status === 'IN_PROGRESS'
              ? 'info'
              : 'neutral'
      }
    >
      {statusLabels[status]}
    </Badge>
  );
}
function PatientPicker({
  user,
  onChoose,
}: {
  user: CurrentUser;
  onChoose: (p: PatientDirectoryEntry) => void;
}) {
  const [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [page, setPage] = useState(1),
    [revision, setRevision] = useState(0),
    [data, setData] = useState<PatientPage | null>(null),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    void Promise.resolve()
      .then(() => authClient().patients(user, page, search))
      .then((result) => {
        if (live) setData(result);
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, search, revision]);
  return (
    <Card>
      <CardContent className="space-y-3">
        <h3 className="font-semibold">Choose patient</h3>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(draft.trim());
            setRevision((n) => n + 1);
          }}
        >
          <div className="min-w-48 flex-1">
            <Label htmlFor="booking-patient-search">Name or UHID</Label>
            <Input
              id="booking-patient-search"
              value={draft}
              maxLength={120}
              onChange={(e) => setDraft(e.target.value)}
            />
          </div>
          <Button type="submit">Search</Button>
        </form>
        {error ? (
          <ErrorState
            description={error}
            onRetry={() => setRevision((n) => n + 1)}
          />
        ) : !data ? (
          <LoadingState label="Loading patients…" />
        ) : !data.items.length ? (
          <EmptyState
            title="No patients found"
            description="Register the patient in Patient Management before booking."
          />
        ) : (
          <>
            <div className="divide-y divide-border">
              {data.items.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2"
                >
                  <div>
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      UHID: {p.patientNumber}
                      {p.dateOfBirth ? ` · DOB: ${p.dateOfBirth}` : ''}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onChoose(p)}
                  >
                    Choose
                  </Button>
                </div>
              ))}
            </div>
            <Pager page={page} totalPages={data.totalPages} change={setPage} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
function BookingPanel({
  user,
  onBooked,
  onClose,
}: {
  user: CurrentUser;
  onBooked: (a: AppointmentSummary) => void;
  onClose: () => void;
}) {
  const [patient, setPatient] = useState<PatientDirectoryEntry | null>(null),
    [selected, setSelected] = useState<SelectedSlot | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(false);
  const writing = useRef(false),
    live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function submit() {
    if (
      writing.current ||
      !selected ||
      (user.role === 'RECEPTIONIST' && !patient)
    )
      return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const appointment = await authClient().bookAppointment(
        user,
        selected.slot,
        user.role === 'RECEPTIONIST' ? patient?.id : undefined,
      );
      if (live.current) onBooked(appointment);
    } catch (e: unknown) {
      if (live.current) {
        setSelected(null);
        const conflict =
          e instanceof AuthClientError && e.code === 'SLOT_UNAVAILABLE';
        setUncertain(!conflict);
        setError(
          conflict
            ? authErrorMessage(e)
            : 'Booking could not be confirmed. Return to the appointment list and check whether it was recorded before trying again.',
        );
      }
    } finally {
      writing.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Book appointment</h2>
            <p className="text-sm text-muted-foreground">
              Hospital: your authenticated hospital. A booking starts as
              Pending.
            </p>
          </div>
          <Button disabled={busy} variant="outline" onClick={onClose}>
            Return to list
          </Button>
        </CardContent>
      </Card>
      {user.role === 'RECEPTIONIST' && !patient ? (
        <PatientPicker user={user} onChoose={setPatient} />
      ) : (
        <>
          {patient && (
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold">{patient.name}</p>
                  <p className="text-xs text-muted-foreground">
                    UHID: {patient.patientNumber}
                  </p>
                </div>
                <Button
                  disabled={busy || uncertain}
                  variant="outline"
                  onClick={() => {
                    setPatient(null);
                    setSelected(null);
                  }}
                >
                  Change patient
                </Button>
              </CardContent>
            </Card>
          )}
          {error && (
            <ErrorState title="Booking not confirmed" description={error} />
          )}{' '}
          {selected ? (
            <Card>
              <CardContent className="space-y-3">
                <h3 className="font-semibold">Review selected appointment</h3>
                <p>
                  {selected.doctorName} · {selected.departmentName}
                </p>
                <p className="text-sm">
                  {dateTime(selected.slot.startsAt, selected.timeZone)} –{' '}
                  {dateTime(selected.slot.endsAt, selected.timeZone)}
                </p>
                <p className="text-xs text-muted-foreground">
                  Hospital time zone: {selected.timeZone}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => void submit()}>
                    {busy ? 'Booking…' : 'Book appointment'}
                  </Button>
                  <Button
                    disabled={busy}
                    variant="outline"
                    onClick={() => setSelected(null)}
                  >
                    Choose another time
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            !uncertain && (
              <BookableAvailability
                user={user}
                onSelect={(slot, timeZone, doctorName, departmentName) => {
                  setSelected({ slot, timeZone, doctorName, departmentName });
                  setError('');
                }}
              />
            )
          )}
        </>
      )}
    </div>
  );
}
function EmergencyBookingPanel({
  user,
  onBooked,
  onClose,
}: {
  user: CurrentUser;
  onBooked: (a: AppointmentSummary) => void;
  onClose: () => void;
}) {
  const [patient, setPatient] = useState<PatientDirectoryEntry | null>(null);
  const [doctor, setDoctor] = useState<EmergencyDoctorChoice | null>(null);
  const [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState('');
  const writing = useRef(false),
    mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function submit() {
    if (
      user.role !== 'RECEPTIONIST' ||
      writing.current ||
      uncertain ||
      !patient ||
      !doctor ||
      !emergencyReason(reason)
    )
      return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const appointment = await authClient().bookEmergency(user, {
        patientId: patient.id,
        doctorId: doctor.doctorId,
        departmentId: doctor.departmentId,
        reason,
      });
      if (mounted.current) onBooked(appointment);
    } catch (e: unknown) {
      if (mounted.current) {
        if (e instanceof AuthClientError && e.code === 'SLOT_UNAVAILABLE') {
          setDoctor(null);
          setError(
            'The selected doctor or patient has a conflicting appointment or active encounter. Choose another eligible doctor.',
          );
        } else {
          setUncertain(true);
          setError(
            'Emergency booking could not be confirmed. Return to the appointment list to reconcile before trying again.',
          );
        }
      }
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-5 text-danger" />
              <h2 className="text-lg font-semibold">Emergency booking</h2>
            </div>
            <p className="text-sm text-muted-foreground">
              Immediate 30-minute appointment outside the usual schedule. Doctor
              and patient conflicts are still enforced.
            </p>
          </div>
          <Button disabled={busy} variant="outline" onClick={onClose}>
            Return to list
          </Button>
        </CardContent>
      </Card>
      {error && (
        <ErrorState
          title="Emergency booking not confirmed"
          description={error}
        />
      )}
      {!patient ? (
        <PatientPicker user={user} onChoose={setPatient} />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">{patient.name}</p>
                <p className="text-xs text-muted-foreground">
                  UHID: {patient.patientNumber}
                </p>
              </div>
              <Button
                disabled={busy || uncertain}
                variant="outline"
                onClick={() => {
                  setPatient(null);
                  setDoctor(null);
                  setReason('');
                  setError('');
                }}
              >
                Change patient
              </Button>
            </CardContent>
          </Card>
          {doctor ? (
            <Card>
              <CardContent className="space-y-3">
                <h3 className="font-semibold">Review emergency appointment</h3>
                <p>
                  {doctor.doctorName} · {doctor.departmentName}
                </p>
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit();
                  }}
                >
                  <div>
                    <Label htmlFor="emergency-reason">
                      Reason for emergency booking
                    </Label>
                    <Input
                      id="emergency-reason"
                      required
                      maxLength={500}
                      value={reason}
                      disabled={busy || uncertain}
                      onChange={(e) => setReason(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      The reason is stored encrypted and is not exposed in
                      scheduling history.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="submit"
                      disabled={busy || uncertain || !emergencyReason(reason)}
                    >
                      {busy ? 'Booking…' : 'Book emergency appointment'}
                    </Button>
                    <Button
                      type="button"
                      disabled={busy || uncertain}
                      variant="outline"
                      onClick={() => setDoctor(null)}
                    >
                      Change doctor
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : (
            !uncertain && (
              <BookableAvailability user={user} onDoctorSelect={setDoctor} />
            )
          )}
        </>
      )}
    </div>
  );
}
const actionLabels: Record<AppointmentAction['kind'], string> = {
  confirm: 'Confirm appointment',
  'no-show': 'Mark no-show',
  cancel: 'Cancel appointment',
  reschedule: 'Reschedule',
  archive: 'Archive appointment',
  start: 'Start encounter',
  complete: 'Complete encounter',
};
function AppointmentDetails({
  user,
  id,
  onClose,
  onChanged,
}: {
  user: CurrentUser;
  id: string;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [data, setData] = useState<AppointmentDetail | null>(null),
    [error, setError] = useState(''),
    [action, setAction] = useState<AppointmentAction['kind'] | null>(null),
    [slot, setSlot] = useState<AppointmentSlot | null>(null),
    [busy, setBusy] = useState(false),
    [reconcile, setReconcile] = useState(false),
    [revision, setRevision] = useState(0);
  const writing = useRef(false),
    mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    setAction(null);
    setSlot(null);
    setReconcile(false);
    void Promise.resolve()
      .then(() => authClient().appointment(user, id))
      .then((result) => {
        if (live) setData(result);
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, id, revision]);
  async function submit() {
    if (
      !data ||
      !action ||
      writing.current ||
      reconcile ||
      !appointmentActions(user, data).includes(action) ||
      (action === 'reschedule' && !slot)
    )
      return;
    const change: AppointmentAction =
      action === 'reschedule'
        ? { kind: action, slot: slot! }
        : { kind: action };
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await authClient().changeAppointment(user, data, change);
      if (mounted.current)
        onChanged(
          action === 'archive'
            ? 'Appointment archived. History retained.'
            : 'Appointment updated.',
        );
    } catch (e: unknown) {
      if (mounted.current) {
        setReconcile(true);
        setAction(null);
        setSlot(null);
        setError(
          e instanceof AuthClientError &&
            [400, 403, 404, 409].includes(e.status)
            ? authErrorMessage(e)
            : 'The update could not be confirmed. Reload the appointment before taking another action.',
        );
      }
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const actions = data ? appointmentActions(user, data) : [];
  return (
    <Card>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">Appointment details</h3>
          <Button disabled={busy} size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
        {error && (
          <ErrorState
            description={error}
            onRetry={busy ? undefined : () => setRevision((n) => n + 1)}
          />
        )}{' '}
        {!data ? (
          !error && <LoadingState />
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <AppointmentBadge status={data.status} />
              {data.emergency && <Badge tone="danger">Emergency</Badge>}
            </div>
            <p className="text-sm font-semibold">
              {data.patientName} · {data.patientNumber}
            </p>
            <p className="text-sm">
              {data.doctorName} · {data.departmentName}
            </p>
            <p className="text-sm">{data.hospitalName}</p>
            <p className="text-sm">
              {dateTime(data.startsAt, data.timeZone)} –{' '}
              {dateTime(data.endsAt, data.timeZone)} ({data.timeZone})
            </p>
            <p className="break-all text-xs text-muted-foreground">
              Appointment ID: {data.id}
            </p>
            <section className="space-y-2 border-t border-border pt-3">
              <h4 className="font-semibold">Status history</h4>
              {data.history.length ? (
                <ol className="space-y-2 text-sm">
                  {data.history.map((h, i) => (
                    <li
                      key={`${h.at}:${h.action}:${i}`}
                      className="flex flex-wrap justify-between gap-2"
                    >
                      <span>
                        {historyLabels[h.action]} · {statusLabels[h.status]}
                      </span>
                      <span className="text-muted-foreground">
                        {dateTime(h.at, data.timeZone)}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No recorded status events.
                </p>
              )}
              {data.historyTruncated && (
                <p className="text-xs text-muted-foreground">
                  Showing the latest 100 events.
                </p>
              )}
            </section>
            {!reconcile && actions.length > 0 && (
              <section className="space-y-3 border-t border-border pt-3">
                <div className="flex flex-wrap gap-2">
                  {actions.map((kind) => (
                    <Button
                      key={kind}
                      disabled={busy}
                      variant={action === kind ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => {
                        setAction(kind);
                        setSlot(null);
                        setError('');
                      }}
                    >
                      {actionLabels[kind]}
                    </Button>
                  ))}
                </div>
                {action && (
                  <div className="space-y-3 rounded-lg border border-border p-3">
                    <h4 className="font-semibold">{actionLabels[action]}</h4>
                    {action === 'reschedule' ? (
                      <>
                        <p className="text-sm text-muted-foreground">
                          Choose a new time with the same doctor and department.
                        </p>
                        {slot ? (
                          <p className="text-sm">
                            New time: {dateTime(slot.startsAt, data.timeZone)} –{' '}
                            {dateTime(slot.endsAt, data.timeZone)}
                          </p>
                        ) : (
                          <SlotCalendar
                            key={`${data.id}:${data.version}`}
                            user={user}
                            doctorId={data.doctorId}
                            departments={[
                              {
                                id: data.departmentId,
                                name: data.departmentName,
                              },
                            ]}
                            timeZone={data.timeZone}
                            onSelect={(s) => setSlot(s)}
                          />
                        )}
                      </>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {action === 'archive'
                          ? 'This removes the appointment from active lists without deleting its history.'
                          : action === 'start'
                            ? 'Starting this encounter creates its medical record and assigns the patient to you.'
                            : action === 'complete'
                              ? 'Complete this encounter and retain the medical record and appointment history.'
                              : 'Confirm the selected status change. Its history will be retained.'}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={busy || (action === 'reschedule' && !slot)}
                        onClick={() => void submit()}
                      >
                        {busy ? 'Saving…' : 'Confirm change'}
                      </Button>
                      <Button
                        disabled={busy}
                        variant="outline"
                        onClick={() => {
                          setAction(null);
                          setSlot(null);
                        }}
                      >
                        Back
                      </Button>
                      {action === 'reschedule' && slot && (
                        <Button
                          disabled={busy}
                          variant="outline"
                          onClick={() => setSlot(null)}
                        >
                          Choose another time
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
function AppointmentCalendar({
  from,
  data,
  onSelect,
}: {
  from: string;
  data: AppointmentPage;
  onSelect: (id: string) => void;
}) {
  const groups = groupAppointmentWeek(from, data.items);
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Showing {data.items.length} of {data.total} appointments in the selected
        week. The calendar shows the current results page only.
      </p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-7">
        {groups.map(({ day, items }) => (
          <section
            key={day}
            className="min-w-0 rounded-lg border border-border p-2"
          >
            <h3 className="mb-2 text-sm font-semibold">
              {new Intl.DateTimeFormat('en-IN', {
                timeZone: 'UTC',
                weekday: 'short',
                day: 'numeric',
                month: 'short',
              }).format(new Date(day))}
            </h3>
            {items.length ? (
              <div className="space-y-2">
                {items.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onSelect(a.id)}
                    className="block w-full space-y-1 rounded-md border border-border bg-accent p-2 text-left text-xs hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <p className="font-semibold">
                      {new Intl.DateTimeFormat('en-IN', {
                        timeZone: a.timeZone,
                        timeStyle: 'short',
                      }).format(new Date(a.startsAt))}
                    </p>
                    <p className="break-words font-medium">{a.patientName}</p>
                    <p className="break-words text-muted-foreground">
                      {a.doctorName} · {a.departmentName}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      <AppointmentBadge status={a.status} />
                      {a.emergency && <Badge tone="danger">Emergency</Badge>}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                No entries on this page
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
export function AppointmentPanel({ user, initialBooking = false }: { user: CurrentUser; initialBooking?: boolean }) {
  const canBrowse = (user.role === 'RECEPTIONIST' || user.role === 'PATIENT') &&
    ['GET /departments/bookable', 'GET /doctors', 'GET /doctors/:id/slots'].every(p => user.permissions.includes(p));
  const canBook = canBrowse && user.permissions.includes('POST /appointments');
  const [mode, setMode] = useState<
    'list' | 'booking' | 'calendar' | 'availability' | 'emergency'
  >(initialBooking && canBook ? 'booking' : 'list');
  const [page, setPage] = useState(1),
    [revision, setRevision] = useState(0),
    [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [day, setDay] = useState<string | null>(null),
    [week, setWeek] = useState('');
  const [department, setDepartment] = useState(''),
    [doctor, setDoctor] = useState(''),
    [status, setStatus] = useState<AppointmentStatus | ''>('');
  const [selected, setSelected] = useState(''),
    [data, setData] = useState<AppointmentPage | null>(null),
    [options, setOptions] = useState<AppointmentFilterOptions | null>(null);
  const [error, setError] = useState(''),
    [optionsError, setOptionsError] = useState(''),
    [notice, setNotice] = useState('');
  const showingAppointments = mode === 'list' || mode === 'calendar';
  // Refresh historical filter choices independently of the currently filtered/paginated rows.
  useLayoutEffect(() => {
    let live = true;
    setOptions(null);
    setOptionsError('');
    if (showingAppointments)
      void Promise.resolve()
        .then(() =>
          authClient().appointments(user, 1, { includeFilters: true }),
        )
        .then((result) => {
          if (!result.filters) throw new Error('Missing appointment filters');
          const next = result.filters;
          if (live) {
            setOptions(next);
            setDepartment((old) =>
              next.departments.some((d) => d.id === old) ? old : '',
            );
            setDoctor((old) =>
              next.doctors.some((d) => d.id === old) ? old : '',
            );
          }
        })
        .catch((e: unknown) => {
          if (live) setOptionsError(authErrorMessage(e));
        });
    return () => {
      live = false;
    };
  }, [user, revision, showingAppointments]);
  const listDay =
    day ?? (user.role === 'PATIENT' ? '' : (options?.today ?? ''));
  const weekStart = week || options?.today || '';
  const range = appointmentWeek(weekStart);
  const from = mode === 'calendar' ? range?.from : listDay || undefined;
  const to = mode === 'calendar' ? range?.to : listDay || undefined;
  const ready =
    showingAppointments &&
    !!options &&
    (mode === 'list' ? !listDay || slotDate(listDay) : !!range);
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    setSelected('');
    if (ready)
      void Promise.resolve()
        .then(() =>
          authClient().appointments(user, page, {
            search,
            ...(from && to ? { from, to } : {}),
            ...(status ? { status } : {}),
            ...(department ? { departmentId: department } : {}),
            ...(doctor ? { doctorId: doctor } : {}),
          }),
        )
        .then((result) => {
          if (live) setData(result);
        })
        .catch((e: unknown) => {
          if (live) setError(authErrorMessage(e));
        });
    return () => {
      live = false;
    };
  }, [
    user,
    page,
    search,
    from,
    to,
    status,
    department,
    doctor,
    ready,
    revision,
    mode,
  ]);
  function refresh() {
    setPage(1);
    setRevision((n) => n + 1);
  }
  function returnToList() {
    setMode('list');
    refresh();
  }
  function booked(a: AppointmentSummary) {
    setNotice(
      `${a.emergency ? 'Emergency appointment' : 'Appointment'} booked. Reference: ${a.id}. Status: Pending.`,
    );
    setDay('');
    setSearch('');
    setDraft('');
    setStatus('');
    setDepartment('');
    setDoctor('');
    returnToList();
  }
  function changeMode(next: 'list' | 'calendar' | 'availability') {
    setMode(next);
    setPage(1);
    setSelected('');
  }
  if (mode === 'emergency' && user.role === 'RECEPTIONIST')
    return (
      <EmergencyBookingPanel
        user={user}
        onBooked={booked}
        onClose={returnToList}
      />
    );
  if (mode === 'booking' && canBook)
    return (
      <BookingPanel user={user} onBooked={booked} onClose={returnToList} />
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" aria-label="Appointment views">
          <Button
            variant={mode === 'list' ? 'default' : 'ghost'}
            onClick={() => changeMode('list')}
          >
            List
          </Button>
          <Button
            variant={mode === 'calendar' ? 'default' : 'ghost'}
            onClick={() => changeMode('calendar')}
          >
            Calendar
          </Button>
          {canBrowse && (
            <Button
              variant={mode === 'availability' ? 'default' : 'ghost'}
              onClick={() => changeMode('availability')}
            >
              Doctor availability
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {user.role === 'RECEPTIONIST' && (
            <Button
              variant="outline"
              onClick={() => {
                setNotice('');
                setMode('emergency');
              }}
            >
              <AlertTriangle /> Emergency booking
            </Button>
          )}
          {canBook && (
            <Button
              onClick={() => {
                setNotice('');
                setMode('booking');
              }}
            >
              <Plus /> Book appointment
            </Button>
          )}
        </div>
      </div>
      {notice && (
        <p
          className="break-words rounded-lg bg-success-surface p-3 text-sm text-success"
          role="status"
        >
          {notice}
        </p>
      )}
      {mode === 'availability' && canBrowse ? (
        <BookableAvailability user={user} />
      ) : (
        <Card>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">
                  {mode === 'calendar'
                    ? 'Appointment calendar'
                    : user.role === 'PATIENT'
                      ? 'My appointments'
                      : listDay === options?.today
                        ? 'Today’s appointments'
                        : 'Appointments'}
                  {data ? ` · ${data.total}` : ''}
                </h2>
                {options && (
                  <p className="text-xs text-muted-foreground">
                    Hospital time zone: {options.timeZone}
                  </p>
                )}
              </div>
              <Button size="sm" variant="outline" onClick={refresh}>
                <RefreshCw /> Refresh
              </Button>
            </div>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(draft.trim());
                setPage(1);
                setSelected('');
              }}
            >
              <div className="min-w-48 flex-1">
                <Label htmlFor="appointment-search">Search appointments</Label>
                <Input
                  id="appointment-search"
                  value={draft}
                  maxLength={120}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Patient, UHID or doctor"
                />
              </div>
              {mode === 'calendar' ? (
                <div>
                  <Label htmlFor="appointment-week">Week starting</Label>
                  <Input
                    id="appointment-week"
                    type="date"
                    min="1000-01-01"
                    max="9999-12-25"
                    value={weekStart}
                    onChange={(e) => {
                      setWeek(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
              ) : (
                <div>
                  <Label htmlFor="appointment-day">Date (hospital local)</Label>
                  <Input
                    id="appointment-day"
                    type="date"
                    value={listDay}
                    onChange={(e) => {
                      setDay(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
              )}
              <div>
                <Label htmlFor="appointment-department">Department</Label>
                <Select
                  id="appointment-department"
                  disabled={!options}
                  value={department}
                  onChange={(e) => {
                    setDepartment(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All departments</option>
                  {options?.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </div>
              {user.role !== 'DOCTOR' && (
                <div>
                  <Label htmlFor="appointment-doctor">Doctor</Label>
                  <Select
                    id="appointment-doctor"
                    disabled={!options}
                    value={doctor}
                    onChange={(e) => {
                      setDoctor(e.target.value);
                      setPage(1);
                    }}
                  >
                    <option value="">All doctors</option>
                    {options?.doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <div>
                <Label htmlFor="appointment-status">Status</Label>
                <Select
                  id="appointment-status"
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value as AppointmentStatus | '');
                    setPage(1);
                  }}
                >
                  <option value="">All statuses</option>
                  {appointmentStatuses.map((s) => (
                    <option key={s} value={s}>
                      {statusLabels[s]}
                    </option>
                  ))}
                </Select>
              </div>
              <Button type="submit">Search</Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDay('');
                  setWeek('');
                  setDraft('');
                  setSearch('');
                  setDoctor('');
                  setDepartment('');
                  setStatus('');
                  setPage(1);
                }}
              >
                Clear filters
              </Button>
            </form>
            {options?.truncated && (
              <p className="text-xs text-muted-foreground">
                Filter choices are limited to 200 per category. Search by doctor
                or patient name to find other records.
              </p>
            )}
            {mode === 'calendar' && range && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={range.from < '1000-01-08'}
                  onClick={() => {
                    setWeek(shiftSlotDate(range.from, -7));
                    setPage(1);
                  }}
                >
                  Previous week
                </Button>
                <span className="text-xs text-muted-foreground">
                  {range.from} – {range.to}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={range.from > '9999-12-18'}
                  onClick={() => {
                    setWeek(shiftSlotDate(range.from, 7));
                    setPage(1);
                  }}
                >
                  Next week
                </Button>
              </div>
            )}
            {optionsError ? (
              <ErrorState description={optionsError} onRetry={refresh} />
            ) : error ? (
              <ErrorState description={error} onRetry={refresh} />
            ) : !options ? (
              <LoadingState label="Loading appointment filters…" />
            ) : !ready ? (
              <EmptyState
                title="Choose a valid date"
                description="Select a hospital-local calendar date."
              />
            ) : !data ? (
              <LoadingState label="Loading appointments…" />
            ) : mode === 'calendar' && range ? (
              <>
                <AppointmentCalendar
                  from={range.from}
                  data={data}
                  onSelect={setSelected}
                />
                <Pager
                  page={page}
                  totalPages={data.totalPages}
                  change={setPage}
                />
              </>
            ) : !data.items.length ? (
              <>
                <EmptyState
                  title="No appointments found"
                  description="Change your filters or book an appointment."
                />
                {page > 1 && (
                  <Pager
                    page={page}
                    totalPages={data.totalPages}
                    change={setPage}
                  />
                )}
              </>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[600px] text-left text-sm">
                    <thead className="bg-accent text-foreground">
                      <tr>
                        {[
                          'Time / ID',
                          'Patient',
                          'Doctor / Department',
                          'Status',
                          'Actions',
                        ].map((t) => (
                          <th key={t} className="p-3">
                            {t}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((a) => (
                        <tr key={a.id} className="border-b border-border">
                          <td className="p-3">
                            <p className="font-semibold">
                              {dateTime(a.startsAt, a.timeZone)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {a.id.slice(0, 8)}
                            </p>
                          </td>
                          <td className="p-3">
                            <p className="font-semibold">{a.patientName}</p>
                            <p className="text-xs text-muted-foreground">
                              UHID: {a.patientNumber}
                            </p>
                          </td>
                          <td className="p-3">
                            <p>{a.doctorName}</p>
                            <p className="text-xs text-muted-foreground">
                              {a.departmentName}
                            </p>
                          </td>
                          <td className="p-3">
                            <div className="flex flex-wrap gap-1">
                              <AppointmentBadge status={a.status} />
                              {a.emergency && (
                                <Badge tone="danger">Emergency</Badge>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
                            <Button size="sm" onClick={() => setSelected(a.id)}>
                              Details
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  page={page}
                  totalPages={data.totalPages}
                  change={setPage}
                />
              </>
            )}
            {selected && (
              <AppointmentDetails
                key={selected}
                user={user}
                id={selected}
                onClose={() => setSelected('')}
                onChanged={(message) => {
                  setNotice(message);
                  setSelected('');
                  refresh();
                }}
              />
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
export function AppointmentWorkspace({ user }: { user: CurrentUser }) {
  return (
    <div className="space-y-4">
      <PageHeader
        title="Appointment Management"
        description="Book and manage hospital appointments."
        icon={CalendarDays}
      />
      <AppointmentPanel user={user} />
      {user.role === 'RECEPTIONIST' && user.permissions.includes('GET /lab-orders') && user.permissions.includes('POST /lab-orders/:id/collect') && (
        <LabOrdersPanel user={user} view="samples" />
      )}
    </div>
  );
}
