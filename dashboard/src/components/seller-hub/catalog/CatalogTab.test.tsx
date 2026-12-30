import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../../i18n';
import { ToastProvider } from '../../Toast';
import CatalogTab from './CatalogTab';
import { shownText } from './gridCells';
import type { CatalogRow, ProductChange, SaveError } from './types';

vi.mock('./gridCells', async original => {
  const real = await original<typeof import('./gridCells')>();
  return { ...real, shownText: vi.fn(real.shownText) };
});
/** Called once for each cell that is drawn. */
const drawn = vi.mocked(shownText);

vi.mock('./ProductForm', () => ({
  ProductForm: ({ productId, onClose }: { productId: string | null; onClose: () => void }) => (
    <div role="dialog" aria-label={`Form of ${productId}`}>
      <button onClick={onClose}>Close form</button>
    </div>
  ),
}));
vi.mock('./ImportDialog', () => ({ ImportDialog: () => <div role="dialog" aria-label="Import file" /> }));
vi.mock('./FirstProducts', () => ({
  FirstProducts: ({ onAdd }: { onAdd: () => void }) => <button onClick={onAdd}>First product</button>,
  RemoveExamples: () => null,
}));

const field = (key: string, level: 'product' | 'sku', label: string, type = 'text', more: object = {}) => ({
  key,
  level,
  label,
  type,
  max: 1000,
  aliases: [],
  ...more,
});
const FIELDS = [
  field('sku', 'sku', 'SKU', 'text', { required: true, readOnly: true }),
  field('name', 'product', 'Product name', 'text', { required: true }),
  field('mrpPaise', 'sku', 'MRP', 'money'),
  field('pricePaise', 'sku', 'Selling price', 'money'),
  field('stock', 'sku', 'Stock (main warehouse)', 'number', { required: true }),
  field('hsn', 'product', 'HSN'),
  field('care', 'product', 'Care instructions', 'text', { multiline: true }),
];

const row = (n: number, more: object = {}): CatalogRow => ({
  id: `sku-${n}`,
  productId: `p-${n}`,
  sku: `A-${n}`,
  name: `Shirt ${n}`,
  brand: null,
  category: null,
  photos: 1,
  mrpPaise: 100000,
  pricePaise: 90000,
  costPaise: null,
  stock: 5,
  stockTotal: 8,
  hsn: '6109',
  care: null,
  ...more,
});

