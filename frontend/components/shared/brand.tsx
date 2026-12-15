import { HeartPulse } from 'lucide-react';
import { cn } from '../../lib/utils';

export function Brand({ dark = false }: { dark?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span
        className="grid size-10 shrink-0 place-items-center rounded-xl bg-linear-to-br from-[#20c7bd] to-[#007e78] text-white shadow-sm"
        aria-hidden="true"
      >
        <HeartPulse className="size-6" strokeWidth={2.5} />
      </span>
      <div className="min-w-0">
        <p
          className={cn(
            'truncate text-lg font-bold tracking-tight',
            dark ? 'text-white' : 'text-foreground',
          )}
        >
          MedCore HMS
        </p>
        <p
          className={cn(
            'truncate text-[10px] font-medium',
            dark ? 'text-teal-100' : 'text-muted-foreground',
          )}
        >
          Hospital Management System
        </p>
      </div>
    </div>
  );
}
