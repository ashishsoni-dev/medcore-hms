import { AlertCircle, Inbox } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../../lib/utils';

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-pulse rounded-md bg-muted motion-reduce:animate-none',
        className,
      )}
    />
  );
}

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-48 space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-primary animate-pulse motion-reduce:animate-none"
        />
        {label}
      </p>
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-4/5" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}

export function EmptyState({
  title = 'No results found',
  description = 'Try a different search or filter.',
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-accent text-primary">
        <Inbox className="size-6" aria-hidden="true" />
      </span>
      <p className="font-semibold">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

export function ErrorState({
  title = 'Unable to load data',
  description = 'Please try again.',
  onRetry,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-rose-200 bg-danger-surface/60 p-4"
    >
      <p className="flex items-center gap-2 font-semibold text-danger">
        <AlertCircle className="size-4" aria-hidden="true" />
        {title}
      </p>
      <p className="text-sm text-muted-foreground">{description}</p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
