import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConfirmDialog } from '../../components/shared/confirm-dialog';
import { DataTable, Pagination, SearchField } from '../../components/shared/data-table';
import { ErrorState } from '../../components/shared/states';
import { Button } from '../../components/ui/button';

afterEach(cleanup);

test('pagination exposes only possible page changes and search preserves literal text', () => {
  const changePage = vi.fn();
  const changeSearch = vi.fn();
  const ui = (page: number, total: number) => <>
    <SearchField label="Search patients" value="" onChange={changeSearch} />
    <Pagination page={page} pageSize={10} total={total} onPageChange={changePage} />
  </>;
  const { rerender } = render(ui(1, 11));
  const prev = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Previous page' });
  const next = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' });
  expect(prev().disabled).toBe(true);
  expect(next().disabled).toBe(false);
  fireEvent.click(prev());
  expect(changePage).not.toHaveBeenCalled();
  fireEvent.click(next());
  expect(changePage).toHaveBeenCalledExactlyOnceWith(2);
  rerender(ui(2, 11));
  expect(next().disabled).toBe(true);
  expect(prev().disabled).toBe(false);
  expect(screen.getByText('Showing 11–11 of 11')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search patients' }), { target: { value: 'A_%' } });
  expect(changeSearch).toHaveBeenCalledExactlyOnceWith('A_%');
  rerender(ui(1, 0));
  expect(prev().disabled).toBe(true);
  expect(next().disabled).toBe(true);
  expect(screen.getByText('Showing 0–0 of 0')).toBeTruthy();
});

test('table renders text literally and replaces stale rows with the empty state', () => {
  const text = '<img src=x onerror=alert(1)>';
  const columns = [{ key: 'name', header: 'Name', cell: (row: { id: string; name: string }) => row.name }];
  const { rerender } = render(<DataTable rows={[{ id: 'demo', name: text }]} columns={columns} rowKey={(row) => row.id} caption="Fictional patients" />);
  const table = screen.getByRole('table', { name: 'Fictional patients' });
  expect(within(table).getByRole('cell', { name: text }).textContent).toBe(text);
  expect(table.querySelector('img')).toBeNull();
  rerender(<DataTable rows={[]} columns={columns} rowKey={(row) => row.id} caption="Fictional patients" />);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText('No results found')).toBeTruthy();
  expect(screen.queryByText(text)).toBeNull();
});

test('error state exposes explicit retry only when a callback exists', () => {
  const retry = vi.fn();
  const { rerender } = render(<ErrorState />);
  expect(screen.getByRole('alert').textContent).toContain('Unable to load data');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  rerender(<ErrorState onRetry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test('destructive confirmation cancels without mutation and acts only on confirmation', async () => {
  const confirm = vi.fn();
  render(<ConfirmDialog trigger={<Button>Archive</Button>} title="Archive fictional record?" description="Review before continuing." destructive confirmLabel="Confirm archive" onConfirm={confirm} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Archive fictional record?' });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  const reopened = await screen.findByRole('alertdialog', { name: 'Archive fictional record?' });
  fireEvent.click(within(reopened).getByRole('button', { name: 'Confirm archive' }));
  expect(confirm).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});
