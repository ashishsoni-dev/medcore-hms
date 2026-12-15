'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,
  ShieldCheck,
  LockKeyhole,
  Clock,
  Mail,
  Smartphone,
} from 'lucide-react';
import type { CurrentUser, DashboardSummary } from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
  canOpenWorkspace,
  onAuthChanged,
} from '../../lib/auth-client';
import { navigationFor, roleLabels } from '../../constants/navigation';
import { AppShell } from '../shared/app-shell';
import { LiveNotificationProvider } from '../notifications/live-notification-provider';
import { NotificationRecordWorkspace } from '../notifications/notification-record-workspace';
import { LiveNotificationWorkspace } from '../notifications/live-notification-workspace';
import { PageHeader } from '../shared/page-header';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { LoadingState } from '../shared/states';
import { WorkspaceLoading } from '../shared/workspace-loading';
import { NavigationPending } from '../shared/navigation-pending';
import { createWorkspaceReads } from '../../lib/workspace-reads';
import {
  createWorkspaceLifecycle,
  reconcileWorkspaceUser,
  setWorkspaceShield,
  workspaceScopeKey,
} from '../../lib/workspace-lifecycle';
import { HospitalDirectory } from '../administration/hospital-directory';
import { HospitalAdminLive } from '../administration/hospital-admin-live';
import { WardDirectory } from '../clinical/ward-directory';
import { LiveBillingWorkspace } from '../billing/live-billing';
import { SchedulingDashboard } from '../dashboard/scheduling-dashboard';
import { NurseDashboard, PatientDashboard } from '../dashboard/care-dashboard';
import { OperationalDashboard } from '../dashboard/operational-dashboard';
import { PharmacyPrescriptions } from '../clinical/prescriptions';
import { LabWorkspace } from '../services/lab-workspace';
import { MedicalRecordsWorkspace } from '../clinical/medical-records';
import { AppointmentWorkspace } from '../clinical/appointment-workspace';
import { DoctorAvailability } from '../clinical/doctor-availability';
import { PatientDirectory } from '../clinical/patient-directory';
import { LiveAnalyticsWorkspace } from '../analytics/live-analytics-workspace';
import { LivePatientPortal } from '../portal/live-patient-portal';
import type { PortalSelection } from '../../lib/portal-live';

type State = { user: CurrentUser; summary?: DashboardSummary };