let fields: object[];
let rows: CatalogRow[];
let archived: { id: string; name: string; images: object[]; skus: object[] }[];
let bulk: { reason: string; products: ProductChange[] }[];
/** What the server says about the products of a save; or it fails as a whole. */
let refuse: (products: ProductChange[]) => SaveError[];
let down: boolean;
/** The answer to a save waits for this. */
let hold: Promise<unknown>;
let client: QueryClient;

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  fields = FIELDS;
  rows = [row(1), row(2), row(3)];
  archived = [];
  bulk = [];
  refuse = () => [];
  down = false;
  hold = Promise.resolve();
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if (input.endsWith('/auth/validate')) return json({ businessId: 'b1' });
    const path = input.split('/seller-hub/products')[1];
    if (down) return json({ message: 'Server is down' }, 503);
    if (path === '/fields') return json({ items: fields });
    if (path === '/rows') return json({ items: rows });
    if (path.startsWith('?status=archived')) return json({ items: archived, total: archived.length });
    if (path === '/bulk') {
      const body = JSON.parse(String(init!.body)) as (typeof bulk)[number];
      bulk.push(body);
      const errors = refuse(body.products);
      const failed = new Set(errors.map(e => e.productId));
      for (const product of body.products.filter(p => !failed.has(p.productId)))
        rows = rows.map(r =>
          r.productId === product.productId
            ? { ...r, ...product.fields, ...product.skus?.find(s => s.id === r.id)?.fields }
            : r,
        );
      return hold.then(() => json({ saved: body.products.length - failed.size, unchanged: 0, errors }));
    }
    throw new Error(`Not expected: ${input}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function Address() {
  return <output aria-label="address">{useLocation().search}</output>;
}

async function show(at = '?tab=catalog') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[`/seller-hub${at}`]}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <CatalogTab />
          <Address />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return screen.findByRole('grid', { name: 'Products' });
}

const grid = () => screen.getByRole('grid', { name: 'Products' });
const active = () => document.getElementById(grid().getAttribute('aria-activedescendant')!)!;
const press = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
const editor = () => document.activeElement as HTMLInputElement;
/** Types over the active cell and presses Enter. */
const write = (text: string) => {
  press(text[0]);
  fireEvent.change(editor(), { target: { value: text } });
  press('Enter');
};
/** The cell of a SKU under a heading. */
const cell = (sku: string, heading: string) => {
  const col = screen.getByRole('columnheader', { name: heading }).getAttribute('aria-colindex');
  const line = screen.getByRole('rowheader', { name: sku }).closest('[role=row]')!;
  return line.querySelector<HTMLElement>(`[aria-colindex="${col}"]`)!;
};
const choose = (sku: string, heading: string) => fireEvent.mouseDown(cell(sku, heading));
const paste = (text: string) => fireEvent.paste(grid(), { clipboardData: { getData: () => text } });
const saveButton = () => screen.getByRole('button', { name: /^Save( |$)(?!d)/ });
const address = () => screen.getByLabelText('address').textContent;

describe('Catalog sheet', () => {
  it('draws only the rows in view of 10,000, and one edit changes only its own row', async () => {
    fields = [...FIELDS, ...Array.from({ length: 28 }, (_, n) => field(`extra${n}`, 'product', `Extra ${n}`))];
    const extra = Object.fromEntries(Array.from({ length: 28 }, (_, n) => [`extra${n}`, `value ${n}`]));
    rows = Array.from({ length: 10_000 }, (_, n) => row(n, extra));
    await show();
    expect(grid().getAttribute('aria-rowcount')).toBe('10001');
    expect(grid().getAttribute('aria-colcount')).toBe('37');
    expect(screen.getAllByRole('row').length).toBeLessThan(60);

    grid().scrollTop = 5000 * 36;
    fireEvent.scroll(grid());
    expect(screen.getAllByRole('row').length).toBeLessThan(60);
    expect(screen.getByRole('rowheader', { name: 'A-5000' })).toBeTruthy();

    choose('A-5000', 'MRP');
    drawn.mockClear();
    const start = performance.now();
    press('1');
    const before = drawn.mock.calls.length;
    fireEvent.change(editor(), { target: { value: '1200' } });
    expect(drawn.mock.calls.length).toBe(before); // typing draws nothing but the field itself
    press('Enter');
    const took = performance.now() - start;
    expect(cell('A-5000', 'MRP').textContent).toContain('₹1,200.00');
    // The row that was typed in, and the next one, where the active cell is now.
    expect([...new Set(drawn.mock.calls.map(([r]) => r.sku))].sort()).toEqual(['A-5000', 'A-5001']);
    expect(took).toBeLessThan(500);
  });

  it('keeps money in paise, sends only what changed, and is clean after the save', async () => {
    await show();
    // The margin needs the cost price, and new stock or a new price is a job for the marketplaces.
    const others = ['analytics', 'connections'].map(part => ['seller-hub', part]);
    others.forEach(key => client.setQueryData(key, {}));
    choose('A-1', 'MRP');
    write('1,180.50');
    expect(active()).toBe(cell('A-2', 'MRP')); // Enter goes down
    choose('A-2', 'Product name');
    press('F2');
    expect(editor().value).toBe('Shirt 2');
    fireEvent.change(editor(), { target: { value: 'Kurta' } });
    press('Tab');
    expect(document.activeElement).toBe(grid());
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 products' }));
    await screen.findByText('2 products saved');
    expect(screen.getByText(/undo each change in the history/)).toBeTruthy();
    expect(bulk).toEqual([
      {
        reason: 'grid',
        products: [
          { productId: 'p-1', skus: [{ id: 'sku-1', fields: { mrpPaise: 118050 } }] },
          { productId: 'p-2', fields: { name: 'Kurta' } },
        ],
      },
    ]);
    expect(saveButton().textContent).toContain('Save');
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
    expect(cell('A-1', 'MRP').textContent).toBe('₹1,180.50');
    expect(others.map(key => client.getQueryState(key)!.isInvalidated)).toEqual([true, true]);
  });

  it('an edit of the product shows on all its SKUs, Escape gives up, Delete clears', async () => {
    rows = [row(1, { productId: 'p' }), row(2, { productId: 'p' })];
    await show();
    choose('A-1', 'HSN');
    expect(screen.getByText(/a change counts for all its 2 SKUs/)).toBeTruthy();
    write('6203');
    expect(cell('A-2', 'HSN').textContent).toContain('6203');
    press('F2');
    fireEvent.change(editor(), { target: { value: 'no' } });
    press('Escape');
    expect(cell('A-2', 'HSN').textContent).toContain('6203');
    press('Delete');
    expect(cell('A-1', 'HSN').querySelector('.sh-catalog-text')!.textContent).toBe('');
    press('z', { ctrlKey: true });
    expect(cell('A-1', 'HSN').textContent).toContain('6203');
    press('y', { ctrlKey: true });
    expect(cell('A-1', 'HSN').querySelector('.sh-catalog-text')!.textContent).toBe('');
  });

  it('marks what the server refused, keeps it, saves the others, and leads to the cell', async () => {
    refuse = products =>
      products
        .filter(p => p.productId === 'p-1')
        .map(p => ({ productId: p.productId, skuId: 'sku-1', field: 'pricePaise', message: 'Above the MRP' }));
    await show();
    choose('A-1', 'Selling price');
    write('2000');
    write('800');
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 products' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('1 product was not saved');
    expect(alert.textContent).toContain('Above the MRP');
    expect(cell('A-1', 'Selling price').getAttribute('aria-invalid')).toBe('true');
    expect(cell('A-1', 'Selling price').textContent).toContain('₹2,000.00');
    expect(cell('A-2', 'Selling price').textContent).toBe('₹800.00');
    screen.getByRole('button', { name: 'Save 1 product' });

    fireEvent.click(within(alert).getByRole('button', { name: 'Shirt 1 (A-1)' }));
    await waitFor(() => expect(active()).toBe(cell('A-1', 'Selling price')));
    expect(document.activeElement).toBe(grid());
    write('900');
    expect(screen.queryByText('1 product was not saved')).toBeNull();
    expect(saveButton().getAttribute('aria-disabled')).toBe('true'); // 900 is what is saved
    write('ask'); // a new mistake is told in the sheet: nothing was tried and refused yet
    expect(screen.queryByText('1 product was not saved')).toBeNull();
  });

  it('a cell that cannot be read says why at once and stops only its own product', async () => {
    await show();
    choose('A-1', 'MRP');
    write('ask');
    press('ArrowUp');
    expect(cell('A-1', 'MRP').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/MRP: Write only an amount in rupees/)).toBeTruthy();
    choose('A-2', 'Stock (main warehouse)');
    write('12');
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 products' }));
    await screen.findByText('1 product was not saved');
    expect(bulk[0].products.map(p => p.productId)).toEqual(['p-2']);
    expect(cell('A-1', 'MRP').textContent).toContain('ask');
  });

  it('pastes from Excel at the active cell, tells what was left out, and undoes it in one step', async () => {
    await show();
    choose('A-2', 'Selling price');
    paste('750\t7\t99\t6110\t"Wash cold\nDry flat"\r\n₹1,050\t8\t99\t6111\tx\r\n');
    expect(cell('A-2', 'Selling price').textContent).toContain('₹750.00');
    expect(cell('A-3', 'Selling price').textContent).toContain('₹1,050.00');
    expect(cell('A-2', 'Care instructions').textContent).toContain('Wash cold\nDry flat');
    expect(cell('A-2', 'Stock (all warehouses)').textContent).toBe('8');
    expect(screen.getByText(/cannot change it: Stock \(all warehouses\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(cell('A-3', 'HSN').textContent).toBe('6109');
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('marks a block with Shift, fills it with one value and copies it', async () => {
    await show();
    choose('A-1', 'MRP');
    press('ArrowDown', { shiftKey: true });
    press('ArrowRight', { shiftKey: true });
    expect(document.querySelectorAll('[role=gridcell][aria-selected=true]')).toHaveLength(4);
    paste('500');
    const setData = vi.fn();
    fireEvent.copy(grid(), { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', '500\t500\n500\t500');
    fireEvent.mouseDown(cell('A-1', 'HSN'));
    fireEvent.mouseOver(cell('A-3', 'HSN'), { buttons: 1 });
    fireEvent.copy(grid(), { clipboardData: { setData } });
    expect(setData).toHaveBeenLastCalledWith('text/plain', '6109\n6109\n6109');
  });

  it('moves with the keyboard, and Escape lets Tab leave the sheet', async () => {
    await show();
    grid().focus();
    press('End');
    expect(active()).toBe(cell('A-1', 'Care instructions'));
    press('Tab');
    expect(active()).toBe(cell('A-2', 'SKU'));
    press('End', { ctrlKey: true });
    expect(active()).toBe(cell('A-3', 'Care instructions'));
    press('Home', { ctrlKey: true });
    expect(active()).toBe(cell('A-1', 'SKU'));
    press('PageDown');
    expect(active()).toBe(cell('A-3', 'SKU'));
    expect(press('Tab', { shiftKey: true })).toBe(false); // kept in the sheet
    press('Escape');
    expect(press('Tab', { shiftKey: true })).toBe(true); // left to the browser
  });

  it('a link to what is missing shows those SKUs, starts at that column, and a row stays while it is filled in', async () => {
    rows = [row(1), row(2, { hsn: null }), row(3, { hsn: null })];
    localStorage.setItem('seller-hub-catalog-hidden', '["hsn","care"]');
    await show('?tab=catalog&issue=hsn');
    expect(screen.getByText('2 of 3 SKUs')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Care instructions' })).toBeNull();
    expect(active()).toBe(cell('A-2', 'HSN'));
    grid().focus();
    write('6109');
    expect(cell('A-2', 'HSN').textContent).toContain('6109');
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 product' }));
    await waitFor(() => expect(screen.getByText('1 of 3 SKUs')).toBeTruthy());
    fireEvent.change(screen.getByRole('combobox', { name: 'What is missing' }), { target: { value: 'photo' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
    await screen.findByText('3 of 3 SKUs');
  });

  it('says above the sheet when a reload fails, and keeps the sheet with its edits', async () => {
    await show();
    grid().focus();
    choose('A-1', 'MRP');
    write('1500');
    down = true;
    await act(() => client.invalidateQueries({ queryKey: ['seller-hub', 'catalog', 'rows'] }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load your products: Server is down');
    expect(cell('A-1', 'MRP').textContent).toContain('₹1,500.00');
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('a reload in the background keeps unsaved edits and the active SKU', async () => {
    await show();
    choose('A-2', 'MRP');
    write('1500');
    press('ArrowUp');
    rows = [row(0), row(1), row(2, { pricePaise: 70000 }), row(3)];
    await act(() => client.invalidateQueries({ queryKey: ['seller-hub', 'catalog', 'rows'] }));
    await waitFor(() => expect(cell('A-2', 'Selling price').textContent).toBe('₹700.00'));
    expect(cell('A-2', 'MRP').textContent).toContain('₹1,500.00');
    expect(active()).toBe(cell('A-2', 'MRP'));

    press('F2'); // the product goes away while its cell is open
    rows = [row(1), row(3)];
    await act(() => client.invalidateQueries({ queryKey: ['seller-hub', 'catalog', 'rows'] }));
    await screen.findByText('Some of your changes are gone');
    grid().focus();
    press('Home', { ctrlKey: true });
    expect(active()).toBe(cell('A-1', 'SKU'));
    expect(saveButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps everything when the save fails', async () => {
    await show();
    choose('A-1', 'MRP');
    write('1500');
    down = true; // also for what is loaded again after the save
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 product' }));
    await screen.findByText('Server is down');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(cell('A-1', 'MRP').textContent).toContain('₹1,500.00');
    await waitFor(() => screen.getByRole('button', { name: 'Save 1 product' }));
  });

  it('what was undone or typed back while the save ran stays a change', async () => {
    let answer = () => {};
    hold = new Promise<void>(done => (answer = done));
    await show();
    choose('A-1', 'MRP');
    write('1500');
    choose('A-2', 'HSN');
    write('6203');
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 products' }));
    await waitFor(() => expect(bulk).toHaveLength(1));
    press('z', { ctrlKey: true });
    choose('A-1', 'MRP');
    write('1000');
    answer();
    await screen.findByText('2 products saved');
    expect(cell('A-1', 'MRP').textContent).toContain('₹1,000.00');
    expect(cell('A-2', 'HSN').textContent).toContain('6109');
    screen.getByRole('button', { name: 'Save 2 products' });
  });

  it('what is being typed when a save ends is kept, also when its row no longer fits the filter', async () => {
    let answer = () => {};
    hold = new Promise<void>(done => (answer = done));
    rows = [row(1, { hsn: null }), row(2)];
    await show('?tab=catalog&issue=hsn');
    choose('A-1', 'HSN');
    write('6203');
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 product' }));
    await waitFor(() => expect(bulk).toHaveLength(1));
    choose('A-1', 'MRP');
    press('1');
    fireEvent.change(editor(), { target: { value: '1200' } });
    answer();
    await screen.findByText('1 product saved');
    await waitFor(() => expect(cell('A-1', 'HSN').textContent).toBe('6203'));
    expect(editor().value).toBe('1200');
    press('Enter');
    await screen.findByText('No product fits these filters.');
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 product' }));
    await waitFor(() => expect(bulk).toHaveLength(2));
    expect(bulk[1].products).toEqual([{ productId: 'p-1', skus: [{ id: 'sku-1', fields: { mrpPaise: 120000 } }] }]);
  });

  it('opens a product from its name, from the SKU with Enter, and a new one; not over unsaved changes', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Open Shirt 2' }));
    await screen.findByRole('dialog', { name: 'Form of p-2' });
    expect(address()).toContain('product=p-2');
    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await screen.findByRole('dialog', { name: 'Form of null' });
    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
    choose('A-3', 'SKU');
    press('Enter');
    await screen.findByRole('dialog', { name: 'Form of p-3' });
    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));

    choose('A-1', 'MRP');
    write('1500');
    fireEvent.click(screen.getByRole('button', { name: 'Open Shirt 2' }));
    await screen.findByText('Save or undo your changes first');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('works by touch: the first tap chooses a cell, the second one opens it', async () => {
    await show();
    const tap = () => {
      const at = cell('A-1', 'MRP');
      fireEvent.pointerDown(at, { pointerType: 'touch' });
      fireEvent.mouseDown(at);
      fireEvent.click(at);
    };
    tap();
    expect(active()).toBe(cell('A-1', 'MRP'));
    expect(document.activeElement).toBe(grid());
    tap();
    expect(editor().value).toBe('1000');
    fireEvent.change(editor(), { target: { value: '1100' } });
    fireEvent.mouseDown(cell('A-3', 'HSN')); // a tap somewhere else keeps what was typed
    expect(cell('A-1', 'MRP').textContent).toContain('₹1,100.00');
    expect(active()).toBe(cell('A-3', 'HSN'));
  });

  it('keeps a view with its filters and columns for this business, opens and deletes it', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await show('?tab=catalog&q=A-2');
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'HSN' }));
    expect(screen.queryByRole('columnheader', { name: 'HSN' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.change(await screen.findByLabelText('Name for what you see now'), { target: { value: 'Mine' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(JSON.parse(localStorage.getItem('seller-hub-catalog-views:b1')!)).toEqual([
      { name: 'Mine', filters: { q: 'A-2', category: '', status: '', issue: '' }, hidden: ['hsn'] },
    ]);
    cleanup();

    localStorage.setItem('seller-hub-catalog-hidden', '[]');
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mine' }));
    await screen.findByText('1 of 3 SKUs');
    expect(screen.queryByRole('columnheader', { name: 'HSN' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete: Mine' }));
    await screen.findByText('No saved views yet.');
  });

  it('an empty catalog offers the first steps, and the archived products', async () => {
    rows = [];
    archived = [
      { id: 'p-9', name: 'Old shirt', images: [{}, {}], skus: [{ ...row(9), productId: undefined, name: undefined }] },
    ];
    void show();
    fireEvent.click(await screen.findByRole('button', { name: 'First product' }));
    await screen.findByRole('dialog', { name: 'Form of null' });
    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show archived products' }));
    await waitFor(() => expect(cell('A-9', 'Photos').textContent).toBe('2'));
    expect(address()).toContain('status=archived');
  });
});
