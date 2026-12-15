'use client';

import { patientFormSchema } from '../../lib/administration-validation';

import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, UserRound, Users } from 'lucide-react';
import type {
  CurrentUser,
  PatientDirectoryEntry,
  PatientDirectoryQuery,
  PatientInput,
  PatientProfile,
  PatientUpdate,
} from '@medcore/types';
import {
  authClient,
  AuthClientError,
  authErrorMessage,
  type PatientPage,
} from '../../lib/auth-client';
import { patientChanges } from '../../lib/patient-update';
import { createWorkspaceReads } from '../../lib/workspace-reads';
import {
  DataTable,
  Pagination,
  SearchField,
  type DataColumn,
} from '../shared/data-table';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog';

function message(error: unknown, write = false) {
  if (error instanceof AuthClientError) {
    if (error.code === 'PATIENT_POSSIBLE_DUPLICATE')
      return 'A matching patient exists. Review the directory before continuing.';
    if (error.code === 'PATIENT_ARCHIVE_BLOCKED')
      return 'This patient cannot be archived while an account or unfinished care or billing dependencies exist.';
    if (error.status === 404)
      return 'Patient not found or no longer accessible.';
    if (write && (error.status >= 500 || error.code === 'SESSION_CHANGED'))
      return 'The change could not be confirmed. Refresh the record before trying again.';
  }
  return authErrorMessage(error);
}
function dateLabel(value: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
  }).format(new Date(value));
}
function today() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
function ageAt(date: string) {
  const current = today();
  return (
    Number(current.slice(0, 4)) -
    Number(date.slice(0, 4)) -
    (current.slice(5) < date.slice(5) ? 1 : 0)
  );
}
function RegistrationForm({
  busy,
  error,
  onSave,
  onCancel,
  initial,
  selfOnly = false,
}: {
  busy: boolean;
  error: string;
  onSave: (input: PatientInput) => void;
  onCancel: () => void;
  initial?: PatientProfile;
  selfOnly?: boolean;
}) {
  const [invalid, setInvalid] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    const input: PatientInput = {
      name: selfOnly && initial ? initial.name : field('name'),
      dateOfBirth: selfOnly && initial ? initial.dateOfBirth : field('dob'),
      sex: selfOnly && initial ? initial.sex : field('sex'),
    };
    if (!input.name) {
      setInvalid('Enter the patient name.');
      return;
    }
    if (field('email')) input.email = field('email');
    if (field('phone')) input.phone = field('phone');
    const address = {
      line1: field('line1'),
      line2: field('line2'),
      city: field('city'),
      state: field('state'),
      postalCode: field('postalCode'),
      country: field('country'),
    };
    if (Object.values(address).some(Boolean)) {
      if (
        !address.line1 ||
        !address.city ||
        !address.state ||
        !address.postalCode ||
        !address.country
      ) {
        setInvalid(
          'Complete all address fields except address line 2, or leave the whole address blank.',
        );
        return;
      }
      const { line2, ...required } = address;
      input.address = { ...required, ...(line2 ? { line2 } : {}) };
    }
    const contact = {
      name: field('emergencyName'),
      phone: field('emergencyPhone'),
      relationship: field('relationship'),
    };
    if (Object.values(contact).some(Boolean)) {
      if (!contact.name || !contact.phone || !contact.relationship) {
        setInvalid(
          'Complete all emergency contact fields or leave them blank.',
        );
        return;
      }
      input.emergencyContact = contact;
    }
    if (!patientFormSchema().safeParse(input).success) {
      setInvalid('Check patient details, date of birth, contact information and address.');
      return;
    }
    setInvalid('');
    onSave(input);
  }
  return (
    <form onSubmit={submit} className="mt-5 space-y-4">
      <fieldset disabled={busy} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="patient-name">Full name *</Label>
            <Input
              id="patient-name"
              name="name"
              required
              maxLength={120}
              defaultValue={initial?.name}
              readOnly={selfOnly}
            />
          </div>
          <div>
            <Label htmlFor="patient-dob">Date of birth *</Label>
            <Input
              id="patient-dob"
              name="dob"
              type="date"
              required
              min="1900-01-01"
              max={today()}
              defaultValue={initial?.dateOfBirth}
              readOnly={selfOnly}
            />
          </div>
          <div>
            <Label htmlFor="patient-sex">Gender *</Label>
            <Select
              id="patient-sex"
              name="sex"
              required
              defaultValue={initial?.sex ?? ''}
              disabled={selfOnly}
            >
              <option value="" disabled>
                Select gender
              </option>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="unknown">Unknown</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="patient-email">Email</Label>
            <Input
              id="patient-email"
              name="email"
              type="email"
              maxLength={254}
              defaultValue={initial?.email}
            />
          </div>
          <div>
            <Label htmlFor="patient-phone">Phone</Label>
            <Input
              id="patient-phone"
              name="phone"
              type="tel"
              maxLength={25}
              placeholder="+91…"
              defaultValue={initial?.phone}
            />
          </div>
        </div>
        <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
          <legend className="px-1 text-sm font-semibold">
            Address (optional)
          </legend>
          <div className="sm:col-span-2">
            <Label htmlFor="patient-line1">Address line 1</Label>
            <Input
              id="patient-line1"
              name="line1"
              defaultValue={initial?.address?.line1}
              maxLength={200}
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="patient-line2">Address line 2</Label>
            <Input
              id="patient-line2"
              name="line2"
              defaultValue={initial?.address?.line2}
              maxLength={200}
            />
          </div>
          <div>
            <Label htmlFor="patient-city">City</Label>
            <Input
              id="patient-city"
              name="city"
              defaultValue={initial?.address?.city}
              maxLength={120}
            />
          </div>
          <div>
            <Label htmlFor="patient-state">State</Label>
            <Input
              id="patient-state"
              name="state"
              defaultValue={initial?.address?.state}
              maxLength={120}
            />
          </div>
          <div>
            <Label htmlFor="patient-postal">Postal code</Label>
            <Input
              id="patient-postal"
              name="postalCode"
              defaultValue={initial?.address?.postalCode}
              maxLength={20}
            />
          </div>
          <div>
            <Label htmlFor="patient-country">Country</Label>
            <Input
              id="patient-country"
              name="country"
              defaultValue={initial?.address?.country}
              maxLength={120}
            />
          </div>
        </fieldset>
        <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
          <legend className="px-1 text-sm font-semibold">
            Emergency contact (optional)
          </legend>
          <div>
            <Label htmlFor="patient-emergency-name">Contact name</Label>
            <Input
              id="patient-emergency-name"
              name="emergencyName"
              maxLength={120}
              defaultValue={initial?.emergencyContact?.name}
            />
          </div>
          <div>
            <Label htmlFor="patient-emergency-phone">Contact phone</Label>
            <Input
              id="patient-emergency-phone"
              name="emergencyPhone"
              type="tel"
              maxLength={25}
              defaultValue={initial?.emergencyContact?.phone}
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="patient-relationship">Relationship</Label>
            <Input
              id="patient-relationship"
              name="relationship"
              maxLength={80}
              defaultValue={initial?.emergencyContact?.relationship}
            />
          </div>
        </fieldset>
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
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : initial ? 'Save changes' : 'Register Patient'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ProfileDetails({
  profile,
}: {
  profile: PatientProfile | PatientDirectoryEntry;
}) {
  const full = profile as Partial<PatientProfile>;
  const fields: [string, string | undefined][] = [
    ['Patient / UHID', profile.patientNumber],
    ['Name', profile.name],
    ['Registered', dateLabel(profile.registeredAt)],
    ['Date of birth', profile.dateOfBirth],
    ['Gender', profile.sex],
    ['Email', full.email],
    ['Phone', full.phone],
    [
      'Address',
      full.address &&
        [
          full.address.line1,
          full.address.line2,
          full.address.city,
          full.address.state,
          full.address.postalCode,
          full.address.country,
        ]
          .filter(Boolean)
          .join(', '),
    ],
    [
      'Emergency contact',
      full.emergencyContact &&
        `${full.emergencyContact.name} · ${full.emergencyContact.relationship} · ${full.emergencyContact.phone}`,
    ],
  ];
  return (
    <dl className="mt-4 grid gap-3 sm:grid-cols-2">
      {fields
        .filter(([, value]) => value !== undefined)
        .map(([label, value]) => (
          <div
            key={label}
            className="min-w-0 rounded-lg border border-border p-3"
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 break-words text-sm font-medium">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function PatientDirectory({ user }: { user: CurrentUser }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<{
    page: number;
    search: string;
    filters: PatientDirectoryQuery;
  }>({ page: 1, search: '', filters: {} });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<PatientPage | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [register, setRegister] = useState(false);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const mutation = useRef(false);
  const [reads] = useState(() => createWorkspaceReads<PatientPage>());
  const canRegister =
    user.role === 'RECEPTIONIST' && user.permissions.includes('POST /patients');
  const demographic = user.role !== 'HOSPITAL_ADMIN';
  // Re-read on each root session revalidation, not just on navigation. Clear old
  // projections before paint so a removed clinical assignment cannot reuse them.
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void reads
      .run(JSON.stringify([user.id, user.hospitalId, query, version]), () =>
        authClient().patients(user, query.page, query.search, query.filters),
      )
      .then((data) => {
        if (!live) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((q) => ({ ...q, page: Math.max(1, data.totalPages) }));
          return;
        }
        setResult(data);
      })
      .catch((failure: unknown) => {
        if (live) setError(message(failure));
      });
    return () => {
      live = false;
      reads.invalidate();
    };
  }, [user, query, version, reads]);
  async function save(input: PatientInput) {
    if (!canRegister || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    setFormError('');
    setNotice('');
    try {
      const row = await authClient().createPatient(user, input);
      setRegister(false);
      setSearch('');
      setQuery({ page: 1, search: '', filters: {} });
      setVersion((v) => v + 1);
      setNotice(`Patient registered: ${row.patientNumber}`);
      setSelected(row.id);
    } catch (failure) {
      if (
        failure instanceof AuthClientError &&
        failure.status < 500 &&
        failure.code !== 'SESSION_CHANGED'
      )
        setFormError(message(failure, true));
      else {
        setRegister(false);
        setNotice(message(failure, true));
        setVersion((v) => v + 1);
      }
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  const columns: DataColumn<PatientDirectoryEntry>[] = [
    {
      key: 'name',
      header: 'Patient / UHID',
      cell: (row) => (
        <div className="flex min-w-48 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-primary">
            <UserRound className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">{row.name}</p>
            <p className="max-w-60 break-all text-xs text-muted-foreground">
              {row.patientNumber}
            </p>
          </div>
        </div>
      ),
    },
    ...(demographic
      ? [
          {
            key: 'demographics',
            header: 'Age / Gender',
            cell: (row: PatientDirectoryEntry) => (
              <>
                <p className="font-medium">
                  {row.dateOfBirth ? `${ageAt(row.dateOfBirth)} years` : '—'}
                </p>
                <p className="capitalize text-muted-foreground">
                  {row.sex || '—'}
                </p>
              </>
            ),
          },
        ]
      : []),
    ...(user.role === 'RECEPTIONIST'
      ? [
          {
            key: 'contact',
            header: 'Contact',
            cell: (row: PatientDirectoryEntry) => row.phoneMasked || '—',
          },
        ]
      : []),
    {
      key: 'registered',
      header: 'Registered',
      cell: (row) => dateLabel(row.registeredAt),
    },
    {
      key: 'actions',
      header: 'Actions',
      cell: (row) => (
        <Button
          size="sm"
          onClick={() => setSelected(row.id)}
          disabled={busy || register || profileBusy}
        >
          View Profile
        </Button>
      ),
    },
  ];
  function filter(filters: PatientDirectoryQuery) {
    setQuery({ page: 1, search: search.trim(), filters });
  }
  return (
    <div className="space-y-5">
      <PageHeader
        title="Patient Management"
        description={
          canRegister
            ? 'Register patients and manage authorized patient details.'
            : 'View patient details within your authorized scope.'
        }
        icon={Users}
        actions={
          canRegister && (
            <Button
              onClick={() => {
                setFormError('');
                setRegister(true);
              }}
              disabled={busy || profileBusy}
            >
              <Plus /> Register Patient
            </Button>
          )
        }
      />
      {notice && (
        <p
          role="status"
          className="break-words rounded-lg border border-border bg-card p-3 text-sm"
        >
          {notice}
        </p>
      )}
      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="size-5 text-primary" />
              <h2 className="text-xl font-semibold">Patient Directory</h2>
              {result && (
                <span className="text-sm text-muted-foreground">
                  {result.total} patients
                </span>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setVersion((v) => v + 1)}
              disabled={busy}
            >
              <RefreshCw /> Refresh
            </Button>
          </div>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              filter(query.filters);
            }}
          >
            <SearchField
              value={search}
              onChange={(value) => setSearch(value.slice(0, 120))}
              label="Search patients by name or UHID"
              placeholder="Search patients by name or UHID…"
            />
            {demographic && (
              <Select
                className="w-auto max-w-full"
                aria-label="Filter gender"
                value={query.filters.sex ?? ''}
                onChange={(event) =>
                  filter({
                    ...query.filters,
                    sex: (event.target.value ||
                      undefined) as PatientDirectoryQuery['sex'],
                  })
                }
              >
                <option value="">All genders</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
                <option value="unknown">Unknown</option>
              </Select>
            )}
            <Select
              className="w-auto max-w-full"
              aria-label="Filter registration date"
              value={query.filters.registered ?? ''}
              onChange={(event) =>
                filter({
                  ...query.filters,
                  registered: (event.target.value ||
                    undefined) as PatientDirectoryQuery['registered'],
                })
              }
            >
              <option value="">Any registration date</option>
              <option value="today">Today</option>
              <option value="last7">Last 7 days</option>
              <option value="last30">Last 30 days</option>
            </Select>
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
          {error ? (
            <ErrorState
              description={error}
              onRetry={() => setVersion((v) => v + 1)}
            />
          ) : !result ? (
            <LoadingState label="Loading patients…" />
          ) : result.total === 0 ? (
            <EmptyState
              title="No patients found"
              description={
                user.role === 'DOCTOR' || user.role === 'NURSE'
                  ? 'Only patients currently assigned to you appear here.'
                  : canRegister
                    ? 'Register a patient or try a different search.'
                    : 'Try a different search or filter.'
              }
            />
          ) : (
            <>
              <DataTable
                rows={result.items}
                columns={columns}
                rowKey={(row) => row.id}
                caption="Patient directory"
              />
              <Pagination
                page={result.page}
                pageSize={20}
                total={result.total}
                onPageChange={(page) => setQuery((q) => ({ ...q, page }))}
              />
            </>
          )}
        </CardContent>
      </Card>
      <Dialog
        open={register}
        onOpenChange={(open) => {
          if (!busy) {
            setRegister(open);
            setFormError('');
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogTitle>Register Patient</DialogTitle>
          <DialogDescription>
            Create a patient record in this hospital. No login account is
            created.
          </DialogDescription>
          {register && (
            <RegistrationForm
              busy={busy}
              error={formError}
              onSave={(input) => void save(input)}
              onCancel={() => setRegister(false)}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !profileBusy) setSelected(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogTitle>Patient Profile</DialogTitle>
          <DialogDescription>
            Authorized demographic information. Clinical history will be
            connected in its scheduled step.
          </DialogDescription>
          {selected && (
            <PatientProfilePanel
              key={selected}
              user={user}
              id={selected}
              onBusyChange={setProfileBusy}
              onChanged={(archived) => {
                setVersion((v) => v + 1);
                if (archived) {
                  setSelected(null);
                  setNotice('Patient archived. Historical records retained.');
                }
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PatientProfilePanel({
  user,
  id,
  onChanged,
  onBusyChange,
}: {
  user: CurrentUser;
  id: string;
  onChanged?: (archived: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [version, setVersion] = useState(0);
  const [profile, setProfile] = useState<
    PatientProfile | PatientDirectoryEntry | null
  >(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [editing, setEditing] = useState<PatientProfile | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const [reads] = useState(() =>
    createWorkspaceReads<PatientProfile | PatientDirectoryEntry>(),
  );
  const canEdit =
    (user.role === 'RECEPTIONIST' || user.role === 'PATIENT') &&
    user.permissions.includes('PATCH /patients/:id');
  const canArchive =
    user.role === 'RECEPTIONIST' &&
    user.permissions.includes('DELETE /patients/:id');
  useLayoutEffect(() => {
    let live = true;
    setProfile(null);
    setError('');
    void reads
      .run(id, () => authClient().patient(user, id))
      .then((data) => {
        if (live) setProfile(data);
      })
      .catch((failure: unknown) => {
        if (live) {
          setError(message(failure));
          setEditing(null);
          setConfirmArchive(false);
        }
      });
    return () => {
      live = false;
      reads.invalidate();
    };
  }, [user, id, version, reads]);
  async function mutate(patch?: PatientUpdate) {
    if (mutation.current || !profile || (patch ? !canEdit : !canArchive))
      return;
    mutation.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setFormError('');
    setNotice('');
    try {
      if (patch) {
        await authClient().updatePatient(user, id, patch);
        setNotice('Patient details saved.');
      } else {
        await authClient().archivePatient(user, id);
      }
      setEditing(null);
      setConfirmArchive(false);
      setVersion((v) => v + 1);
      onChanged?.(!patch);
    } catch (failure) {
      if (
        failure instanceof AuthClientError &&
        failure.status < 500 &&
        failure.code !== 'SESSION_CHANGED' &&
        failure.status !== 404
      )
        setFormError(message(failure, true));
      else {
        setEditing(null);
        setConfirmArchive(false);
        setNotice(message(failure, true));
        setVersion((v) => v + 1);
        onChanged?.(false);
      }
    } finally {
      mutation.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  function save(next: PatientInput) {
    if (!editing) return;
    const patch = patientChanges(editing, next, user.role === 'PATIENT');
    if (!Object.keys(patch).length) {
      setEditing(null);
      setNotice('No changes to save.');
      return;
    }
    void mutate(patch);
  }
  return (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="rounded-lg border border-border p-3 text-sm"
        >
          {notice}
        </p>
      )}
      {error ? (
        <ErrorState
          description={error}
          onRetry={() => setVersion((v) => v + 1)}
        />
      ) : !profile ? (
        <LoadingState label="Loading profile…" />
      ) : !editing && !confirmArchive ? (
        <>
          <ProfileDetails profile={profile} />
          {(canEdit || canArchive) && (
            <DialogFooter>
              {canArchive && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setNotice('');
                    setFormError('');
                    setConfirmArchive(true);
                  }}
                >
                  Archive Patient
                </Button>
              )}
              {canEdit && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setNotice('');
                    setFormError('');
                    setEditing(profile as PatientProfile);
                  }}
                >
                  Edit {user.role === 'PATIENT' ? 'contact details' : 'patient'}
                </Button>
              )}
            </DialogFooter>
          )}
        </>
      ) : null}
      {editing && canEdit && (
        <div hidden={!profile || !!error}>
          {user.role === 'PATIENT' && (
            <p className="text-sm text-muted-foreground">
              Identity and verified login credentials are not changed by this
              form.
            </p>
          )}
          <RegistrationForm
            initial={editing}
            selfOnly={user.role === 'PATIENT'}
            busy={busy || !profile}
            error={formError}
            onSave={save}
            onCancel={() => {
              setEditing(null);
              setFormError('');
            }}
          />
        </div>
      )}
      {confirmArchive && canArchive && profile && (
        <div className="space-y-4 rounded-lg border border-border p-4">
          <p className="font-semibold">Archive {profile.name}?</p>
          <p className="text-sm text-muted-foreground">
            This removes the patient from active directories. Historical records
            are retained. Accounts and unfinished care or billing prevent
            archiving.
          </p>
          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setConfirmArchive(false);
                setFormError('');
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void mutate()}
            >
              {busy ? 'Archiving…' : 'Confirm archive'}
            </Button>
          </DialogFooter>
        </div>
      )}
    </div>
  );
}

export function PatientPortalProfile({ user }: { user: CurrentUser }) {
  if (user.role !== 'PATIENT' || !user.patientId) return null;
  return (
    <Card>
      <CardContent className="space-y-4">
        <h2 className="text-xl font-semibold">My profile</h2>
        <PatientProfilePanel key={user.patientId} user={user} id={user.patientId} />
      </CardContent>
    </Card>
  );
}
