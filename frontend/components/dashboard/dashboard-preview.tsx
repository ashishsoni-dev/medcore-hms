'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  BedDouble,
  Bell,
  Building2,
  CalendarDays,
  BarChart3,
  ChevronRight,
  CircleCheck,
  Clock3,
  ClipboardList,
  FlaskConical,
  HeartPulse,
  Info,
  LayoutDashboard,
  Package,
  Pill,
  Plus,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  Stethoscope,
  TriangleAlert,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { Role } from '@medcore/types';
import { roleLabels, roles } from '../../constants/navigation';
import type {
  DashboardDefinition,
  IconKey,
  Metric,
  Panel,
  QuickAction,
} from '../../constants/dashboard-preview';
import { snapshotDate } from '../../constants/dashboard-preview';
import { AppShell } from '../shared/app-shell';
import { DataTable, SearchField, type DataColumn } from '../shared/data-table';
import { EmptyState } from '../shared/states';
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
import { Select } from '../ui/input';
import { OccupancyChart, TrendChart } from './dashboard-charts';

const icons = {
  users: Users,
  calendar: CalendarDays,
  beds: BedDouble,
  lab: FlaskConical,
  pill: Pill,
  money: Receipt,
  doctor: Stethoscope,
  hospital: Building2,
  check: CircleCheck,
  clock: Clock3,
  warning: TriangleAlert,
  records: ClipboardList,
  activity: Activity,
  shield: ShieldCheck,
  chart: BarChart3,
  plus: Plus,
  settings: Settings,
  package: Package,
  wallet: Wallet,
  search: Search,
  bell: Bell,
} satisfies Record<IconKey, LucideIcon>;

function MetricCard({ metric }: { metric: Metric }) {
  const Icon = icons[metric.icon];
  return (
    <Card className={`dash-metric dash-tone-${metric.tone}`}>
      <div className="dash-metric-top">
        <span className="dash-metric-icon">
          <Icon aria-hidden="true" />
        </span>
        <p>{metric.label}</p>
      </div>
      <strong className="dash-metric-value">{metric.value}</strong>
      <p className="dash-metric-detail">{metric.detail}</p>
    </Card>
  );
}

function PanelCard({ panel, children }: { panel: Panel; children: ReactNode }) {
  const Icon = icons[panel.icon];
  return (
    <Card className="dash-panel">
      <header className="dash-panel-header">
        <span className="dash-panel-icon">
          <Icon aria-hidden="true" />
        </span>
        <div>
          <h2>{panel.title}</h2>
          {panel.subtitle && <p>{panel.subtitle}</p>}
        </div>
      </header>
      <div className="dash-panel-body">{children}</div>
    </Card>
  );
}

function TablePanel({ panel }: { panel: Extract<Panel, { kind: 'table' }> }) {
  type Row = (typeof panel.rows)[number];
  const columns: DataColumn<Row>[] = panel.columns.map((header, index) => ({
    key: `column-${index}`,
    header,
    cell: (row) => (
      <span className={index === 0 ? 'dash-table-primary' : undefined}>
        {row.cells[index]}
      </span>
    ),
  }));
  if (panel.statusColumn)
    columns.push({
      key: 'status',
      header: 'Status',
      cell: (row) =>
        row.status ? (
          <Badge tone={row.status.tone}>{row.status.text}</Badge>
        ) : (
          '—'
        ),
    });
  return (
    <div className="dash-table">
      <DataTable
        rows={panel.rows}
        columns={columns}
        rowKey={(row) => row.id}
        caption={panel.title}
      />
      <p className="dash-table-hint">
        Scroll the table horizontally if needed.
      </p>
    </div>
  );
}

