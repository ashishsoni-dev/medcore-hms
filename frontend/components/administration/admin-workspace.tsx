'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowLeft,
  Building2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Info,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminAction,
  AdminDefinition,
  AdminRecord,
  AdminState,
} from '../../constants/admin-preview';
import { AppShell } from '../shared/app-shell';
import { DataTable, type DataColumn } from '../shared/data-table';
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

function ActionPreview({
  action,
  record,
  primary = false,
}: {
  action: AdminAction;
  record?: AdminRecord;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setReviewed(false);
      }}
    >
      <DialogTrigger asChild>
        <Button variant={primary ? 'default' : 'outline'}>
          {primary && <Plus />}
          {action.label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogTitle>{action.label}</DialogTitle>
        <DialogDescription>{action.description}</DialogDescription>
        {record && (
          <p className="mt-4 rounded-lg bg-muted px-3 py-2 text-sm">
            <strong>{record.values[0]}</strong> · {record.id}
          </p>
        )}
        <p className="mt-4 rounded-lg border border-border bg-secondary/50 p-3 text-xs leading-5 text-secondary-foreground">
          Layout preview only. Use fictional values. Nothing will be created,
          changed or submitted to the server.
        </p>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setReviewed(true);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {action.fields?.map((field, i) => (
              <div key={field.label} className="min-w-0">
                <Label htmlFor={`admin-field-${i}`}>{field.label}</Label>
                {field.type === 'select' ? (
                  <Select id={`admin-field-${i}`} required defaultValue="">
                    <option value="" disabled>
                      Select an option
                    </option>
                    {field.options?.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    id={`admin-field-${i}`}
                    type={field.type ?? 'text'}
                    defaultValue={field.value}
                    required={!field.label.includes('optional')}
                    min={field.type === 'number' ? 0 : undefined}
                    step={field.type === 'number' ? '0.01' : undefined}
                    maxLength={200}
                    autoComplete="off"
                  />
                )}
              </div>
            ))}
          </div>
          {reviewed && (
            <div
              role="status"
              className="rounded-lg bg-muted p-3 text-sm text-muted-foreground"
            >
              Form preview checked. This action will become available after
              Phase {action.phase} API integration and authorization checks. No
              changes saved.
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
            <Button type="submit">Review preview</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AdminWorkspace({
  definition,
  state,
  userName,
  hospitalName,
}: {
  definition: AdminDefinition;
  state: AdminState;
  userName: string;
  hospitalName?: string;
}) {
  const { tab, rows, page, pageCount, selected, total, size, mode } = state;
  const role = definition.role;
  const isPlatform = definition.route === '/hospitals';
  const Icon = isPlatform ? Building2 : Settings;
  const href = (
    changes: Record<string, string | number | null> = {},
    reset = false,
  ) => {
    const params = new URLSearchParams({ preview: role, tab: tab.id });
    if (!reset) {
      if (state.search) params.set('q', state.search);
      if (state.status) params.set('status', state.status);
      if (state.group) params.set('group', state.group);
      if (page > 1) params.set('page', String(page));
      if (selected) params.set('record', selected.id);
      if (mode !== 'ready') params.set('state', mode);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') params.delete(key);
      else params.set(key, String(value));
    }
    return `${definition.route}?${params.toString()}`;
  };
  const columns: DataColumn<AdminRecord>[] = [
    ...tab.columns.map((header, index) => ({
      key: `column-${index}`,
      header,
      cell: (record: AdminRecord) =>
        index === 0 ? (
          <div className="adm-identity">
            <span className="adm-row-icon">
              {isPlatform ? (
                <Building2 aria-hidden="true" />
              ) : (
                <ClipboardList aria-hidden="true" />
              )}
            </span>
            <div>
              <strong>{record.values[index]}</strong>
              <small>{record.id}</small>
            </div>
          </div>
        ) : (
          <span className="adm-cell-value">{record.values[index]}</span>
        ),
    })),
    {
      key: 'status',
      header: 'Status',
      cell: (record) => <Badge tone={record.tone}>{record.status}</Badge>,
    },
    {
      key: 'action',
      header: 'Actions',
      cell: (record) => (
        <Button
          asChild
          variant={selected?.id === record.id ? 'secondary' : 'outline'}
          size="sm"
        >
          <Link
            href={href({ record: record.id })}
            aria-label={`View ${record.values[0]}`}
          >
            Details <ChevronRight />
          </Link>
        </Button>
      ),
    },
  ];
  return (
    <AppShell
      user={{ name: userName, role }}
      hospitalName={hospitalName}
      currentPath={definition.route}
      preview
      previewNavigation
    >
      <div className="adm-content">
        <div className="adm-preview">
          <div>
            <Info aria-hidden="true" />
            <span>
              <strong>Development preview</strong>
              <small>Fictional data · No live operations</small>
            </span>
          </div>
          <Link className="adm-back" href={`/dashboard?preview=${role}`}>
            <ArrowLeft aria-hidden="true" /> Back to dashboard
          </Link>
        </div>
        <header className="adm-heading">
          <div className="adm-title">
            <span className="adm-title-icon">
              <Icon aria-hidden="true" />
            </span>
            <div>
              <p className="adm-eyebrow">{definition.scope}</p>
              <h1>{definition.title}</h1>
              <p>{definition.description}</p>
            </div>
          </div>
          <div className="adm-heading-actions">
            <span className="adm-date">
              <CalendarDays aria-hidden="true" />
              <span>
                <small>Demo snapshot</small>
                <strong>9 December 2026</strong>
              </span>
            </span>
            {tab.create && <ActionPreview action={tab.create} primary />}
          </div>
        </header>
        <section className="adm-metrics" aria-label="Administrative snapshot">
          {definition.metrics.map((metric, index) => {
            const MetricIcon =
              [Users, ShieldCheck, Activity][index] ?? Activity;
            return (
              <Card key={metric.label} className="adm-metric">
                <span className="adm-metric-icon">
                  <MetricIcon aria-hidden="true" />
                </span>
                <div>
                  <span>{metric.label}</span>
                  <strong>{metric.value}</strong>
                  <small>{metric.detail}</small>
                </div>
              </Card>
            );
          })}
        </section>
        <nav className="adm-tabs" aria-label="Administration sections">
          {definition.tabs.map((item) => (
            <Link
              key={item.id}
              href={href({ tab: item.id }, true)}
              aria-current={item.id === tab.id ? 'page' : undefined}
              className={item.id === tab.id ? 'adm-tab-active' : ''}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <Card className="adm-panel">
          <div className="adm-panel-heading">
            <div>
              <h2>{tab.title}</h2>
              <p>{tab.description}</p>
            </div>
            <Badge tone={tab.phase === 1 ? 'info' : 'neutral'}>
              {tab.phase === 1 ? 'Phase 1 integration' : 'Phase 3 integration'}
            </Badge>
          </div>
          <form
            key={`${tab.id}-${state.search}-${state.status}-${state.group}-${mode}`}
            action={definition.route}
            method="get"
            className="adm-filters"
          >
            <input type="hidden" name="preview" value={role} />
            <input type="hidden" name="tab" value={tab.id} />
            <div className="adm-search">
              <Search aria-hidden="true" />
              <Input
                name="q"
                type="search"
                aria-label={`Search ${tab.title.toLowerCase()}`}
                placeholder={`Search ${tab.label.toLowerCase()}…`}
                maxLength={120}
                defaultValue={state.search}
                className="pl-9"
              />
            </div>
            {state.groups.length > 0 && (
              <Select
                name="group"
                aria-label={`Filter by ${tab.columns[tab.filterColumn!]}`}
                defaultValue={state.group}
              >
                <option value="">
                  {tab.columns[tab.filterColumn!] === 'Role'
                    ? 'All roles'
                    : tab.columns[tab.filterColumn!] === 'Location'
                      ? 'All locations'
                      : 'All departments'}
                </option>
                {state.groups.map((group) => (
                  <option key={group}>{group}</option>
                ))}
              </Select>
            )}
            <Select
              name="status"
              aria-label="Filter by status"
              defaultValue={state.status}
            >
              <option value="">All statuses</option>
              {state.statuses.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </Select>
            <Button type="submit">Apply filters</Button>
            <Button asChild variant="outline">
              <Link href={href({}, true)}>Reset</Link>
            </Button>
          </form>
          {mode === 'loading' ? (
            <LoadingState label="Illustrative loading state" />
          ) : mode === 'error' ? (
            <>
              <ErrorState
                title="Example error state"
                description="This is a simulated error, not a failed server request."
              />
              <Button asChild variant="outline" className="mt-3">
                <Link href={href({ state: null })}>Return to sample data</Link>
              </Button>
            </>
          ) : mode === 'empty' ? (
            <EmptyState
              title="Example empty state"
              description="No records are shown in this simulated state."
            />
          ) : (
            <>
              <div className="adm-table">
                <DataTable
                  rows={rows}
                  columns={columns}
                  rowKey={(record) => record.id}
                  caption={tab.title}
                />
              </div>
              <div className="adm-record-cards">
                {rows.length === 0 ? (
                  <EmptyState />
                ) : (
                  rows.map((record) => (
                    <article className="adm-record-card" key={record.id}>
                      <div className="adm-record-card-head">
                        <div>
                          <strong>{record.values[0]}</strong>
                          <small>{record.id}</small>
                        </div>
                        <Badge tone={record.tone}>{record.status}</Badge>
                      </div>
                      <dl>
                        {tab.columns.slice(1).map((label, index) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{record.values[index + 1]}</dd>
                          </div>
                        ))}
                      </dl>
                      <Button asChild size="sm" variant="outline">
                        <Link
                          href={href({ record: record.id })}
                          aria-label={`View ${record.values[0]}`}
                        >
                          View details <ChevronRight />
                        </Link>
                      </Button>
                    </article>
                  ))
                )}
              </div>
            </>
          )}
          {mode === 'ready' && (
            <div className="adm-pagination">
              <p aria-live="polite">
                Showing {total ? (page - 1) * size + 1 : 0}–
                {Math.min(page * size, total)} of {total} records
              </p>
              <div>
                <Button
                  asChild={page > 1}
                  disabled={page <= 1}
                  variant="outline"
                  size="icon"
                  aria-label="Previous page"
                >
                  {page > 1 ? (
                    <Link
                      href={href({ page: page - 1, record: null })}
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
                  variant="outline"
                  size="icon"
                  aria-label="Next page"
                >
                  {page < pageCount ? (
                    <Link
                      href={href({ page: page + 1, record: null })}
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
          )}
        </Card>
        {selected && mode === 'ready' && (
          <Card className="adm-panel adm-detail">
            <div className="adm-panel-heading">
              <div>
                <p className="adm-eyebrow">Selected record · {selected.id}</p>
                <h2>{selected.values[0]}</h2>
                <p>
                  Inspect the example record and available workflow layouts.
                </p>
              </div>
              <Button asChild variant="outline" size="icon">
                <Link href={href({ record: null })} aria-label="Close details">
                  <X />
                </Link>
              </Button>
            </div>
            <dl className="adm-details-grid">
              {[
                ...tab.columns.map((label, index) => ({
                  label,
                  value: selected.values[index],
                })),
                ...(selected.details ?? []),
              ].map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
              <div>
                <dt>Status</dt>
                <dd>
                  <Badge tone={selected.tone}>{selected.status}</Badge>
                </dd>
              </div>
            </dl>
            <div className="adm-detail-actions">
              {tab.edit && (
                <ActionPreview
                  key={`${selected.id}-${tab.edit.label}`}
                  action={tab.edit}
                  record={selected}
                />
              )}
              {tab.extra?.map((action) => (
                <ActionPreview
                  key={`${selected.id}-${action.label}`}
                  action={action}
                  record={selected}
                />
              ))}
            </div>
          </Card>
        )}
        <div className="adm-bottom">
          <div>
            <strong>Component states</strong>
            <span>Inspect the reusable layout states.</span>
            <div className="adm-state-links">
              {['ready', 'loading', 'empty', 'error'].map((value) => (
                <Link
                  key={value}
                  href={href({
                    state: value === 'ready' ? null : value,
                    record: null,
                  })}
                  aria-current={value === mode ? 'page' : undefined}
                >
                  {value === 'ready'
                    ? 'Sample data'
                    : value[0].toUpperCase() + value.slice(1)}
                </Link>
              ))}
            </div>
          </div>
          {!isPlatform && (
            <p className="adm-facility-note">
              <Info aria-hidden="true" /> Facility management will use the
              Nursing & Wards workspace in Phase 2.
            </p>
          )}
        </div>
      </div>
    </AppShell>
  );
}
