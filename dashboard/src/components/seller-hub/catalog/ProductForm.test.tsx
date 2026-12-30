import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../../i18n';
import { ToastProvider } from '../../Toast';
import type { FormProduct, Version } from './form/types';
import { ProductForm } from './ProductForm';

vi.mock('../photos/ProductPhotos', () => ({
  ProductPhotos: ({ productId }: { productId: string }) => <p>photos of {productId}</p>,
}));
vi.mock('../assist/AiDraft', () => ({
  AiDraft: ({ onApplied, onEdited }: { onApplied: () => void; onEdited: (edited: boolean) => void }) => (
    <>
      <button type="button" onClick={onApplied}>
        apply draft
      </button>
      <button type="button" onClick={() => onEdited(true)}>
        edit draft
      </button>
    </>
  ),
}));

const FIELDS = [
  { key: 'sku', level: 'sku', label: 'SKU', type: 'text', max: 80, required: true },
  { key: 'mrpPaise', level: 'sku', label: 'MRP', type: 'money', max: 1e9 },
  { key: 'pricePaise', level: 'sku', label: 'Selling price', type: 'money', max: 1e9 },
  { key: 'stock', level: 'sku', label: 'Stock (main warehouse)', type: 'number', max: 1e6, required: true },
  { key: 'name', level: 'product', label: 'Product name', type: 'text', max: 120, required: true },
  { key: 'description', level: 'product', label: 'Description', type: 'text', max: 2000, multiline: true },
  { key: 'hsn', level: 'product', label: 'HSN', type: 'text', max: 8 },
  { key: 'material', level: 'product', label: 'Material', type: 'text', max: 200 },
];

/** A small server that keeps one product. */
let product: FormProduct;
let versions: Version[];
let calls: { method: string; path: string; body: unknown }[];
/** Refuses the next change with this. */
let refusal: { status: number; body: object } | null;
/** The answer to a change waits for this. */
let hold: Promise<unknown>;
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status }));

beforeEach(() => {
  product = {
    id: 'p1',
    name: 'Kurti',
    status: 'active',
    description: 'Soft',
    hsn: '6204',
    material: null,
    skus: [
      { id: 's1', sku: 'K-M', mrpPaise: 200000, pricePaise: 118050, stock: 4, stockTotal: 9 },
      { id: 's2', sku: 'K-L', mrpPaise: 200000, pricePaise: 118000, stock: 0, stockTotal: 0 },
    ],
  };
  versions = [];
  calls = [];
  refusal = null;
  hold = Promise.resolve();
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = input.split('/seller-hub/products')[1];
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (path === '/fields') return json({ items: FIELDS });
      if (path.endsWith('/versions')) return json({ items: versions });
      return json(path.startsWith('?') ? { categories: ['Kurtis'] } : product);
    }
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (refusal) {
      const { status, body } = refusal;
      refusal = null;
      return json(body, status);
    }
    if (method === 'DELETE') return hold.then(() => json(null, 204));
    if (path.endsWith('/archive')) product = { ...product, status: 'archived' };
    if (path.endsWith('/restore')) product = { ...product, description: 'Older text' };
    return hold.then(() => json(product));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(productId: string | null = 'p1') {
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ToastProvider>
          <ProductForm productId={productId} onClose={onClose} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText('Product name (required)');
  return onClose;
}
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
const type = (label: string, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });

it('sends only what changed, with money in paise, and closes', async () => {
  const onClose = await open();
  expect(value('Selling price (₹): K-M')).toBe('1180.50');
  expect(saveButton().disabled).toBe(true);
  expect(screen.getByText('9 in all warehouses')).toBeTruthy();
  expect(screen.queryByLabelText('SKU: K-M')).toBeNull(); // a saved SKU is no input
  type('Material', 'Cotton');
  type('Selling price (₹): K-M', '1,099.50');
  press('Save');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(calls).toEqual([
    {
      method: 'PUT',
      path: '/p1',
      body: { fields: { material: 'Cotton' }, skus: [{ id: 's1', fields: { pricePaise: 109950 } }] },
    },
  ]);
});

