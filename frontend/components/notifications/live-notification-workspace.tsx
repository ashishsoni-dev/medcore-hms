'use client';

import type { Notification } from '@medcore/types';
import { Bell, CheckCheck, Mail, MailOpen, RefreshCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { canUseInbox, inboxDefault, inboxQueryString, notificationPresentation, notificationTypes, type InboxFilter } from '../../lib/notification-wire';
import { notificationRecordHref } from '../../lib/notification-record-wire';
import { cn } from '../../lib/utils';
import { ConfirmDialog } from '../shared/confirm-dialog';
import { Pagination } from '../shared/data-table';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../ui/dialog';
import { Input, Label, Select } from '../ui/input';
import { useLiveNotifications } from './live-notification-provider';
import { NotificationIcon } from './notification-ui';
import { DeliveryStatusDialog } from './delivery-status-dialog';

const timestamp = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
type Inbox = NonNullable<ReturnType<typeof useLiveNotifications>>;

function Notice({ row, inbox, compact = false }: { row: Notification; inbox: Inbox; compact?: boolean }) {
  const { category, label } = notificationPresentation(row.type);
  const read = !!row.readAt;
  const href = notificationRecordHref(inbox.user, row);
  return <article className={cn('grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 rounded-xl border p-3', !compact && 'sm:p-4 xl:grid-cols-[auto_minmax(0,1fr)_auto] xl:items-center', read ? 'border-border bg-card' : 'border-[#c7e8e3] bg-[#eef9f7]')}>
    <NotificationIcon category={category} />
    <div className="min-w-0 break-words">
      <div className="flex flex-wrap items-center gap-2"><h3 className={cn('font-semibold leading-5', compact && 'text-sm')}>{row.title}</h3>{!read && <span className="inline-flex items-center gap-1 text-xs font-medium text-primary"><span className="size-2 rounded-full bg-primary" aria-hidden="true" />Unread</span>}</div>
      <p className={cn('mt-1 leading-6 text-muted-foreground', compact ? 'text-xs' : 'text-sm')}>{row.message}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label} · <time dateTime={row.createdAt}>{timestamp.format(new Date(row.createdAt))} IST</time></p>
    </div>
    <div className="col-start-2 flex flex-wrap items-center gap-2 xl:col-auto">{href && (compact ? <DialogClose asChild><Button asChild size="sm" variant="outline"><Link prefetch={false} href={href}>View record</Link></Button></DialogClose> : <Button asChild size="sm" variant="outline"><Link prefetch={false} href={href}>View record</Link></Button>)}{!compact && !href && row.linkedEntity && <span className="text-xs text-muted-foreground">Record access limited to authorized roles</span>}{!compact && canUseInbox(inbox.user, 'GET /notifications/:id') && <DeliveryStatusDialog user={inbox.user} row={row} />}{canUseInbox(inbox.user, 'PATCH /notifications/:id') && <Button size="sm" variant="outline" disabled={inbox.busy} onClick={() => void inbox.mark(row, !read)} aria-label={`${read ? 'Mark unread' : 'Mark as read'}: ${row.title}`}>{read ? <Mail /> : <MailOpen />}{read ? 'Mark unread' : 'Mark as read'}</Button>}</div>
  </article>;
}
function Feedback({ inbox }: { inbox: Inbox }) {
  return inbox.feedback ? <p role={inbox.feedback.error ? 'alert' : 'status'} className={cn('rounded-lg p-3 text-sm', inbox.feedback.error ? 'bg-danger-surface text-danger' : 'bg-success-surface text-success')}>{inbox.feedback.text}</p> : null;
}
function Count({ unread }: { unread: number | undefined }) {
  return <Badge tone={unread ? 'success' : 'neutral'} aria-live="polite">{unread === undefined ? 'Unread count unavailable' : `${unread} unread`}</Badge>;
}

