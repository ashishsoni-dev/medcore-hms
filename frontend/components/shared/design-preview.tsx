'use client';

import { useState, type FormEvent } from 'react';
import {
  Building2,
  ClipboardCheck,
  Layers,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from './app-shell';
import { PageHeader, StatCard } from './page-header';
import {
  DataTable,
  Pagination,
  SearchField,
  type DataColumn,
} from './data-table';
import { ConfirmDialog } from './confirm-dialog';
import { EmptyState, ErrorState, LoadingState } from './states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';
import { Input, Label, Select } from '../ui/input';

// All records here are fictional visual fixtures, not data fetched from PostgreSQL.
// Step 7 replaces the temporary public-root preview with the approved homepage.
type DepartmentFixture = {
  id: string;
  name: string;
  code: string;
  status: 'Active' | 'Inactive';
};
const departments: DepartmentFixture[] = [
  {
    id: 'preview-1',
    name: 'General Medicine',
    code: 'DEMO-01',
    status: 'Active',
  },
  { id: 'preview-2', name: 'Cardiology', code: 'DEMO-02', status: 'Active' },
  { id: 'preview-3', name: 'Orthopedics', code: 'DEMO-03', status: 'Active' },
  { id: 'preview-4', name: 'Dermatology', code: 'DEMO-04', status: 'Inactive' },
  { id: 'preview-5', name: 'Pediatrics', code: 'DEMO-05', status: 'Active' },
  { id: 'preview-6', name: 'Radiology', code: 'DEMO-06', status: 'Inactive' },
];
const columns: DataColumn<DepartmentFixture>[] = [
  {
    key: 'name',
    header: 'Department',
    cell: (row) => <span className="font-semibold">{row.name}</span>,
  },
  { key: 'code', header: 'Reference', cell: (row) => row.code },
  {
    key: 'status',
    header: 'Status',
    cell: (row) => (
      <Badge tone={row.status === 'Active' ? 'success' : 'neutral'}>
        {row.status}
      </Badge>
    ),
  },
];

export function DesignPreview() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [state, setState] = useState<'empty' | 'loading' | 'error'>('empty');
  const filtered = departments.filter(
    (department) =>
      department.name.toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === 'all' || department.status === filter),
  );
  const pageSize = 4;
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  const reset = () => {
    setQuery('');
    setFilter('all');
    setPage(1);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) return;
    setDialogOpen(false);
    setName('');
    toast.success('Preview form submitted', {
      description: 'No record was created or saved.',
    });
  };
  return (
    <AppShell
      user={{ name: 'Preview Admin', role: 'HOSPITAL_ADMIN' }}
      hospitalName="MedCore Demo Hospital"
      currentPath="/dashboard"
      preview
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3">
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge tone="info">Phase 1 · UI preview</Badge> Fictional fixtures
          only. Authentication and live records are not connected.
        </p>
      </div>
      <PageHeader
        title="Design system"
        description="Reusable Teal Mint components for MedCore HMS."
        icon={Layers}
        actions={
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Button>
                <Plus /> Preview form
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogTitle>Department form</DialogTitle>
              <DialogDescription>
                Visual preview only. Nothing is saved.
              </DialogDescription>
              <form onSubmit={submit} className="mt-5">
                <Label htmlFor="preview-department">Department name</Label>
                <Input
                  id="preview-department"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Enter a department name"
                />
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <Button type="submit" disabled={!name.trim()}>
                    Submit preview
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        }
      />
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={Building2}
          label="Example hospitals"
          value="2"
          detail="Visual fixture"
        />
        <StatCard
          icon={Layers}
          label="Example departments"
          value="6"
          tone="blue"
          detail="Visual fixture"
        />
        <StatCard
          icon={ShieldCheck}
          label="System roles"
          value="9"
          tone="green"
          detail="Shared role contract"
        />
        <StatCard
          icon={ClipboardCheck}
          label="Base application pages"
          value="18"
          tone="violet"
          detail="Approved blueprint"
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Department directory</CardTitle>
          <Badge tone="neutral">Preview data</Badge>
        </CardHeader>
        <CardContent>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <SearchField
              label="Search example departments"
              placeholder="Search departments…"
              value={query}
              onChange={(value) => {
                setQuery(value);
                setPage(1);
              }}
            />
            <Select
              aria-label="Filter by status"
              className="sm:w-40"
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">All statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </Select>
            <ConfirmDialog
              trigger={<Button variant="outline">Reset filters</Button>}
              title="Reset preview filters?"
              description="This will clear the search and selected status. It will not affect any stored data."
              confirmLabel="Reset"
              onConfirm={() => {
                reset();
                toast.success('Preview filters reset');
              }}
            />
          </div>
          <DataTable
            rows={visible}
            columns={columns}
            rowKey={(row) => row.id}
            caption="Fictional department directory"
          />
          <Pagination
            page={page}
            pageSize={pageSize}
            total={filtered.length}
            onPageChange={setPage}
          />
        </CardContent>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Status indicators</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Badge tone="success">Verified</Badge>
            <Badge tone="info">Scheduled</Badge>
            <Badge tone="warning">Pending</Badge>
            <Badge tone="danger">Rejected</Badge>
            <Badge>Inactive</Badge>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Component states</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              className="flex flex-wrap gap-2"
              aria-label="Preview component state"
            >
              {(['empty', 'loading', 'error'] as const).map((value) => (
                <Button
                  key={value}
                  variant={state === value ? 'secondary' : 'outline'}
                  size="sm"
                  aria-pressed={state === value}
                  onClick={() => setState(value)}
                  className="capitalize"
                >
                  {value}
                </Button>
              ))}
            </div>
            {state === 'empty' ? (
              <EmptyState />
            ) : state === 'loading' ? (
              <LoadingState />
            ) : (
              <ErrorState
                description="Simulated error for component verification."
                onRetry={() => setState('empty')}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
