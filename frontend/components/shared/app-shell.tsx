'use client';

import * as Dialog from '@radix-ui/react-dialog';
import {
  BarChart3,
  BedDouble,
  Bell,
  Building2,
  CalendarDays,
  ClipboardList,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  Pill,
  Receipt,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { CurrentUser } from '@medcore/types';
import {
  navigationFor,
  previewNavigationHref,
  roleLabels,
  sidebarAppearance,
  type NavigationItem,
} from '../../constants/navigation';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Brand } from './brand';
import { GlobalSearch } from './global-search';
import { NavigationPending } from './navigation-pending';
import { NotificationHeaderPreview } from '../notifications/notification-ui';
import { NotificationHeaderLive } from '../notifications/live-notification-workspace';

const icons = {
  dashboard: LayoutDashboard,
  hospital: Building2,
  settings: Settings,
  calendar: CalendarDays,
  patients: Users,
  records: ClipboardList,
  bed: BedDouble,
  lab: FlaskConical,
  pill: Pill,
  billing: Receipt,
  analytics: BarChart3,
  notifications: Bell,
} satisfies Record<NavigationItem['icon'], typeof LayoutDashboard>;

type ShellUser = Pick<CurrentUser, 'name' | 'role'>;
type ShellProps = {
  user: ShellUser;
  hospitalName?: string;
  currentPath: string;
  children: ReactNode;
  preview?: boolean;
  previewNavigation?: boolean;
  allowedPaths?: readonly string[];
  searchUser?: CurrentUser;
  onSignOut?: () => void;
};

function Sidebar({
  user,
  hospitalName,
  currentPath,
  preview,
  previewNavigation,
  allowedPaths,
  onSignOut,
  onNavigate,
}: {
  user: ShellUser;
  hospitalName?: string;
  currentPath: string;
  preview: boolean;
  previewNavigation: boolean;
  allowedPaths?: readonly string[];
  onSignOut?: () => void;
  onNavigate?: () => void;
}) {
  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-col overflow-hidden px-3 py-5',
        sidebarAppearance.container,
      )}
    >
      <div className="px-2">
        <Brand dark />
      </div>
      <nav
        aria-label="Main navigation"
        className="mt-8 flex-1 space-y-1 overflow-y-auto"
      >
        {navigationFor(user.role)
          .filter((item) => preview || allowedPaths?.includes(item.href))
          .map((item) => {
            const Icon = icons[item.icon];
            const active = currentPath === item.href;
            const className = cn(
              'flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              active ? sidebarAppearance.active : sidebarAppearance.hover,
            );
            const content = (
              <>
                <Icon className="size-[18px] shrink-0" aria-hidden="true" />
                <span className="min-w-0">{item.label}</span>
              </>
            );
            const previewHref = previewNavigation
              ? previewNavigationHref(user.role, item.href)
              : null;
            return preview && !previewHref ? (
              <div
                key={item.href}
                className={className}
                aria-current={active ? 'page' : undefined}
                aria-disabled={!active || undefined}
              >
                {content}
              </div>
            ) : (
              <Link
                key={item.href}
                href={preview ? previewHref! : item.href}
                aria-current={active ? 'page' : undefined}
                className={className}
                onClick={onNavigate}
              >
                {content}
                <NavigationPending className="ml-auto" />
              </Link>
            );
          })}
      </nav>
      <div className="mt-4 space-y-3">
        {hospitalName && (
          <div
            className={cn(
              'flex items-center gap-3 rounded-xl border p-3',
              sidebarAppearance.workspace,
            )}
          >
            <Building2 className="size-5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold">{hospitalName}</p>
              <p
                className={cn(
                  'mt-0.5 text-[11px]',
                  sidebarAppearance.secondaryText,
                )}
              >
                {preview ? 'Design preview' : 'Authenticated access'}
              </p>
            </div>
          </div>
        )}
        <button
          type="button"
          disabled={!onSignOut || preview}
          onClick={onSignOut}
          className={cn(
            'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50',
            sidebarAppearance.hover,
          )}
        >
          <LogOut className="size-[18px]" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  );
}

