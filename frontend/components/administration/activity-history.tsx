'use client';

import { useLayoutEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AuditEntry, CurrentUser } from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  type AuditPage,
} from '../../lib/auth-client';
import { createWorkspaceReads } from '../../lib/workspace-reads';
import { Card } from '../ui/card';
import { Button } from '../ui/button';
import { Input, Label } from '../ui/input';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { LoadingState, EmptyState } from '../shared/states';

function eventLabel(action: AuditEntry['action']) {
  const text = action.toLowerCase().replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function timestamp(value: string) {
  return (
    new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(value)) + ' UTC'
  );
}
const columns: DataColumn<AuditEntry>[] = [
  {
    key: 'event',
    header: 'Event',
    cell: (row) => (
      <div>
        <strong className="font-medium">{eventLabel(row.action)}</strong>
        <p className="text-xs text-muted-foreground">{row.entityType}</p>
      </div>
    ),
  },
  {
    key: 'actor',
    header: 'Actor',
    cell: (row) => row.actorName ?? 'Recorded account',
  },
  {
    key: 'timestamp',
    header: 'Timestamp (UTC)',
    cell: (row) => timestamp(row.timestamp),
  },
];
export function ActivityHistory({
  user,
  hospitalId,
}: {
  user: CurrentUser;
  hospitalId: string;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [query, setQuery] = useState({ page: 1, from: '', to: '' });
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<AuditPage | null>(null);
  const [error, setError] = useState('');
  const [directoryReads] = useState(() => createWorkspaceReads<AuditPage>());
  useLayoutEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    void directoryReads
      .run(JSON.stringify([user.id, hospitalId, query, version]), () =>
        authClient().auditEntries(
          user.id,
          hospitalId,
          query.page,
          query.from,
          query.to,
        ),
      )
      .then((data) => {
        if (!live) return;
        if (data.page > Math.max(1, data.totalPages)) {
          setQuery((current) => ({
            ...current,
            page: Math.max(1, data.totalPages),
          }));
          return;
        }
        setResult(data);
      })
      .catch((failure) => {
        if (live) setError(authErrorMessage(failure));
      });
    return () => {
      live = false;
    };
  }, [user.id, hospitalId, query, version, directoryReads]);
  const invalidRange = !!(from && to && from > to);
  return (
    <Card className="adm-panel">
      <div className="space-y-4">
        <div className="adm-panel-heading">
          <div>
            <h2>Administrative activity</h2>
            <p>
              Recorded hospital, department, staff and doctor profile changes.
              Read only.
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => setVersion((value) => value + 1)}
          >
            <RefreshCw />
            Refresh
          </Button>
        </div>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalidRange) setQuery({ page: 1, from, to });
          }}
        >
          <div>
            <Label htmlFor="activity-from">From (UTC)</Label>
            <Input
              id="activity-from"
              type="date"
              min="1000-01-01"
              max={to || '9999-12-31'}
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="activity-to">To (UTC)</Label>
            <Input
              id="activity-to"
              type="date"
              min={from || '1000-01-01'}
              max="9999-12-31"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <Button type="submit" variant="outline" disabled={invalidRange}>
            Apply filters
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setFrom('');
              setTo('');
              setQuery({ page: 1, from: '', to: '' });
            }}
          >
            Clear filters
          </Button>
        </form>
        {invalidRange && (
          <p role="alert" className="text-sm text-destructive">
            Choose an end date on or after the start date.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {result ? (
          <>
            {result.items.length === 0 ? (
              <EmptyState
                title="No activity found"
                description="There are no recorded administrative events for this date range."
              />
            ) : (
              <>
                <div className="adm-table">
                  <DataTable
                    rows={result.items}
                    columns={columns}
                    rowKey={(row) => row.id}
                    caption="Administrative activity"
                  />
                </div>
                <div className="adm-record-cards">
                  {result.items.map((row) => (
                    <article key={row.id} className="adm-record-card">
                      <div className="adm-record-card-head">
                        <div>
                          <strong>{eventLabel(row.action)}</strong>
                          <small>{row.entityType}</small>
                        </div>
                      </div>
                      <dl>
                        <div>
                          <dt>Actor</dt>
                          <dd>{row.actorName ?? 'Recorded account'}</dd>
                        </div>
                        <div>
                          <dt>Timestamp (UTC)</dt>
                          <dd>{timestamp(row.timestamp)}</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>
              </>
            )}
            <Pagination
              page={result.page}
              pageSize={20}
              total={result.total}
              onPageChange={(page) =>
                setQuery((current) => ({ ...current, page }))
              }
            />
          </>
        ) : (
          !error && <LoadingState label="Loading administrative activity…" />
        )}
        <p className="text-xs text-muted-foreground">
          Actor names reflect current account names. Dates include both selected
          UTC calendar days.
        </p>
      </div>
    </Card>
  );
}
