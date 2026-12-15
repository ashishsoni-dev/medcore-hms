'use client';

import type { CurrentUser, Notification, NotificationDetail } from '@medcore/types';
import { useLayoutEffect, useRef, useState } from 'react';
import { authClient, authErrorMessage, AuthClientError, onAuthChanged } from '../../lib/auth-client';
import { createInboxRefresh } from '../../lib/inbox-refresh';
import { deliveryPresentation } from '../../lib/notification-wire';
import { ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../ui/dialog';

const timestamp = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const channelLabels = { IN_APP: 'In-app', EMAIL: 'Email', SMS: 'SMS' } as const;

function DeliveryStatusPanel({ user, row }: { user: CurrentUser; row: Notification }) {
  const [data, setData] = useState<NotificationDetail | null>(null);
  const [error, setError] = useState('');
  const readerRef = useRef<ReturnType<typeof createInboxRefresh<NotificationDetail>> | null>(null);
  useLayoutEffect(() => {
    setData(null); setError('');
    const reader = createInboxRefresh({
      read: () => authClient().notificationDetail(user, row),
      received: detail => { setData(detail); setError(''); },
      failed: failure => {
        setData(null); setError(authErrorMessage(failure));
        return failure instanceof AuthClientError && failure.status === 429 ? (failure.retryAfterSeconds ?? 60) * 1000 : 30000;
      },
    });
    readerRef.current = reader;
    function suspend() { reader.stop(); setData(null); setError(''); }
    function visibility() { if (document.visibilityState === 'hidden') suspend(); }
    const unsubscribe = onAuthChanged(suspend);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', suspend);
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') reader.refresh(); }, 30000);
    if (document.visibilityState !== 'hidden') reader.refresh();
    return () => {
      reader.stop(); unsubscribe(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', suspend); window.clearInterval(timer);
      readerRef.current = null;
    };
  }, [user, row]);
  const refresh = () => readerRef.current?.refresh();
  return <div className="mt-4 space-y-3">
    {error ? <ErrorState description={error} onRetry={refresh} /> : !data ? <LoadingState label="Loading delivery status…" /> : <>
      <div className="rounded-xl border border-border p-3"><h3 className="font-semibold break-words">{data.notification.title}</h3><p className="mt-1 text-sm text-muted-foreground break-words">{data.notification.message}</p></div>
      <ul className="space-y-2" aria-label="Recorded delivery channels">
        {data.deliveries.map(d => { const status = deliveryPresentation(d); return <li key={d.channel} className="rounded-xl border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{channelLabels[d.channel]}</span><Badge tone={status.tone}>{status.label}</Badge></div>
          <p className="mt-2 text-sm text-muted-foreground">{status.description}</p>
          <p className="mt-1 text-xs text-muted-foreground">Attempts: {d.attempts}{d.sentAt && <> · <time dateTime={d.sentAt}>{timestamp.format(new Date(d.sentAt))} IST</time></>}</p>
        </li>; })}
      </ul>
      <Button variant="outline" onClick={refresh}>Refresh delivery status</Button>
    </>}
    <p className="text-xs text-muted-foreground">Only recorded channels are shown. Simulated delivery means no real email or SMS was sent.</p>
  </div>;
}

export function DeliveryStatusDialog({ user, row }: { user: CurrentUser; row: Notification }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="sm" variant="outline">Delivery status</Button></DialogTrigger>
    <DialogContent><DialogTitle>Notification delivery</DialogTitle><DialogDescription>Recorded status of this notification’s delivery channels.</DialogDescription>
      {open && <DeliveryStatusPanel user={user} row={row} />}
    </DialogContent>
  </Dialog>;
}
