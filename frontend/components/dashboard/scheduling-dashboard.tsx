'use client';

import { useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import {
  BedDouble,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FlaskConical,
  Receipt,
  RefreshCw,
  Search,
  Stethoscope,
  Users,
  Zap,
} from 'lucide-react';
import type {
  AppointmentStatus,
  AppointmentSummary,
  CurrentUser,
  SchedulingDashboard as SchedulingData,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  canOpenWorkspace,
  type PatientPage,
} from '../../lib/auth-client';
import { appointmentStatuses, statusLabels } from '../../lib/appointment-wire';
import { dashboardMonth } from '../../lib/scheduling-dashboard-wire';
import { Card, CardContent } from '../ui/card';
import { Badge, type BadgeTone } from '../ui/badge';
import { Button } from '../ui/button';
import { PageHeader, StatCard } from '../shared/page-header';
import {
  DataTable,
  type DataColumn,
  Pagination,
  SearchField,
} from '../shared/data-table';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { NavigationPending } from '../shared/navigation-pending';

const statusTone: Record<AppointmentStatus, BadgeTone> = {
  PENDING: 'warning',
  CONFIRMED: 'success',
  IN_PROGRESS: 'info',
  COMPLETED: 'success',
  CANCELLED: 'danger',
  NO_SHOW: 'neutral',
};
function dateLabel(
  value: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
) {
  return new Intl.DateTimeFormat('en-IN', { ...options, timeZone }).format(
    new Date(value),
  );
}
function clock(value: string, timeZone: string) {
  return dateLabel(value, timeZone, { hour: '2-digit', minute: '2-digit' });
}
function LinkAction({
  user,
  href,
  label,
}: {
  user: CurrentUser;
  href: string;
  label: string;
}) {
  if (!canOpenWorkspace(user, href)) return null;
  return (
    <Link
      href={href}
      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-accent/50 p-3 text-sm font-semibold text-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      {label}
      <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
      <NavigationPending />
    </Link>
  );
}
function PatientLookup({ user }: { user: CurrentUser }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState<{
    search: string;
    page: number;
    revision: number;
  } | null>(null);
  const [result, setResult] = useState<PatientPage | null>(null);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    if (query)
      void authClient()
        .patients(user, query.page, query.search)
        .then((data) => {
          if (!live) return;
          if (data.page > Math.max(1, data.totalPages)) {
            setQuery((q) =>
              q ? { ...q, page: Math.max(1, data.totalPages) } : q,
            );
            return;
          }
          setResult(data);
        })
        .catch((failure: unknown) => {
          if (live) setError(authErrorMessage(failure));
        });
    return () => {
      live = false;
    };
  }, [user, query]);
  return (
    <Card>
      <CardContent className="space-y-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Search className="size-5 text-primary" aria-hidden="true" />
          Patient lookup
        </h2>
        <p className="text-sm text-muted-foreground">
          Search patients currently assigned to your care.
        </p>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const search = draft.trim();
            if (search)
              setQuery((q) => ({
                search,
                page: 1,
                revision: (q?.revision ?? 0) + 1,
              }));
          }}
        >
          <SearchField
            value={draft}
            onChange={(v) => setDraft(v.slice(0, 120))}
            label="Patient name or UHID"
            placeholder="Name or UHID"
          />
          <Button type="submit" disabled={!draft.trim()}>
            Search
          </Button>
        </form>
        {error ? (
          <ErrorState
            description={error}
            onRetry={() =>
              setQuery((q) => (q ? { ...q, revision: q.revision + 1 } : q))
            }
          />
        ) : query && !result ? (
          <LoadingState label="Searching assigned patients…" />
        ) : result ? (
          <>
            {result.items.length ? (
              <ul className="divide-y divide-border">
                {result.items.map((p) => (
                  <li key={p.id} className="break-words py-2">
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-xs text-muted-foreground">
                      UHID: {p.patientNumber}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title="No assigned patients found"
                description="Try a different name or UHID."
              />
            )}
            <Pagination
              page={result.page}
              pageSize={20}
              total={result.total}
              onPageChange={(page) => setQuery((q) => (q ? { ...q, page } : q))}
            />
          </>
        ) : null}
        <LinkAction
          user={user}
          href="/patients"
          label="Open Patient Management"
        />
      </CardContent>
    </Card>
  );
}
function FollowupCalendar({
  data,
  user,
}: {
  data: Extract<SchedulingData, { role: 'DOCTOR' }>;
  user: CurrentUser;
}) {
  const { first, dates } = dashboardMonth(data.today),
    counts = new Map(data.upcomingDates.map((d) => [d.date, d.count]));
  const monthLabel = dateLabel(data.today + 'T00:00:00.000Z', 'UTC', {
    month: 'long',
    year: 'numeric',
  });
  return (
    <Card>
      <CardContent className="space-y-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <CalendarDays className="size-5 text-primary" aria-hidden="true" />
          Upcoming visits &amp; follow-ups
        </h2>
        <p className="text-sm font-medium">{monthLabel}</p>
        <div
          className="grid grid-cols-7 gap-1 text-center text-sm"
          aria-label={`Upcoming scheduled visits in ${monthLabel}`}
        >
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
            <span key={day} className="py-1 text-xs text-muted-foreground">
              {day}
            </span>
          ))}
          {Array.from({ length: first }, (_, i) => (
            <span key={`blank-${i}`} aria-hidden="true" />
          ))}
          {dates.map((date) => {
            const count = counts.get(date) ?? 0;
            return (
              <div
                key={date}
                aria-label={`${date}: ${count} upcoming visits${date === data.today ? ', today' : ''}`}
                className={`min-h-11 rounded-lg border py-1 ${date === data.today ? 'border-primary' : 'border-transparent'} ${count ? 'bg-accent font-semibold text-primary' : 'text-muted-foreground'}`}
              >
                <span>{Number(date.slice(-2))}</span>
                {count > 0 && <span className="block text-xs">{count}</span>}
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          Future pending and confirmed visits this month. Follow-up type is not
          separately recorded.
        </p>
        <LinkAction
          user={user}
          href="/appointments"
          label="View appointment calendar"
        />
      </CardContent>
    </Card>
  );
}
export function SchedulingDashboard({
  user,
  data,
  onRefresh,
}: {
  user: CurrentUser;
  data: SchedulingData;
  onRefresh: () => void;
}) {
  const total = Object.values(data.statusCounts).reduce((sum, n) => sum + n, 0),
    doctor = data.role === 'DOCTOR';
  const columns: DataColumn<AppointmentSummary>[] = [
    {
      key: 'time',
      header: 'Time',
      cell: (a) => (
        <span className="whitespace-nowrap font-semibold">
          {clock(a.startsAt, data.timeZone)}
        </span>
      ),
    },
    {
      key: 'patient',
      header: 'Patient / UHID',
      cell: (a) => (
        <>
          <p className="font-semibold">{a.patientName}</p>
          <p className="text-xs break-all text-muted-foreground">
            {a.patientNumber}
          </p>
        </>
      ),
    },
    ...(!doctor
      ? [
          {
            key: 'doctor',
            header: 'Doctor / department',
            cell: (a: AppointmentSummary) => (
              <>
                <p className="font-medium">{a.doctorName}</p>
                <p className="text-xs text-muted-foreground">
                  {a.departmentName}
                </p>
              </>
            ),
          },
        ]
      : []),
    {
      key: 'visit',
      header: 'Visit',
      cell: (a) =>
        a.emergency ? (
          <Badge tone="danger">Emergency</Badge>
        ) : (
          <span>Scheduled</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (a) => (
        <Badge tone={statusTone[a.status]}>{statusLabels[a.status]}</Badge>
      ),
    },
  ];
  return (
    <div className="space-y-5">
      <PageHeader
        title={doctor ? `Welcome, ${user.name}` : 'Receptionist dashboard'}
        description={
          doctor
            ? 'Your schedule and assigned patient care.'
            : 'Manage patients, appointments and consultation billing.'
        }
        icon={doctor ? Stethoscope : Users}
        actions={
          <>
            <span className="rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium">
              {dateLabel(data.today + 'T00:00:00.000Z', 'UTC', {
                dateStyle: 'long',
              })}
            </span>
            <Button variant="outline" onClick={onRefresh}>
              <RefreshCw /> Refresh
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="Today's appointments"
          value={total}
          icon={CalendarDays}
          tone="teal"
          detail="All non-archived statuses"
        />
        {data.role === 'DOCTOR' ? (
          <>
            <StatCard
              label="Upcoming visits"
              value={data.upcomingDates.reduce((sum, n) => sum + n.count, 0)}
              icon={Users}
              tone="green"
              detail="Remaining this month"
            />
            <StatCard
              label="Admitted patients"
              value={data.admittedPatients}
              icon={BedDouble}
              tone="blue"
              detail="Current assigned care"
            />
            <StatCard
              label="Pending lab reports"
              value={data.labStatusCounts.PENDING_APPROVAL}
              icon={FlaskConical}
              tone="violet"
              detail="Awaiting senior laboratory review"
            />
          </>
        ) : (
          <>
            <StatCard
              label="Confirmed bookings"
              value={data.statusCounts.CONFIRMED}
              icon={CheckCircle2}
              tone="green"
            />
            <StatCard
              label="New patients today"
              value={data.registrationsToday}
              icon={Users}
              tone="violet"
            />
            <StatCard
              label="Draft invoices"
              value={data.draftInvoices}
              icon={Receipt}
              tone="gold"
              detail="Awaiting review"
            />
          </>
        )}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-semibold">
                <CalendarDays
                  className="size-5 text-primary"
                  aria-hidden="true"
                />
                Today’s appointments ({total})
              </h2>
              <Button variant="outline" size="sm" asChild>
                <Link href="/appointments">
                  View schedule
                  <NavigationPending />
                </Link>
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {appointmentStatuses.map((s) => (
                <Badge key={s} tone={statusTone[s]}>
                  {statusLabels[s]}: {data.statusCounts[s]}
                </Badge>
              ))}
            </div>
            {data.appointments.length ? (
              <DataTable
                rows={data.appointments}
                columns={columns}
                rowKey={(r) => r.id}
                caption="Today's appointment timeline"
              />
            ) : (
              <EmptyState
                title="No appointments today"
                description="Your live schedule will appear here."
              />
            )}
            {total > data.appointments.length && (
              <p className="text-xs text-muted-foreground">
                Showing the earliest {data.appointments.length} of {total}{' '}
                appointments. Open the schedule for all records.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Hospital time zone: {data.timeZone}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="space-y-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <Zap className="size-5 text-primary" aria-hidden="true" />
              Quick actions
            </h2>
            {doctor ? (
              <>
                <LinkAction
                  user={user}
                  href="/patients"
                  label="Find assigned patient"
                />
                <LinkAction
                  user={user}
                  href="/medical-records"
                  label="Record visit / prescription"
                />
                <LinkAction
                  user={user}
                  href="/availability"
                  label="Manage availability"
                />
                <LinkAction
                  user={user}
                  href="/wards"
                  label="Review admissions"
                />
              </>
            ) : (
              <>
                <LinkAction
                  user={user}
                  href="/patients"
                  label="Register patient"
                />
                <LinkAction
                  user={user}
                  href="/appointments"
                  label="Book appointment"
                />
                <LinkAction user={user} href="/billing" label="Create / review invoice" />
              </>
            )}
          </CardContent>
        </Card>
      </div>
      {data.role === 'DOCTOR' ? (
        <>
          <div className="grid gap-4 xl:grid-cols-2">
            <PatientLookup user={user} />
            <FollowupCalendar data={data} user={user} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardContent className="space-y-3">
                <h2 className="flex items-center gap-2 font-semibold">
                  <ClipboardList
                    className="size-5 text-primary"
                    aria-hidden="true"
                  />
                  Recent prescriptions
                </h2>
                {data.recentPrescriptions.length ? (
                  <ul className="divide-y divide-border">
                    {data.recentPrescriptions.map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <div className="min-w-0 break-words">
                          <p className="font-semibold">{r.patientName}</p>
                          <p className="text-xs break-all text-muted-foreground">
                            UHID: {r.patientNumber}
                          </p>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {dateLabel(r.issuedAt, data.timeZone, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState
                    title="No signed prescriptions"
                    description="Prescriptions you issue will appear here."
                  />
                )}
                <LinkAction
                  user={user}
                  href="/medical-records"
                  label="Open EMR & prescriptions"
                />
              </CardContent>
            </Card>
            <Card>
              <CardContent className="space-y-3">
                <h2 className="flex items-center gap-2 font-semibold">
                  <FlaskConical
                    className="size-5 text-primary"
                    aria-hidden="true"
                  />
                  Laboratory approval status
                </h2>
                <ul className="divide-y divide-border text-sm">
                  {Object.entries(data.labStatusCounts).map(([status, total]) => (
                    <li key={status} className="flex items-center justify-between gap-2 py-2">
                      <span>{status.replaceAll('_', ' ').toLowerCase().replace(/^./, ch => ch.toUpperCase())}</span>
                      <Badge tone={status === 'APPROVED' ? 'success' : status === 'REJECTED' ? 'danger' : 'neutral'}>{total}</Badge>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">Orders from your own encounters. Only authorized senior lab staff approve results.</p>
                <LinkAction user={user} href="/medical-records" label="Open encounter laboratory reports" />
              </CardContent>
            </Card>
          </div>
        </>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardContent className="space-y-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <Users className="size-5 text-primary" aria-hidden="true" />
                Recent registrations today
              </h2>
              {data.recentRegistrations.length ? (
                <ul className="divide-y divide-border">
                  {data.recentRegistrations.map((p) => (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <div className="min-w-0 break-words">
                        <p className="font-semibold">{p.name}</p>
                        <p className="text-xs break-all text-muted-foreground">
                          UHID: {p.patientNumber}
                        </p>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {clock(p.registeredAt, data.timeZone)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  title="No registrations today"
                  description="New patient registrations will appear here."
                />
              )}
              {data.registrationsToday > data.recentRegistrations.length && (
                <p className="text-xs text-muted-foreground">
                  Showing the latest {data.recentRegistrations.length} of{' '}
                  {data.registrationsToday}.
                </p>
              )}
              <LinkAction
                user={user}
                href="/patients"
                label="View patient directory"
              />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <Receipt className="size-5 text-primary" aria-hidden="true" />
                Draft invoices
              </h2>
              <p className="text-sm text-muted-foreground">
                {data.draftInvoices} draft invoice(s) in this hospital. Review
                consultation and discharged room charges before finalization.
              </p>
              <LinkAction user={user} href="/billing" label="Open billing" />
            </CardContent>
          </Card>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          Updated {clock(data.asOf, data.timeZone)} · {data.timeZone}
        </span>
        <span>
          {user.phoneVerified ? (
            'Phone verified'
          ) : (
            <Link
              className="font-medium text-primary underline"
              href="/verify?channel=phone"
            >
              Verify phone
            </Link>
          )}
        </span>
      </div>
    </div>
  );
}
