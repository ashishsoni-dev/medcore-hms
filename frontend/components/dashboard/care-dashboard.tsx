'use client';

import Link from 'next/link';
import {
  Activity,
  BedDouble,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  FlaskConical,
  HeartPulse,
  Pill,
  RefreshCw,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
import type {
  CurrentUser,
  NurseDashboard as NurseData,
  PatientDashboard as PatientData,
} from '@medcore/types';
import { portalHref } from '../../lib/portal-live';
import { canOpenWorkspace } from '../../lib/auth-client';
import { statusLabels } from '../../lib/appointment-wire';
import { vitalLabels } from '../../lib/record-wire';
import { billingMoney } from '../../lib/invoice-wire';
import { Card, CardContent } from '../ui/card';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { PageHeader, StatCard } from '../shared/page-header';
import { EmptyState } from '../shared/states';
import { NavigationPending } from '../shared/navigation-pending';
import type { ReactNode } from 'react';

function stamp(at: string, zone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: zone,
  }).format(new Date(at));
}
function Action({
  user,
  href,
  children,
}: {
  user: CurrentUser;
  href: string;
  children: ReactNode;
}) {
  if (!canOpenWorkspace(user, href.split('?')[0])) return null;
  return (
    <Link
      href={href}
      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-accent/50 p-3 text-sm font-semibold text-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      {children}
      <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
      <NavigationPending />
    </Link>
  );
}
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {children}
      </CardContent>
    </Card>
  );
}
function Updated({
  data,
  user,
}: {
  data: NurseData | PatientData;
  user: CurrentUser;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>
        Updated {stamp(data.asOf, data.timeZone)} · {data.timeZone}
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
  );
}
function DashboardActions({
  data,
  onRefresh,
}: {
  data: NurseData | PatientData;
  onRefresh: () => void;
}) {
  return (
    <>
      <span className="rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium">
        {new Intl.DateTimeFormat('en-IN', {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(data.today + 'T00:00:00.000Z'))}
      </span>
      <Button variant="outline" onClick={onRefresh}>
        <RefreshCw /> Refresh
      </Button>
    </>
  );
}
function Limited({ shown, total }: { shown: number; total: number }) {
  return shown < total ? (
    <p className="text-xs text-muted-foreground">
      Showing {shown} of {total}. Open the full workspace for remaining records.
    </p>
  ) : null;
}

export function NurseDashboard({
  user,
  data,
  onRefresh,
}: {
  user: CurrentUser;
  data: NurseData;
  onRefresh: () => void;
}) {
  const available = data.activeBeds - data.occupiedBeds,
    percent = data.activeBeds
      ? Math.round((data.occupiedBeds / data.activeBeds) * 100)
      : 0;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Nurse dashboard"
        description={`Welcome, ${user.name}. Coordinate assigned patient care and ward activity.`}
        icon={HeartPulse}
        actions={<DashboardActions data={data} onRefresh={onRefresh} />}
      />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="Assigned patients"
          value={data.assignedPatients}
          icon={Users}
          tone="blue"
        />
        <StatCard
          label="Assigned wards"
          value={data.assignedWards}
          icon={ClipboardList}
          tone="green"
        />
        <StatCard
          label="Occupied beds"
          value={data.occupiedBeds}
          icon={BedDouble}
          tone="violet"
          detail={`${available} available`}
        />
        <StatCard
          label="Recent vitals"
          value={data.recentVitals.length}
          icon={Activity}
          tone="gold"
          detail="Up to 6 latest measurements"
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={`My assigned patients (${data.assignedPatients})`}>
          {data.patients.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-accent text-muted-foreground">
                  <tr>
                    <th className="p-3">Patient / UHID</th>
                    <th className="p-3">Room / bed</th>
                    <th className="p-3">Care scope</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.patients.map((p) => (
                    <tr key={p.id}>
                      <td className="p-3">
                        <p className="font-semibold">{p.patientName}</p>
                        <p className="break-all text-xs text-muted-foreground">
                          {p.patientNumber}
                        </p>
                      </td>
                      <td className="p-3">
                        {p.bed ? (
                          <>
                            {p.bed.wardName}
                            <p className="text-xs text-muted-foreground">
                              {p.bed.roomName} · {p.bed.bedName}
                            </p>
                          </>
                        ) : (
                          'No assigned-ward bed'
                        )}
                      </td>
                      <td className="p-3">
                        <Badge tone="info">Assigned</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No current patient assignments"
              description="Current ward admissions and explicit patient-care assignments appear here."
            />
          )}
          <Limited shown={data.patients.length} total={data.assignedPatients} />
          <Action user={user} href="/patients">
            View assigned patients
          </Action>
        </Panel>
        <Panel title="Quick actions">
          <Action user={user} href="/medical-records">
            Record vitals
          </Action>
          <Action user={user} href="/wards">
            Record medication / care note
          </Action>
          <Action user={user} href="/wards">
            Review wards and beds
          </Action>
          <p className="text-xs text-muted-foreground">
            Only authorized open encounters accept new observations or
            medication documentation.
          </p>
        </Panel>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Assigned ward overview">
          <div className="flex flex-wrap items-center gap-5">
            <div
              className="grid size-28 shrink-0 place-items-center rounded-full p-2"
              style={{
                background: `conic-gradient(var(--color-primary) ${percent}%, var(--color-accent) 0)`,
              }}
            >
              <div className="grid size-full place-content-center rounded-full bg-card text-center">
                <p className="text-2xl font-bold tabular-nums">
                  {data.activeBeds}
                </p>
                <p className="text-xs text-muted-foreground">Active beds</p>
              </div>
            </div>
            <div className="flex-1 space-y-2 text-sm">
              <p>
                <strong>{data.occupiedBeds}</strong> occupied
              </p>
              <p>
                <strong>{available}</strong> available
              </p>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Ward occupancy"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <div
                  className="h-full bg-primary"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p className="font-semibold">
                {data.activeBeds ? `${percent}% occupancy` : 'No active beds'}
              </p>
            </div>
          </div>
          {data.wards.length ? (
            <ul className="divide-y divide-border">
              {data.wards.map((w) => (
                <li
                  key={w.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span className="font-medium">{w.name}</span>
                  <span className="text-sm text-muted-foreground">
                    {w.occupiedBeds} / {w.activeBeds} occupied
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title="No assigned wards"
              description="Ward assignments are managed by your hospital administrator."
            />
          )}
          <Limited shown={data.wards.length} total={data.assignedWards} />
        </Panel>
        <Panel title="Recent vitals">
          <p className="text-xs text-muted-foreground">
            Latest six observations for patients currently assigned to you.
            Values are recorded measurements, not clinical interpretations.
          </p>
          {data.recentVitals.length ? (
            <ul className="divide-y divide-border">
              {data.recentVitals.map((v) => (
                <li key={v.id} className="space-y-1 py-3">
                  <div className="flex flex-wrap justify-between gap-1">
                    <p className="font-medium">{v.patientName}</p>
                    <time
                      className="text-xs text-muted-foreground"
                      dateTime={v.at}
                    >
                      {stamp(v.at, data.timeZone)}
                    </time>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {v.patientNumber}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      Object.keys(vitalLabels) as (keyof typeof vitalLabels)[]
                    ).map((k) =>
                      v.measurements[k] === undefined ? null : (
                        <Badge key={k} tone="neutral">
                          {vitalLabels[k]}: {v.measurements[k]}
                        </Badge>
                      ),
                    )}
                    {v.measurements.bmi !== undefined && (
                      <Badge tone="neutral">BMI: {v.measurements.bmi}</Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title="No recent vitals"
              description="Recorded observations will appear when assigned patients have vitals."
            />
          )}
          <Action user={user} href="/medical-records">
            Open patient records
          </Action>
        </Panel>
      </div>
      <Panel title="Recent medication administration & care notes">
        <p className="text-xs text-muted-foreground">
          Latest six documented administrations for currently assigned patients;
          this is not a medication schedule or prescription.
        </p>
        {data.recentCareNotes.length ? (
          <ul className="divide-y divide-border">
            {data.recentCareNotes.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <div>
                  <p className="font-medium">{n.patientName}</p>
                  <p className="text-xs text-muted-foreground">
                    {n.patientNumber} · {stamp(n.at, data.timeZone)}
                  </p>
                </div>
                <Badge tone="success">Documented</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No recent care notes"
            description="Documented medication administration will appear here."
          />
        )}
        <Action user={user} href="/medical-records">
          Review authorized care history
        </Action>
      </Panel>
      <Updated user={user} data={data} />
    </div>
  );
}

export function PatientDashboard({
  user,
  data,
  onRefresh,
}: {
  user: CurrentUser;
  data: PatientData;
  onRefresh: () => void;
}) {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Patient dashboard"
        description={`Welcome, ${user.name}. Here is your care overview.`}
        icon={Users}
        actions={<DashboardActions data={data} onRefresh={onRefresh} />}
      />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="Upcoming appointments"
          value={data.upcomingAppointments}
          icon={CalendarDays}
          tone="teal"
        />
        <StatCard
          label="Prescriptions"
          value={data.releasedPrescriptions}
          icon={Pill}
          tone="green"
          detail="Released prescriptions only"
        />
        <StatCard
          label="Available lab reports"
          value={data.approvedLabReports}
          icon={FlaskConical}
          tone="blue"
          detail="Approved reports only"
        />
        <StatCard
          label="Outstanding balance"
          value={billingMoney(data.outstandingBalance)}
          icon={Wallet}
          tone="gold"
          detail={`${data.issuedInvoices} non-void issued invoices`}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={`Upcoming appointments (${data.upcomingAppointments})`}>
          {data.appointments.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-accent text-muted-foreground">
                  <tr>
                    <th className="p-3">Date &amp; time</th>
                    <th className="p-3">Doctor / department</th>
                    <th className="p-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.appointments.map((a) => (
                    <tr key={a.id}>
                      <td className="p-3 font-medium">
                        {stamp(a.startsAt, data.timeZone)}
                      </td>
                      <td className="p-3">
                        <p className="font-semibold">{a.doctorName}</p>
                        <p className="text-xs text-muted-foreground">
                          {a.departmentName}
                        </p>
                      </td>
                      <td className="p-3">
                        <Badge
                          tone={
                            a.status === 'CONFIRMED' ? 'success' : 'warning'
                          }
                        >
                          {statusLabels[a.status]}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No upcoming appointments"
              description="Book a consultation in your Patient Portal."
            />
          )}
          <Limited
            shown={data.appointments.length}
            total={data.upcomingAppointments}
          />
          <Action user={user} href={portalHref('appointments')}>
            Manage appointments in Patient Portal
          </Action>
        </Panel>
        <Panel title="Quick actions">
          <div className="flex items-center gap-2 text-sm text-primary">
            <Zap className="size-4" /> Your personal workspace
          </div>
          <Action user={user} href={portalHref('appointments', true)}>
            Book appointment
          </Action>
          <Action user={user} href={portalHref('records')}>
            View my released records
          </Action>
          <Action user={user} href={portalHref('reports')}>View approved lab reports</Action>
          <Action user={user} href={portalHref('billing')}>Review invoices and payments</Action>
        </Panel>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title={`Recent prescriptions (${data.releasedPrescriptions})`}>
          {data.recentPrescriptions.length ? (
            <ul className="divide-y divide-border">
              {data.recentPrescriptions.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div>
                    <p className="font-semibold">{r.doctorName}</p>
                    <p className="text-xs text-muted-foreground">
                      {stamp(r.issuedAt, data.timeZone)}
                    </p>
                  </div>
                  <Badge tone="success">Released</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title="No released prescriptions"
              description="Prescriptions appear after the treating doctor releases the completed record."
            />
          )}
          <Limited
            shown={data.recentPrescriptions.length}
            total={data.releasedPrescriptions}
          />
          <Action user={user} href={portalHref('prescriptions')}>
            View prescriptions and available signed PDFs
          </Action>
        </Panel>
        <Panel title="Lab reports">
          <p className="text-sm text-muted-foreground">
            {data.approvedLabReports ? `${data.approvedLabReports} approved lab report(s) available.` : 'No approved lab reports yet.'}
          </p>
          <Action user={user} href={portalHref('reports')}>View reports and authorized downloads</Action>
        </Panel>
      </div>
      <Panel title={`Medical history (${data.releasedRecords})`}>
        {data.recentRecords.length ? (
          <ul className="divide-y divide-border">
            {data.recentRecords.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <div>
                  <p className="font-semibold">{r.doctorName} · Encounter</p>
                  <p className="text-xs text-muted-foreground">
                    {stamp(r.createdAt, data.timeZone)} · Released{' '}
                    {stamp(r.releasedAt, data.timeZone)}
                  </p>
                </div>
                <Badge tone="success">Released</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No released medical records"
            description="Your doctor can release your records after completing the encounter."
          />
        )}
        <Limited
          shown={data.recentRecords.length}
          total={data.releasedRecords}
        />
        <Action user={user} href={portalHref('records')}>
          Open medical history
        </Action>
      </Panel>
      <Updated user={user} data={data} />
    </div>
  );
}
