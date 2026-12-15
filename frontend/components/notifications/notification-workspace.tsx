'use client';

import type { Role } from '@medcore/types';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Info,
  Mail,
  MailOpen,
  Search,
} from 'lucide-react';
import { type ClinicalQuery } from '../../constants/clinical-preview';
import {
  buildNotificationView,
  notificationHref,
} from '../../constants/notification-preview';
import { useNotificationPreview } from '../../lib/notification-preview-store';
import { cn } from '../../lib/utils';
import { AppShell } from '../shared/app-shell';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Input, Label, Select } from '../ui/input';
import { NotificationIcon, notificationDate } from './notification-ui';

export function NotificationWorkspace({
  role,
  name,
  hospitalName,
  query,
}: {
  role: Role;
  name: string;
  hospitalName?: string;
  query: ClinicalQuery;
}) {
  const { read, readIds, mark, markAll } = useNotificationPreview(role);
  const view = buildNotificationView(role, query, readIds);
  const url = (overrides: Record<string, string> = {}) => {
    const p = new URLSearchParams({ preview: role, filter: view.filter });
    if (view.category) p.set('category', view.category);
    if (view.search) p.set('q', view.search);
    for (const [key, value] of Object.entries(overrides)) {
      if (value) p.set(key, value);
      else p.delete(key);
    }
    return `/notifications?${p}`;
  };
  const tabs = [
    { id: 'all', title: 'All notifications', count: view.all, icon: Bell },
    { id: 'unread', title: 'Unread', count: view.unread, icon: Mail },
    { id: 'read', title: 'Read', count: view.read, icon: MailOpen },
  ];
  return (
    <AppShell
      user={{ name, role }}
      hospitalName={hospitalName}
      currentPath="/notifications"
      preview
      previewNavigation
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-start gap-3">
          <Info
            className="mt-0.5 size-5 shrink-0 text-primary"
            aria-hidden="true"
          />
          <div>
            <p className="font-semibold">
              Development preview · 9 December 2026
            </p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Fictional alerts only. Read status is stored locally in this
              browser tab, not on the server.
            </p>
          </div>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={`/dashboard?preview=${role}`}>
            <ArrowLeft />
            Dashboard
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Notifications"
        description="Stay up to date with activity in your permitted workspace."
        icon={Bell}
        actions={
          <>
            <Badge tone={view.unread ? 'info' : 'neutral'} aria-live="polite">
              {view.unread} unread
            </Badge>
            <Button
              variant="outline"
              disabled={!view.unread || view.mode !== 'ready'}
              onClick={markAll}
            >
              <CheckCheck />
              Mark all as read
            </Button>
          </>
        }
      />
      <nav
        aria-label="Notification filters"
        className="grid min-w-0 grid-cols-3 gap-1.5 rounded-xl border border-border bg-card p-2 sm:gap-2"
      >
        {tabs.map((t) => (
          <Link
            key={t.id}
            href={url({ filter: t.id, page: '' })}
            aria-current={view.filter === t.id ? 'page' : undefined}
            className={cn(
              'flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold sm:flex-row sm:justify-between sm:gap-2 sm:px-3 sm:py-3 sm:text-sm focus-visible:outline-2 focus-visible:outline-ring',
              view.filter === t.id
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted',
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <t.icon
                className="hidden size-4 shrink-0 sm:block"
                aria-hidden="true"
              />
              {t.id === 'all' ? (
                <>
                  <span className="sm:hidden">All</span>
                  <span className="hidden sm:inline">All notifications</span>
                </>
              ) : (
                t.title
              )}
            </span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-xs tabular-nums',
                view.filter === t.id
                  ? 'bg-white/20'
                  : 'bg-muted text-foreground',
              )}
            >
              {t.count}
            </span>
          </Link>
        ))}
      </nav>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Notification history</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Review messages by event type or read status.
            </p>
          </div>
          <Badge>In-app preview</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            action="/notifications"
            method="get"
            key={`${view.filter}-${view.category}-${view.search}`}
            className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,12rem)_auto_auto]"
          >
            <input type="hidden" name="preview" value={role} />
            <input type="hidden" name="filter" value={view.filter} />
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="notice-search">Search notifications</Label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="notice-search"
                  name="q"
                  type="search"
                  defaultValue={view.search}
                  maxLength={100}
                  placeholder="Search title or message…"
                  className="pl-9"
                />
              </div>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="notice-category">Event type</Label>
              <Select
                id="notice-category"
                name="category"
                defaultValue={view.category}
              >
                <option value="">All event types</option>
                {view.categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="submit">Apply filters</Button>
            <Button asChild variant="outline">
              <Link href={`/notifications?preview=${role}`}>Reset</Link>
            </Button>
          </form>
          {view.mode === 'loading' ? (
            <LoadingState label="Loading notifications preview" />
          ) : view.mode === 'error' ? (
            <>
              <ErrorState description="Simulated notification service error. No delivery has been attempted." />
              <Button asChild variant="outline">
                <Link href={url()}>Retry</Link>
              </Button>
            </>
          ) : view.mode === 'empty' || !view.rows.length ? (
            <EmptyState
              title={
                view.filter === 'unread'
                  ? 'You’re all caught up'
                  : 'No notifications found'
              }
              description="There are no messages matching this view. Try another filter."
            />
          ) : (
            <div className="space-y-2" aria-label="Notification messages">
              {view.rows.map((n) => {
                const isRead = read.has(n.id),
                  href = notificationHref(role, n.id);
                return (
                  <article
                    key={n.id}
                    className={cn(
                      'grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-3 rounded-xl border p-3 sm:p-4 xl:grid-cols-[auto_minmax(0,1fr)_auto] xl:items-center',
                      isRead
                        ? 'border-border bg-card'
                        : 'border-[#c7e8e3] bg-[#eef9f7]',
                    )}
                  >
                    <NotificationIcon category={n.category} />
                    <div className="min-w-0 break-words">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-semibold leading-5">{n.title}</h3>
                        {!isRead && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                            <span
                              className="size-2 rounded-full bg-primary"
                              aria-hidden="true"
                            />
                            Unread
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-sm leading-6 text-muted-foreground">
                        {n.description}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>{n.category}</span>
                        <span>{notificationDate(n)}</span>
                      </div>
                    </div>
                    <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-2 sm:col-span-1 sm:col-start-2 xl:col-start-auto xl:justify-end xl:border-0 xl:pt-0">
                      {href ? (
                        <Button
                          asChild
                          variant="outline"
                          size="sm"
                          className="min-h-10 sm:min-h-8"
                        >
                          <Link href={href} onClick={() => mark(n.id, true)}>
                            {n.target!.label}
                            <ArrowUpRight />
                          </Link>
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          No linked record in your scope
                        </span>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-10 sm:min-h-8"
                        onClick={() => mark(n.id, !isRead)}
                        aria-label={`${isRead ? 'Mark unread' : 'Mark read'}: ${n.title}`}
                      >
                        {isRead ? <Mail /> : <MailOpen />}
                        {isRead ? 'Mark unread' : 'Mark read'}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {view.mode === 'ready' && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
              <span>
                {view.count
                  ? `Showing ${(view.page - 1) * view.size + 1}–${Math.min(view.page * view.size, view.count)} of ${view.count}`
                  : '0 matching notifications'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {view.page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={url({ page: String(view.page - 1) })}>
                      <ChevronLeft />
                      Previous
                    </Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    <ChevronLeft />
                    Previous
                  </Button>
                )}
                <span>
                  {view.page} / {view.pageCount}
                </span>
                {view.page < view.pageCount ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={url({ page: String(view.page + 1) })}>
                      Next
                      <ChevronRight />
                    </Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    Next
                    <ChevronRight />
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-semibold">Delivery information</h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
              These alerts reflect existing fictional source records. The
              displayed times are source or snapshot times, not delivery
              timestamps. Real-time updates, email, SMS and retries are not
              connected.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Badge tone="info">In-app · preview</Badge>
              <Badge>Email · not connected</Badge>
              <Badge>SMS · not connected</Badge>
            </div>
          </div>
          <nav
            aria-label="Notification preview states"
            className="flex flex-wrap gap-2"
          >
            {['ready', 'loading', 'empty', 'error'].map((s) => (
              <Link
                key={s}
                href={url({ state: s === 'ready' ? '' : s })}
                aria-current={view.mode === s ? 'page' : undefined}
                className={cn(
                  'rounded-lg px-2 py-1 text-xs capitalize',
                  view.mode === s
                    ? 'bg-accent font-semibold text-primary'
                    : 'text-muted-foreground hover:bg-muted',
                )}
              >
                {s}
              </Link>
            ))}
          </nav>
        </CardContent>
      </Card>
    </AppShell>
  );
}