export function AuthenticatedWorkspace({ path, notification, portal }: { path: string; notification?: string | string[]; portal?: PortalSelection }) {
  const [state, setState] = useState<(State & { path: string }) | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  // A new object forces a commit even if conceal and settlement are batched
  // before the next paint (false -> true -> false).
  const [shield, setShield] = useState({ active: false });
  const [scopeEpoch, setScopeEpoch] = useState(0);
  const [reads] = useState(() => createWorkspaceReads<State>());
  const lifecycle = useRef<ReturnType<
    typeof createWorkspaceLifecycle<State>
  > | null>(null);
  const signOutInProgress = useRef(false);

  // Release the veil only after React has committed the new authorized view or
  // the identity-free error/loading view. It covers portalled dialogs as well.
  useLayoutEffect(() => {
    setWorkspaceShield(document.documentElement, shield.active);
  }, [shield]);
  useLayoutEffect(
    () => () => {
      setWorkspaceShield(document.documentElement, false);
    },
    [],
  );

  useEffect(() => {
    if (signOutInProgress.current) return;
    const controller = createWorkspaceLifecycle<State>(path, reads, {
      visible: () => document.visibilityState !== 'hidden',
      read: async () => {
        const client = authClient();
        return path === '/dashboard'
          ? await client.dashboard(true)
          : { user: await client.currentUser() };
      },
      checking: (preserve) => {
        if (!preserve) setState(null);
        setError('');
        setChecking(true);
      },
      cover: (discard) => {
        // Conceal synchronously before the browser can restore or paint a stale view.
        setWorkspaceShield(document.documentElement, true);
        setShield({ active: true });
        setChecking(true);
        if (discard) {
          setState(null);
          setScopeEpoch((value) => value + 1);
        }
      },
      verified: (result) =>
        setState((previous) => ({
          ...result,
          path,
          user: reconcileWorkspaceUser(
            previous?.path === path ? previous.user : undefined,
            result.user,
          ),
        })),
      failed: (failure) => {
        setState(null);
        setScopeEpoch((value) => value + 1);
        if (
          failure instanceof AuthClientError &&
          failure.status === 401 &&
          failure.code !== 'SESSION_CHANGED'
        ) {
          window.location.replace('/login?reason=session-expired');
          return;
        }
        setError(authErrorMessage(failure));
      },
      settled: () => {
        setChecking(false);
        setShield({ active: false });
      },
    });
    lifecycle.current = controller;
    void controller.start();
    const visibility = () => {
      if (document.visibilityState === 'hidden') controller.hide();
      else void controller.resume();
    };
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void controller.restore();
    };
    const pageHide = () => controller.pageHide();
    const unsubscribe = onAuthChanged(() => {
      void controller.sessionChanged();
    });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', pageShow);
    window.addEventListener('pagehide', pageHide);
    const timer = window.setInterval(() => {
      void controller.periodic();
    }, 60000);
    return () => {
      controller.stop();
      lifecycle.current = null;
      unsubscribe();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', pageShow);
      window.removeEventListener('pagehide', pageHide);
      window.clearInterval(timer);
    };
  }, [path, reads]);
  async function signOut() {
    if (signingOut) return;
    signOutInProgress.current = true;
    lifecycle.current?.stop();
    reads.invalidate();
    setShield({ active: false });
    setState(null);
    setChecking(false);
    setSigningOut(true);
    setError('');
    setLogoutFailed(false);
    try {
      await authClient().logout();
      window.location.replace('/login');
    } catch (failure) {
      setLogoutFailed(true);
      setError(authErrorMessage(failure, 'logout'));
    } finally {
      setSigningOut(false);
    }
  }
  if ((state && state.path !== path) || (!state && checking && !signingOut))
    return <WorkspaceLoading />;
  if (!state)
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg items-center justify-center p-4">
        <Card className="w-full">
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <ShieldCheck className="size-7 text-primary" />
              <h1 className="text-xl font-bold">Secure workspace</h1>
            </div>
            {checking || signingOut ? (
              <>
                <p role="status" className="text-muted-foreground">
                  {signingOut ? 'Signing out…' : 'Checking your session…'}
                </p>
                <LoadingState />
              </>
            ) : (
              <>
                <p role="alert" className="text-sm text-destructive">
                  {error || 'Session not available.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() =>
                      logoutFailed
                        ? void signOut()
                        : void lifecycle.current?.retry()
                    }
                  >
                    {logoutFailed ? 'Retry sign out' : 'Retry session check'}
                  </Button>
                  {!logoutFailed && (
                    <Button variant="outline" onClick={() => void signOut()}>
                      Sign out
                    </Button>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </main>
    );
  const { user, summary } = state;
  const allowed = canOpenWorkspace(user, path);
  const allowedPaths = navigationFor(user.role)
    .filter((item) => canOpenWorkspace(user, item.href))
    .map((item) => item.href);
  const title =
    path === '/dashboard'
      ? `${roleLabels[user.role]} dashboard`
      : (navigationFor(user.role).find((item) => item.href === path)?.label ??
        'Workspace');
  return (
    <LiveNotificationProvider key={`${scopeEpoch}:${workspaceScopeKey(user)}`} user={user}>
      <AppShell
        user={user}
        currentPath={path}
        hospitalName={
          summary?.core?.hospitalName ??
          (user.hospitalId ? 'Hospital workspace' : 'Platform workspace')
        }
        allowedPaths={allowedPaths}
        searchUser={user}
        onSignOut={() => void signOut()}
      >
        {!allowed ? (
          <Card>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-3">
                <LockKeyhole className="size-6 text-primary" />
                <h1 className="text-xl font-bold">Access denied</h1>
              </div>
              <p className="text-muted-foreground">
                This workspace is not available to your assigned role.
              </p>
              <Button asChild>
                <Link href="/dashboard">
                  Return to dashboard
                  <NavigationPending />
                </Link>
              </Button>
            </CardContent>
          </Card>
        ) : notification !== undefined ? (
          <NotificationRecordWorkspace key={`${path}:${JSON.stringify(notification)}`} user={user} path={path} notification={notification} />
        ) : path === '/dashboard' && summary?.core ? (
          summary.core.role === 'NURSE' ? (
            <NurseDashboard
              user={user}
              data={summary.core}
              onRefresh={() => void lifecycle.current?.retry()}
            />
          ) : summary.core.role === 'PATIENT' ? (
            <PatientDashboard
              user={user}
              data={summary.core}
              onRefresh={() => void lifecycle.current?.retry()}
            />
          ) : summary.core.role === 'DOCTOR' || summary.core.role === 'RECEPTIONIST' ? (
            <SchedulingDashboard
              user={user}
              data={summary.core}
              onRefresh={() => void lifecycle.current?.retry()}
            />
          ) : (
            <OperationalDashboard user={user} data={summary.core} onRefresh={() => void lifecycle.current?.retry()} />
          )
        ) : path === '/notifications' ? (
          <LiveNotificationWorkspace />
        ) : path === '/availability' && user.hospitalId ? (
          <DoctorAvailability user={user} />
        ) : path === '/appointments' && user.hospitalId ? (
          <AppointmentWorkspace user={user} />
        ) : path === '/billing' && user.hospitalId ? (
          <LiveBillingWorkspace user={user} />
        ) : path === '/wards' && user.hospitalId ? (
          <WardDirectory user={user} />
        ) : path === '/medical-records' && user.hospitalId ? (
          <MedicalRecordsWorkspace user={user} />
        ) : path === '/patients' && user.hospitalId ? (
          <PatientDirectory user={user} />
        ) : path === '/laboratory' && user.role === 'LAB_TECHNICIAN' ? (
          <LabWorkspace user={user} />
        ) : path === '/pharmacy' && user.role === 'PHARMACIST' ? (
          <PharmacyPrescriptions user={user} />
        ) : path === '/analytics' ? (
          <LiveAnalyticsWorkspace user={user} />
        ) : path === '/portal' && user.role === 'PATIENT' ? (
          <LivePatientPortal user={user} selection={portal} />
        ) : path === '/hospitals' && user.role === 'SUPER_ADMIN' ? (
          <HospitalDirectory key={user.id} user={user} />
        ) : path === '/hospital-admin' &&
          user.role === 'HOSPITAL_ADMIN' &&
          user.hospitalId ? (
          <HospitalAdminLive
            key={`${user.id}:${user.hospitalId}`}
            user={user}
            hospitalId={user.hospitalId}
          />
        ) : (
          <>
            <PageHeader
              title={title}
              description={
                path === '/dashboard'
                  ? 'Your authenticated account and authorized workspaces.'
                  : 'This workspace is authorized for your account.'
              }
              icon={LayoutDashboard}
            />
            {path === '/dashboard' &&
              summary?.widgets.some(
                (widget) =>
                  widget.key === 'account' && widget.state === 'AVAILABLE',
              ) && (
                <Card>
                  <CardContent className="space-y-4">
                    <div className="flex items-start gap-3">
                      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-primary">
                        <ShieldCheck className="size-6" />
                      </span>
                      <div className="min-w-0">
                        <h2 className="break-words text-lg font-semibold">
                          Welcome, {user.name}
                        </h2>
                        <p className="break-all text-sm text-muted-foreground">
                          {user.email}
                        </p>
                        <p className="mt-1 text-sm font-medium">
                          {roleLabels[user.role]} · Active account
                        </p>
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="flex items-center gap-2 rounded-lg border border-border p-3">
                        <Mail className="size-4 shrink-0 text-primary" />
                        <span>Email verified</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                        <span className="flex items-center gap-2">
                          <Smartphone className="size-4 shrink-0 text-primary" />
                          {user.phoneVerified
                            ? 'Phone verified'
                            : 'Phone not verified'}
                        </span>
                        {!user.phoneVerified && (
                          <Button asChild size="sm" variant="outline">
                            <Link href="/verify?channel=phone">
                              Verify phone
                              <NavigationPending />
                            </Link>
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            <Card>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-2">
                  <Clock className="size-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {path === '/dashboard'
                      ? 'Live module data pending'
                      : 'Module integration pending'}
                  </h2>
                </div>
                <p className="text-sm leading-6 text-muted-foreground">
                  {path === '/hospitals' || path === '/hospital-admin'
                    ? 'Hospital administration will be connected in Step 9.'
                    : 'This shell uses your verified account. Module records and transactions will appear when their scheduled implementation is completed.'}{' '}
                  No fictional records or simulated transactions are shown in a
                  signed-in session.
                </p>
                {path !== '/dashboard' && (
                  <Button asChild variant="outline">
                    <Link href="/dashboard">
                      Back to dashboard
                      <NavigationPending />
                    </Link>
                  </Button>
                )}
              </CardContent>
            </Card>
            {path === '/dashboard' && (
              <Card>
                <CardContent>
                  <h2 className="mb-3 text-base font-semibold">
                    Your workspaces
                  </h2>
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {navigationFor(user.role)
                      .filter(
                        (item) =>
                          item.href !== '/dashboard' &&
                          allowedPaths.includes(item.href),
                      )
                      .map((item) => (
                        <Link
                          key={item.href}
                          href={item.href}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {item.label}
                          <NavigationPending />
                        </Link>
                      ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </AppShell>
    </LiveNotificationProvider>
  );
}
