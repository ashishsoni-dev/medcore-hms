'use client';

import { useLinkStatus } from 'next/link';
import { cn } from '../../lib/utils';

/** Must be a descendant of a Next Link. No timers or manual router state. */
export function NavigationPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  // Reserve the same space before and during navigation so links do not jump.
  return (
    <span
      className={cn(
        'inline-flex size-3 shrink-0 items-center justify-center align-middle',
        className,
      )}
    >
      {pending && (
        <span
          role="status"
          data-medcore-navigation-pending=""
          className="inline-flex items-center"
        >
          <span className="sr-only">Opening page…</span>
          <span
            aria-hidden="true"
            className="size-2 rounded-full bg-current animate-pulse motion-reduce:animate-none"
          />
        </span>
      )}
    </span>
  );
}
