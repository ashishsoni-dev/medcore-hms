'use client';

import { useLayoutEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  AppointmentSlot,
  BookableSlots,
  CurrentUser,
} from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { shiftSlotDate, slotDate, slotDateAt } from '../../lib/slot-wire';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';

type SelectSlot = (
  slot: AppointmentSlot,
  timeZone: string,
  doctorName: string,
  departmentName: string,
) => void;
type DepartmentChoice = { id: string; name: string };
export type EmergencyDoctorChoice = {
  doctorId: string;
  departmentId: string;
  doctorName: string;
  departmentName: string;
};
type SelectDoctor = (choice: EmergencyDoctorChoice) => void;
function timeLabel(value: string, zone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}
function PageControls({
  page,
  totalPages,
  change,
}: {
  page: number;
  totalPages: number;
  change: (page: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={page <= 1}
        onClick={() => change(page - 1)}
      >
        Previous
      </Button>
      <span className="text-xs text-muted-foreground">
        Page {page} of {Math.max(1, totalPages)}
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
/** Shared live availability. Selection is optional; calendar views remain read-only. */
export function SlotCalendar({
  user,
  doctorId,
  departments,
  timeZone,
  week = false,
  onSelect,
}: {
  user: CurrentUser;
  doctorId: string;
  departments: DepartmentChoice[];
  timeZone?: string;
  week?: boolean;
  onSelect?: (slot: AppointmentSlot, zone: string) => void;
}) {
  const today = timeZone ? slotDateAt(timeZone, new Date()) : '';
  const [from, setFrom] = useState(today),
    [department, setDepartment] = useState(
      departments.length === 1 ? departments[0].id : '',
    ),
    [version, setVersion] = useState(0),
    [data, setData] = useState<BookableSlots | null>(null),
    [error, setError] = useState('');
  const last = today ? shiftSlotDate(today, 90) : '';
  const to = slotDate(from)
    ? week
      ? last && shiftSlotDate(from, 6) > last
        ? last
        : shiftSlotDate(from, 6)
      : from
    : '';
  const valid =
    slotDate(from) &&
    slotDate(to) &&
    from <= to &&
    (!today || from >= today) &&
    (!last || to <= last);
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    if (valid)
      void Promise.resolve()
        .then(() =>
          authClient().doctorSlots(
            user,
            doctorId,
            from,
            to,
            department || null,
          ),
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
  }, [user, doctorId, from, to, department, valid, version]);
  const days = data
    ? Array.from(
        {
          length:
            Math.round(
              (Date.parse(data.to) - Date.parse(data.from)) / 86400000,
            ) + 1,
        },
        (_, i) => shiftSlotDate(data.from, i),
      )
    : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="slot-date">
            {week ? 'Week starting' : 'Appointment date'} (hospital local)
          </Label>
          <Input
            id="slot-date"
            type="date"
            min={today || undefined}
            max={last || undefined}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        {departments.length > 1 && (
          <div className="min-w-40 flex-1">
            <Label htmlFor="slot-department">Department</Label>
            <Select
              id="slot-department"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            >
              <option value="">All assigned departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!valid}
          onClick={() => setVersion((n) => n + 1)}
        >
          <RefreshCw /> Refresh slots
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Availability reflects saved schedules and current bookings. Availability
        is not a reservation. Booking checks the current schedule and conflicts
        again.
      </p>
      {!valid ? (
        <EmptyState
          title="Choose an appointment date"
          description="Select a date within the next 90 days in the hospital time zone."
        />
      ) : error ? (
        <ErrorState
          description={error}
          onRetry={() => setVersion((n) => n + 1)}
        />
      ) : !data ? (
        <LoadingState label="Checking live availability…" />
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Time zone: {data.timeZone} · {data.slots.length} available slots
            {week ? ` · ${data.occupied.length} occupied` : null}
          </p>
          <div
            className={
              week ? 'grid gap-2 sm:grid-cols-2 xl:grid-cols-7' : 'grid gap-3'
            }
          >
            {days.map((day) => {
              const slots = [
                ...data.slots.map((s) => ({ ...s, occupied: false })),
                ...data.occupied.map((s) => ({
                  ...s,
                  id: s.startsAt,
                  occupied: true,
                })),
              ]
                .filter(
                  (s) =>
                    slotDateAt(data.timeZone, new Date(s.startsAt)) === day,
                )
                .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
              return (
                <section
                  key={day}
                  className="min-w-0 rounded-lg border border-border p-3"
                >
                  <h3 className="mb-2 text-sm font-semibold">
                    {new Intl.DateTimeFormat('en-IN', {
                      timeZone: 'UTC',
                      weekday: 'short',
                      day: 'numeric',
                      month: 'short',
                    }).format(new Date(day))}
                  </h3>
                  {slots.length ? (
                    <div
                      className={
                        week
                          ? 'space-y-2'
                          : 'grid gap-2 sm:grid-cols-2 lg:grid-cols-4'
                      }
                    >
                      {slots.map((s) => (
                        <div
                          key={s.id}
                          className={
                            s.occupied
                              ? 'rounded-md border border-border bg-muted p-2 text-xs'
                              : 'rounded-md bg-accent p-2 text-xs'
                          }
                        >
                          <p
                            className={
                              s.occupied
                                ? 'font-semibold text-muted-foreground'
                                : 'font-semibold text-primary'
                            }
                          >
                            {timeLabel(s.startsAt, data.timeZone)} –{' '}
                            {timeLabel(s.endsAt, data.timeZone)}
                          </p>
                          <p className="break-words text-muted-foreground">
                            {departments.find((d) => d.id === s.departmentId)
                              ?.name ?? 'Assigned department'}
                          </p>
                          {s.occupied && (
                            <p className="text-xs font-medium">Occupied</p>
                          )}
                          {onSelect && !s.occupied && (
                            <Button
                              className="mt-2 w-full"
                              size="sm"
                              onClick={() => {
                                const slot = data.slots.find(
                                  (slot) => slot.id === s.id,
                                );
                                if (slot) onSelect(slot, data.timeZone);
                              }}
                            >
                              Select
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No available slots
                    </p>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
function DoctorChoices({
  user,
  department,
  onSelect,
  onDoctorSelect,
}: {
  user: CurrentUser;
  department: DepartmentChoice;
  onSelect?: SelectSlot;
  onDoctorSelect?: SelectDoctor;
}) {
  const [page, setPage] = useState(1),
    [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [version, setVersion] = useState(0),
    [selected, setSelected] = useState(''),
    [data, setData] = useState<Awaited<
      ReturnType<ReturnType<typeof authClient>['bookableDoctors']>
    > | null>(null),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    void Promise.resolve()
      .then(() =>
        authClient().bookableDoctors(user, department.id, page, search),
      )
      .then((result) => {
        if (live) {
          setData(result);
          setSelected((old) =>
            result.items.some((d) => d.id === old) ? old : '',
          );
        }
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, department.id, page, search, version]);
  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSelected('');
          setPage(1);
          setSearch(draft.trim());
          setVersion((n) => n + 1);
        }}
      >
        <div className="min-w-40 flex-1">
          <Label htmlFor="bookable-search">Search doctors</Label>
          <Input
            id="bookable-search"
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
          onRetry={() => setVersion((n) => n + 1)}
        />
      ) : !data ? (
        <LoadingState label="Loading doctors…" />
      ) : !data.items.length ? (
        <EmptyState
          title="No doctors found"
          description="Choose another department or search."
        />
      ) : (
        <>
          <div>
            <Label htmlFor="bookable-doctor">Doctor</Label>
            <Select
              id="bookable-doctor"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Choose a doctor</option>
              {data.items.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.specialisation} · ₹{d.consultationFee}
                </option>
              ))}
            </Select>
          </div>
          <PageControls
            page={page}
            totalPages={data.totalPages}
            change={(n) => {
              setSelected('');
              setPage(n);
            }}
          />
          {data.items.some((d) => d.id === selected) &&
            (onDoctorSelect ? (
              <Button
                onClick={() => {
                  const doctor = data.items.find((d) => d.id === selected);
                  if (doctor)
                    onDoctorSelect({
                      doctorId: doctor.id,
                      departmentId: department.id,
                      doctorName: doctor.name,
                      departmentName: department.name,
                    });
                }}
              >
                Choose doctor
              </Button>
            ) : (
              <SlotCalendar
                key={`${department.id}:${selected}`}
                user={user}
                doctorId={selected}
                departments={[department]}
                onSelect={
                  onSelect
                    ? (slot, zone) => {
                        const doctor = data.items.find(
                          (d) => d.id === slot.doctorId,
                        );
                        if (doctor)
                          onSelect(slot, zone, doctor.name, department.name);
                      }
                    : undefined
                }
              />
            ))}
        </>
      )}
    </div>
  );
}
export function BookableAvailability({
  user,
  onSelect,
  onDoctorSelect,
}: {
  user: CurrentUser;
  onSelect?: SelectSlot;
  onDoctorSelect?: SelectDoctor;
}) {
  const [page, setPage] = useState(1),
    [version, setVersion] = useState(0),
    [selected, setSelected] = useState(''),
    [data, setData] = useState<Awaited<
      ReturnType<ReturnType<typeof authClient>['bookableDepartments']>
    > | null>(null),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setError('');
    void Promise.resolve()
      .then(() => authClient().bookableDepartments(user, page))
      .then((result) => {
        if (live) {
          setData(result);
          setSelected((old) =>
            result.items.some((d) => d.id === old) ? old : '',
          );
        }
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, version]);
  const department = data?.items.find((d) => d.id === selected);
  return (
    <Card>
      <CardContent className="space-y-4">
        <h2 className="text-lg font-semibold">
          {onDoctorSelect ? 'Choose emergency doctor' : 'Doctor availability'}
        </h2>
        {error ? (
          <ErrorState
            description={error}
            onRetry={() => setVersion((n) => n + 1)}
          />
        ) : !data ? (
          <LoadingState label="Loading departments…" />
        ) : !data.items.length ? (
          <EmptyState
            title="No bookable departments"
            description="No active doctors are currently assigned to available departments."
          />
        ) : (
          <>
            <div>
              <Label htmlFor="bookable-department">Department</Label>
              <Select
                id="bookable-department"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Choose a department</option>
                {data.items.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </div>
            <PageControls
              page={page}
              totalPages={data.totalPages}
              change={(n) => {
                setSelected('');
                setPage(n);
              }}
            />
            {department && (
              <DoctorChoices
                key={department.id}
                user={user}
                department={department}
                onSelect={onSelect}
                onDoctorSelect={onDoctorSelect}
              />
            )}
          </>
        )}
        <p className="text-xs text-muted-foreground">
          {onDoctorSelect
            ? 'Select an active doctor and department. The server checks current conflicts before booking.'
            : 'Select a department, doctor and available time within your hospital.'}
        </p>
      </CardContent>
    </Card>
  );
}
