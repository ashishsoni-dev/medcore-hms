'use client';

import { validateScheduleForm } from '../../lib/administration-validation';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarDays, Plus, RefreshCw } from 'lucide-react';
import type {
  AvailabilityException,
  AvailabilityWindow,
  CurrentUser,
  DoctorSchedule,
} from '@medcore/types';
import {
  authClient,
  AuthClientError,
  authErrorMessage,
  type DoctorPage,
} from '../../lib/auth-client';

import { SlotCalendar } from './bookable-availability';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';

const days = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
function message(error: unknown) {
  if (error instanceof AuthClientError) {
    if (error.code === 'SCHEDULE_CHANGED')
      return 'The schedule changed. Reload it before editing again.';
    if (error.code === 'SCHEDULE_IN_USE')
      return 'Resolve open appointments before changing this schedule.';
    if (error.code === 'DOCTOR_DEPARTMENT_UNAVAILABLE')
      return 'Choose an active department assigned to this doctor.';
    if (error.status === 404)
      return 'Doctor or schedule is no longer accessible.';
  }
  return authErrorMessage(error);
}
function dateAt(zone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
function Editor({
  user,
  schedule,
  busy,
  blocked,
  onSave,
}: {
  user: CurrentUser;
  schedule: DoctorSchedule;
  busy: boolean;
  blocked: boolean;
  onSave: (s: DoctorSchedule) => void;
}) {
  const [tab, setTab] = useState<'calendar' | 'weekly' | 'exceptions'>(
    'weekly',
  );
  const [windows, setWindows] = useState(schedule.windows);
  const [exceptions, setExceptions] = useState(schedule.exceptions);
  const [error, setError] = useState('');
  const dirty =
    JSON.stringify(windows) !== JSON.stringify(schedule.windows) ||
    JSON.stringify(exceptions) !== JSON.stringify(schedule.exceptions);
  const disabled = busy || blocked;
  const firstDepartment = schedule.departments.find((d) => d.active);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    const normalized = validateScheduleForm({ timeZone: schedule.timeZone, revision: schedule.revision, windows, exceptions });
    if (
      !normalized ||
      normalized.windows.some(
        (w) =>
          !schedule.departments.some(
            (d) => d.id === w.departmentId && d.active,
          ),
      )
    ) {
      setError(
        'Check time ranges, slot durations (5–120 minutes), dates, active departments and overlaps. Each schedule supports up to 48 windows and 48 exceptions.',
      );
      return;
    }
    setError('');
    onSave({ ...schedule, ...normalized });
  }
  function windowAt(i: number, patch: Partial<AvailabilityWindow>) {
    setWindows((old) => old.map((w, n) => (n === i ? { ...w, ...patch } : w)));
  }
  function exceptionAt(i: number, patch: Partial<AvailabilityException>) {
    setExceptions((old) =>
      old.map((w, n) => (n === i ? { ...w, ...patch } : w)),
    );
  }
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">{schedule.doctorName}</h2>
            <p className="text-sm text-muted-foreground">
              Time zone: {schedule.timeZone}
            </p>
          </div>
          <span className="rounded-full bg-accent px-3 py-1 text-sm text-primary">
            Recurring schedule
          </span>
        </div>
        <div
          className="flex flex-wrap gap-2 border-b border-border"
          aria-label="Availability views"
        >
          {(['calendar', 'weekly', 'exceptions'] as const).map((t) => (
            <Button
              key={t}
              variant={tab === t ? 'secondary' : 'ghost'}
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
            >
              {t === 'calendar'
                ? 'Calendar'
                : t === 'weekly'
                  ? 'Weekly schedule'
                  : 'Date exceptions'}
            </Button>
          ))}
        </div>
        {tab === 'calendar' ? (
          <>
            <p className="text-sm text-muted-foreground">
              Calendar reflects the saved schedule, not unsaved changes.
            </p>
            <SlotCalendar
              user={user}
              doctorId={schedule.doctorId}
              departments={schedule.departments.filter((d) => d.active)}
              timeZone={schedule.timeZone}
              week
            />
          </>
        ) : (
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={disabled} className="space-y-4">
              {tab === 'weekly' ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-muted-foreground">
                      Set working hours and appointment duration for each
                      assigned department. End time may be 24:00.
                    </p>
                    <Button
                      size="sm"
                      disabled={
                        disabled || !firstDepartment || windows.length >= 48
                      }
                      onClick={() => {
                        if (firstDepartment)
                          setWindows((old) => [
                            ...old,
                            {
                              weekday: 1,
                              startTime: '09:00',
                              endTime: '12:00',
                              slotMinutes: 30,
                              departmentId: firstDepartment.id,
                            },
                          ]);
                      }}
                    >
                      <Plus /> Add availability
                    </Button>
                  </div>
                  {!windows.length && (
                    <EmptyState
                      title="No weekly availability"
                      description="Add a working window to configure the schedule."
                    />
                  )}
                  {windows.map((w, i) => (
                    <div
                      key={i}
                      className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-6 items-end"
                    >
                      <div>
                        <Label htmlFor={`weekday-${i}`}>Weekday</Label>
                        <Select
                          id={`weekday-${i}`}
                          value={w.weekday}
                          onChange={(e) =>
                            windowAt(i, {
                              weekday: Number(
                                e.target.value,
                              ) as AvailabilityWindow['weekday'],
                            })
                          }
                        >
                          {days.map((d, n) => (
                            <option key={d} value={n}>
                              {d}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor={`department-${i}`}>Department</Label>
                        <Select
                          id={`department-${i}`}
                          value={w.departmentId}
                          onChange={(e) =>
                            windowAt(i, { departmentId: e.target.value })
                          }
                        >
                          {schedule.departments.map((d) => (
                            <option
                              key={d.id}
                              value={d.id}
                              disabled={!d.active}
                            >
                              {d.name}
                              {!d.active ? ' (inactive)' : ''}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor={`start-${i}`}>Start (HH:mm)</Label>
                        <Input
                          id={`start-${i}`}
                          required
                          maxLength={5}
                          value={w.startTime}
                          onChange={(e) =>
                            windowAt(i, { startTime: e.target.value })
                          }
                        />
                      </div>
                      <div>
                        <Label htmlFor={`end-${i}`}>End (HH:mm)</Label>
                        <Input
                          id={`end-${i}`}
                          required
                          maxLength={5}
                          value={w.endTime}
                          onChange={(e) =>
                            windowAt(i, { endTime: e.target.value })
                          }
                        />
                      </div>
                      <div>
                        <Label htmlFor={`duration-${i}`}>Slot minutes</Label>
                        <Input
                          id={`duration-${i}`}
                          type="number"
                          min={5}
                          max={120}
                          required
                          value={
                            Number.isFinite(w.slotMinutes) ? w.slotMinutes : ''
                          }
                          onChange={(e) =>
                            windowAt(i, { slotMinutes: e.target.valueAsNumber })
                          }
                        />
                      </div>
                      <Button
                        variant="outline"
                        onClick={() =>
                          setWindows((old) => old.filter((_, n) => n !== i))
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-muted-foreground">
                      Date exceptions block part or all of a day across this
                      doctor&apos;s departments.
                    </p>
                    <Button
                      size="sm"
                      disabled={disabled || exceptions.length >= 48}
                      onClick={() =>
                        setExceptions((old) => [
                          ...old,
                          {
                            date: dateAt(schedule.timeZone),
                            unavailable: true,
                          },
                        ])
                      }
                    >
                      <Plus /> Add date exception
                    </Button>
                  </div>
                  {!exceptions.length && (
                    <EmptyState
                      title="No date exceptions"
                      description="Add leave or another unavailable period."
                    />
                  )}
                  {exceptions.map((ex, i) => (
                    <div
                      key={i}
                      className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-5 items-end"
                    >
                      <div>
                        <Label htmlFor={`date-${i}`}>Date</Label>
                        <Input
                          id={`date-${i}`}
                          type="date"
                          required
                          value={ex.date}
                          onChange={(e) =>
                            exceptionAt(i, { date: e.target.value })
                          }
                        />
                      </div>
                      <div>
                        <Label htmlFor={`period-${i}`}>
                          Unavailable period
                        </Label>
                        <Select
                          id={`period-${i}`}
                          value={ex.startTime === undefined ? 'day' : 'partial'}
                          onChange={(e) =>
                            setExceptions((old) =>
                              old.map((item, n) =>
                                n !== i
                                  ? item
                                  : e.target.value === 'day'
                                    ? { date: item.date, unavailable: true }
                                    : {
                                        ...item,
                                        startTime: '09:00',
                                        endTime: '12:00',
                                      },
                              ),
                            )
                          }
                        >
                          <option value="day">All day</option>
                          <option value="partial">Partial day</option>
                        </Select>
                      </div>
                      {ex.startTime !== undefined && (
                        <>
                          <div>
                            <Label htmlFor={`ex-start-${i}`}>
                              Start (HH:mm)
                            </Label>
                            <Input
                              id={`ex-start-${i}`}
                              required
                              maxLength={5}
                              value={ex.startTime}
                              onChange={(e) =>
                                exceptionAt(i, { startTime: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <Label htmlFor={`ex-end-${i}`}>End (HH:mm)</Label>
                            <Input
                              id={`ex-end-${i}`}
                              required
                              maxLength={5}
                              value={ex.endTime ?? ''}
                              onChange={(e) =>
                                exceptionAt(i, { endTime: e.target.value })
                              }
                            />
                          </div>
                        </>
                      )}
                      <Button
                        variant="outline"
                        onClick={() =>
                          setExceptions((old) => old.filter((_, n) => n !== i))
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </>
              )}
            </fieldset>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
              <Button type="submit" disabled={disabled || !dirty}>
                {busy ? 'Saving…' : 'Save schedule'}
              </Button>
              <Button
                variant="outline"
                disabled={disabled || !dirty}
                onClick={() => {
                  setWindows(schedule.windows);
                  setExceptions(schedule.exceptions);
                  setError('');
                }}
              >
                Discard changes
              </Button>
              {dirty && (
                <span className="text-xs text-muted-foreground">
                  Unsaved changes
                </span>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
function SchedulePanel({ user, id }: { user: CurrentUser; id: string }) {
  const [schedule, setSchedule] = useState<DoctorSchedule | null>(null),
    [ready, setReady] = useState(false),
    [version, setVersion] = useState(0),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [blocked, setBlocked] = useState(false);
  const generation = useRef(0),
    writing = useRef(false);
  useLayoutEffect(() => {
    const gen = ++generation.current;
    setReady(false);
    setError('');
    void Promise.resolve()
      .then(() => authClient().doctorSchedule(user, id))
      .then((result) => {
        if (gen !== generation.current) return;
        setSchedule(result);
        setReady(true);
        setBlocked(false);
      })
      .catch((e: unknown) => {
        if (gen !== generation.current) return;
        setSchedule(null);
        setError(message(e));
      });
    return () => {
      generation.current = gen + 1;
    };
  }, [user, id, version]);
  async function save(input: DoctorSchedule) {
    if (writing.current || !ready || blocked) return;
    writing.current = true;
    const gen = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await authClient().updateDoctorSchedule(user, id, input);
      if (gen === generation.current) {
        setSchedule(result);
        setNotice('Schedule saved.');
      }
    } catch (e) {
      if (gen === generation.current) {
        setError(message(e));
        if (
          !(e instanceof AuthClientError) ||
          e.status >= 500 ||
          e.status === 401 ||
          e.code === 'SCHEDULE_CHANGED'
        ) {
          setBlocked(true);
          setError(
            'The save could not be confirmed or the schedule changed. Reload before editing again.',
          );
        }
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  function reload() {
    setSchedule(null);
    setNotice('');
    setVersion((v) => v + 1);
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end">
        <Button variant="outline" size="sm" disabled={busy} onClick={reload}>
          <RefreshCw /> Reload schedule
        </Button>
      </div>
      {error && (
        <ErrorState title="Schedule action failed" description={error} />
      )}
      {notice && (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      )}
      {!ready && !error && <LoadingState label="Loading doctor schedule…" />}
      {schedule && (
        <div hidden={!ready}>
          <Editor
            key={schedule.revision}
            user={user}
            schedule={schedule}
            busy={busy}
            blocked={blocked}
            onSave={(s) => void save(s)}
          />
        </div>
      )}
    </div>
  );
}
function AdminSelection({ user }: { user: CurrentUser }) {
  const [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [page, setPage] = useState(1),
    [result, setResult] = useState<DoctorPage | null>(null),
    [error, setError] = useState(''),
    [selected, setSelected] = useState(''),
    [retry, setRetry] = useState(0);
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void Promise.resolve()
      .then(() => authClient().doctors(user.id, user.hospitalId!, page, search))
      .then((data) => {
        if (!live) return;
        setResult(data);
        setSelected((old) => (data.items.some((d) => d.id === old) ? old : ''));
      })
      .catch((e: unknown) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, search, retry]);
  return (
    <>
      <Card>
        <CardContent className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSelected('');
              setPage(1);
              setSearch(draft.trim());
              setRetry((n) => n + 1);
            }}
          >
            <div className="min-w-48 flex-1">
              <Label htmlFor="schedule-search">Search doctor</Label>
              <Input
                id="schedule-search"
                value={draft}
                maxLength={120}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Name or specialization"
              />
            </div>
            <Button type="submit">Search</Button>
          </form>
          {error ? (
            <ErrorState
              description={error}
              onRetry={() => setRetry((n) => n + 1)}
            />
          ) : !result ? (
            <LoadingState label="Loading doctors…" />
          ) : !result.items.length ? (
            <EmptyState
              title="No doctors found"
              description="Create doctor profiles in Hospital Administration or change the search."
            />
          ) : (
            <>
              <div>
                <Label htmlFor="schedule-doctor">Doctor</Label>
                <Select
                  id="schedule-doctor"
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  <option value="">Choose a doctor</option>
                  {result.items.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.specialisation}
                      {!d.active || !d.accountActive ? ' (inactive)' : ''}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page === 1}
                  onClick={() => {
                    setSelected('');
                    setPage((p) => p - 1);
                  }}
                >
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {page} of {Math.max(1, result.totalPages)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= result.totalPages}
                  onClick={() => {
                    setSelected('');
                    setPage((p) => p + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      {selected && (
        <div hidden={!result || !result.items.some((d) => d.id === selected)}>
          <SchedulePanel key={selected} user={user} id={selected} />
        </div>
      )}
    </>
  );
}
export function DoctorAvailability({ user }: { user: CurrentUser }) {
  return (
    <div className="space-y-4">
      <PageHeader
        title="Doctor Availability Calendar"
        description="Manage doctor schedules and date exceptions."
        icon={CalendarDays}
      />
      {user.role === 'HOSPITAL_ADMIN' ? (
        <AdminSelection user={user} />
      ) : user.doctorId ? (
        <SchedulePanel key={user.doctorId} user={user} id={user.doctorId} />
      ) : (
        <EmptyState
          title="Doctor profile required"
          description="Ask your hospital administrator to configure and activate your doctor profile."
        />
      )}
    </div>
  );
}