it('shows each error at its field, moves there, and keeps what was typed', async () => {
  const onClose = await open();
  type('Selling price (₹): K-L', '2500');
  type('HSN', '12');
  refusal = {
    status: 400,
    body: {
      message: 'all of them',
      errors: [
        { sku: null, field: 'hsn', message: 'HSN has 4 to 8 digits' },
        { sku: 'K-L', field: 'pricePaise', message: 'The selling price is above the MRP' },
      ],
    },
  };
  press('Save');
  await screen.findByText('HSN has 4 to 8 digits');
  const price = screen.getByLabelText<HTMLInputElement>('Selling price (₹): K-L');
  expect(document.activeElement).toBe(price); // the first one on the page
  expect(price.value).toBe('2500');
  expect(document.getElementById(price.getAttribute('aria-describedby')!)!.textContent).toBe(
    'The selling price is above the MRP',
  );
  expect(onClose).not.toHaveBeenCalled();
  type('Selling price (₹): K-L', '1500');
  expect(price.getAttribute('aria-invalid')).toBe('false');
  expect(document.activeElement).toBe(price);
});

it('takes no more text while the save runs: the window closes after it', async () => {
  let answer = () => {};
  hold = new Promise<void>(done => (answer = done));
  const onClose = await open();
  type('Material', 'Cotton');
  press('Save');
  await screen.findByRole('button', { name: 'Saving…' });
  type('Material', 'Cotton and silk');
  press('Remove: K-L');
  expect(value('Material')).toBe('Cotton');
  expect(screen.queryByText(/Deleted when you save/)).toBeNull();
  answer();
  await waitFor(() => expect(onClose).toHaveBeenCalled());
});

it.each([
  ['Save', () => type('Material', 'Cotton')],
  ['Delete', () => vi.spyOn(window, 'confirm').mockReturnValue(true)],
])('%s: an answer after the window was closed does not close the next one', async (name, prepare) => {
  let answer = () => {};
  hold = new Promise<void>(done => (answer = done));
  const onClose = await open();
  prepare();
  press(name);
  await waitFor(() => expect(calls).toHaveLength(1));
  cleanup();
  answer();
  await new Promise(done => setTimeout(done, 20));
  expect(onClose).not.toHaveBeenCalled();
});

it('does not send a price that is no number', async () => {
  await open();
  type('Selling price (₹): K-M', '12oo');
  press('Save');
  expect(screen.getByText('Write only a number, such as 1180 or 99.50')).toBeTruthy();
  expect(calls).toEqual([]);
});

