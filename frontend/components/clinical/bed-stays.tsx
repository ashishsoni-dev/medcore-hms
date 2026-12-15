'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import type {
  AdmissionCandidate,
  ApiPage,
  BedStay,
  CurrentUser,
  FacilityDirectoryEntry,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
} from '../../lib/auth-client';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Input, Label, Select } from '../ui/input';
import { ErrorState, LoadingState } from '../shared/states';
import { MedicalRecordTimeline } from './medical-records';
export function BedStays({
  user,
  bed,
  refresh,
}: {
  user: CurrentUser;
  bed: FacilityDirectoryEntry;
  refresh: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'current' | 'past'>('all'),
    [page, setPage] = useState(1),
    [retry, setRetry] = useState(0),
    [result, setResult] = useState<ApiPage<BedStay> | null>(null),
    [readError, setReadError] = useState('');
  const [careStay, setCareStay] = useState('');
  const [number, setNumber] = useState(''),
    [candidate, setCandidate] = useState<AdmissionCandidate | null>(null),
    [confirm, setConfirm] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState('');
  const mounted = useRef(false),
    pending = useRef(false);
  const nurse = user.role === 'NURSE',
    bedId = bed.id;
  const care = result?.data.find(
    (s) => s.id === careStay && !s.dischargedAt && s.patientId,
  );
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setReadError('');
    void Promise.resolve()
      .then(() =>
        authClient().bedStays(user, page, {
          bedId,
          ...(filter === 'all' ? {} : { active: filter === 'current' }),
        }),
      )
      .then((data) => {
        if (live) setResult(data);
      })
      .catch((e: unknown) => {
        if (live) setReadError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, page, bedId, filter, retry]);
  async function lookup() {
    if (pending.current || uncertain) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setCandidate(null);
    try {
      const found = await authClient().admissionCandidate(user, bed, number);
      if (mounted.current) setCandidate(found);
    } catch (e) {
      if (mounted.current)
        setError(
          e instanceof AuthClientError && e.status === 404
            ? 'No eligible open encounter found for this patient number and bed.'
            : authErrorMessage(e),
        );
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function change(stay?: BedStay) {
    if (pending.current || uncertain || (!stay && !candidate)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (stay) await authClient().dischargePatient(user, stay);
      else if (candidate) await authClient().admitPatient(user, bed, candidate);
      if (mounted.current) refresh();
    } catch (e) {
      if (mounted.current) {
        setError(authErrorMessage(e));
        setCandidate(null);
        setConfirm(null);
        setUncertain(true);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Bed allocation · {bed.name}</h2>
          <Select
            aria-label="Allocation history filter"
            value={filter}
            disabled={busy || uncertain}
            onChange={(e) => {
              setFilter(e.target.value as typeof filter);
              setPage(1);
              setConfirm(null);
              setCareStay('');
            }}
          >
            <option value="all">All stays</option>
            <option value="current">Current admission</option>
            <option value="past">Discharged</option>
          </Select>
        </div>
        {nurse && bed.activeBeds === 1 && bed.occupiedBeds === 0 && (
          <section className="space-y-3 rounded-lg border border-border p-3">
            <h3 className="font-semibold">Admit patient</h3>
            <p className="text-sm text-muted-foreground">
              Use the exact patient number from a started consultation. Confirm
              identity before allocating this bed.
            </p>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void lookup();
              }}
            >
              <Label className="min-w-40 flex-1">
                Patient number
                <Input
                  required
                  maxLength={120}
                  value={number}
                  disabled={busy || uncertain}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setCandidate(null);
                  }}
                />
              </Label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={busy || uncertain || !number.trim()}
              >
                Find patient
              </Button>
            </form>
            {candidate && (
              <div className="space-y-2 rounded-lg bg-accent p-3 text-sm">
                <p className="font-semibold">{candidate.patientName}</p>
                <p>{candidate.patientNumber} · Active encounter</p>
                <p>
                  Daily room rate: ₹{bed.chargePerDay} (confirmed by server at
                  admission)
                </p>
                <Button
                  size="sm"
                  disabled={busy || uncertain}
                  onClick={() => void change()}
                >
                  Confirm admission
                </Button>
              </div>
            )}
          </section>
        )}
        {readError ? (
          <ErrorState
            description={readError}
            onRetry={() => setRetry((n) => n + 1)}
          />
        ) : !result ? (
          <LoadingState label="Loading bed allocations…" />
        ) : (
          <>
            {result.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No accessible stays.
              </p>
            ) : (
              result.data.map((stay) => (
                <section
                  key={stay.id}
                  className="space-y-2 rounded-lg border border-border p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      {stay.patientName ?? 'Bed stay'}{' '}
                      {stay.patientNumber ? `· ${stay.patientNumber}` : ''}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium">
                      {stay.dischargedAt ? 'Discharged' : 'Admitted'}
                    </span>
                  </div>
                  <p>Admitted: {new Date(stay.admittedAt).toLocaleString()}</p>
                  <p>Saved daily rate: ₹{stay.chargePerDay}</p>
                  {stay.dischargedAt ? (
                    <>
                      <p>
                        Discharged:{' '}
                        {new Date(stay.dischargedAt).toLocaleString()}
                      </p>
                      <p className="font-semibold">
                        Room charges: ₹{stay.roomChargeTotal} (
                        {stay.billableDays} day
                        {stay.billableDays === 1 ? '' : 's'})
                      </p>
                      {user.role !== 'HOSPITAL_ADMIN' &&
                        !stay.appointmentId && (
                          <p className="text-muted-foreground">
                            Legacy stay: no linked visit. Billing review
                            required.
                          </p>
                        )}
                    </>
                  ) : (
                    <p className="text-muted-foreground">
                      Final charges are calculated at discharge.
                    </p>
                  )}
                  {nurse && !stay.dischargedAt && stay.patientId && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || uncertain}
                      onClick={() =>
                        setCareStay((old) => (old === stay.id ? '' : stay.id))
                      }
                    >
                      {careStay === stay.id
                        ? 'Close care record'
                        : 'Open patient care record'}
                    </Button>
                  )}
                  {stay.canDischarge &&
                    (confirm === stay.id ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span>Confirm discharge and close this stay?</span>
                        <Button
                          size="sm"
                          disabled={busy || uncertain}
                          onClick={() => void change(stay)}
                        >
                          Confirm discharge
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => setConfirm(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || uncertain}
                        onClick={() => setConfirm(stay.id)}
                      >
                        Discharge
                      </Button>
                    ))}
                </section>
              ))
            )}
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1 || busy || uncertain}
                onClick={() => {
                  setPage((n) => n - 1);
                  setConfirm(null);
                  setCareStay('');
                }}
              >
                Previous
              </Button>
              <span>
                Page {page} of {Math.max(1, result.meta.totalPages)}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= result.meta.totalPages || busy || uncertain}
                onClick={() => {
                  setPage((n) => n + 1);
                  setConfirm(null);
                  setCareStay('');
                }}
              >
                Next
              </Button>
            </div>
          </>
        )}
        {nurse && !busy && !uncertain && care?.patientId && (
          <MedicalRecordTimeline
            key={care.id}
            user={user}
            patientId={care.patientId}
          />
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {uncertain && (
          <Button size="sm" variant="outline" onClick={refresh}>
            Reload and review before another change
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