export function NotificationHeaderLive() {
  const inbox = useLiveNotifications();
  if (!inbox) return <Button variant="ghost" size="icon" disabled aria-label="Notifications unavailable"><Bell /></Button>;
  const unread = inbox.summary.data?.unreadCount;
  return <Dialog onOpenChange={open => { if (open) inbox.refresh(); }}>
    <DialogTrigger asChild><Button variant="ghost" size="icon" className="relative" aria-label={unread === undefined ? 'Notifications, unread count unavailable' : `Notifications, ${unread} unread`}><Bell aria-hidden="true" />{unread !== undefined && unread > 0 && <span className="absolute top-1 right-0 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[10px] font-bold leading-4 text-white" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}</Button></DialogTrigger>
    <DialogContent className="max-w-xl"><DialogTitle>Notifications</DialogTitle><DialogDescription>Your own notification history, including recorded demo deliveries.</DialogDescription>
      <div className="mt-4 flex items-center justify-between gap-2"><Count unread={unread} /><span className="text-xs text-muted-foreground">Latest 3</span></div>
      <div className="mt-3 space-y-2"><Feedback inbox={inbox} />{inbox.summary.error ? <ErrorState description={inbox.summary.error} onRetry={inbox.refresh} /> : !inbox.summary.data ? <LoadingState label="Loading notifications…" /> : inbox.summary.data.data.length ? inbox.summary.data.data.slice(0, 3).map(row => <Notice row={row} key={row.id} compact inbox={inbox} />) : <EmptyState title="No notifications yet" description="New inbox notifications will appear here." />}</div>
      <DialogClose asChild><Button asChild className="mt-4 w-full"><Link href="/notifications">Open notification inbox</Link></Button></DialogClose>
    </DialogContent>
  </Dialog>;
}
function InboxView({ inbox }: { inbox: Inbox }) {
  const { query, page, summary, busy, connected } = inbox;
  const [search, setSearch] = useState(query.search), [type, setType] = useState(query.type), [filterError, setFilterError] = useState('');
  const unread = summary.data?.unreadCount, total = summary.data?.meta.total;
  const read = total === undefined || unread === undefined ? undefined : total - unread;
  const tabs = [{ id: 'all', title: 'All notifications', count: total, icon: Bell }, { id: 'unread', title: 'Unread', count: unread, icon: Mail }, { id: 'read', title: 'Read', count: read, icon: MailOpen }] as const;
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { ...query, page: 1, search: search.trim(), type };
    if (!inboxQueryString(next)) { setFilterError('Enter a valid search of up to 120 characters.'); return; }
    setFilterError(''); inbox.setQuery(next);
  }
  function changeFilter(filter: InboxFilter) { inbox.setQuery({ ...query, filter, page: 1 }); }
  return <>
    <PageHeader title="Notifications" description="Stay up to date with activity in your permitted workspace." icon={Bell} actions={<><Count unread={unread} />{canUseInbox(inbox.user, 'POST /notifications/read-all') && <ConfirmDialog trigger={<Button variant="outline" disabled={!unread || busy}><CheckCheck />Mark all as read</Button>} title="Mark all notifications as read?" description="This marks all currently unread inbox notifications for your account, including those outside the selected filter. External deliveries are unchanged." confirmLabel="Mark all as read" onConfirm={() => void inbox.markAll()} />}<Button variant="outline" size="icon" aria-label="Refresh notifications" disabled={busy} onClick={inbox.refresh}><RefreshCw /></Button></>} />
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className={cn('size-2 rounded-full', connected ? 'bg-primary' : 'bg-muted-foreground')} aria-hidden="true" />{connected ? 'Live updates connected' : 'Periodic refresh · real-time connection unavailable'}<span>·</span><span>When demo mode is enabled, simulated email and SMS appear after processing; open Delivery status to distinguish simulation from provider acceptance.</span></div>
    <nav aria-label="Notification filters" className="grid min-w-0 grid-cols-3 gap-1.5 rounded-xl border border-border bg-card p-2 sm:gap-2">
      {tabs.map(tab => <button key={tab.id} type="button" aria-pressed={query.filter === tab.id} disabled={busy} onClick={() => changeFilter(tab.id)} className={cn('flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold sm:flex-row sm:justify-between sm:gap-2 sm:px-3 sm:py-3 sm:text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60', query.filter === tab.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}><span className="flex min-w-0 items-center gap-2"><tab.icon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{tab.id === 'all' ? <><span className="sm:hidden">All</span><span className="hidden sm:inline">All notifications</span></> : tab.title}</span><span className={cn('rounded-full px-2 py-0.5 text-xs tabular-nums', query.filter === tab.id ? 'bg-white/20' : 'bg-muted text-foreground')}>{tab.count ?? '—'}</span></button>)}
    </nav>
    <Card><CardHeader><div><CardTitle>Notification history</CardTitle><p className="mt-1 text-xs text-muted-foreground">Review messages by event type or read status.</p></div><Badge>Inbox</Badge></CardHeader><CardContent className="space-y-4">
      <form onSubmit={apply} className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,13rem)_auto_auto]">
        <div className="min-w-0 space-y-1.5"><Label htmlFor="live-notice-search">Search notifications</Label><div className="relative"><Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" aria-hidden="true" /><Input id="live-notice-search" type="search" value={search} onChange={e => setSearch(e.target.value)} disabled={busy} maxLength={120} placeholder="Search title or message…" className="pl-9" /></div></div>
        <div className="min-w-0 space-y-1.5"><Label htmlFor="live-notice-type">Event type</Label><Select id="live-notice-type" value={type} onChange={e => setType(e.target.value)} disabled={busy}><option value="">All event types</option>{Object.entries(notificationTypes).map(([id, entry]) => <option key={id} value={id}>{entry[0]}</option>)}</Select></div>
        <Button type="submit" disabled={busy}>Apply filters</Button><Button variant="outline" disabled={busy} onClick={() => { setSearch(''); setType(''); setFilterError(''); inbox.setQuery({ ...inboxDefault }); }}>Reset</Button>
      </form>
      {filterError && <p role="alert" className="text-sm text-destructive">{filterError}</p>}<Feedback inbox={inbox} />
      {page.error ? <ErrorState description={page.error} onRetry={inbox.refresh} /> : !page.data || query.page > Math.max(1, page.data.meta.totalPages) ? <LoadingState label="Loading notifications…" /> : <>{page.data.data.length ? <div className="space-y-2" aria-label="Notification messages">{page.data.data.map(row => <Notice row={row} key={row.id} inbox={inbox} />)}</div> : <EmptyState title={query.filter === 'unread' ? 'No matching unread notifications' : 'No notifications found'} description="There are no messages matching this view. Try another filter." />}{!busy && <Pagination page={query.page} pageSize={20} total={page.data.meta.total} onPageChange={next => inbox.setQuery({ ...query, page: next })} />}</>}
    </CardContent></Card>
  </>;
}
export function LiveNotificationWorkspace() {
  const inbox = useLiveNotifications();
  return inbox && canUseInbox(inbox.user) ? <InboxView inbox={inbox} /> : <ErrorState title="Notifications unavailable" description="Your verified account does not have inbox access." />;
}
