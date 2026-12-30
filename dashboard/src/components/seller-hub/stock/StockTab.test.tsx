import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../../i18n';
import { ToastProvider } from '../../Toast';
import { HubContext, type Hub, type SellerArea } from '../hub';
import StockTab from './StockTab';
import type { StockItem, Warehouse } from './types';

const item = (skuId: string, main: number, patch: Partial<StockItem> = {}): StockItem => ({
  skuId,
  sku: skuId.toUpperCase(),
  name: 'Blue kurta',
  color: null,
  size: null,
  packSize: null,
  total: main,
  main,
  byWarehouse: {},
  lowStockAt: null,
  low: main <= 0,
  ...patch,
});

/** A small server that keeps the counts. */
let items: StockItem[];
let warehouses: Warehouse[];
let calls: { method: string; path: string; body: unknown }[];
/** The warehouse for which a save is refused. */
let refused: string | null | undefined;

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  warehouses = [{ id: 'surat', name: 'Surat', pincode: '395003' }];
  items = [
    item('kur-1', 10, { total: 12, byWarehouse: { surat: 2 } }),
    item('kur-2', 0),
    item('sar-1', 3, { lowStockAt: 5, low: true }),
  ];
  calls = [];
  refused = undefined;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = input.split('/seller-hub/stock')[1];
    const method = init?.method ?? 'GET';
    if (method === 'GET') return answer({ warehouses, items });
    const body = init?.body ? (JSON.parse(String(init.body)) as never) : undefined;
    calls.push({ method, path, body });
    if (method === 'DELETE') {
      warehouses = [];
      return answer({ movedToMain: 2 });
    }
    if (path) return answer({ id: 'new', ...(body as object | undefined) });
    const { warehouseId, counts } = body as unknown as {
      warehouseId: string | null;
      counts: { skuId: string; qty: number }[];
    };
    if (refused === warehouseId) return answer({ message: 'Warehouse not found' }, 404);
    items = items.map(i => {
      const qty = counts.find(c => c.skuId === i.skuId)?.qty;
      if (qty === undefined) return i;
      return warehouseId ? { ...i, byWarehouse: { [warehouseId]: qty } } : { ...i, main: qty };
    });
    return Promise.resolve(new Response(null, { status: 204 }));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = vi.fn();
let client: QueryClient;
const show = async (filters = '', areas?: SellerArea[]) => {
  const hub: Hub = {
    role: 'owner',
    can: area => !areas || areas.includes(area),
    platforms: [],
    platformName: id => id,
    open,
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[`/seller-hub?tab=stock${filters}`]}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <HubContext value={hub}>
            <StockTab />
          </HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
};
const cell = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(cell(name), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('Stock tab', () => {
  it('saves the counts that differ, each warehouse apart, and shows the new total while typing', async () => {
    await show();
    const analytics = ['seller-hub', 'analytics', 30]; // counts what is out of stock
    client.setQueryData(analytics, {});
    type('KUR-1, Main warehouse', '1,020');
    type('KUR-1, Surat', '5');
    type('KUR-2, Main warehouse', '0'); // as it is
    expect(cell('KUR-1, Surat').closest('tr')!.lastChild!.textContent).toBe('1,025');
    screen.getByText('Counts to save: 2');
    press('Save');
    await screen.findByText('Counts to save: 0');
    expect(calls.map(c => c.body)).toEqual([
      { warehouseId: null, counts: [{ skuId: 'kur-1', qty: 1020 }] },
      { warehouseId: 'surat', counts: [{ skuId: 'kur-1', qty: 5 }] },
    ]);
    expect(cell('KUR-1, Main warehouse').value).toBe('1020');
    expect(client.getQueryState(analytics)!.isInvalidated).toBe(true);
  });

  it('does not save while a count is not a whole number, and says for which SKU', async () => {
    await show();
    type('KUR-1, Main warehouse', '1.5');
    type('KUR-2, Main warehouse', '4');
    screen.getByText('Write a whole number from 0 for: KUR-1');
    press('Save');
    expect(calls).toEqual([]);
    type('KUR-1, Main warehouse', '');
    fireEvent.blur(cell('KUR-1, Main warehouse'));
    expect(cell('KUR-1, Main warehouse').value).toBe('10');
    screen.getByText('Counts to save: 1');
  });

  it('keeps what was typed for a warehouse whose save failed', async () => {
    refused = 'surat';
    await show();
    type('KUR-1, Main warehouse', '7');
    type('KUR-1, Surat', '9');
    press('Save');
    await screen.findByText('Warehouse not found');
    await screen.findByText('Counts to save: 1');
    expect(cell('KUR-1, Surat').value).toBe('9');
    expect(cell('KUR-1, Main warehouse').value).toBe('7');
  });

  it('opens with the filter of a link, and shows 50 of 10,000 SKUs at a time', async () => {
    items = Array.from({ length: 10_000 }, (_, n) => item(`s-${n}`, n < 60 ? 0 : 8));
    await show('&issue=out&page=2');
    screen.getByRole('button', { name: 'All (10,000)' });
    expect(screen.getByRole('button', { name: 'Out of stock (60)' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('row')).toHaveLength(1 + 10);
    press('All (10,000)');
    expect(screen.getAllByRole('row')).toHaveLength(1 + 50);
  });

  it('says where the stock of a warehouse goes before it is deleted', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await show();
    press('Warehouses');
    press('Delete: Surat');
    expect(confirm).toHaveBeenCalledWith('Delete Surat? Its stock moves to the main warehouse. Pieces: 2.');
    await screen.findByText('Pieces moved to the main warehouse: 2');
    expect(calls).toEqual([{ method: 'DELETE', path: '/warehouses/surat', body: undefined }]);
  });

  it('adds and renames a warehouse', async () => {
    await show();
    press('Warehouses');
    const fill = (name: string, pin: string) => {
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
      fireEvent.change(screen.getByLabelText('PIN code (optional)'), { target: { value: pin } });
      fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    };
    const leave = () => fireEvent(window, new Event('beforeunload', { cancelable: true })); // false: the browser asks
    expect(leave()).toBe(true);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Raj' } });
    expect(leave()).toBe(false);
    fill(' Rajkot ', '');
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe(''));
    press('Edit: Surat');
    fill('Surat 2', '395004');
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { method: 'POST', path: '/warehouses', body: { name: 'Rajkot', pincode: null } },
      { method: 'PUT', path: '/warehouses/surat', body: { name: 'Surat 2', pincode: '395004' } },
    ]);
  });

  it('sends a person without the catalog nowhere when there are no products', async () => {
    items = [];
    await show('', ['stock']);
    screen.getByText('No products yet. Add them in the catalog first.');
    expect(screen.queryByRole('button', { name: 'Open the catalog' })).toBeNull();
  });
});
