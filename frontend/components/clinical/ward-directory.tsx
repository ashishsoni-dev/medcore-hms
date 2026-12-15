'use client';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BedDouble, RefreshCw } from 'lucide-react';
import type {
  ApiPage,
  CurrentUser,
  FacilityDirectoryEntry,
  FacilityKind,
  FacilityMutation,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  type StaffPage,
} from '../../lib/auth-client';
import { facilityBody } from '../../lib/facility-wire';
import { BedStays } from './bed-stays';
import { PageHeader } from '../shared/page-header';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { ErrorState, LoadingState } from '../shared/states';

function Pager({
  page,
  pages,
  change,
}: {
  page: number;
  pages: number;
  change: (n: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <Button
        size="sm"
        variant="outline"
        disabled={page <= 1}
        onClick={() => change(page - 1)}
      >
        Previous
      </Button>
      <span>
        Page {page} of {Math.max(1, pages)}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={page >= pages}
        onClick={() => change(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}
function useSave(user: CurrentUser, kind: FacilityKind, refresh: () => void) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(false);
  const pending = useRef(false),
    mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function save(body: FacilityMutation, id?: string) {
    if (pending.current || uncertain) return;
    const normalized = facilityBody(kind, body, id !== undefined);
    if (!normalized) {
      setError('Check the facility name and room charge.');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await authClient().saveFacility(user, kind, normalized, id);
      if (mounted.current) refresh();
    } catch (e) {
      if (mounted.current) {
        setError(authErrorMessage(e));
        if (
          !(e instanceof AuthClientError) ||
          e.status >= 500 ||
          e.status === 401 ||
          e.status === 409
        )
          setUncertain(true);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { busy, error, uncertain, save };
}
function FacilityEditor({
  user,
  kind,
  parent,
  current,
  refresh,
}: {
  user: CurrentUser;
  kind: FacilityKind;
  parent?: FacilityDirectoryEntry;
  current?: FacilityDirectoryEntry;
  refresh: () => void;
}) {
  const [name, setName] = useState(current?.name ?? ''),
    [fee, setFee] = useState(current?.chargePerDay ?? '0.00');
  const { busy, error, uncertain, save } = useSave(user, kind, refresh);
  const label = kind.toLowerCase(),
    disabled = busy || uncertain;
  return (
    <form
      className="space-y-2 rounded-lg border border-border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const body: FacilityMutation = current
          ? {
              ...(name.trim() !== current.name ? { name } : {}),
              ...(kind === 'ROOM' && fee !== current.chargePerDay
                ? { chargePerDay: fee }
                : {}),
            }
          : {
              name,
              ...(parent ? { parentId: parent.id } : {}),
              ...(kind === 'ROOM' ? { chargePerDay: fee } : {}),
            };
        void save(body, current?.id);
      }}
    >
      <h4 className="text-sm font-semibold">
        {current ? `Edit ${label}` : `Add ${label}`}
      </h4>
      <div className="flex flex-wrap items-end gap-2">
        <Label className="min-w-32 flex-1">
          Name
          <Input
            required
            maxLength={120}
            value={name}
            disabled={disabled}
            onChange={(e) => setName(e.target.value)}
          />
        </Label>
        {kind === 'ROOM' && (
          <Label className="min-w-32 flex-1">
            Room charge/day (₹)
            <Input
              required
              inputMode="decimal"
              maxLength={15}
              value={fee}
              disabled={disabled}
              onChange={(e) => setFee(e.target.value)}
            />
          </Label>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={
            disabled ||
            !name.trim() ||
            (!!current &&
              name.trim() === current.name &&
              (kind !== 'ROOM' || fee === current.chargePerDay))
          }
        >
          {busy ? 'Saving…' : current ? 'Save changes' : 'Create'}
        </Button>
      </div>
      {current && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || (current.active && current.occupiedBeds > 0)}
          onClick={() => void save({ active: !current.active }, current.id)}
        >
          {current.active ? 'Deactivate' : 'Reactivate'}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {uncertain && (
        <Button size="sm" variant="outline" onClick={refresh}>
          Reload before another change
        </Button>
      )}
    </form>
  );
}
function NurseEditor({
  user,
  ward,
  refresh,
}: {
  user: CurrentUser;
  ward: FacilityDirectoryEntry;
  refresh: () => void;
}) {
  const [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    [page, setPage] = useState(1),
    [result, setResult] = useState<StaffPage | null>(null),
    [error, setError] = useState('');
  const write = useSave(user, 'WARD', refresh);
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void Promise.resolve()
      .then(() =>
        authClient().staff(user.id, ward.hospitalId, page, query, 'NURSE'),
      )
      .then((data) => {
        if (live) setResult(data);
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, ward.hospitalId, page, query]);
  return (
    <section className="space-y-3 rounded-lg border border-border p-3">
      <h4 className="font-semibold">Assigned nurses · {ward.name}</h4>
      {ward.nurses.length === 0 && (
        <p className="text-sm text-muted-foreground">No nurses assigned.</p>
      )}
      {ward.nurses.map((n) => (
        <div
          key={n.id}
          className="flex items-center justify-between gap-2 text-sm"
        >
          <span>
            {n.name}
            {!n.active ? ' (disabled)' : ''}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={write.busy || write.uncertain}
            onClick={() => void write.save({ removeNurseId: n.id }, ward.id)}
          >
            Remove
          </Button>
        </div>
      ))}
      {ward.active && ward.nurses.length < 50 && (
        <>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setQuery(search.trim());
            }}
          >
            <Label className="flex-1">
              Find a nurse
              <Input
                value={search}
                maxLength={120}
                onChange={(e) => setSearch(e.target.value)}
              />
            </Label>
            <Button type="submit" size="sm" variant="outline">
              Search
            </Button>
          </form>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : !result ? (
            <LoadingState label="Loading nurse directory…" />
          ) : (
            <>
              <div className="space-y-1">
                {result.items
                  .filter(
                    (n) =>
                      n.active &&
                      n.activation === 'ACTIVE' &&
                      !ward.nurses.some((x) => x.id === n.id),
                  )
                  .map((n) => (
                    <div
                      key={n.id}
                      className="flex items-center justify-between gap-2 rounded-md bg-muted p-2 text-sm"
                    >
                      <span>{n.name}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={write.busy || write.uncertain}
                        onClick={() =>
                          void write.save({ addNurseId: n.id }, ward.id)
                        }
                      >
                        Assign
                      </Button>
                    </div>
                  ))}
                {!result.items.some(
                  (n) =>
                    n.active &&
                    n.activation === 'ACTIVE' &&
                    !ward.nurses.some((x) => x.id === n.id),
                ) && (
                  <p className="text-sm text-muted-foreground">
                    No eligible nurses on this page.
                  </p>
                )}
              </div>
              <Pager page={page} pages={result.totalPages} change={setPage} />
            </>
          )}
        </>
      )}
      {write.error && (
        <p role="alert" className="text-sm text-destructive">
          {write.error}
        </p>
      )}
      {write.uncertain && (
        <Button variant="outline" size="sm" onClick={refresh}>
          Reload before another change
        </Button>
      )}
    </section>
  );
}
function Directory({
  user,
  kind,
  parent,
  refresh,
  children,
}: {
  user: CurrentUser;
  kind: FacilityKind;
  parent?: FacilityDirectoryEntry;
  refresh: () => void;
  children?: (selected: FacilityDirectoryEntry) => ReactNode;
}) {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    [chosen, setChosen] = useState(''),
    [result, setResult] = useState<ApiPage<FacilityDirectoryEntry> | null>(
      null,
    ),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  const parentId = parent?.id,
    admin = user.role === 'HOSPITAL_ADMIN';
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void Promise.resolve()
      .then(() => authClient().facilities(user, kind, page, query, parentId))
      .then((data) => {
        if (live) setResult(data);
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, kind, parentId, page, query, retry]);
  const selected = result?.data.find((x) => x.id === chosen) ?? result?.data[0];
  const label = kind === 'WARD' ? 'Wards' : kind === 'ROOM' ? 'Rooms' : 'Beds';
  return (
    <section className="space-y-3">
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-lg font-semibold">
              {label}
              {parent ? ` · ${parent.name}` : ''}
            </h2>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setPage(1);
                setQuery(search.trim());
                setChosen('');
              }}
            >
              <Input
                aria-label={`Search ${label.toLowerCase()}`}
                placeholder={`Search ${label.toLowerCase()}`}
                maxLength={120}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Button type="submit" size="sm" variant="outline">
                Search
              </Button>
            </form>
          </div>
          {error ? (
            <ErrorState
              description={error}
              onRetry={() => setRetry((n) => n + 1)}
            />
          ) : !result ? (
            <LoadingState />
          ) : (
            <>
              {result.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No accessible {label.toLowerCase()}.
                </p>
              ) : kind === 'BED' ? (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {result.data.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setChosen(b.id)}
                      className={`rounded-xl border p-3 text-left ${b.occupiedBeds ? 'bg-accent' : 'bg-card'} ${selected?.id === b.id ? 'border-primary' : 'border-border'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 font-semibold">
                          <BedDouble className="size-5 text-primary" />
                          {b.name}
                        </span>
                        <span className="text-xs font-medium">
                          {!b.active || !b.activeBeds
                            ? 'Inactive'
                            : b.occupiedBeds
                              ? 'Occupied'
                              : 'Available'}
                        </span>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">
                        ₹{b.chargePerDay}/day
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <Label>
                  Select {kind.toLowerCase()}
                  <Select
                    value={selected?.id ?? ''}
                    onChange={(e) => setChosen(e.target.value)}
                  >
                    {result.data.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                        {r.active ? '' : ' (inactive)'}
                      </option>
                    ))}
                  </Select>
                </Label>
              )}
              {result.meta.totalPages > 1 && (
                <Pager
                  page={page}
                  pages={result.meta.totalPages}
                  change={(n) => {
                    setPage(n);
                    setChosen('');
                  }}
                />
              )}
              {selected && kind !== 'BED' && (
                <div className="grid grid-cols-3 gap-2 text-center text-sm">
                  {[
                    ['Beds', selected.activeBeds],
                    ['Occupied', selected.occupiedBeds],
                    ['Available', selected.activeBeds - selected.occupiedBeds],
                  ].map(([title, value]) => (
                    <div
                      key={title}
                      className="rounded-lg border border-border bg-accent/60 p-2"
                    >
                      <div className="text-xs text-muted-foreground">
                        {title}
                      </div>
                      <div className="text-lg font-semibold">{value}</div>
                    </div>
                  ))}
                </div>
              )}
              {admin && (!parent || parent.active) && (
                <FacilityEditor
                  key={`${kind}:create:${parentId ?? ''}`}
                  user={user}
                  kind={kind}
                  parent={parent}
                  refresh={refresh}
                />
              )}
              {admin && selected && (
                <FacilityEditor
                  key={`${selected.id}:${selected.name}:${selected.active}:${selected.chargePerDay}`}
                  user={user}
                  kind={kind}
                  current={selected}
                  refresh={refresh}
                />
              )}
              {admin && kind === 'WARD' && selected && (
                <NurseEditor
                  key={selected.id}
                  user={user}
                  ward={selected}
                  refresh={refresh}
                />
              )}
            </>
          )}
        </CardContent>
      </Card>
      {selected && children?.(selected)}
    </section>
  );
}
export function WardDirectory({ user }: { user: CurrentUser }) {
  const [epoch, setEpoch] = useState(0);
  const refresh = () => setEpoch((n) => n + 1);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Nursing, Wards & Beds"
        description={
          user.role === 'HOSPITAL_ADMIN'
            ? 'Manage hospital wards, rooms, beds and nurse assignments.'
            : user.role === 'NURSE'
              ? 'Bed availability and occupancy in your assigned wards.'
              : 'Beds associated with your current patient-care assignments.'
        }
        icon={BedDouble}
      />
      <div className="flex items-center justify-between border-b border-border pb-2">
        <span className="font-semibold text-primary">Beds & Occupancy</span>
        <Button size="sm" variant="outline" onClick={refresh}>
          <RefreshCw /> Refresh
        </Button>
      </div>
      <Directory key={epoch} user={user} kind="WARD" refresh={refresh}>
        {(ward) => (
          <Directory
            key={ward.id}
            user={user}
            kind="ROOM"
            parent={ward}
            refresh={refresh}
          >
            {(room) => (
              <Directory
                key={room.id}
                user={user}
                kind="BED"
                parent={room}
                refresh={refresh}
              >
                {(bed) => (
                  <BedStays
                    key={bed.id}
                    user={user}
                    bed={bed}
                    refresh={refresh}
                  />
                )}
              </Directory>
            )}
          </Directory>
        )}
      </Directory>
      <p className="text-sm text-muted-foreground">
        {user.role === 'DOCTOR'
          ? 'Counts include only your currently assigned patients.'
          : 'Counts cover active beds in the selected facility.'}{' '}
        Select a bed to view its current admission and stay history. Medication
        administration notes will be added separately.
      </p>
    </div>
  );
}