// Live role and navigation hints come from the verified API profile.
// It deliberately contains no client-side role switching or authorization logic.
export function AppShell({
  user,
  hospitalName,
  currentPath,
  children,
  preview = false,
  previewNavigation = false,
  allowedPaths,
  searchUser,
  onSignOut,
}: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const closeAtDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileOpen(false);
    };
    media.addEventListener('change', closeAtDesktop);
    return () => media.removeEventListener('change', closeAtDesktop);
  }, []);
  useEffect(() => {
    if (
      !preview ||
      !previewNavigation ||
      process.env.NODE_ENV !== 'development' ||
      window.location.origin !== 'http://127.0.0.1:3000'
    )
      return;
    // A previously opened fictional preview must reload its server gate after a browser session change.
    const channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel('medcore-auth-session-v1')
        : null;
    if (channel)
      channel.onmessage = (event) => {
        if (event.data === 'session-changed') window.location.reload();
      };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', restore);
    return () => {
      channel?.close();
      window.removeEventListener('pageshow', restore);
    };
  }, [preview, previewNavigation]);
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  const sidebar = {
    user,
    hospitalName,
    currentPath,
    preview,
    previewNavigation,
    allowedPaths,
    onSignOut,
  };
  return (
    <div className="min-h-dvh bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-lg focus:bg-card focus:px-4 focus:py-3 focus:shadow-lg"
      >
        Skip to content
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 lg:block">
        <Sidebar {...sidebar} />
      </aside>
      <div className="min-w-0 lg:pl-60">
        <header className="sticky top-0 z-20 flex min-h-16 items-center gap-3 border-b border-border bg-card/95 px-4 py-2 backdrop-blur sm:gap-4 sm:px-6">
          <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
            <Dialog.Trigger asChild>
              <Button
                size="icon"
                variant="outline"
                aria-label="Open navigation"
                className="lg:hidden"
              >
                <Menu />
              </Button>
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-950/40 lg:hidden" />
              <Dialog.Content className="fixed inset-y-0 left-0 z-50 w-[min(18rem,85vw)] outline-none lg:hidden">
                <Dialog.Title className="sr-only">Main navigation</Dialog.Title>
                <Dialog.Description className="sr-only">
                  Navigate to permitted application pages.
                </Dialog.Description>
                <Sidebar {...sidebar} onNavigate={() => setMobileOpen(false)} />
                <Dialog.Close asChild>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Close navigation"
                    className="absolute top-2 -right-12"
                  >
                    <X />
                  </Button>
                </Dialog.Close>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          <p className="hidden max-w-48 truncate text-sm font-semibold xl:block">
            {hospitalName ?? 'MedCore HMS'}
          </p>
          {!preview && searchUser ? (
            <GlobalSearch key={currentPath} user={searchUser} paths={allowedPaths ?? []} />
          ) : (
            <div role="search" className="relative max-w-lg min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input type="search" aria-label="Global search" placeholder="Search records…" disabled className="pl-9" />
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            {preview ? (
              previewNavigation && process.env.NODE_ENV === 'development' ? (
                <NotificationHeaderPreview role={user.role} />
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  disabled
                  aria-label="Notifications (preview)"
                >
                  <Bell />
                </Button>
              )
            ) : allowedPaths?.includes('/notifications') ? (
              <NotificationHeaderLive />
            ) : (
              <Button
                variant="ghost"
                size="icon"
                disabled
                aria-label="Notifications unavailable"
              >
                <Bell />
              </Button>
            )}
            <div className="flex items-center gap-2">
              <div
                className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-xs font-bold text-accent-foreground"
                aria-hidden="true"
              >
                {initials}
              </div>
              <div className="hidden max-w-40 sm:block">
                <p className="truncate text-xs font-semibold">{user.name}</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {roleLabels[user.role]}
                </p>
              </div>
            </div>
          </div>
        </header>
        <main
          id="main-content"
          className="mx-auto min-w-0 max-w-[100rem] space-y-5 px-4 py-5 sm:px-6 sm:py-6"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
