import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Card, CardContent } from '../ui/card';

export function PageHeader({
  title,
  description,
  icon: Icon,
  actions,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
            <Icon className="size-6" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
            {title}
          </h1>
          {description && (
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {description}
            </p>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}

const statColors = {
  teal: 'bg-accent text-primary',
  blue: 'bg-info-surface text-info',
  green: 'bg-success-surface text-success',
  gold: 'bg-warning-surface text-warning',
  violet: 'bg-violet-100 text-violet-800',
};

export function StatCard({
  label,
  value,
  icon: Icon,
  tone = 'teal',
  detail,
}: {
  label: string;
  value: string | number;
  icon: LucideIcon;
  tone?: keyof typeof statColors;
  detail?: string;
}) {
  return (
    <Card>
      <CardContent className="flex min-h-32 flex-col items-start justify-between gap-2">
        <span
          className={cn(
            'grid size-10 place-items-center rounded-xl',
            statColors[tone],
          )}
        >
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <div>
          <p className="text-2xl font-bold tracking-tight tabular-nums">
            {value}
          </p>
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          {detail && (
            <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