it('saves a new product with its SKUs and stays open for the photos', async () => {
  const onClose = await open(null);
  expect(screen.getByText(/Save the product first/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  type('Product name (required)', 'Kurti');
  type('SKU: Row 1', 'K-M');
  press('Add a size or colour');
  expect(document.activeElement).toBe(screen.getByLabelText('SKU: Row 2'));
  type('SKU: Row 2', 'K-L');
  type('Stock (main warehouse): K-L', '7');
  press('Save');
  await screen.findByText('photos of p1');
  expect(calls).toEqual([
    {
      method: 'POST',
      path: '',
      body: {
        fields: { name: 'Kurti' },
        skus: [
          { sku: 'K-M', fields: {} },
          { sku: 'K-L', fields: { stock: 7 } },
        ],
      },
    },
  ]);
  expect(onClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Photos' }));
  expect(saveButton().disabled).toBe(true);
});

it('does not save when a barcode scanner ends with Enter', async () => {
  await open();
  const cell = screen.getByLabelText('MRP (₹): K-M');
  expect(fireEvent.keyDown(cell, { key: 'Enter' })).toBe(false); // false: the browser does nothing with it
});

it('deletes a SKU only with the save, and can keep it after all', async () => {
  await open();
  press('Remove: K-L');
  expect(screen.queryByText('K-L')).toBeNull();
  expect(screen.getByText(/Deleted when you save: K-L/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove: K-M' }).disabled).toBe(true);
  press('Keep them');
  expect(saveButton().disabled).toBe(true);
  press('Remove: K-L');
  press('Save');
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', path: '/p1', body: { removeSkuIds: ['s2'] } }]));
});

it('asks before it throws away what was typed', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const onClose = await open();
  type('Material', 'Cotton');
  press('Cancel');
  expect(onClose).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  press('Cancel');
  expect(onClose).toHaveBeenCalled();
});

it('does not throw away an edited AI text: closing asks first, and a save leaves the window open', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const onClose = await open();
  press('edit draft');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(confirm).toHaveBeenCalledTimes(1);
  type('Material', 'Cotton');
  press('Save');
  await screen.findByText('Saved');
  expect(onClose).not.toHaveBeenCalled();
});

it('offers to archive a product that cannot be deleted', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const onClose = await open();
  refusal = { status: 409, body: { message: 'There are orders with this SKU' } };
  press('Delete');
  await screen.findByRole('button', { name: 'Bring back' });
  expect(confirm.mock.calls[1][0]).toContain('There are orders with this SKU');
  expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['DELETE /p1', 'POST /p1/archive']);
  expect(screen.getByText(/This product is archived/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it('keeps what was typed when the AI saves its texts from the same window', async () => {
  await open();
  type('Material', 'Cotton');
  product = { ...product, description: 'Written by AI' };
  press('apply draft');
  await waitFor(() => expect(value('Description')).toBe('Written by AI'));
  expect(value('Material')).toBe('Cotton');
});

it('names a change of the photos and of the status', async () => {
  const change = (field: string, label: string, before: string | number | null, after: string | number | null) => ({
    field,
    label,
    sku: null,
    before,
    after,
  });
  const at = { changedBy: 'Asha', createdAt: '2026-12-30T05:00:00.000Z' };
  versions = [
    { id: 'v2', reason: 'status', ...at, changes: [change('status', 'Status', 'active', 'archived')] },
    { id: 'v1', reason: 'photos', ...at, changes: [change('photosAdded', 'Photos added', null, 2)] },
  ];
  await open();
  expect((await screen.findByText('Status')).closest('tr')!.textContent).toBe('StatusIn the catalogArchived');
  expect(screen.getByText('Photos added').closest('tr')!.textContent).toBe('Photos addedempty2');
  expect(screen.getByText(/Asha · Archived or brought back/)).toBeTruthy();
});

it('shows what changed and goes back to before a change', async () => {
  versions = [
    {
      id: 'v1',
      reason: 'import',
      changedBy: 'Asha',
      createdAt: '2026-12-30T05:00:00.000Z',
      changes: [
        { field: 'pricePaise', label: 'Selling price', sku: 'K-M', before: 99900, after: 118050 },
        { field: 'description', label: 'Description', sku: null, before: null, after: 'Soft' },
      ],
    },
  ];
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await open();
  const row = (await screen.findByText('Selling price: K-M')).closest('tr')!;
  expect(within(row).getByText('₹999.00')).toBeTruthy();
  expect(within(row).getByText('₹1,180.50')).toBeTruthy();
  expect(screen.getByText(/10:30.*Asha · File import/i)).toBeTruthy();
  type('Description', 'Half a sentence');
  fireEvent.click(screen.getByRole('button', { name: /^Go back to before this change/ }));
  expect(confirm.mock.calls[0][0]).toContain('What you typed and did not save is lost.');
  await waitFor(() => expect(value('Description')).toBe('Older text'));
  expect(calls).toEqual([{ method: 'POST', path: '/p1/versions/v1/restore', body: null }]);
  expect(saveButton().disabled).toBe(true);
});
