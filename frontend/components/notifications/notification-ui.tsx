'use client';

import type { Role } from '@medcore/types';
import {
  ArrowUpRight,
  Bell,
  Building2,
  CalendarDays,
  ClipboardList,
  FlaskConical,
  BedDouble,
  Pill,
  Receipt,
} from 'lucide-react';
import Link from 'next/link';
import { dateLabel } from '../../constants/clinical-preview';
import {
  notificationHref,
  type NotificationCategory,
  type PreviewNotification,
} from '../../constants/notification-preview';
import { useNotificationPreview } from '../../lib/notification-preview-store';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';

const styles = {
  Appointments: { icon: CalendarDays, color: 'bg-accent text-primary' },
  Clinical: { icon: ClipboardList, color: 'bg-info-surface text-info' },
  Laboratory: { icon: FlaskConical, color: 'bg-violet-100 text-violet-800' },
  Pharmacy: { icon: Pill, color: 'bg-warning-surface text-warning' },
  Billing: { icon: Receipt, color: 'bg-info-surface text-info' },
  Administration: { icon: Building2, color: 'bg-muted text-muted-foreground' },
  'Ward care': { icon: BedDouble, color: 'bg-success-surface text-success' },
} satisfies Record<NotificationCategory, { icon: typeof Bell; color: string }>;

export function NotificationIcon({
  category,
}: {
  category: NotificationCategory;
}) {
  const { icon: Icon, color } = styles[category];
  return (
    <span
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-xl',
        color,
      )}
    >
      <Icon className="size-5" aria-hidden="true" />
    </span>
  );
}

export function notificationDate(n: PreviewNotification) {
  return `${n.dateKind} · ${dateLabel(n.date)}${n.time ? ` · ${n.time} IST` : ' · Time not specified'}`;
}

export function NotificationHeaderPreview({ role }: { role: Role }) {
  const { messages, read, unread, mark } = useNotificationPreview(role);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={`Notifications, ${unread} unread in preview`}
        >
          <Bell aria-hidden="true" />
          {unread > 0 && (
            <span
              className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[10px] font-bold leading-4 text-white"
              aria-hidden="true"
            >
              {unread}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogTitle>Notifications</DialogTitle>
        <DialogDescription>
          Fictional inbox for your selected role. No external messages have been
          sent.
        </DialogDescription>
        <div className="mt-4 flex items-center justify-between gap-2">
          <Badge tone={unread ? 'info' : 'neutral'}>{unread} unread</Badge>
          <span className="text-xs text-muted-foreground">Latest 3</span>
        </div>
        <div className="mt-3 divide-y divide-border">
          {messages.slice(0, 3).map((n) => {
            const href = notificationHref(role, n.id);
            return (
              <article
                key={n.id}
                className="flex min-w-0 items-start gap-3 py-4"
              >
                <NotificationIcon category={n.category} />
                <div className="min-w-0 flex-1 break-words">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold">{n.title}</p>
                    {!read.has(n.id) && <Badge tone="info">Unread</Badge>}
                  </div>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {n.description}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {notificationDate(n)}
                  </p>
                  {href && (
                    <DialogClose asChild>
                      <Link
                        className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary underline-offset-4 hover:underline"
                        href={href}
                        onClick={() => mark(n.id, true)}
                      >
                        {n.target!.label}
                        <ArrowUpRight className="size-3" aria-hidden="true" />
                      </Link>
                    </DialogClose>
                  )}
                </div>
              </article>
            );
          })}
          {!messages.length && (
            <p className="py-5 text-sm text-muted-foreground">
              No notifications in this preview.
            </p>
          )}
        </div>
        <DialogClose asChild>
          <Button asChild className="mt-2 w-full">
            <Link href={`/notifications?preview=${role}`}>
              Open notification inbox
            </Link>
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
