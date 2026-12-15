'use client';

import { administratorFormSchema } from '../../lib/administration-validation';

import { createWorkspaceReads } from '../../lib/workspace-reads';
import { useLayoutEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import type {
  CurrentUser,
  Hospital,
  HospitalAdminSummary,
  ProvisionAdminInput,
} from '@medcore/types';
import {
  authClient,
  AuthClientError,
  authErrorMessage,
  type HospitalAdministratorPage,
} from '../../lib/auth-client';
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
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Pagination } from '../shared/data-table';
import { LoadingState } from '../shared/states';

function adminError(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    if (error.code === 'ADMIN_EMAIL_UNAVAILABLE')
      return 'That email cannot be used. Enter an unused administrator email.';
    if (error.code === 'HOSPITAL_NOT_VERIFIED')
      return 'Verify the hospital before provisioning or enabling an administrator.';
    if (error.code === 'INVITATION_DELIVERY_UNAVAILABLE')
      return 'Account saved, but invitation delivery could not be confirmed. Refresh the administrators and request a new invitation after the cooldown.';
    if (error.code === 'ADMIN_ACTIVATION_REQUIRED')
      return 'The administrator must complete email verification first.';
    if (write && (error.status >= 500 || error.code === 'SESSION_CHANGED'))
      return 'The change could not be confirmed. Refresh before trying again.';
  }
  return authErrorMessage(error);
}
function AdminEditor({
  row,
  busy,
  error,
  close,
  save,
}: {
  row: HospitalAdminSummary | null;
  busy: boolean;
  error: string;
  close: () => void;
  save: (input: ProvisionAdminInput) => Promise<void>;
}) {
  const [draft, setDraft] = useState<ProvisionAdminInput>(() => ({
    name: row?.name ?? '',
    email: row?.email ?? '',
    phone: row?.phone ?? '',
  }));
  const [invalid, setInvalid] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!administratorFormSchema.safeParse(draft).success) {
      setInvalid('Check the administrator name, email and optional phone.');
      return;
    }
    setInvalid('');
    void save(draft);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogTitle>
          {row ? 'Edit administrator' : 'Add hospital administrator'}
        </DialogTitle>
        <DialogDescription>
          {row
            ? 'The hospital, role and email cannot be changed here.'
            : 'A single-use activation token is issued through the configured delivery channel. No password is set by the Super Admin.'}{' '}
          Use fictional information only.
        </DialogDescription>
        <form className="mt-4 space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="admin-name">Name</Label>
            <Input
              id="admin-name"
              required
              maxLength={120}
              disabled={busy}
              value={draft.name}
              onChange={(e) =>
                setDraft((v) => ({ ...v, name: e.target.value }))
              }
            />
          </div>
          <div>
            <Label htmlFor="admin-email">Email</Label>
            <Input
              id="admin-email"
              type="email"
              required
              maxLength={254}
              disabled={busy || !!row}
              value={draft.email}
              onChange={(e) =>
                setDraft((v) => ({ ...v, email: e.target.value }))
              }
            />
          </div>
          <div>
            <Label htmlFor="admin-phone">Phone (optional)</Label>
            <Input
              id="admin-phone"
              type="tel"
              maxLength={25}
              disabled={busy}
              value={draft.phone ?? ''}
              onChange={(e) =>
                setDraft((v) => ({ ...v, phone: e.target.value }))
              }
            />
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
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : row ? 'Save changes' : 'Create administrator'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function HospitalAdministrators({
  user,
  hospital,
  disabled,
  onBusyChange,
}: {
  user: CurrentUser;
  hospital: Hospital;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<HospitalAdministratorPage | null>(null);
  const [directoryReads] = useState(() =>
    createWorkspaceReads<HospitalAdministratorPage>(),
  );
  const [editor, setEditor] = useState<{
    row: HospitalAdminSummary | null;
  } | null>(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const verified = hospital.status === 'VERIFIED';
  // Clear superseded rows before paint; the read itself remains asynchronous.
  useLayoutEffect(() => {
    let active = true;
    setResult(null);
    setError('');
    void (async () => {
      try {
        const next = await directoryReads.run(
          JSON.stringify([
            user.id,
            hospital.id,
            hospital.status,
            page,
            version,
          ]),
          () => authClient().hospitalAdministrators(user.id, hospital.id, page),
        );
        if (!active) return;
        if (page > Math.max(1, next.totalPages)) {
          setPage(Math.max(1, next.totalPages));
          return;
        }
        setResult(next);
      } catch (e) {
        if (active) setError(adminError(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [user.id, hospital.id, hospital.status, page, version, directoryReads]);
  function reload() {
    setVersion((v) => v + 1);
  }
  async function save(input: ProvisionAdminInput) {
    if (busy || !editor) return;
    setBusy(true);
    onBusyChange(true);
    setFormError('');
    setMessage('');
    setError('');
    try {
      const client = authClient();
      if (editor.row) {
        await client.updateHospitalAdmin(user.id, hospital.id, editor.row.id, {
          name: input.name,
          phone: input.phone ?? '',
        });
        setMessage('Administrator updated.');
      } else {
        await client.provisionHospitalAdmin(user.id, hospital.id, input);
        setPage(1);
        setMessage(
          'Administrator created. Activation invitation issued through the configured delivery channel.',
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
        setFormError(adminError(e, true));
      else {
        setEditor(null);
        setError(adminError(e, true));
        setResult(null);
      }
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }
  async function status(row: HospitalAdminSummary, active: boolean) {
    if (busy || editor || disabled) return;
    setBusy(true);
    onBusyChange(true);
    setError('');
    setMessage('');
    try {
      const next = await authClient().updateHospitalAdmin(
        user.id,
        hospital.id,
        row.id,
        { active },
      );
      setMessage(
        active
          ? next.active
            ? 'Administrator enabled. Previous sessions remain revoked.'
            : 'New activation invitation issued through the configured delivery channel.'
          : row.active
            ? 'Administrator disabled. Existing sessions revoked.'
            : 'Outstanding activation invitation cancelled.',
      );
      reload();
    } catch (e) {
      setError(adminError(e, true));
      if (
        !(e instanceof AuthClientError) ||
        e.status >= 500 ||
        e.code === 'SESSION_CHANGED'
      )
        setResult(null);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }
  const unavailable = disabled || busy || !!editor;
  return (
    <section
      className="space-y-3 border-t border-border pt-4"
      aria-label="Hospital administrators"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="size-5 text-primary" />
            Hospital administrators
          </h3>
          <p className="text-xs text-muted-foreground">
            Accounts assigned only to this hospital.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={unavailable}
            onClick={() => reload()}
          >
            <RefreshCw />
            Refresh
          </Button>
          <Button
            size="sm"
            disabled={unavailable || !verified}
            onClick={() => {
              setFormError('');
              setEditor({ row: null });
            }}
          >
            <Plus />
            Add administrator
          </Button>
        </div>
      </div>
      {!verified && (
        <p className="text-sm text-muted-foreground">
          Verify this hospital before adding administrators, sending invitations
          or enabling access.
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-primary">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!result && !error && <LoadingState label="Loading administrators…" />}
      {result && (
        <>
          <div className="space-y-2">
            {result.items.length === 0 ? (
              <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
                No administrators on this page.
              </p>
            ) : (
              result.items.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-semibold">
                      {row.name}
                    </p>
                    <p className="break-all text-xs text-muted-foreground">
                      {row.email}
                    </p>
                    {row.phone && (
                      <p className="text-xs text-muted-foreground">
                        {row.phone}
                      </p>
                    )}
                  </div>
                  <Badge
                    tone={
                      row.activation === 'ACTIVE'
                        ? 'success'
                        : row.activation === 'DISABLED'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    {row.activation === 'ACTIVE'
                      ? 'Active'
                      : row.activation === 'DISABLED'
                        ? 'Disabled'
                        : 'Not activated'}
                  </Badge>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={unavailable}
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
                          <Button size="sm" disabled={unavailable || !verified}>
                            {row.activation === 'UNACTIVATED'
                              ? 'Send activation invitation'
                              : 'Enable'}
                          </Button>
                        }
                        title={
                          row.activation === 'UNACTIVATED'
                            ? 'Send activation invitation?'
                            : 'Enable administrator?'
                        }
                        description={
                          row.activation === 'UNACTIVATED'
                            ? 'Issue a fresh single-use token. The account remains inactive until the token is redeemed.'
                            : 'Restore access for this previously verified account. Old sessions remain revoked.'
                        }
                        confirmLabel={
                          row.activation === 'UNACTIVATED'
                            ? 'Send invitation'
                            : 'Enable'
                        }
                        onConfirm={() => void status(row, true)}
                      />
                    )}
                    {(row.active || row.activation === 'UNACTIVATED') && (
                      <ConfirmDialog
                        trigger={
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={unavailable}
                          >
                            {row.active ? 'Disable' : 'Cancel invitation'}
                          </Button>
                        }
                        title={
                          row.active
                            ? 'Disable administrator?'
                            : 'Cancel activation invitation?'
                        }
                        description="Invalidate existing sessions and outstanding verification or activation credentials for this administrator."
                        confirmLabel={
                          row.active ? 'Disable' : 'Cancel invitation'
                        }
                        destructive
                        onConfirm={() => void status(row, false)}
                      />
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <Pagination
            page={result.page}
            pageSize={20}
            total={result.total}
            onPageChange={(next) => {
              if (!unavailable) setPage(next);
            }}
          />
        </>
      )}
      {editor && (
        <AdminEditor
          key={editor.row?.id ?? 'new'}
          row={editor.row}
          busy={busy}
          error={formError}
          close={() => setEditor(null)}
          save={save}
        />
      )}
    </section>
  );
}
