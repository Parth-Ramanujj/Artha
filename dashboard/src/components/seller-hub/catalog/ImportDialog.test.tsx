import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../../i18n';
import { ToastProvider } from '../../Toast';
import { CopyAgainDialog, FirstProducts, RemoveExamples } from './FirstProducts';
import type { CopyResult, ImportResult } from './form/types';
import { ImportDialog } from './ImportDialog';

let calls: { path: string; method: string; body: unknown }[];
let columns: (string | null)[];
let result: ImportResult;
let copied: CopyResult;
let examples: number;
let sessions: { id: string; name: string; phone?: string }[];
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  calls = [];
  columns = ['sku', 'pricePaise', null];
  result = { rows: 3, updated: 1, unchanged: 0, created: 0, unknown: [], errors: [] };
  copied = { copied: 2, updated: 0, photosComing: 1, skipped: [] };
  examples = 0;
  sessions = [{ id: 'w1', name: 'Shop', phone: '919800000000' }];
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (input.endsWith('/sessions')) return json(sessions);
    const path = input.split('/seller-hub/products')[1];
    const method = init?.method ?? 'GET';
    if (path === '/fields')
      return json({
        items: [
          { key: 'sku', level: 'sku', label: 'SKU', type: 'text', max: 80, required: true },
          { key: 'name', level: 'product', label: 'Product name', type: 'text', max: 120, required: true },
          { key: 'pricePaise', level: 'sku', label: 'Selling price', type: 'money', max: 1e9 },
        ],
      });
    if (method === 'GET') return json({ total: examples });
    const { body } = init!;
    calls.push({
      path,
      method,
      body: body instanceof FormData ? body.get('columns') : body ? JSON.parse(String(body)) : null,
    });
    if (path === '/import/preview')
      return json({ headings: ['Code', 'Rate', 'Remark'], columns, rows: [['K-M', '1180', 'x']], total: 3 });
    if (path.startsWith('/import')) return json(result);
    if (path === '/copy') return json(copied, 201);
    if (method === 'DELETE') {
      examples = 0;
      return json({ removed: 19, kept: 1 });
    }
    return json({ added: 20 }, 201);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show(content: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const refreshed = vi.spyOn(client, 'invalidateQueries');
  const { container } = render(
    <QueryClientProvider client={client}>
      <ToastProvider>{content}</ToastProvider>
    </QueryClientProvider>,
  );
  return { container, refreshed };
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const choose = (container: HTMLElement, file = new File(['x'], 'rates.xlsx')) =>
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });

it('imports with the columns the person chose, and lists every row that was not saved', async () => {
  columns = [null, 'pricePaise', null];
  result = {
    rows: 3,
    updated: 1,
    unchanged: 0,
    created: 0,
    unknown: [{ row: 4, sku: 'K-XL' }],
    errors: [{ row: 3, column: 'Rate', message: 'Selling price must be a number' }],
  };
  const { container, refreshed } = show(<ImportDialog onClose={() => undefined} />);
  choose(container);
  expect((await screen.findByRole('alert')).textContent).toBe('Choose the column of: SKU');
  expect(button('Import now').disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('What is in the column Code'), { target: { value: 'sku' } });
  fireEvent.click(button('Import now'));
  const table = within(await screen.findByRole('region', { name: 'Errors' }));
  expect(
    table
      .getAllByRole('row')
      .slice(1)
      .map(r => r.textContent),
  ).toEqual(['3RateSelling price must be a number', '4SKUK-XL is not in the catalog']);
  expect(calls[1]).toEqual({
    path: '/import?create=false',
    method: 'POST',
    body: JSON.stringify(['sku', 'pricePaise', null]),
  });
  expect(refreshed).toHaveBeenCalledWith({ queryKey: ['seller-hub'] });

  // The new SKU: back, with the box ticked. New products need a name, which this file does not have.
  fireEvent.click(button('Back to the columns'));
  fireEvent.click(await screen.findByLabelText('Also add products whose SKU is not in the catalog yet'));
  expect(screen.getByRole('alert').textContent).toBe('Choose the column of: Product name');
  fireEvent.change(screen.getByLabelText('What is in the column Remark'), { target: { value: 'name' } });
  fireEvent.click(button('Import now'));
  await waitFor(() => expect(calls.at(-1)!.path).toBe('/import?create=true'));
});

it('does not upload a file that is too large', () => {
  const { container } = show(<ImportDialog onClose={() => undefined} />);
  const file = new File(['x'], 'big.csv');
  Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });
  choose(container, file);
  expect(screen.getByText('The file is over 10 MB. Split it.')).toBeTruthy();
  expect(calls).toEqual([]);
});

it('copies from the chosen WhatsApp number, and shows what was skipped before the catalog opens', async () => {
  copied = {
    copied: 1,
    updated: 0,
    photosComing: 0,
    skipped: [{ sku: 'A', name: 'Mug', reason: 'Already in your catalog' }],
  };
  const { refreshed } = show(<FirstProducts onAdd={() => undefined} onImport={() => undefined} />);
  expect(button('Copy from WhatsApp').disabled).toBe(true);
  await screen.findByRole('option', { name: 'Shop (+919800000000)' });
  fireEvent.change(screen.getByLabelText('WhatsApp number'), { target: { value: 'w1' } });
  fireEvent.click(button('Copy from WhatsApp'));
  expect(await screen.findByText('Already in your catalog')).toBeTruthy();
  expect(calls).toEqual([{ path: '/copy', method: 'POST', body: { from: 'whatsapp', sessionId: 'w1' } }]);
  expect(refreshed).not.toHaveBeenCalled(); // it would close this list
  fireEvent.click(button('Show my products'));
  expect(refreshed).toHaveBeenCalled();
});

it('copies from Shopify without a number, and opens the catalog at once when nothing was skipped', async () => {
  const { refreshed } = show(<FirstProducts onAdd={() => undefined} onImport={() => undefined} />);
  fireEvent.click(button('Copy from Shopify'));
  expect(await screen.findByText('Products copied: 2')).toBeTruthy();
  expect(calls).toEqual([{ path: '/copy', method: 'POST', body: { from: 'shopify' } }]);
  expect(refreshed).toHaveBeenCalled();
});

it('changes products copied before only when that is ticked, and says what stayed as it was', async () => {
  copied = { copied: 0, updated: 3, photosComing: 0, skipped: [{ sku: 'A', name: 'Mug', reason: 'x' }] };
  const { refreshed } = show(<CopyAgainDialog onClose={() => undefined} />);
  const box = screen.getByRole<HTMLInputElement>('checkbox');
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  expect(screen.getByText(/is replaced/)).toBeTruthy();
  fireEvent.click(button('Copy from Shopify'));
  expect(await screen.findByText('Products updated: 3')).toBeTruthy();
  expect(screen.getByRole('cell', { name: 'A' })).toBeTruthy();
  expect(calls).toEqual([{ path: '/copy', method: 'POST', body: { from: 'shopify', updateExisting: true } }]);
  expect(refreshed).toHaveBeenCalled();
});

it('removes the examples, and is not there without them', async () => {
  examples = 20;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  show(<RemoveExamples />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove the examples' }));
  expect(await screen.findByText('Kept, because they are in an order: 1')).toBeTruthy();
  expect(calls).toEqual([{ path: '/examples', method: 'DELETE', body: null }]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the examples' })).toBeNull());
});
