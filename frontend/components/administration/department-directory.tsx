'use client';

import { departmentFormSchema } from '../../lib/administration-validation';

import { createWorkspaceReads } from '../../lib/workspace-reads';
import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Building2, Plus, RefreshCw } from 'lucide-react';
import type { CurrentUser, Department, DepartmentInput } from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  departmentFee,
  type DepartmentPage,
} from '../../lib/auth-client';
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
import { Input, Label, Select } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog';

function errorMessage(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    if (error.code === 'DEPARTMENT_NAME_EXISTS')
      return 'A department with this name already exists in your hospital.';
    if (error.code === 'DEPARTMENT_IN_USE')
      return 'Resolve active staff, doctor assignments and open appointments before deactivating this department.';
    if (error.code === 'HOSPITAL_NOT_VERIFIED')
      return 'The hospital must be verified before departments can be changed.';
    if (error.status === 404) return 'Department not found or access denied.';
    if (write && (error.status >= 500 || error.code === 'SESSION_CHANGED'))
      return 'The change could not be confirmed. Refresh before trying again.';
  }
  return authErrorMessage(error);
}
function Status({ active }: { active: boolean }) {
  return (
    <Badge tone={active ? 'success' : 'neutral'}>
      {active ? 'Active' : 'Inactive'}
    </Badge>
  );
}
// Keep the amount exact even at the DECIMAL(14,2) upper bound.
function money(value: string) {
  const [whole, fraction] = value.split('.');
  return `₹${BigInt(whole).toLocaleString('en-IN')}.${fraction}`;
}
function DepartmentEditor({
  row,
  busy,
  error,
  onClose,
  onSave,
}: {
  row: Department | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: DepartmentInput) => Promise<void>;
}) {
  const [name, setName] = useState(row?.name ?? '');
  const [fee, setFee] = useState(row?.consultationFee ?? '0.00');
  const [invalid, setInvalid] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = departmentFee(fee.trim());
    if (normalized === null || !departmentFormSchema.safeParse({ name: name.trim(), consultationFee: normalized }).success) {
      setInvalid(
        'Enter a department name and a non-negative INR fee with up to two decimal places.',
      );
      return;
    }
    setInvalid('');
    if (!busy) await onSave({ name: name.trim(), consultationFee: normalized });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>{row ? 'Edit department' : 'Add department'}</DialogTitle>
        <DialogDescription>
          Manage department details and consultation fees. Use fictional
          information only.
        </DialogDescription>
        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => void submit(event)}
        >
          <div>
            <Label htmlFor="department-name">Department name</Label>
            <Input
              id="department-name"
              value={name}
              maxLength={120}
              required
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="department-fee">Consultation fee (INR)</Label>
            <Input
              id="department-fee"
              inputMode="decimal"
              value={fee}
              maxLength={15}
              required
              disabled={busy}
              onChange={(event) => setFee(event.target.value)}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Use up to two decimal places. Zero is allowed.
            </p>
          </div>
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
              {busy ? 'Saving…' : 'Save department'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function DepartmentDirectory({
  user,
  hospitalId,
  writable = true,
  feesOnly = false,
  onBusyChange,
}: {
  user: CurrentUser;
  hospitalId: string;
  writable?: boolean;
  feesOnly?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState({
    page: 1,
    search: '',
    active: null as boolean | null,
  });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<DepartmentPage | null>(null);
  const [directoryReads] = useState(() =>
    createWorkspaceReads<DepartmentPage>(),
  );
  const [editor, setEditor] = useState<{ row: Department | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const mutation = useRef(false);
  const canCreate =
    writable && !feesOnly && user.permissions.includes('POST /hospitals/:id/departments');
  const canEdit =
    writable &&
    user.role === 'HOSPITAL_ADMIN' &&
    user.hospitalId === hospitalId &&
    user.permissions.includes('PATCH /departments/:id');
  // Clear superseded rows before paint; the read itself remains asynchronous.
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void directoryReads
      .run(JSON.stringify([user.id, hospitalId, query, version]), () =>
        authClient().departments(
          user.id,
          hospitalId,
          query.page,
          query.search,
          query.active,
        ),
      )
      .then((data) => {
        if (!live) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((current) => ({
            ...current,
            page: Math.max(1, data.totalPages),
          }));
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
  function reload() {
    setVersion((value) => value + 1);
  }
  async function write(
    row: Department | null,
    input: Partial<DepartmentInput>,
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
        await authClient().updateDepartment(user.id, hospitalId, row.id, input);
      else {
        if (!input.name) throw new AuthClientError(400, 'VALIDATION_ERROR');
        await authClient().createDepartment(user.id, hospitalId, {
          ...input,
          name: input.name,
        });
        setSearch('');
        setFilter('');
        setQuery({ page: 1, search: '', active: null });
      }
      setEditor(null);
      setMessage(
        row
          ? input.active === undefined
            ? 'Department updated.'
            : input.active
              ? 'Department reactivated.'
              : 'Department deactivated. Existing records are preserved.'
          : 'Department created.',
      );
      reload();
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
  const actions = (row: Department) =>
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
          {feesOnly ? 'Edit fee' : 'Edit'}
        </Button>
        {!feesOnly && <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline" disabled={disabled}>
              {row.active ? 'Deactivate' : 'Reactivate'}
            </Button>
          }
          title={`${row.active ? 'Deactivate' : 'Reactivate'} department?`}
          description={
            row.active
              ? `Deactivate ${row.name}? Existing records are preserved. Active assignments and open appointments must be resolved first.`
              : `Make ${row.name} active again?`
          }
          confirmLabel={row.active ? 'Deactivate' : 'Reactivate'}
          destructive={row.active}
          onConfirm={() => void write(row, { active: !row.active })}
        />}
      </div>
    ) : (
      <span className="text-xs text-muted-foreground">Read only</span>
    );
  const columns: DataColumn<Department>[] = [
    {
      key: 'name',
      header: 'Department',
      cell: (row) => (
        <div className="adm-identity">
          <span className="adm-row-icon">
            <Building2 aria-hidden="true" />
          </span>
          <strong className="break-words">{row.name}</strong>
        </div>
      ),
    },
    {
      key: 'fee',
      header: 'Consultation fee',
      cell: (row) => money(row.consultationFee),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => <Status active={row.active} />,
    },
    { key: 'actions', header: 'Actions', cell: actions },
  ];
  return (
    <Card className="adm-panel">
      <div className="space-y-4">
        <div className="adm-panel-heading">
          <div>
            <h2>{feesOnly ? 'Department consultation fees' : 'Department directory'}</h2>
            <p>
              {result
                ? `${result.total} matching departments`
                : 'Live hospital departments and consultation fees'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setMessage('');
                reload();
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
                Add department
              </Button>
            )}
          </div>
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled)
              setQuery({
                page: 1,
                search: search.trim(),
                active: filter === '' ? null : filter === 'true',
              });
          }}
        >
          <SearchField
            label="Search departments"
            placeholder="Search departments"
            value={search}
            onChange={(value) => setSearch(value.slice(0, 120))}
          />
          <div className="min-w-36">
            <Select
              aria-label="Department status"
              value={filter}
              disabled={disabled}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">All statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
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
                caption="Departments"
              />
            </div>
            <div className="adm-record-cards">
              {result.items.length ? (
                result.items.map((row) => (
                  <article className="adm-record-card" key={row.id}>
                    <div className="adm-record-card-head">
                      <div>
                        <strong>{row.name}</strong>
                        <small>{money(row.consultationFee)}</small>
                      </div>
                      <Status active={row.active} />
                    </div>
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
                if (!disabled) setQuery((current) => ({ ...current, page }));
              }}
            />
          </>
        ) : (
          !error && <LoadingState label="Loading departments…" />
        )}
        {editor && feesOnly && editor.row && (
          <ConsultationFeeEditor key={editor.row.id} name={editor.row.name} currentFee={editor.row.consultationFee} busy={busy} error={formError} onClose={() => setEditor(null)} onSave={input => write(editor.row, input)} />
        )}
        {editor && !feesOnly && (
          <DepartmentEditor
            key={editor.row?.id ?? 'create'}
            row={editor.row}
            busy={busy}
            error={formError}
            onClose={() => {
              setEditor(null);
              setFormError('');
            }}
            onSave={(input) => write(editor.row, input)}
          />
        )}
      </div>
    </Card>
  );
}
