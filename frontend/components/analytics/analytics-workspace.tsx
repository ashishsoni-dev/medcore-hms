'use client';

import {
  Activity,
  ArrowLeft,
  BarChart3,
  BedDouble,
  CalendarDays,
  ClipboardList,
  Download,
  FileText,
  Info,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type {
  AnalyticsReport,
  AnalyticsState,
} from '../../constants/analytics-preview';
import { reportValue } from '../../lib/analytics-format';
import { AppShell } from '../shared/app-shell';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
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
import { AnalyticsChart } from './analytics-chart';

type Href = (
  changes?: Record<string, string | null>,
  reset?: boolean,
) => string;
function ReportExport({
  report,
  scope,
  period,
}: {
  report: AnalyticsReport;
  scope: string;
  period: string;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Download />
          Export report
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Report export preview</DialogTitle>
        <DialogDescription>
          File export is deferred to Phase 3. You can inspect the authorized
          aggregate values in this preview; no official document is generated.
        </DialogDescription>
        <div className="ar-export-details">
          <strong>{report.title}</strong>
          <p>
            {scope} · {period}
          </p>
          <dl>
            {report.metrics.map((m) => (
              <div key={m.label}>
                <dt>{m.label}</dt>
                <dd>{reportValue(m.value, m.unit)}</dd>
              </div>
            ))}
          </dl>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function ReportFilters({ state, href }: { state: AnalyticsState; href: Href }) {
  const [report, setReport] = useState(state.reportId);
  // Changing report selection submits to the server when Generate report is pressed.
  // The snapshot and department controls reflect the selected report after generation.
  return (
    <Card className="ar-filter-card">
      <form action="/analytics" method="get" className="ar-filters">
        <input type="hidden" name="preview" value={state.role} />
        <input type="hidden" name="tab" value={state.tab} />
        {state.role === 'SUPER_ADMIN' ? (
          <div className="ar-field">
            <Label htmlFor="ar-hospital">Hospital scope</Label>
            <Select
              id="ar-hospital"
              name="hospital"
              defaultValue={state.hospital}
            >
              {state.hospitalOptions.map((h) => (
                <option value={h.id} key={h.id}>
                  {h.label}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div className="ar-field ar-report-select">
          <Label htmlFor="ar-report">Report</Label>
          <Select
            id="ar-report"
            name="report"
            value={report}
            onChange={(e) => setReport(e.target.value as typeof report)}
          >
            {state.reportOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </Select>
        </div>
        {report !== 'patients' && (
          <div className="ar-field">
            <Label htmlFor="ar-department">Department</Label>
            <Select
              id="ar-department"
              name="department"
              defaultValue={state.department}
            >
              <option value="">All departments</option>
              {state.departmentOptions.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </Select>
          </div>
        )}
        {report === 'beds' || report === 'occupancy' ? (
          <div className="ar-field ar-snapshot-filter">
            <p className="ar-period-label">Report period</p>
            <span>9 December 2026 · snapshot</span>
          </div>
        ) : (
          <>
            <div className="ar-field">
              <Label htmlFor="ar-from">From</Label>
              <Input
                id="ar-from"
                name="from"
                type="date"
                min={state.firstDate}
                max={state.snapshotDate}
                defaultValue={state.from}
                required
              />
            </div>
            <div className="ar-field">
              <Label htmlFor="ar-to">To</Label>
              <Input
                id="ar-to"
                name="to"
                type="date"
                min={state.firstDate}
                max={state.snapshotDate}
                defaultValue={state.to}
                required
              />
            </div>
          </>
        )}
        <div className="ar-filter-actions">
          <Button type="submit">
            <BarChart3 />
            Generate report
          </Button>
          <Button asChild variant="outline">
            <Link href={href({ report: state.reportId }, true)}>Reset</Link>
          </Button>
        </div>
      </form>
      <p className="ar-filter-note">
        <Info aria-hidden="true" /> Preview date range: 10 November – 9 December
        2026. Capacity reports use only the recorded snapshot.
      </p>
    </Card>
  );
}
function ReportSummary({ report }: { report: AnalyticsReport }) {
  const icons = [Wallet, FileText, Activity, ClipboardList];
  return (
    <div className="ar-metrics">
      {report.metrics.map((m, i) => {
        const Icon = icons[i % icons.length];
        return (
          <Card className="ar-metric" key={m.label}>
            <span className="ar-icon">
              <Icon aria-hidden="true" />
            </span>
            <div>
              <p>{m.label}</p>
              <strong>{reportValue(m.value, m.unit)}</strong>
              <small>{m.detail}</small>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
function OccupancyHeatmap({
  groups,
}: {
  groups: NonNullable<AnalyticsReport['heatmap']>;
}) {
  return (
    <div className="ar-heatmap">
      <div className="ar-legend">
        <span>
          <i className="ar-occupied" />
          Occupied
        </span>
        <span>
          <i className="ar-available" />
          Available
        </span>
        <span>
          <i className="ar-unavailable" />
          Unavailable
        </span>
      </div>
      {groups.map((g) => {
        const total = g.occupied + g.available + g.unavailable;
        return (
          <div className="ar-heat-row" key={g.label}>
            <div>
              <strong>{g.label}</strong>
              <span>
                {g.occupied}/{total} occupied
              </span>
            </div>
            <div
              className="ar-heat-cells"
              role="img"
              aria-label={`${g.label}: ${g.occupied} occupied, ${g.available} available, ${g.unavailable} unavailable`}
            >
              {(['occupied', 'available', 'unavailable'] as const).flatMap(
                (k) =>
                  Array.from({ length: g[k] }, (_, i) => (
                    <span
                      key={`${k}-${i}`}
                      className={`ar-${k}`}
                      aria-hidden="true"
                    />
                  )),
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
function AggregateRows({ report }: { report: AnalyticsReport }) {
  return (
    <>
      <div className="ar-table-wrap">
        <table className="ar-table">
          <caption className="sr-only">
            {report.title} authorized aggregate values
          </caption>
          <thead>
            <tr>
              <th scope="col">Group</th>
              {report.columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                {r.values.map((v, i) => (
                  <td key={report.columns[i]}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ar-row-cards">
        {report.rows.map((r) => (
          <article key={r.label}>
            <h3>{r.label}</h3>
            <dl>
              {report.columns.map((c, i) => (
                <div key={c}>
                  <dt>{c}</dt>
                  <dd>{r.values[i]}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </>
  );
}
export function AnalyticsWorkspace({
  state,
  userName,
  hospitalName,
}: {
  state: AnalyticsState;
  userName: string;
  hospitalName?: string;
}) {
  const href: Href = (changes = {}, reset = false) => {
    const p = new URLSearchParams({ preview: state.role, tab: state.tab });
    if (!reset) {
      p.set('report', state.reportId);
      p.set('from', state.from);
      p.set('to', state.to);
      if (state.role === 'SUPER_ADMIN') p.set('hospital', state.hospital);
      if (state.department) p.set('department', state.department);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') p.delete(key);
      else p.set(key, value);
    }
    return `/analytics?${p.toString()}`;
  };
  const report = state.report;
  return (
    <AppShell
      user={{ name: userName, role: state.role }}
      hospitalName={hospitalName}
      currentPath="/analytics"
      preview
      previewNavigation
    >
      <div className="cl-content ar-content">
        <div className="cl-preview">
          <div>
            <Info />
            <div>
              <strong>Development preview · 9 December 2026</strong>
              <small>
                Fictional aggregate reports only. No signed-in session or live
                database queries.
              </small>
            </div>
          </div>
          <Link href={`/dashboard?preview=${state.role}`}>
            <ArrowLeft />
            Dashboard
          </Link>
        </div>
        <PageHeader
          title="Analytics & Reports"
          description={
            state.role === 'ACCOUNTANT'
              ? 'Review authorized financial performance and invoice summaries.'
              : state.role === 'SUPER_ADMIN'
                ? 'Review authorized hospital and platform-wide aggregate reports.'
                : 'Monitor hospital activity, capacity and financial performance.'
          }
          icon={BarChart3}
          actions={
            report ? (
              <ReportExport
                report={report}
                scope={state.scopeLabel}
                period={state.periodLabel}
              />
            ) : (
              <Button variant="outline" disabled>
                <Download />
                Export report
              </Button>
            )
          }
        />
        <nav className="cl-tabs ar-tabs" aria-label="Report categories">
          {state.tabs.map((t) => (
            <Link
              key={t.id}
              href={href({ tab: t.id, report: null, department: null })}
              aria-current={state.tab === t.id ? 'page' : undefined}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        <ReportFilters
          key={`${state.tab}-${state.reportId}-${state.hospital}-${state.department}-${state.from}-${state.to}`}
          state={state}
          href={href}
        />
        <div className="ar-scope">
          <ShieldCheck aria-hidden="true" />
          <div>
            <strong>
              {state.scopeLabel} · {state.periodLabel}
              {state.department ? ` · ${state.department}` : ''}
            </strong>
            <p>{state.coverage}</p>
          </div>
        </div>
        {state.error ? (
          <Card className="cl-panel">
            <ErrorState
              title="Invalid reporting filters"
              description={state.error}
            />
            <div className="mt-3">
              <Button asChild variant="outline">
                <Link href={href({}, true)}>Reset filters</Link>
              </Button>
            </div>
          </Card>
        ) : state.mode === 'loading' ? (
          <Card className="cl-panel">
            <LoadingState label="Loading report preview" />
          </Card>
        ) : state.mode === 'error' ? (
          <Card className="cl-panel">
            <ErrorState
              description="Simulated report service error."
              onRetry={() => {
                window.location.href = href();
              }}
            />
          </Card>
        ) : state.mode === 'empty' || !report ? (
          <Card className="cl-panel">
            <EmptyState
              title="No reporting data available"
              description={
                state.noData
                  ? state.coverage
                  : 'Simulated empty report. Try another scope or reset the preview state.'
              }
            />
          </Card>
        ) : (
          <>
            <ReportSummary report={report} />
            <div className="ar-report-grid">
              <Card className="cl-panel ar-chart-card">
                <div className="cl-panel-head">
                  <div>
                    <p className="cl-kicker">Report visualization</p>
                    <h2>{report.chartTitle}</h2>
                    <p>{report.description}</p>
                  </div>
                  <span className="ar-icon">
                    <Activity aria-hidden="true" />
                  </span>
                </div>
                {report.heatmap ? (
                  <OccupancyHeatmap groups={report.heatmap} />
                ) : report.points.every((p) => p.value === 0) ? (
                  <>
                    <EmptyState
                      title="No recorded activity"
                      description="The selected period and scope contain no matching events. Report totals remain visible."
                    />
                    <details className="ar-chart-values">
                      <summary>View exact chart values</summary>
                      <dl>
                        {report.points.map((p) => (
                          <div key={p.label}>
                            <dt>{p.label}</dt>
                            <dd>{reportValue(p.value, report.unit)}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  </>
                ) : (
                  <AnalyticsChart report={report} />
                )}
              </Card>
              <Card className="cl-panel ar-summary">
                <div className="cl-panel-head">
                  <div>
                    <p className="cl-kicker">At a glance</p>
                    <h2>Report summary</h2>
                    <p>Calculated from the same fictional records.</p>
                  </div>
                  <span className="ar-icon">
                    <ClipboardList aria-hidden="true" />
                  </span>
                </div>
                <dl>
                  {report.metrics.map((m) => (
                    <div key={m.label}>
                      <dt>
                        {m.label}
                        <small>{m.detail}</small>
                      </dt>
                      <dd>{reportValue(m.value, m.unit)}</dd>
                    </div>
                  ))}
                </dl>
                <div className="ar-summary-note">
                  <CalendarDays aria-hidden="true" />
                  <span>{state.periodLabel}</span>
                </div>
              </Card>
            </div>
            <Card className="cl-panel">
              <div className="cl-panel-head">
                <div>
                  <h2>Underlying summaries</h2>
                  <p>
                    Aggregate values only. No patient identifiers, individual
                    invoice records or clinical notes are included.
                  </p>
                </div>
                <span className="ar-icon">
                  <BedDouble aria-hidden="true" />
                </span>
              </div>
              <AggregateRows report={report} />
            </Card>
          </>
        )}
        <div className="cl-bottom">
          <p>
            <strong>Reporting integrity</strong>
            <br />
            Only recorded cash affects collections. Historical reports use the
            stated date basis; bed counts reflect the current fictional
            snapshot.
          </p>
          <div>
            <p>Preview states</p>
            <nav className="cl-state-links" aria-label="Report preview states">
              {['', 'loading', 'empty', 'error'].map((s) => (
                <Link
                  key={s || 'normal'}
                  href={href({ state: s || null })}
                  aria-current={state.mode === s ? 'page' : undefined}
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
