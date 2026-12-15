'use client';

import { staffFormSchema } from '../../lib/administration-validation';

import {
  useLayoutEffect,
  useEffect,
  useState,
  useRef,
  type FormEvent,
} from 'react';
import { Plus, RefreshCw, Users } from 'lucide-react';
import type {
  CurrentUser,
  Department,
  ProvisionStaffInput,
  StaffRole,
  StaffSummary,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  isStaffRole,
  staffRoles,
  type DepartmentPage,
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
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input, Label, Select } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../ui/dialog';

const labels: Record<StaffRole, string> = {
  DOCTOR: 'Doctor',
  NURSE: 'Nurse',
  RECEPTIONIST: 'Receptionist',
  LAB_TECHNICIAN: 'Lab Technician',
  PHARMACIST: 'Pharmacist',
  ACCOUNTANT: 'Accountant',
};
function errorMessage(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    const messages: Record<string, string> = {
      STAFF_EMAIL_UNAVAILABLE:
        'An account could not be created with this email. Check the existing directory.',
      STAFF_DEPARTMENT_UNAVAILABLE:
        'Choose active departments from this hospital. Remove any inactive assignments before enabling access.',
      STAFF_DISABLE_BEFORE_ROLE_CHANGE:
        'Disable this account before changing its role.',
      STAFF_DOCTOR_DEPARTMENT_IN_USE:
        'Update the doctor profile before removing a department assigned to it.',
      STAFF_ROLE_IN_USE:
        'Resolve linked doctor profiles or active care assignments before changing the role.',
      LAB_APPROVAL_ROLE_REQUIRED:
        'Only a qualified Lab Technician may receive lab approval access.',
      STAFF_ACTIVATION_REQUIRED: 'Account activation is required.',
      HOSPITAL_NOT_VERIFIED: 'The hospital must be verified.',
    };
    if (messages[error.code]) return messages[error.code];
    if (error.status === 404)
      return 'Staff account not found or access denied.';
    if (write && (error.status >= 500 || error.code === 'SESSION_CHANGED'))
      return 'The change could not be confirmed. Refresh the directory before trying again.';
  }
  return authErrorMessage(error);
}
function ActivationBadge({ row }: { row: StaffSummary }) {
  return (
    <Badge
      tone={
        row.active
          ? 'success'
          : row.activation === 'DISABLED'
            ? 'danger'
            : 'warning'
      }
    >
      {row.active
        ? 'Active'
        : row.activation === 'DISABLED'
          ? 'Disabled'
          : 'Not activated'}
    </Badge>
  );
}
type Choice = StaffSummary['departments'][number];
function DepartmentPicker({
  user,
  hospitalId,
  selected,
  onChange,
  disabled,
}: {
  user: CurrentUser;
  hospitalId: string;
  selected: Choice[];
  onChange: (items: Choice[]) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ page: 1, search: '' });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<DepartmentPage | null>(null);
  const [error, setError] = useState('');
  const [reads] = useState(() => createWorkspaceReads<DepartmentPage>());
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void reads
      .run(JSON.stringify([user.id, hospitalId, query, version]), () =>
        authClient().departments(
          user.id,
          hospitalId,
          query.page,
          query.search,
          true,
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
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, query, version, reads]);
  function toggle(dept: Department) {
    if (selected.some((d) => d.id === dept.id))
      onChange(selected.filter((d) => d.id !== dept.id));
    else if (selected.length < 100)
      onChange([
        ...selected,
        { id: dept.id, name: dept.name, active: dept.active },
      ]);
  }
  return (
    <fieldset
      disabled={disabled}
      className="space-y-2 rounded-lg border border-border p-3"
    >
      <legend className="px-1 text-sm font-medium">
        Department assignments
      </legend>
      <p className="text-xs text-muted-foreground">
        Select active departments, or leave unassigned. {selected.length}/100
        selected.
      </p>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selected.map((d) => (
            <Button
              key={d.id}
              size="sm"
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                onChange(selected.filter((item) => item.id !== d.id))
              }
            >
              {d.name}
              {!d.active ? ' (inactive)' : ''} ×
              <span className="sr-only">Remove assignment</span>
            </Button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Input
          type="search"
          aria-label="Search active departments"
          placeholder="Find a department"
          value={search}
          maxLength={120}
          disabled={disabled}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              setQuery({ page: 1, search: search.trim() });
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => setQuery({ page: 1, search: search.trim() })}
        >
          Search
        </Button>
      </div>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setVersion((v) => v + 1)}
          >
            Retry
          </Button>
        </div>
      ) : !result ? (
        <LoadingState label="Loading departments…" />
      ) : (
        <>
          <div className="max-h-44 space-y-1 overflow-y-auto">
            {result.items.length ? (
              result.items.map((dept) => (
                <label
                  key={dept.id}
                  className="flex items-center gap-2 rounded-md p-2 text-sm hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={selected.some((d) => d.id === dept.id)}
                    disabled={
                      disabled ||
                      (!selected.some((d) => d.id === dept.id) &&
                        selected.length >= 100)
                    }
                    onChange={() => toggle(dept)}
                  />
                  {dept.name}
                </label>
              ))
            ) : (
              <p className="p-2 text-xs text-muted-foreground">
                No matching active departments.
              </p>
            )}
          </div>
          <Pagination
            page={result.page}
            pageSize={20}
            total={result.total}
            onPageChange={(page) => setQuery((q) => ({ ...q, page }))}
          />
        </>
      )}
    </fieldset>
  );
}
function StaffEditor({
  user,
  hospitalId,
  row,
  busy,
  error,
  close,
  save,
}: {
  user: CurrentUser;
  hospitalId: string;
  row: StaffSummary | null;
  busy: boolean;
  error: string;
  close: () => void;
  save: (input: ProvisionStaffInput) => Promise<void>;
}) {
  const [name, setName] = useState(row?.name ?? '');
  const [email, setEmail] = useState(row?.email ?? '');
  const [phone, setPhone] = useState(row?.phone ?? '');
  const [role, setRole] = useState<StaffRole>(row?.role ?? 'NURSE');
  const [lab, setLab] = useState(row?.labApprovalAllowed ?? false);
  const [departments, setDepartments] = useState<Choice[]>(
    row?.departments ?? [],
  );
  const [invalid, setInvalid] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input: ProvisionStaffInput = {
      name: name.trim(), email: email.trim(), phone: phone.trim(), role,
      departmentIds: departments.map((d) => d.id),
      labApprovalAllowed: role === 'LAB_TECHNICIAN' && lab,
    };
    if (!staffFormSchema.safeParse(input).success) {
      setInvalid('Check staff details, department assignments and approval permissions.');
      return;
    }
    setInvalid('');
    await save(input);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogTitle>{row ? 'Edit staff' : 'Add staff'}</DialogTitle>
        <DialogDescription>
          {row
            ? 'Update authorized staff details. Access changes revoke existing sessions.'
            : 'Provision non-administrator staff in your own hospital. An activation invitation sets the first password.'}
        </DialogDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => void submit(event)}
        >
          <div>
            <Label htmlFor="staff-name">Full name</Label>
            <Input
              id="staff-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              required
              disabled={busy}
            />
          </div>
          <div>
            <Label htmlFor="staff-email">Email address</Label>
            <Input
              id="staff-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              maxLength={254}
              required
              disabled={busy || !!row}
            />
          </div>
          <div>
            <Label htmlFor="staff-phone">Phone (optional)</Label>
            <Input
              id="staff-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              type="tel"
              maxLength={25}
              disabled={busy}
            />
          </div>
          <div>
            <Label htmlFor="staff-role">Staff role</Label>
            <Select
              id="staff-role"
              value={role}
              disabled={busy || !!row?.active}
              onChange={(e) => {
                if (isStaffRole(e.target.value)) {
                  setRole(e.target.value);
                  setLab(false);
                }
              }}
            >
              {staffRoles.map((item) => (
                <option key={item} value={item}>
                  {labels[item]}
                </option>
              ))}
            </Select>
            {row?.active && (
              <p className="mt-1 text-xs text-muted-foreground">
                Disable the account before changing its role.
              </p>
            )}
            {role === 'DOCTOR' && (
              <p className="mt-1 text-xs text-muted-foreground">
                Doctor profiles are configured separately after provisioning.
              </p>
            )}
          </div>
          {role === 'LAB_TECHNICIAN' && (
            <label className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={lab}
                disabled={busy}
                onChange={(e) => setLab(e.target.checked)}
              />
              <span>
                Grant lab approval access only if this staff member is a
                qualified senior lab technician or lab manager.
              </span>
            </label>
          )}
          <DepartmentPicker
            user={user}
            hospitalId={hospitalId}
            selected={departments}
            onChange={setDepartments}
            disabled={busy}
          />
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
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : row ? 'Save staff' : 'Create staff'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function StaffDirectory({
  user,
  hospitalId,
  onBusyChange,
}: {
  user: CurrentUser;
  hospitalId: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const canCreate =
    user.role === 'HOSPITAL_ADMIN' &&
    user.hospitalId === hospitalId &&
    user.permissions.includes('POST /staff');
  const canEdit =
    user.role === 'HOSPITAL_ADMIN' &&
    user.hospitalId === hospitalId &&
    user.permissions.includes('PATCH /staff/:id');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StaffRole | ''>('');
  const [query, setQuery] = useState({
    page: 1,
    search: '',
    role: '' as StaffRole | '',
  });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<StaffPage | null>(null);
  const [reads] = useState(() => createWorkspaceReads<StaffPage>());
  const [editor, setEditor] = useState<{ row: StaffSummary | null } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const mutation = useRef(false);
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
          query.role,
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
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, query, version, reads]);
  useEffect(() => {
    onBusyChange?.(busy || !!editor);
    return () => onBusyChange?.(false);
  }, [busy, editor, onBusyChange]);
  function reload() {
    setVersion((v) => v + 1);
  }
  async function save(input: ProvisionStaffInput) {
    if (mutation.current || !editor || (editor.row ? !canEdit : !canCreate))
      return;
    mutation.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    setFormError('');
    try {
      const client = authClient();
      if (editor.row) {
        const { name, phone, role, departmentIds, labApprovalAllowed } = input;
        await client.updateStaff(user.id, hospitalId, editor.row.id, {
          name,
          phone,
          role,
          departmentIds,
          labApprovalAllowed,
        });
        setMessage(
          'Staff updated. Access changes revoke sessions and outstanding invitations.',
        );
      } else {
        await client.provisionStaff(user.id, hospitalId, input);
        setSearch('');
        setFilter('');
        setQuery({ page: 1, search: '', role: '' });
        setMessage(
          'Staff created. Activation token issued through the configured delivery channel.',
        );
      }
      setEditor(null);
      reload();
    } catch (e) {
      if (
        e instanceof AuthClientError &&
        e.status < 500 &&
        e.code !== 'SESSION_CHANGED'
      )
        setFormError(errorMessage(e, true));
      else {
        setEditor(null);
        setResult(null);
        setError(errorMessage(e, true));
      }
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  async function status(row: StaffSummary, active: boolean) {
    if (!canEdit || mutation.current || editor) return;
    mutation.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await authClient().updateStaff(user.id, hospitalId, row.id, {
        active,
      });
      setMessage(
        active
          ? next.active
            ? 'Staff enabled. Old sessions remain revoked.'
            : 'New activation invitation issued through the configured delivery channel.'
          : row.active
            ? 'Staff disabled. Existing sessions revoked.'
            : 'Activation invitation cancelled.',
      );
      reload();
    } catch (e) {
      setError(errorMessage(e, true));
      if (
        !(e instanceof AuthClientError) ||
        e.status >= 500 ||
        e.code === 'SESSION_CHANGED'
      )
        setResult(null);
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  const disabled = busy || !!editor;
  const actions = (row: StaffSummary) =>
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
          Edit
        </Button>
        {!row.active && (
          <ConfirmDialog
            trigger={
              <Button size="sm" disabled={disabled}>
                {row.activation === 'UNACTIVATED'
                  ? 'Send activation invitation'
                  : 'Enable'}
              </Button>
            }
            title={
              row.activation === 'UNACTIVATED'
                ? 'Send activation invitation?'
                : 'Enable staff?'
            }
            description={
              row.activation === 'UNACTIVATED'
                ? 'Send a new single-use token. Account remains inactive until redeemed.'
                : 'Restore this verified account. Old sessions remain revoked.'
            }
            confirmLabel={
              row.activation === 'UNACTIVATED' ? 'Send invitation' : 'Enable'
            }
            onConfirm={() => void status(row, true)}
          />
        )}{' '}
        {(row.active || row.activation === 'UNACTIVATED') && (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline" disabled={disabled}>
                {row.active ? 'Disable' : 'Cancel invitation'}
              </Button>
            }
            title={
              row.active ? 'Disable staff?' : 'Cancel activation invitation?'
            }
            description="Revoke existing sessions and outstanding challenges without deleting records."
            destructive
            confirmLabel={row.active ? 'Disable' : 'Cancel invitation'}
            onConfirm={() => void status(row, false)}
          />
        )}
      </div>
    ) : (
      <span className="text-xs text-muted-foreground">Read only</span>
    );
  const columns: DataColumn<StaffSummary>[] = [
    {
      key: 'name',
      header: 'Staff member',
      cell: (row) => (
        <div className="adm-identity">
          <span className="adm-row-icon">
            <Users aria-hidden="true" />
          </span>
          <div>
            <strong className="break-words">{row.name}</strong>
            <p className="break-all text-xs text-muted-foreground">
              {row.email}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      cell: (row) => (
        <>
          {labels[row.role]}
          {row.labApprovalAllowed && (
            <p className="text-xs text-primary">Lab approval</p>
          )}
        </>
      ),
    },
    {
      key: 'departments',
      header: 'Department',
      cell: (row) => (
        <span className="break-words">
          {row.departments.length
            ? row.departments
                .map((d) => d.name + (!d.active ? ' (inactive)' : ''))
                .join(', ')
            : 'Unassigned'}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => <ActivationBadge row={row} />,
    },
    { key: 'actions', header: 'Actions', cell: actions },
  ];
  return (
    <Card className="adm-panel">
      <div className="space-y-4">
        <div className="adm-panel-heading">
          <div>
            <h2>Staff directory</h2>
            <p>
              Manage non-administrator staff roles, departments and account
              access.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={disabled} onClick={reload}>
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
                Add staff
              </Button>
            )}
          </div>
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled)
              setQuery({ page: 1, search: search.trim(), role: filter });
          }}
        >
          <SearchField
            value={search}
            onChange={(value) => setSearch(value.slice(0, 120))}
            placeholder="Search staff by name or email"
          />
          <Select
            className="w-auto"
            aria-label="Staff role filter"
            value={filter}
            disabled={disabled}
            onChange={(e) =>
              setFilter(isStaffRole(e.target.value) ? e.target.value : '')
            }
          >
            <option value="">All roles</option>
            {staffRoles.map((role) => (
              <option key={role} value={role}>
                {labels[role]}
              </option>
            ))}
          </Select>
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
        {!result && !error && <LoadingState label="Loading staff…" />}
        {result && (
          <>
            <div className="adm-table">
              <DataTable
                rows={result.items}
                columns={columns}
                rowKey={(row) => row.id}
                caption="Staff directory"
              />
            </div>
            <div className="adm-record-cards">
              {result.items.length ? (
                result.items.map((row) => (
                  <article className="adm-record-card" key={row.id}>
                    <div className="adm-record-card-head">
                      <div className="min-w-0">
                        <strong className="break-words">{row.name}</strong>
                        <small className="break-all">{row.email}</small>
                      </div>
                      <ActivationBadge row={row} />
                    </div>
                    <p className="text-sm">
                      {labels[row.role]}
                      {row.labApprovalAllowed ? ' · Lab approval' : ''}
                    </p>
                    <p className="break-words text-xs text-muted-foreground">
                      {row.departments.length
                        ? row.departments
                            .map(
                              (d) => d.name + (!d.active ? ' (inactive)' : ''),
                            )
                            .join(', ')
                        : 'Unassigned'}
                    </p>
                    {actions(row)}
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
                if (!disabled) setQuery((q) => ({ ...q, page }));
              }}
            />
          </>
        )}
        {editor && (
          <StaffEditor
            user={user}
            hospitalId={hospitalId}
            row={editor.row}
            busy={busy}
            error={formError}
            close={() => setEditor(null)}
            save={save}
          />
        )}
      </div>
    </Card>
  );
}