function ListPanel({ panel }: { panel: Extract<Panel, { kind: 'list' }> }) {
  return (
    <>
      <ul className="dash-list">
        {panel.items.map((item, index) => {
          const Icon = icons[item.icon ?? panel.icon];
          return (
            <li key={`${item.title}-${index}`}>
              <span
                className={`dash-list-icon${item.status?.tone === 'danger' ? ' dash-list-icon-alert' : ''}`}
              >
                <Icon aria-hidden="true" />
              </span>
              <div className="dash-list-text">
                <strong>{item.title}</strong>
                <p>{item.description}</p>
              </div>
              {(item.status || item.value) && (
                <div className="dash-list-end">
                  {item.value && <strong>{item.value}</strong>}
                  {item.status && (
                    <Badge tone={item.status.tone}>{item.status.text}</Badge>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {panel.note && (
        <p className="dash-panel-note">
          <Info aria-hidden="true" />
          {panel.note}
        </p>
      )}
    </>
  );
}

function ActionPreview({ action }: { action: QuickAction }) {
  const Icon = icons[action.icon];
  if (action.route === '/portal') {
    const tab =
      action.label === 'Book appointment'
        ? 'appointments'
        : action.label === 'View my invoices'
          ? 'billing'
          : 'records';
    return (
      <Link
        className="dash-action"
        href={`/portal?preview=PATIENT&tab=${tab}${tab === 'appointments' ? '#booking' : ''}`}
      >
        <span className="dash-action-icon">
          <Icon aria-hidden="true" />
        </span>
        <span className="dash-action-text">
          <strong>{action.label}</strong>
          <span>{action.description}</span>
        </span>
        <ChevronRight className="dash-action-arrow" aria-hidden="true" />
      </Link>
    );
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button className="dash-action" type="button">
          <span className="dash-action-icon">
            <Icon aria-hidden="true" />
          </span>
          <span className="dash-action-text">
            <strong>{action.label}</strong>
            <span>{action.description}</span>
          </span>
          <ChevronRight className="dash-action-arrow" aria-hidden="true" />
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{action.label}</DialogTitle>
        <DialogDescription>
          {action.description}. This is a layout preview, not an operational
          action.
        </DialogDescription>
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          The corresponding workspace ({action.route}) is planned for Phase{' '}
          {action.phase}. No record has been created, modified, downloaded or
          submitted.
        </p>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActionsPanel({
  panel,
}: {
  panel: Extract<Panel, { kind: 'actions' }>;
}) {
  return (
    <>
      <div className="dash-actions">
        {panel.actions.map((action) => (
          <ActionPreview key={action.label} action={action} />
        ))}
      </div>
      <p className="dash-panel-note">
        <Info aria-hidden="true" />
        Actions open layout previews only.
      </p>
    </>
  );
}

function HeatmapPanel({
  panel,
}: {
  panel: Extract<Panel, { kind: 'heatmap' }>;
}) {
  return (
    <ul className="dash-heatmap">
      {panel.departments.map((department) => {
        const percent = Math.round(
          (department.occupied / department.capacity) * 100,
        );
        return (
          <li
            key={department.name}
            data-density={
              percent >= 80 ? 'high' : percent >= 65 ? 'medium' : 'low'
            }
          >
            <div className="dash-heatmap-heading">
              <strong>{department.name}</strong>
              <span>
                {department.occupied}/{department.capacity} beds
              </span>
            </div>
            <div className="dash-heatmap-meter">
              <div className="dash-heatmap-track" aria-hidden="true">
                <span
                  style={{ width: `${percent}%` }}
                  data-density={
                    percent >= 80 ? 'high' : percent >= 65 ? 'medium' : 'low'
                  }
                />
              </div>
              <span className="dash-heatmap-percent">{percent}%</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function FollowUpCalendar({
  panel,
}: {
  panel: Extract<Panel, { kind: 'calendar' }>;
}) {
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return (
    <div className="dash-calendar">
      <div className="dash-calendar-title">
        <strong>December 2026</strong>
        <span>{panel.events.length} follow-ups</span>
      </div>
      <div
        className="dash-calendar-grid"
        aria-label="December 2026 follow-up calendar"
      >
        {weekdays.map((day) => (
          <span className="dash-calendar-weekday" key={day}>
            {day}
          </span>
        ))}
        <span aria-hidden="true" />
        {Array.from({ length: 31 }, (_, index) => {
          const day = index + 1;
          const event = panel.events.find((entry) => entry.day === day);
          return (
            <span
              key={day}
              className={`dash-calendar-day${event ? ' dash-calendar-event' : ''}${day === 9 ? ' dash-calendar-today' : ''}`}
              aria-label={`${day} December${event ? `, ${event.label}` : ''}${day === 9 ? ', snapshot date' : ''}`}
            >
              {day}
              {event && <i aria-hidden="true" />}
            </span>
          );
        })}
      </div>
      <ul className="dash-calendar-events">
        {panel.events.map((event) => (
          <li key={event.day}>
            <span>{event.day} Dec</span>
            {event.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LookupPanel({ panel }: { panel: Extract<Panel, { kind: 'lookup' }> }) {
  const [query, setQuery] = useState('');
  const patients = panel.patients.filter((patient) =>
    `${patient.name} ${patient.id}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="dash-lookup">
      <SearchField
        label="Search fictional assigned patients"
        placeholder="Name or demo patient ID"
        value={query}
        onChange={setQuery}
      />
      <p className="dash-lookup-count" aria-live="polite">
        {patients.length} matching preview{' '}
        {patients.length === 1 ? 'patient' : 'patients'}
      </p>
      {patients.length ? (
        <ul className="dash-list">
          {patients.map((patient) => (
            <li key={patient.id}>
              <span className="dash-list-icon">
                <Users aria-hidden="true" />
              </span>
              <div className="dash-list-text">
                <strong>{patient.name}</strong>
                <p>{patient.id}</p>
              </div>
              <Badge tone="info">{patient.context}</Badge>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="No matching patients"
          description="Search by a fictional name or demo patient ID."
        />
      )}
    </div>
  );
}

function PanelView({ panel }: { panel: Panel }) {
  let body: ReactNode;
  switch (panel.kind) {
    case 'table':
      body = <TablePanel panel={panel} />;
      break;
    case 'list':
      body = <ListPanel panel={panel} />;
      break;
    case 'actions':
      body = <ActionsPanel panel={panel} />;
      break;
    case 'trend':
      body = <TrendChart panel={panel} />;
      break;
    case 'occupancy':
      body = <OccupancyChart panel={panel} />;
      break;
    case 'heatmap':
      body = <HeatmapPanel panel={panel} />;
      break;
    case 'calendar':
      body = <FollowUpCalendar panel={panel} />;
      break;
    case 'lookup':
      body = <LookupPanel panel={panel} />;
      break;
  }
  return <PanelCard panel={panel}>{body}</PanelCard>;
}

export function DashboardPreview({
  role,
  definition,
}: {
  role: Role;
  definition: DashboardDefinition;
}) {
  return (
    <AppShell
      user={{ name: definition.userName, role }}
      hospitalName={definition.hospitalName}
      currentPath="/dashboard"
      preview
      previewNavigation
    >
      <div className="dash-content">
        <div className="dash-preview-toolbar">
          <div className="dash-preview-notice">
            <Info aria-hidden="true" />
            <div>
              <strong>Development preview</strong>
              <p>
                Fictional data only. No signed-in session or live operations.
              </p>
            </div>
          </div>
          <form action="/dashboard" method="get" className="dash-role-form">
            <label htmlFor="dashboard-role">Preview role</label>
            <Select id="dashboard-role" name="preview" defaultValue={role}>
              {roles.map((item) => (
                <option key={item} value={item}>
                  {roleLabels[item]}
                </option>
              ))}
            </Select>
            <Button type="submit" size="sm">
              Preview
            </Button>
          </form>
          <Link href="/" className="dash-home-link">
            Homepage <ArrowRight aria-hidden="true" />
          </Link>
        </div>
        <header className="dash-heading">
          <div className="dash-heading-copy">
            <p className="dash-context">
              <LayoutDashboard aria-hidden="true" />
              {definition.context}
            </p>
            <h1>{definition.title}</h1>
            <p className="dash-description">{definition.description}</p>
          </div>
          <div className="dash-date">
            <CalendarDays aria-hidden="true" />
            <div>
              <span>Demo snapshot</span>
              <strong>{snapshotDate}</strong>
            </div>
          </div>
        </header>
        <section
          className={`dash-metrics${definition.metrics.length === 6 ? ' dash-metrics-six' : ''}`}
          aria-label="Key indicators"
        >
          {definition.metrics.map((metric) => (
            <MetricCard key={metric.label} metric={metric} />
          ))}
        </section>
        <div className="dash-sections">
          {definition.sections.map((section, index) => (
            <div
              className={`dash-section dash-layout-${section.layout}${section.panels.length === 1 ? ' dash-layout-single' : ''}`}
              key={index}
            >
              {section.panels.map((panel) => (
                <PanelView key={panel.title} panel={panel} />
              ))}
            </div>
          ))}
        </div>
        <footer className="dash-footer">
          <HeartPulse aria-hidden="true" />
          <span>MedCore HMS · {roleLabels[role]} layout preview</span>
        </footer>
      </div>
    </AppShell>
  );
}
