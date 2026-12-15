'use client';

import { createWorkspaceReads } from '../../lib/workspace-reads';
import { useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import { Settings, RefreshCw } from 'lucide-react';
import type { CurrentUser, Hospital, HospitalInput } from '@medcore/types';
import {
  authClient,
  canOpenWorkspace,
  authErrorMessage,
  AuthClientError,
} from '../../lib/auth-client';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { LoadingState } from '../shared/states';
import { DepartmentDirectory } from './department-directory';
import { StaffDirectory } from './staff-directory';
import { ActivityHistory } from './activity-history';
import { DoctorDirectory } from './doctor-directory';
import { HospitalEditor } from './hospital-directory';

const tabs = [
  { id: 'profile', label: 'Hospital Profile' },
  { id: 'departments', label: 'Departments' },
  { id: 'staff', label: 'Staff & Doctors' },
  { id: 'billing', label: 'Billing Configuration' },
  { id: 'activity', label: 'Activity' },
] as const;
export function HospitalAdminLive({
  user,
  hospitalId,
}: {
  user: CurrentUser;
  hospitalId: string;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]['id']>('departments');
  const [hospital, setHospital] = useState<Hospital | null>(null);
  const [directoryReads] = useState(() => createWorkspaceReads<Hospital>());
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [departmentBusy, setDepartmentBusy] = useState(false);
  const [staffBusy, setStaffBusy] = useState(false);
  const [staffView, setStaffView] = useState<'staff' | 'doctors'>('staff');
  const [billingView, setBillingView] = useState<'doctors' | 'departments'>('doctors');
  const [version, setVersion] = useState(0);
  // Clear superseded rows before paint; the read itself remains asynchronous.
  useLayoutEffect(() => {
    let live = true;
    setHospital(null);
    setError('');
    void directoryReads
      .run(JSON.stringify([user.id, hospitalId, version]), () =>
        authClient().hospitalDetail(user.id, hospitalId),
      )
      .then((result) => {
        if (live) setHospital(result);
      })
      .catch((failure) => {
        if (live) setError(authErrorMessage(failure));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, version, directoryReads]);
  async function save(input: HospitalInput) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFormError('');
    setMessage('');
    try {
      setHospital(
        await authClient().updateHospital(user.id, hospitalId, input),
      );
      setEditing(false);
      setMessage('Hospital profile updated.');
    } catch (failure) {
      if (
        failure instanceof AuthClientError &&
        failure.status < 500 &&
        failure.code !== 'SESSION_CHANGED'
      )
        setFormError(authErrorMessage(failure));
      else {
        setEditing(false);
        setHospital(null);
        setError(
          'The change could not be confirmed. Refresh the profile before trying again.',
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || editing || departmentBusy || staffBusy;
  return (
    <div className="adm-content">
      <header className="adm-heading">
        <div className="adm-title">
          <span className="adm-title-icon">
            <Settings aria-hidden="true" />
          </span>
          <div>
            <h1>Hospital Administration</h1>
            <p>
              {hospital?.name ?? 'Your hospital'} · Manage departments, staff
              and settings.
            </p>
          </div>
        </div>
      </header>
      <nav
        className="flex flex-wrap gap-2 rounded-xl border border-border bg-card p-2"
        aria-label="Administration sections"
      >
        {tabs.map((item) => (
          <Button
            key={item.id}
            variant={tab === item.id ? 'default' : 'ghost'}
            aria-pressed={tab === item.id}
            disabled={disabled}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </nav>
      {tab === 'profile' ? (
        <Card className="adm-panel">
          <div className="space-y-4">
            <div className="adm-panel-heading">
              <div>
                <h2>Hospital profile</h2>
                <p>
                  Manage your own hospital configuration. Verification remains
                  platform-controlled.
                </p>
              </div>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  setMessage('');
                  setVersion((value) => value + 1);
                }}
              >
                <RefreshCw />
                Refresh
              </Button>
            </div>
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
            {hospital ? (
              <>
                <dl className="adm-details-grid">
                  {[
                    { label: 'Hospital name', value: hospital.name },
                    {
                      label: 'Address',
                      value: [hospital.address.line1, hospital.address.line2]
                        .filter(Boolean)
                        .join(', '),
                    },
                    { label: 'City', value: hospital.address.city },
                    { label: 'State', value: hospital.address.state },
                    {
                      label: 'Postal code',
                      value: hospital.address.postalCode,
                    },
                    { label: 'Country', value: hospital.address.country },
                  ].map((field) => (
                    <div key={field.label}>
                      <dt>{field.label}</dt>
                      <dd className="break-words">
                        {field.value || 'Not set'}
                      </dd>
                    </div>
                  ))}
                  <div>
                    <dt>Verification</dt>
                    <dd>
                      <Badge
                        tone={
                          hospital.status === 'VERIFIED' ? 'success' : 'warning'
                        }
                      >
                        {hospital.status === 'VERIFIED'
                          ? 'Verified'
                          : hospital.status}
                      </Badge>
                    </dd>
                  </div>
                </dl>
                <Button
                  disabled={disabled}
                  onClick={() => {
                    setFormError('');
                    setEditing(true);
                  }}
                >
                  Edit hospital profile
                </Button>
              </>
            ) : (
              !error && <LoadingState label="Loading hospital profile…" />
            )}
            {editing && hospital && (
              <HospitalEditor
                hospital={hospital}
                busy={busy}
                error={formError}
                onClose={() => setEditing(false)}
                onSave={save}
              />
            )}
          </div>
        </Card>
      ) : tab === 'departments' ? (
        <DepartmentDirectory
          key={hospitalId}
          user={user}
          hospitalId={hospitalId}
          onBusyChange={setDepartmentBusy}
        />
      ) : tab === 'staff' ? (
        <>
          <nav
            className="flex flex-wrap gap-2"
            aria-label="Staff and doctor views"
          >
            <Button
              variant={staffView === 'staff' ? 'default' : 'outline'}
              aria-pressed={staffView === 'staff'}
              disabled={disabled}
              onClick={() => setStaffView('staff')}
            >
              Staff directory
            </Button>
            <Button
              variant={staffView === 'doctors' ? 'default' : 'outline'}
              aria-pressed={staffView === 'doctors'}
              disabled={disabled}
              onClick={() => setStaffView('doctors')}
            >
              Doctor profiles
            </Button>
          </nav>
          {staffView === 'staff' ? (
            <StaffDirectory
              key={`staff:${hospitalId}`}
              user={user}
              hospitalId={hospitalId}
              onBusyChange={setStaffBusy}
            />
          ) : (
            <DoctorDirectory
              key={`doctors:${hospitalId}`}
              user={user}
              hospitalId={hospitalId}
              onBusyChange={setStaffBusy}
            />
          )}
        </>
      ) : tab === 'activity' ? (
        <ActivityHistory
          key={`activity:${hospitalId}`}
          user={user}
          hospitalId={hospitalId}
        />
      ) : (
        <>
          <Card>
            <CardContent className="space-y-3">
              <h2 className="font-semibold">Billing configuration</h2>
              <p className="text-sm text-muted-foreground">Configure consultation fees in INR. New invoice drafts use the doctor&apos;s saved fee; department fees are separate settings and are not added again. Existing frozen invoice lines remain unchanged.</p>
              <nav className="flex flex-wrap gap-2" aria-label="Billing configuration views">
                <Button variant={billingView === 'doctors' ? 'default' : 'outline'} disabled={disabled} aria-pressed={billingView === 'doctors'} onClick={() => setBillingView('doctors')}>Doctor fees</Button>
                <Button variant={billingView === 'departments' ? 'default' : 'outline'} disabled={disabled} aria-pressed={billingView === 'departments'} onClick={() => setBillingView('departments')}>Department fees</Button>
                {!disabled && canOpenWorkspace(user, '/wards') && <Button asChild variant="outline"><Link href="/wards">Room charges</Link></Button>}
                {!disabled && canOpenWorkspace(user, '/billing') && <Button asChild variant="outline"><Link href="/billing">Billing summaries</Link></Button>}
              </nav>
            </CardContent>
          </Card>
          {billingView === 'doctors' ? (
            <DoctorDirectory key={`billing-doctors:${hospitalId}`} user={user} hospitalId={hospitalId} feesOnly onBusyChange={setStaffBusy} />
          ) : (
            <DepartmentDirectory key={`billing-departments:${hospitalId}`} user={user} hospitalId={hospitalId} feesOnly onBusyChange={setDepartmentBusy} />
          )}
        </>
      )}
    </div>
  );
}
