'use client';

import { hospitalFormSchema } from '../../lib/administration-validation';

import { createWorkspaceReads } from '../../lib/workspace-reads';
import { useLayoutEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  Building2,
  Plus,
  RefreshCw,
  ShieldCheck,
  MapPin,
  Users,
  ChevronRight,
  X,
} from 'lucide-react';
import type {
  AddressInput,
  CurrentUser,
  Hospital,
  HospitalInput,
  HospitalStatus,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  type AdminHospitalPage,
} from '../../lib/auth-client';
import {
  DataTable,
  Pagination,
  SearchField,
  type DataColumn,
} from '../shared/data-table';
import { EmptyState, LoadingState } from '../shared/states';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input, Label, Select } from '../ui/input';
import { StaffDirectory } from './staff-directory';
import { ActivityHistory } from './activity-history';
import { DoctorDirectory } from './doctor-directory';
import { DepartmentDirectory } from './department-directory';
import { HospitalAdministrators } from './hospital-administrators';
import { SubscriptionWorkspace } from './subscription-workspace';
import { canManageSubscriptions } from '../../lib/subscription-wire';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog';

const statusLabel = {
  PENDING: 'Pending',
  VERIFIED: 'Verified',
  SUSPENDED: 'Suspended',
} as const;
function Status({ status }: { status: HospitalStatus }) {
  return (
    <Badge
      tone={
        status === 'VERIFIED'
          ? 'success'
          : status === 'SUSPENDED'
            ? 'danger'
            : 'warning'
      }
    >
      {statusLabel[status]}
    </Badge>
  );
}
function hospitalError(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    if (error.code === 'HOSPITAL_ADDRESS_REQUIRED')
      return 'Complete the hospital address before verification.';
    if (error.code === 'INVALID_HOSPITAL_TRANSITION')
      return 'This status change is unavailable. Refresh the directory.';
    if (error.status === 404) return 'Hospital not found or access denied.';
    if (write && (error.code === 'NETWORK_ERROR' || error.status >= 500))
      return 'The change could not be confirmed. Refresh the directory before trying again.';
  }
  return authErrorMessage(error);
}
const blank = (): HospitalInput => ({
  name: '',
  address: {
    line1: '',
    line2: '',
    city: '',
    state: '',
    postalCode: '',
    country: 'India',
  },
});
const fields: {
  key: keyof AddressInput;
  label: string;
  max: number;
  optional?: boolean;
}[] = [
  { key: 'line1', label: 'Address line 1', max: 200 },
  {
    key: 'line2',
    label: 'Address line 2 (optional)',
    max: 200,
    optional: true,
  },
  { key: 'city', label: 'City', max: 100 },
  { key: 'state', label: 'State', max: 100 },
  { key: 'postalCode', label: 'Postal code', max: 20 },
  { key: 'country', label: 'Country', max: 100 },
];
export function HospitalEditor({
  hospital,
  busy,
  error,
  onClose,
  onSave,
}: {
  hospital: Hospital | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: HospitalInput) => Promise<void>;
}) {
  const [draft, setDraft] = useState<HospitalInput>(() =>
    hospital
      ? { name: hospital.name, address: { ...hospital.address } }
      : blank(),
  );
  const [invalid, setInvalid] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!hospitalFormSchema.safeParse(draft).success) {
      setInvalid('Enter a valid hospital name and complete address.');
      return;
    }
    setInvalid('');
    await onSave(draft);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogTitle>{hospital ? 'Edit hospital' : 'Add hospital'}</DialogTitle>
        <DialogDescription>
          {hospital
            ? 'Update hospital configuration. Verification status is managed separately.'
            : 'Create a pending hospital. Verify it separately before patient registration.'}{' '}
          Use fictional information only.
        </DialogDescription>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => void submit(event)}
        >
          <div>
            <Label htmlFor="hospital-name">Hospital name</Label>
            <Input
              id="hospital-name"
              value={draft.name}
              maxLength={120}
              required
              disabled={busy}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  name: event.target.value,
                }))
              }
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map((field) => (
              <div key={field.key}>
                <Label htmlFor={`hospital-${field.key}`}>{field.label}</Label>
                <Input
                  id={`hospital-${field.key}`}
                  value={draft.address[field.key] ?? ''}
                  required={!field.optional}
                  maxLength={field.max}
                  disabled={busy}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      address: {
                        ...current.address,
                        [field.key]: event.target.value,
                      },
                    }))
                  }
                />
              </div>
            ))}
          </div>
          <div aria-live="polite">
            {(invalid || error) && (
              <p role="alert" className="text-sm text-destructive">
                {invalid || error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save hospital'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function HospitalDirectory({ user }: { user: CurrentUser }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<HospitalStatus | ''>('');
  const [query, setQuery] = useState({
    page: 1,
    search: '',
    status: '' as HospitalStatus | '',
  });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<AdminHospitalPage | null>(null);
  const [directoryReads] = useState(() =>
    createWorkspaceReads<AdminHospitalPage>(),
  );
  const [selected, setSelected] = useState<Hospital | null>(null);
  const [editor, setEditor] = useState<{ hospital: Hospital | null } | null>(
    null,
  );
  const [tab, setTab] = useState<'directory' | 'subscriptions' | 'billing'>(
    'directory',
  );
  const [busy, setBusy] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [subscriptionBusy, setSubscriptionBusy] = useState(false);
  const [subscriptionHospitalId, setSubscriptionHospitalId] = useState('');
  const [departmentBusy, setDepartmentBusy] = useState(false);
  const [showDepartments, setShowDepartments] = useState(false);
  const [showDoctors, setShowDoctors] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showStaff, setShowStaff] = useState(false);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const detailBusy = loadingDetailId !== null;
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  // Clear superseded rows before paint; the read itself remains asynchronous.
  useLayoutEffect(() => {
    let active = true;
    setResult(null);
    setError('');
    void (async () => {
      try {
        const data = await directoryReads.run(
          JSON.stringify([user.id, query, version]),
          () =>
            authClient().adminHospitals(
              user.id,
              query.page,
              query.search,
              query.status,
            ),
        );
        if (!active) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((current) => ({
            ...current,
            page: Math.max(1, data.totalPages),
          }));
          return;
        }
        setResult(data);
      } catch (failure) {
        if (active) setError(hospitalError(failure));
      }
    })();
    return () => {
      active = false;
    };
  }, [user.id, query, version, directoryReads]);
  function reload() {
    setVersion((current) => current + 1);
  }
  async function detail(id: string) {
    if (busy || detailBusy) return;
    setShowDepartments(false);
    setShowStaff(false);
    setShowDoctors(false);
    setShowActivity(false);
    setLoadingDetailId(id);
    setError('');
    setSelected(null);
    setMessage('');
    try {
      setSelected(await authClient().hospitalDetail(user.id, id));
    } catch (failure) {
      setError(hospitalError(failure));
    } finally {
      setLoadingDetailId(null);
    }
  }
  async function save(input: HospitalInput) {
    if (busy || !editor) return;
    setBusy(true);
    setFormError('');
    setError('');
    setMessage('');
    try {
      const client = authClient();
      const next = editor.hospital
        ? await client.updateHospital(user.id, editor.hospital.id, input)
        : await client.createHospital(user.id, input);
      setSelected(next);
      setEditor(null);
      setMessage(
        editor.hospital
          ? 'Hospital updated.'
          : 'Pending hospital created. Review and verify it when ready.',
      );
      if (!editor.hospital) {
        setSearch('');
        setFilter('');
        setQuery({ page: 1, search: '', status: '' });
      }
      reload();
    } catch (failure) {
      if (
        !(failure instanceof AuthClientError) ||
        failure.status >= 500 ||
        failure.code === 'SESSION_CHANGED'
      ) {
        setEditor(null);
        setSelected(null);
        setError(hospitalError(failure, true));
      } else setFormError(hospitalError(failure, true));
    } finally {
      setBusy(false);
    }
  }
  async function statusChange(
    hospital: Hospital,
    status: 'VERIFIED' | 'SUSPENDED',
  ) {
    if (busy || detailBusy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await authClient().changeHospitalStatus(
        user.id,
        hospital.id,
        status,
      );
      setSelected(next);
      setMessage(
        status === 'VERIFIED'
          ? 'Hospital verified. Patient registration is available.'
          : 'Hospital suspended. All existing hospital sessions have been revoked.',
      );
      reload();
    } catch (failure) {
      setSelected(null);
      setError(hospitalError(failure, true));
    } finally {
      setBusy(false);
    }
  }
  const disabled =
    busy || detailBusy || adminBusy || departmentBusy || subscriptionBusy || !!editor;
  const subscriptionHospital = result?.items.find(row => row.id === subscriptionHospitalId);
  const columns: DataColumn<Hospital>[] = [
    {
      key: 'name',
      header: 'Hospital',
      cell: (row) => (
        <div className="adm-identity">
          <span className="adm-row-icon">
            <Building2 aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <strong className="break-words">{row.name}</strong>
          </div>
        </div>
      ),
    },
    {
      key: 'location',
      header: 'Location',
      cell: (row) =>
        [row.city, row.address.state].filter(Boolean).join(', ') ||
        'Address required',
    },
    {
      key: 'status',
      header: 'Verification',
      cell: (row) => <Status status={row.status} />,
    },
    {
      key: 'details',
      header: 'Actions',
      cell: (row) => (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-busy={loadingDetailId === row.id}
          onClick={() => void detail(row.id)}
        >
          {loadingDetailId === row.id ? 'Opening…' : 'Details'} <ChevronRight />
        </Button>
      ),
    },
  ];
  const metrics = [
    {
      label: 'Matching hospitals',
      value: result?.total,
      detail: 'Server-filtered directory',
      icon: Users,
    },
    {
      label: 'Verified on this page',
      value: result?.items.filter((row) => row.status === 'VERIFIED').length,
      detail: 'Ready for access',
      icon: ShieldCheck,
    },
    {
      label: 'Pending on this page',
      value: result?.items.filter((row) => row.status === 'PENDING').length,
      detail: 'Awaiting verification',
      icon: Activity,
    },
  ];
  return (
    <div className="adm-content">
      <header className="adm-heading">
        <div className="adm-title">
          <span className="adm-title-icon">
            <Building2 aria-hidden="true" />
          </span>
          <div>
            <p className="adm-eyebrow">Platform workspace</p>
            <h1>Hospitals &amp; subscriptions</h1>
            <p>
              Onboard hospitals, review verification and manage platform
              administration.
            </p>
          </div>
        </div>
        <div className="adm-heading-actions">
          <Button
            disabled={disabled}
            onClick={() => {
              setTab('directory');
              setFormError('');
              setEditor({ hospital: null });
            }}
          >
            <Plus />
            Add hospital
          </Button>
        </div>
      </header>
      <section className="adm-metrics" aria-label="Hospital directory summary">
        {metrics.map((metric) => {
          const Icon = metric.icon;
          return (
            <Card key={metric.label} className="adm-metric">
              <span className="adm-metric-icon">
                <Icon aria-hidden="true" />
              </span>
              <div>
                <span>{metric.label}</span>
                <strong>{metric.value ?? '—'}</strong>
                <small>{metric.detail}</small>
              </div>
            </Card>
          );
        })}
      </section>
      <div
        className="flex flex-wrap gap-2 rounded-xl border border-border bg-card p-2"
        aria-label="Hospital administration views"
      >
        {(
          [
            { id: 'directory', label: 'Hospitals' },
            { id: 'subscriptions', label: 'Subscription records' },
            { id: 'billing', label: 'Billing history' },
          ] as const
        ).map((item) => (
          <Button
            key={item.id}
            disabled={disabled}
            variant={tab === item.id ? 'default' : 'ghost'}
            aria-pressed={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {tab !== 'directory' ? (
        <>
          <Card className="adm-panel">
            <div className="space-y-4">
              <div className="adm-panel-heading">
                <div><h2>Select hospital</h2><p>Choose a hospital to review its recorded subscription periods.</p></div>
                <Button variant="outline" disabled={disabled} onClick={() => { setSubscriptionHospitalId(''); reload(); }}><RefreshCw />Refresh hospitals</Button>
              </div>
              {canManageSubscriptions(user) ? <>
                <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
                  event.preventDefault();
                  if (disabled) return;
                  setSubscriptionHospitalId('');
                  setSelected(null);
                  setQuery({ page: 1, search: search.trim(), status: filter });
                }}>
                  <SearchField label="Search hospitals for subscriptions" placeholder="Search by hospital or city" value={search} onChange={value => setSearch(value.slice(0, 120))} />
                  <div className="min-w-40"><Select aria-label="Hospital verification status" disabled={disabled} value={filter} onChange={event => setFilter(event.target.value as HospitalStatus | '')}><option value="">All statuses</option><option value="PENDING">Pending</option><option value="VERIFIED">Verified</option><option value="SUSPENDED">Suspended</option></Select></div>
                  <Button type="submit" variant="outline" disabled={disabled}>Apply filters</Button>
                </form>
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                {result ? <>
                  {result.items.length ? <div><Label htmlFor="subscription-hospital">Hospital on this page</Label><Select id="subscription-hospital" value={subscriptionHospital?.id ?? ''} disabled={disabled} onChange={event => setSubscriptionHospitalId(event.target.value)}><option value="">Choose a hospital</option>{result.items.map(row => <option key={row.id} value={row.id}>{row.name} · {row.city || 'Address not set'}</option>)}</Select></div> : <EmptyState title="No matching hospitals" description="Change the search or verification filter." />}
                  {!disabled && <Pagination page={result.page} pageSize={20} total={result.total} onPageChange={page => { setSubscriptionHospitalId(''); setQuery(current => ({ ...current, page })); }} />}
                </> : !error && <LoadingState label="Loading hospitals…" />}
              </> : <p role="alert" className="text-sm text-destructive">Subscription records are not authorized for this account.</p>}
            </div>
          </Card>
          {canManageSubscriptions(user) && subscriptionHospital && <SubscriptionWorkspace key={`hospital-subscriptions:${subscriptionHospital.id}:${tab}`} user={user} hospital={subscriptionHospital} historyOnly={tab === 'billing'} onBusyChange={setSubscriptionBusy} />}
        </>
      ) : (
        <>
          <Card className="adm-panel">
            <div className="space-y-4">
              <div className="adm-panel-heading">
                <div>
                  <h2 className="text-lg font-semibold">Hospital directory</h2>
                  <p className="text-sm text-muted-foreground">
                    {result
                      ? `${result.total} matching hospital${result.total === 1 ? '' : 's'}`
                      : 'Live hospital records'}
                  </p>
                </div>
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    setSelected(null);
                    setMessage('');
                    reload();
                  }}
                >
                  <RefreshCw />
                  Refresh
                </Button>
              </div>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSelected(null);
                  setQuery({ page: 1, search: search.trim(), status: filter });
                }}
              >
                <SearchField
                  label="Search hospitals"
                  placeholder="Search by hospital or city"
                  value={search}
                  onChange={(value) => setSearch(value.slice(0, 120))}
                />
                <div className="min-w-40">
                  <Select
                    aria-label="Verification status"
                    value={filter}
                    onChange={(event) =>
                      setFilter(event.target.value as HospitalStatus | '')
                    }
                  >
                    <option value="">All statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="VERIFIED">Verified</option>
                    <option value="SUSPENDED">Suspended</option>
                  </Select>
                </div>
                <Button type="submit" variant="outline" disabled={disabled}>
                  Apply filters
                </Button>
              </form>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {message && (
                <p
                  role="status"
                  className="rounded-lg bg-success-surface p-3 text-sm text-success"
                >
                  {message}
                </p>
              )}
              {result ? (
                <>
                  <div className="adm-table">
                    <DataTable
                      rows={result.items}
                      columns={columns}
                      rowKey={(row) => row.id}
                      caption="Hospitals"
                    />
                  </div>
                  <div className="adm-record-cards">
                    {result.items.length ? (
                      result.items.map((row) => (
                        <article key={row.id} className="adm-record-card">
                          <div className="adm-record-card-head">
                            <div>
                              <strong>{row.name}</strong>
                              <small>{row.city || 'Address required'}</small>
                            </div>
                            <Status status={row.status} />
                          </div>
                          <dl>
                            <div>
                              <dt>State</dt>
                              <dd>{row.address.state || 'Not set'}</dd>
                            </div>
                            <div>
                              <dt>Country</dt>
                              <dd>{row.address.country || 'Not set'}</dd>
                            </div>
                          </dl>
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-full"
                            disabled={disabled}
                            aria-busy={loadingDetailId === row.id}
                            onClick={() => void detail(row.id)}
                          >
                            {loadingDetailId === row.id
                              ? 'Opening…'
                              : 'View details'}{' '}
                            <ChevronRight />
                          </Button>
                        </article>
                      ))
                    ) : (
                      <EmptyState />
                    )}
                  </div>
                  <Pagination
                    page={result.page}
                    pageSize={20}
                    total={result.total}
                    onPageChange={(page) => {
                      if (disabled) return;
                      setSelected(null);
                      setQuery((current) => ({ ...current, page }));
                    }}
                  />
                </>
              ) : (
                !error && <LoadingState label="Loading hospital directory…" />
              )}
            </div>
          </Card>
          {detailBusy && (
            <Card>
              <CardContent>
                <LoadingState label="Opening hospital details…" />
              </CardContent>
            </Card>
          )}
          {selected && (
            <Card>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="grid size-10 place-items-center rounded-xl bg-accent text-primary">
                    <MapPin />
                  </span>
                  <h2 className="min-w-0 flex-1 break-words text-lg font-semibold">
                    {selected.name}
                  </h2>
                  <Status status={selected.status} />
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Close details"
                    disabled={disabled}
                    onClick={() => setSelected(null)}
                  >
                    <X />
                  </Button>
                </div>
                <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {fields
                    .filter(
                      (field) =>
                        field.key !== 'line2' || selected.address.line2,
                    )
                    .map((field) => (
                      <div
                        key={field.key}
                        className="min-w-0 rounded-lg border border-border p-3"
                      >
                        <dt className="text-xs text-muted-foreground">
                          {field.label}
                        </dt>
                        <dd className="mt-1 break-words text-sm font-medium">
                          {selected.address[field.key] || 'Not set'}
                        </dd>
                      </div>
                    ))}
                </dl>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={disabled}
                    onClick={() => {
                      setFormError('');
                      setEditor({ hospital: selected });
                    }}
                  >
                    Edit hospital
                  </Button>
                  {selected.status === 'VERIFIED' ? (
                    <ConfirmDialog
                      trigger={
                        <Button variant="outline" disabled={disabled}>
                          Suspend hospital
                        </Button>
                      }
                      title="Suspend hospital?"
                      description={`Suspend ${selected.name}, disable hospital access and patient registration, and revoke all existing hospital sessions?`}
                      destructive
                      confirmLabel="Suspend hospital"
                      onConfirm={() => void statusChange(selected, 'SUSPENDED')}
                    />
                  ) : (
                    <ConfirmDialog
                      trigger={
                        <Button disabled={disabled}>
                          <ShieldCheck />
                          {selected.status === 'SUSPENDED'
                            ? 'Re-verify hospital'
                            : 'Verify hospital'}
                        </Button>
                      }
                      title="Verify hospital?"
                      description={`Confirm the fictional hospital ${selected.name} is ready for registration and authorized account access. Revoked sessions will not be restored.`}
                      confirmLabel="Verify hospital"
                      onConfirm={() => void statusChange(selected, 'VERIFIED')}
                    />
                  )}
                </div>
                <HospitalAdministrators
                  key={`hospital-administrators:${selected.id}`}
                  user={user}
                  hospital={selected}
                  disabled={busy || detailBusy || departmentBusy || !!editor}
                  onBusyChange={setAdminBusy}
                />
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setShowDepartments((current) => !current)}
                >
                  {showDepartments ? 'Hide departments' : 'View departments'}
                </Button>
                {showDepartments && (
                  <DepartmentDirectory
                    key={`hospital-departments:${selected.id}`}
                    user={user}
                    hospitalId={selected.id}
                    writable={
                      selected.status === 'VERIFIED' &&
                      !busy &&
                      !detailBusy &&
                      !adminBusy &&
                      !editor
                    }
                    onBusyChange={setDepartmentBusy}
                  />
                )}
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setShowStaff((current) => !current)}
                >
                  {showStaff ? 'Hide staff' : 'View staff'}
                </Button>
                {showStaff && (
                  <StaffDirectory
                    key={`hospital-staff:${selected.id}`}
                    user={user}
                    hospitalId={selected.id}
                  />
                )}
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setShowDoctors((current) => !current)}
                >
                  {showDoctors
                    ? 'Hide doctor profiles'
                    : 'View doctor profiles'}
                </Button>
                {showDoctors && (
                  <DoctorDirectory
                    key={`hospital-doctors:${selected.id}`}
                    user={user}
                    hospitalId={selected.id}
                  />
                )}
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setShowActivity((current) => !current)}
                >
                  {showActivity ? 'Hide activity' : 'View activity'}
                </Button>
                {showActivity && (
                  <ActivityHistory
                    key={`hospital-activity:${selected.id}`}
                    user={user}
                    hospitalId={selected.id}
                  />
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
      {editor && (
        <HospitalEditor
          key={editor.hospital?.id ?? 'create'}
          hospital={editor.hospital}
          busy={busy}
          error={formError}
          onClose={() => {
            setEditor(null);
            setFormError('');
          }}
          onSave={save}
        />
      )}
    </div>
  );
}
