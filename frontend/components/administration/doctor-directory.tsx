'use client';

import { doctorFormSchema } from '../../lib/administration-validation';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Plus, RefreshCw, Stethoscope } from 'lucide-react';
import type {
  CurrentUser,
  DoctorAdminSummary,
  DoctorInput,
  DoctorUpdate,
  StaffSummary,
} from '@medcore/types';
import {
  authClient,
  AuthClientError,
  authErrorMessage,
  departmentFee,
  type DoctorPage,
  type StaffPage,
} from '../../lib/auth-client';
import { createWorkspaceReads } from '../../lib/workspace-reads';
import {
  DataTable,
  Pagination,
  SearchField,
  type DataColumn,
} from '../shared/data-table';
import { LoadingState, EmptyState } from '../shared/states';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Card } from '../ui/card';
import { ConsultationFeeEditor } from './consultation-fee-editor';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input, Label } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog';

function errorMessage(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    const messages: Record<string, string> = {
      DOCTOR_PROFILE_EXISTS:
        'This doctor account already has a profile. Edit it in the directory.',
      DOCTOR_DEPARTMENT_UNAVAILABLE:
        'Assign at least one active department to the doctor in Staff directory first, then choose from those departments.',
      DOCTOR_PROFILE_IN_USE:
        'Resolve open appointments before deactivating the doctor profile.',
      DOCTOR_DEPARTMENT_IN_USE:
        'The department has linked schedules, slots or appointment history and cannot be removed.',
      HOSPITAL_NOT_VERIFIED: 'The hospital must be verified.',
    };
    if (messages[error.code]) return messages[error.code];
    if (error.status === 404)
      return 'Doctor account or profile not found, or access denied.';
    if (write && (error.status >= 500 || error.code === 'SESSION_CHANGED'))
      return 'The change could not be confirmed. Refresh the directory before trying again.';
  }
  return authErrorMessage(error);
}
function money(fee: string) {
  const [whole, fraction] = fee.split('.');
  return `₹${BigInt(whole).toLocaleString('en-IN')}.${fraction}`;
}
function DoctorAccountPicker({
  user,
  hospitalId,
  selected,
  onSelect,
  disabled,
}: {
  user: CurrentUser;
  hospitalId: string;
  selected: StaffSummary | null;
  onSelect: (staff: StaffSummary) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ page: 1, search: '' });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<StaffPage | null>(null);
  const [error, setError] = useState('');
  const [reads] = useState(() => createWorkspaceReads<StaffPage>());
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void reads
      .run(JSON.stringify([user.id, hospitalId, query, version]), () =>
        authClient().staff(
          user.id,
          hospitalId,
          query.page,
          query.search,
          'DOCTOR',
        ),
      )
      .then((data) => {
        if (!live) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((q) => ({ ...q, page: Math.max(1, data.totalPages) }));
          return;
        }
        setResult(data);
      })
      .catch((failure) => {
        if (live) setError(errorMessage(failure));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, query, version, reads]);
  return (
    <fieldset
      disabled={disabled}
      className="space-y-3 rounded-lg border border-border p-3"
    >
      <legend className="px-1 text-sm font-medium">Doctor staff account</legend>
      <p className="text-xs text-muted-foreground">
        Create the staff account and assign departments in Staff directory
        first.
      </p>
      {selected && (
        <p className="text-sm font-medium">
          Selected: {selected.name} · {selected.email}
        </p>
      )}
      <div className="flex gap-2">
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search doctor accounts"
          label="Search doctor staff accounts"
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => setQuery({ page: 1, search: search.trim() })}
        >
          Search
        </Button>
      </div>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setVersion((v) => v + 1)}
          >
            Retry
          </Button>
        </div>
      ) : !result ? (
        <LoadingState label="Loading doctor accounts…" />
      ) : result.items.length ? (
        <>
          <div className="max-h-44 space-y-1 overflow-y-auto">
            {result.items.map((staff) => (
              <button
                type="button"
                key={staff.id}
                aria-pressed={selected?.id === staff.id}
                disabled={disabled}
                onClick={() => onSelect(staff)}
                className={`w-full rounded-lg border p-2 text-left text-sm ${selected?.id === staff.id ? 'border-primary bg-accent' : 'border-border'}`}
              >
                <span className="block font-medium">{staff.name}</span>
                <span className="block break-all text-xs text-muted-foreground">
                  {staff.email} ·{' '}
                  {staff.activation === 'ACTIVE'
                    ? 'Active'
                    : staff.activation === 'DISABLED'
                      ? 'Disabled'
                      : 'Not activated'}
                </span>
              </button>
            ))}
          </div>
          <Pagination
            page={result.page}
            pageSize={20}
            total={result.total}
            onPageChange={(page) => setQuery((q) => ({ ...q, page }))}
          />
        </>
      ) : (
        <EmptyState
          title="No matching doctor accounts"
          description="Add a staff account with the Doctor role and at least one active department."
        />
      )}
    </fieldset>
  );
}
function DoctorEditor({
  user,
  hospitalId,
  row,
  busy,
  error,
  onClose,
  onSave,
}: {
  user: CurrentUser;
  hospitalId: string;
  row: DoctorAdminSummary | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: DoctorInput) => Promise<void>;
}) {
  const [staff, setStaff] = useState<StaffSummary | null>(null);
  const [specialisation, setSpecialisation] = useState(
    row?.specialisation ?? '',
  );
  const [fee, setFee] = useState(row?.consultationFee ?? '0.00');
  const [ids, setIds] = useState<string[]>(row?.departmentIds ?? []);
  const [invalid, setInvalid] = useState('');
  const choices = row?.staffDepartments ?? staff?.departments ?? [];
  function select(account: StaffSummary) {
    setStaff(account);
    setIds(account.departments.filter((d) => d.active).map((d) => d.id));
    setInvalid('');
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const userId = row?.userId ?? staff?.id,
      normalized = departmentFee(fee.trim());
    const unchanged =
      row &&
      JSON.stringify([...ids].sort()) ===
        JSON.stringify([...row.departmentIds].sort());
    if (
      !userId ||
      !specialisation.trim() ||
      normalized === null ||
      !ids.length ||
      !doctorFormSchema.safeParse({ userId, specialisation: specialisation.trim(), consultationFee: normalized, departmentIds: ids }).success ||
      (!unchanged &&
        !ids.every((id) => choices.some((d) => d.id === id && d.active)))
    ) {
      setInvalid(
        'Select a doctor account, a specialisation, a valid INR fee and at least one active department.',
      );
      return;
    }
    setInvalid('');
    if (!busy)
      await onSave({
        userId,
        specialisation: specialisation.trim(),
        consultationFee: normalized,
        departmentIds: [...ids].sort(),
      });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>
          {row ? 'Edit doctor profile' : 'Create doctor profile'}
        </DialogTitle>
        <DialogDescription>
          Link a doctor account and configure its clinical profile. Account
          activation and access are managed in Staff directory.
        </DialogDescription>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => void submit(event)}
        >
          {row ? (
            <p className="rounded-lg bg-muted p-3 text-sm font-medium">
              {row.name}
            </p>
          ) : (
            <DoctorAccountPicker
              user={user}
              hospitalId={hospitalId}
              selected={staff}
              onSelect={select}
              disabled={busy}
            />
          )}
          <div>
            <Label htmlFor="doctor-specialisation">Specialisation</Label>
            <Input
              id="doctor-specialisation"
              required
              maxLength={120}
              value={specialisation}
              disabled={busy}
              onChange={(event) => setSpecialisation(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="doctor-fee">Consultation fee (INR)</Label>
            <Input
              id="doctor-fee"
              required
              maxLength={15}
              inputMode="decimal"
              value={fee}
              disabled={busy}
              onChange={(event) => setFee(event.target.value)}
            />
          </div>
          <fieldset
            disabled={busy}
            className="space-y-2 rounded-lg border border-border p-3"
          >
            <legend className="px-1 text-sm font-medium">
              Profile departments
            </legend>
            {choices.length ? (
              choices.map((d) => (
                <label key={d.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={ids.includes(d.id)}
                    disabled={busy || (!d.active && !ids.includes(d.id))}
                    onChange={(event) =>
                      setIds((old) =>
                        event.target.checked
                          ? [...old, d.id]
                          : old.filter((id) => id !== d.id),
                      )
                    }
                  />
                  {d.name}
                  {!d.active && ' (inactive)'}
                </label>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                Choose a doctor with active department assignments.
              </p>
            )}
          </fieldset>
          {(invalid || error) && (
            <p role="alert" className="text-sm text-destructive">
              {invalid || error}
            </p>
          )}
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
              {busy ? 'Saving…' : row ? 'Save profile' : 'Create profile'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function DoctorDirectory({
  user,
  hospitalId,
  feesOnly = false,
  onBusyChange,
}: {
  user: CurrentUser;
  hospitalId: string;
  feesOnly?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [specialisation, setSpecialisation] = useState('');
  const [query, setQuery] = useState({
    page: 1,
    search: '',
    specialisation: '',
  });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<DoctorPage | null>(null);
  const [directoryReads] = useState(() => createWorkspaceReads<DoctorPage>());
  const [editor, setEditor] = useState<{
    row: DoctorAdminSummary | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const mutation = useRef(false);
  const canCreate =
    user.role === 'HOSPITAL_ADMIN' &&
    user.hospitalId === hospitalId &&
    !feesOnly &&
    user.permissions.includes('POST /doctors');
  const canEdit =
    user.role === 'HOSPITAL_ADMIN' &&
    user.hospitalId === hospitalId &&
    user.permissions.includes('PATCH /doctors/:id');
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void directoryReads
      .run(JSON.stringify([user.id, hospitalId, query, version]), () =>
        authClient().doctors(
          user.id,
          hospitalId,
          query.page,
          query.search,
          query.specialisation,
        ),
      )
      .then((data) => {
        if (!live) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((q) => ({ ...q, page: Math.max(1, data.totalPages) }));
          return;
        }
        setResult(data);
      })
      .catch((failure) => {
        if (live) setError(errorMessage(failure));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, query, version, directoryReads]);
  useEffect(() => {
    onBusyChange?.(busy || !!editor);
    return () => onBusyChange?.(false);
  }, [busy, editor, onBusyChange]);
  async function write(
    row: DoctorAdminSummary | null,
    input: DoctorInput | DoctorUpdate,
  ) {
    if (mutation.current || (row ? !canEdit : !canCreate)) return;
    if (feesOnly && (!row || Object.keys(input).length !== 1 || input.consultationFee === undefined)) return;
    mutation.current = true;
    setBusy(true);
    setError('');
    setFormError('');
    setMessage('');
    try {
      if (row)
        await authClient().updateDoctor(user.id, hospitalId, row.id, input);
      else {
        if (!('userId' in input))
          throw new AuthClientError(400, 'VALIDATION_ERROR');
        await authClient().createDoctor(user.id, hospitalId, input);
        setSearch('');
        setSpecialisation('');
        setQuery({ page: 1, search: '', specialisation: '' });
      }
      setEditor(null);
      setMessage(row ? 'Doctor profile updated.' : 'Doctor profile created.');
      setVersion((v) => v + 1);
    } catch (failure) {
      if (
        editor &&
        failure instanceof AuthClientError &&
        failure.status < 500 &&
        failure.code !== 'SESSION_CHANGED'
      )
        setFormError(errorMessage(failure, true));
      else {
        setEditor(null);
        setError(errorMessage(failure, true));
        setResult(null);
      }
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  const disabled = busy || !!editor;
  const columns: DataColumn<DoctorAdminSummary>[] = [
    {
      key: 'name',
      header: 'Doctor',
      cell: (row) => (
        <div className="adm-identity">
          <span className="adm-row-icon">
            <Stethoscope />
          </span>
          <div>
            <strong>{row.name}</strong>
            <small>{row.specialisation}</small>
          </div>
        </div>
      ),
    },
    {
      key: 'departments',
      header: 'Department',
      cell: (row) =>
        row.staffDepartments
          .filter((d) => row.departmentIds.includes(d.id))
          .map((d) => d.name)
          .join(', '),
    },
    {
      key: 'fee',
      header: 'Consultation fee',
      cell: (row) => money(row.consultationFee),
    },
    {
      key: 'status',
      header: 'Profile / account',
      cell: (row) => (
        <div className="space-y-1">
          <Badge tone={row.active ? 'success' : 'neutral'}>
            {row.active ? 'Active profile' : 'Inactive profile'}
          </Badge>
          <p className="text-xs text-muted-foreground">
            {row.accountActive ? 'Account active' : 'Account unavailable'}
          </p>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      cell: (row) =>
        canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setFormError('');
                setEditor({ row });
              }}
            >
              {feesOnly ? 'Edit fee' : 'Edit profile'}
            </Button>
            {!feesOnly && <ConfirmDialog
              trigger={
                <Button size="sm" variant="outline" disabled={disabled}>
                  {row.active ? 'Deactivate' : 'Reactivate'}
                </Button>
              }
              title={`${row.active ? 'Deactivate' : 'Reactivate'} doctor profile?`}
              description={
                row.active
                  ? 'The profile will no longer be available for clinical work. Existing records are preserved and sessions revoked. Staff account status is unchanged.'
                  : 'Reactivate this profile in its assigned active departments? Staff account status is unchanged.'
              }
              confirmLabel={row.active ? 'Deactivate' : 'Reactivate'}
              destructive={row.active}
              onConfirm={() => void write(row, { active: !row.active })}
            />}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">Read only</span>
        ),
    },
  ];
  return (
    <Card className="adm-panel">
      <div className="space-y-4">
        <div className="adm-panel-heading">
          <div>
            <h2>{feesOnly ? 'Doctor consultation fees' : 'Doctor profiles'}</h2>
            <p>{feesOnly ? 'New consultation invoice drafts use the configured doctor fee.' : 'Manage specialisation, clinical departments and consultation fees.'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setMessage('');
                setVersion((v) => v + 1);
              }}
            >
              <RefreshCw />
              Refresh
            </Button>
            {canCreate && (
              <Button
                disabled={disabled}
                onClick={() => {
                  setFormError('');
                  setEditor({ row: null });
                }}
              >
                <Plus />
                Add doctor profile
              </Button>
            )}
          </div>
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery({
              page: 1,
              search: search.trim(),
              specialisation: specialisation.trim(),
            });
          }}
        >
          <SearchField
            value={search}
            onChange={setSearch}
            label="Search doctors"
            placeholder="Search doctors"
          />
          <Input
            className="w-auto flex-1"
            aria-label="Filter by specialisation"
            placeholder="Specialisation"
            value={specialisation}
            maxLength={120}
            disabled={disabled}
            onChange={(event) => setSpecialisation(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={disabled}>
            Apply filters
          </Button>
        </form>
        {message && (
          <p
            role="status"
            className="rounded-lg bg-success-surface p-3 text-sm text-success"
          >
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {result ? (
          <>
            <DataTable
              rows={result.items}
              columns={columns}
              rowKey={(row) => row.id}
              caption="Doctor profiles"
            />
            <Pagination
              page={result.page}
              pageSize={20}
              total={result.total}
              onPageChange={(page) => {
                if (!disabled) setQuery((q) => ({ ...q, page }));
              }}
            />
          </>
        ) : (
          !error && <LoadingState label="Loading doctor profiles…" />
        )}
        {editor && feesOnly && editor.row && (
          <ConsultationFeeEditor key={editor.row.id} name={editor.row.name} currentFee={editor.row.consultationFee} busy={busy} error={formError} onClose={() => setEditor(null)} onSave={input => write(editor.row, input)} />
        )}
        {editor && !feesOnly && (
          <DoctorEditor
            user={user}
            hospitalId={hospitalId}
            row={editor.row}
            busy={busy}
            error={formError}
            onClose={() => setEditor(null)}
            onSave={(input) => write(editor.row, input)}
          />
        )}
      </div>
    </Card>
  );
}
