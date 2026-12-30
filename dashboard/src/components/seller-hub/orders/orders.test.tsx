import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';
import { RoleProvider } from '../../../hooks/useRole';
import { SellerHub } from '../../../pages/SellerHub';
import { ToastProvider } from '../../Toast';
import type { SellerArea } from '../hub';
import type { Order, OrderImport, PrintedDocuments, Returns } from './types';

const HOUR = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * HOUR + 60_000).toISOString();

const order = (id: string, patch: Partial<Order> = {}): Order => ({
  id,
  platformId: 'meesho',
  orderId: `OD-${id}`,
  status: 'new',
  rawStatus: null,
  items: [
    {
      sku: 'KURTI-M',
      skuId: 's1',
      name: 'Kurti (M)',
      qty: 2,
      pricePaise: 49_950,
      hsn: '6204',
      gstRate: 5,
      costPaise: null,
      taken: [{ warehouseId: null, qty: 2 }],
    },
  ],
  totalPaise: 99_900,
  orderedAt: '2026-12-29T10:35:00.000Z',
  dispatchBy: inHours(3),
  buyerName: 'Asha',
  buyerState: null,
  buyerPincode: '360001',
  awb: null,
  courier: null,
  invoiceNo: null,
  invoicedAt: null,
  returnRecord: null,
  sla: 'at_risk',
  ...patch,
});

/** A small server that keeps the orders. `calls` is everything that was sent to change or print something. */
let orders: Order[];
let calls: { path: string; body: unknown }[];
let asked: string[];
let areas: SellerArea[];
let documents: PrintedDocuments;
let imported: OrderImport;
let returns: Returns;
/** The papers come when this is done. */
let saleLost = false; // the server saves the sale, but its answer does not arrive
let papersReady: Promise<void>;

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const count = (key: 'status' | 'sla', names: string[]) =>
  Object.fromEntries(names.map(n => [n, orders.filter(o => o[key] === n).length]));
const change = (id: string, patch: Partial<Order>) => {
  orders = orders.map(o => (o.id === id ? { ...o, ...patch } : o));
  return json(orders.find(o => o.id === id));
};

function answer(path: string, init?: RequestInit): Promise<Response> {
  const body: unknown =
    init?.body instanceof FormData ? Object.fromEntries(init.body) : JSON.parse(String(init?.body ?? 'null'));
  if (path === '/team/me') return json({ role: 'owner', areas });
  if (path === '/platforms') return json({ items: [{ id: 'meesho', name: 'Meesho', isActive: true }] });
  if (path === '/documents') return json({ items: [], canUpload: true, uploadBlockedReason: null });
  if (path === '/stock') return json({ items: [{ sku: 'KURTI-M', name: 'Kurti', color: null, size: 'M', total: 7 }] });
  if (path === '/products/rows')
    return json({
      items: [
        { sku: 'KURTI-M', name: 'Kurti', color: null, size: 'M', stockTotal: 7, pricePaise: 49_950 },
        { sku: 'KURTI-L', name: 'Kurti', color: null, size: 'L', stockTotal: 0, pricePaise: null },
      ],
    });
  if (path.startsWith('/orders/returns')) return json(returns);
  if (init?.method) calls.push({ path, body });
  const [, , id = '', action] = path.split('/');
  if (path === '/orders/status') {
    const { ids, status, ...parcel } = body as { ids: string[]; status: Order['status']; awb?: string };
    const results = ids.map(one => {
      const o = orders.find(x => x.id === one)!;
      const error =
        (status === 'delivered' && !o.awb) || parcel.awb === 'BAD'
          ? 'Add the tracking number (AWB) first. A shipped order needs one.'
          : null;
      if (!error) void change(one, { status, sla: null, ...parcel });
      return { id: one, orderId: o.orderId, ok: !error, error };
    });
    return json({ changed: results.filter(r => r.ok).length, results });
  }
  if (path === '/orders/documents') return papersReady.then(() => json(documents));
  if (path === '/orders/import/preview')
    return json({
      headings: ['Order No', 'Colour', 'SKU'],
      columns: { orderId: 0, sku: 2 },
      rows: [['OD-9', 'Red', 'KURTI-M']],
      rowCount: 40,
    });
  if (path === '/orders/import') return json(imported);
  if (path === '/orders' && init?.method && saleLost) return Promise.reject(new TypeError('Failed to fetch'));
  if (path === '/orders' && init?.method) return json(order('sold', { orderId: 'D-000001', platformId: 'direct' }));
  if (action === 'cancel') return change(id, { status: 'cancelled', sla: null });
  if (action === 'buyer') return change(id, body as Partial<Order>);
  if (action === 'return') {
    const record = body as NonNullable<Order['returnRecord']>;
    return change(id, {
      status: record.kind === 'rto' ? 'rto' : 'returned',
      returnRecord: { ...record, at: '2026-12-30T00:00:00Z' },
    });
  }
  if (id) return json(orders.find(o => o.id === id));
  const filters = new URLSearchParams(path.split('?')[1]);
  const items = orders.filter(
    o =>
      (!filters.get('status') || o.status === filters.get('status')) &&
      (!filters.get('sla') || o.sla === filters.get('sla')),
  );
  return json({
    items,
    total: items.length,
    page: 1,
    limit: 50,
    counts: {
      status: count('status', ['new', 'accepted', 'packed', 'shipped', 'delivered', 'cancelled', 'returned', 'rto']),
      sla: count('sla', ['ok', 'at_risk', 'breached']),
    },
  });
}

beforeEach(() => {
  orders = [order('a'), order('b', { orderId: 'OD-b', sla: 'breached', dispatchBy: inHours(-3) })];
  calls = [];
  asked = [];
  papersReady = Promise.resolve();
  saleLost = false;
  areas = ['overview', 'catalog', 'stock', 'orders', 'payments', 'papers', 'connections'];
  documents = {
    kind: 'invoice',
    seller: { name: null, gstin: null, address: null, state: null },
    invoices: [],
    labels: [],
    manifests: [],
    blocked: [],
  };
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = input.split('/seller-hub')[1];
    asked.push(path);
    return answer(path, init);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.head.querySelectorAll('[data-test]').forEach(e => e.remove());
});

function show(at = '/seller-hub?tab=orders') {
  localStorage.setItem('artha_user_role', 'operator');
  localStorage.setItem('artha_allowed_features', JSON.stringify(['sellerHub', 'sellerPapers']));
  return render(
    <MemoryRouter initialEntries={[at]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoleProvider>
          <ToastProvider>
            <nav>Menu of the app</nav>
            <SellerHub />
          </ToastProvider>
        </RoleProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const SLOW = { timeout: 10_000 }; // the first test loads the tab
const button = (name: string | RegExp, within_: HTMLElement = document.body) =>
  within(within_).getByRole<HTMLButtonElement>('button', { name });
const isOff = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';
const pick = (id: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Select order ${id}` }));
const openOrder = async (id: string) => {
  fireEvent.click(await screen.findByRole('button', { name: id }, SLOW));
  const dialog = screen.getByRole('dialog');
  await within(dialog).findByRole('group', { name: 'Buyer' });
  return dialog;
};

describe('Orders', () => {
  it('shows the time that is left in words, and counts by status', async () => {
    orders[1].items[0].skuId = null;
    show();
    expect(await screen.findByText('3 h left', {}, SLOW)).toBeTruthy();
    expect(screen.getByText('Late by 2 h')).toBeTruthy();
    expect(screen.getByText('Not in the catalog')).toBeTruthy();
    expect(screen.getAllByText('₹999.00')).toHaveLength(2);
    expect(button('New 2')).toBeTruthy();
    fireEvent.click(button('Late 1'));
    await waitFor(() => expect(screen.queryByText('OD-a')).toBeNull());
    expect(asked.some(p => p.includes('sla=breached') && !p.includes('status='))).toBe(true);
  });

  it('opens with the filters of the address, as the links of alerts do', async () => {
    show('/seller-hub?tab=orders&q=OD-a&platform=direct&from=2026-12-01');
    await screen.findByText('OD-a', {}, SLOW);
    const list = asked.find(p => p.startsWith('/orders?'))!;
    expect(Object.fromEntries(new URLSearchParams(list.split('?')[1]))).toEqual({
      platformId: 'direct',
      from: '2026-12-01',
      search: 'OD-a',
      page: '1',
      limit: '50',
    });
  });

  it('moves the selected orders, and says why one was refused', async () => {
    orders[0].awb = 'AWB1';
    show();
    await screen.findByText('OD-a', {}, SLOW);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all orders on this page' }));
    fireEvent.click(button('Mark delivered'));
    const alert = await screen.findByText(/OD-b: Add the tracking number/);
    expect(alert.textContent).not.toContain('OD-a');
    expect(calls).toEqual([{ path: '/orders/status', body: { ids: ['a', 'b'], status: 'delivered' } }]);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Orders' }));
  });

  it('asks the AWB of each order before it is shipped, and sends each on its own', async () => {
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    pick('OD-b');
    fireEvent.click(button('Mark shipped'));
    const dialog = screen.getByRole('dialog', { name: 'Mark shipped' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('AWB: OD-a').checkValidity()).toBe(false);
    fireEvent.change(within(dialog).getByLabelText('AWB: OD-a'), { target: { value: ' 111 ' } });
    fireEvent.change(within(dialog).getByLabelText('AWB: OD-b'), { target: { value: '222' } });
    fireEvent.change(within(dialog).getByLabelText('Courier: OD-a'), { target: { value: 'Delhivery' } });
    fireEvent.click(button('Use Delhivery for the empty ones too', dialog));
    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map(c => c.body)).toEqual([
      { ids: ['a'], status: 'shipped', awb: '111', courier: 'Delhivery' },
      { ids: ['b'], status: 'shipped', awb: '222', courier: 'Delhivery' },
    ]);
    expect(button('Shipped 2')).toBeTruthy();
  });

  it('says why an order was refused in the language of the screen', async () => {
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    fireEvent.click(button('Mark delivered'));
    await screen.findByText(/OD-a: Add the tracking number/);
    await act(() => i18n.changeLanguage('gu'));
    try {
      expect(await screen.findByText(/^OD-a: .*ટ્રેકિંગ નંબર/, {}, SLOW)).toBeTruthy();
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('goes to the parcel that was refused, when the others were shipped', async () => {
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    pick('OD-b');
    fireEvent.click(button('Mark shipped'));
    const dialog = screen.getByRole('dialog', { name: 'Mark shipped' });
    const first = within(dialog).getByLabelText('AWB: OD-a');
    fireEvent.change(first, { target: { value: '111' } });
    fireEvent.change(within(dialog).getByLabelText('AWB: OD-b'), { target: { value: 'BAD' } });
    first.focus(); // Enter in a field sends the form
    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(within(dialog).queryByLabelText('AWB: OD-a')).toBeNull());
    expect(document.activeElement).toBe(within(dialog).getByLabelText('AWB: OD-b'));
  });

  it('keeps the keyboard in the list when the order that was opened has left it', async () => {
    show('/seller-hub?tab=orders&status=new');
    const link = await screen.findByRole('button', { name: 'OD-a' }, SLOW);
    link.focus();
    const dialog = await openOrder('OD-a');
    fireEvent.click(button('Accept', dialog));
    await waitFor(() => expect(document.contains(link)).toBe(false));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Orders' })));
  });

  it('keeps what is typed while the buyer is being saved', async () => {
    show();
    const dialog = await openOrder('OD-a');
    fireEvent.change(within(dialog).getByLabelText('State'), { target: { value: 'Gujarat' } });
    fireEvent.submit(dialog.querySelector('form')!);
    fireEvent.change(within(dialog).getByLabelText('AWB (tracking number)'), { target: { value: '111' } });
    await screen.findByText('Saved');
    await waitFor(() => expect(button('Save', dialog)).toBeTruthy());
    expect(within(dialog).getByLabelText<HTMLInputElement>('AWB (tracking number)').value).toBe('111');
    expect(isOff(button('Save', dialog))).toBe(false);
    expect(calls).toEqual([{ path: '/orders/a/buyer', body: { buyerState: 'Gujarat' } }]);
  });

  it('leaves the text of a search over 80 characters as it was typed', async () => {
    show();
    const search = await screen.findByRole<HTMLInputElement>('searchbox', {}, SLOW);
    fireEvent.change(search, { target: { value: 'A'.repeat(81) } });
    await waitFor(() => expect(asked.some(p => p.includes(`search=${'A'.repeat(80)}&`))).toBe(true));
    expect(search.value).toHaveLength(81);
  });

  it('cancels an open order after a question that names the pieces', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    show();
    const dialog = await openOrder('OD-a');
    fireEvent.click(button('Cancel order', dialog));
    await within(dialog).findByText('Cancelled');
    expect(confirm.mock.calls[0][0]).toContain('go back to the stock: 2');
    expect(calls[0].path).toBe('/orders/a/cancel');
    expect(within(dialog).queryByRole('button', { name: 'Cancel order' })).toBeNull();
  });

  it('records an RTO with a reason that fits, and what it does to the stock', async () => {
    orders[0] = order('a', { status: 'delivered', sla: null });
    show();
    const dialog = await openOrder('OD-a');
    expect(within(dialog).queryByRole('button', { name: 'Cancel order' })).toBeNull();
    fireEvent.click(button('Record a return or RTO', dialog));
    fireEvent.click(within(dialog).getByLabelText('RTO: it never reached the buyer'));
    const reason = within(dialog).getByLabelText('Reason');
    expect(within(reason).queryByText('Size or fit')).toBeNull();
    fireEvent.change(reason, { target: { value: 'refused_at_door' } });
    fireEvent.click(within(dialog).getByLabelText('Damaged: the pieces do not go back to the stock'));
    fireEvent.click(button('Save the return', dialog));
    await within(dialog).findByText('RTO', { selector: '.sh-chip' });
    expect(calls).toEqual([
      {
        path: '/orders/a/return',
        body: { kind: 'rto', reason: 'refused_at_door', condition: 'damaged', note: null },
      },
    ]);
  });

  it('saves only the changed details of the buyer, and none once there is an invoice', async () => {
    orders[1].invoiceNo = 'INV/26-27/00001';
    show();
    const dialog = await openOrder('OD-a');
    fireEvent.change(within(dialog).getByLabelText('State'), { target: { value: 'Gujarat' } });
    fireEvent.click(button('Print invoices', dialog)); // it would be made without the state
    expect(calls).toEqual([]);
    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(isOff(button('Print invoices', dialog))).toBe(false));
    expect(isOff(button('Save', dialog))).toBe(true);
    await waitFor(() => expect(calls).toEqual([{ path: '/orders/a/buyer', body: { buyerState: 'Gujarat' } }]));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const second = await openOrder('OD-b');
    expect(within(second).getByRole<HTMLFieldSetElement>('group', { name: 'Buyer' }).disabled).toBe(true);
  });

  it('shows cost and payout only when the API gives them', async () => {
    show();
    const dialog = await openOrder('OD-a');
    expect(within(dialog).queryByText('Expected payout')).toBeNull();
    expect(within(dialog).queryByText('Cost of one piece')).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    orders[1] = order('b', {
      expectedPayoutPaise: 80_000,
      settledPaise: 70_000,
      settlementState: 'short',
      settlements: [],
    });
    orders[1].items[0].costPaise = 20_000;
    const second = await openOrder('OD-b');
    expect(within(second).getByText('₹800.00')).toBeTruthy();
    expect(within(second).getByText('Paid too little')).toBeTruthy();
    expect(within(second).getByText('₹200.00')).toBeTruthy();
  });

  it('imports a file with the checked columns, and gives its problems as a CSV', async () => {
    imported = {
      created: 3,
      updated: 1,
      unknownSkus: ['OLD-1'],
      linesWithCatalogPrice: 2,
      errors: ['Row 5 (order X, "Y"): the SKU is missing'],
      errorCount: 1,
    };
    let saved: Blob | undefined;
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: (b: Blob) => ((saved = b), 'blob:x'), revokeObjectURL: () => {} }),
    );
    show();
    await screen.findByText('OD-a', {}, SLOW);
    fireEvent.click(button('Import orders'));
    const dialog = screen.getByRole('dialog', { name: 'Import orders' });
    const file = new File(['x'], 'orders.csv');
    fireEvent.change(dialog.querySelector('input[type=file]')!, { target: { files: [file] } });
    await within(dialog).findByText('orders.csv: 40 rows');
    fireEvent.click(button('Import', dialog)); // which marketplace is not known yet
    expect(calls).toHaveLength(1);
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Marketplace' }), { target: { value: 'meesho' } });
    const stock = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Take the pieces out of stock' });
    expect(stock.checked).toBe(true);
    fireEvent.click(stock);
    button('Import', dialog).focus();
    fireEvent.click(button('Import', dialog));
    await within(dialog).findByText(/OLD-1/);
    expect(document.activeElement).toBe(button('Done', dialog));
    expect(calls[1].body).toMatchObject({
      platformId: 'meesho',
      columns: '{"orderId":0,"sku":2}',
      takeStock: 'false',
    });
    fireEvent.click(button('Download the problems as CSV', dialog));
    expect(await saved!.text()).toContain('"Row 5 (order X, ""Y""): the SKU is missing"');
  });

  it('writes down an own sale with the price of the catalog, in paise', async () => {
    show();
    await screen.findByText('OD-a', {}, SLOW);
    fireEvent.click(button('Add own sale'));
    const dialog = screen.getByRole('dialog');
    const search = within(dialog).getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'kurti' } });
    await within(dialog).findByRole('button', { name: /KURTI-L/ });
    fireEvent.click(button(/KURTI-M/, dialog));
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'kurti-m' } });
    fireEvent.keyDown(search, { key: 'Enter' }); // as a barcode scanner does: one more of the same
    expect(within(dialog).getByLabelText<HTMLInputElement>('Pieces: KURTI-M').value).toBe('2');
    const price = within(dialog).getByLabelText<HTMLInputElement>('Price of one piece: KURTI-M');
    expect(price.value).toBe('499.50');
    fireEvent.change(price, { target: { value: '12x' } });
    fireEvent.submit(dialog.querySelector('form')!);
    expect(await screen.findByText('Check the price of KURTI-M.')).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.change(price, { target: { value: '1,180.50' } });
    expect(within(dialog).getAllByText('₹2,361.00')).toHaveLength(2);
    fireEvent.change(within(dialog).getByLabelText('State'), { target: { value: 'Gujarat' } });
    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([
      {
        path: '/orders',
        body: {
          requestId: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
          buyerState: 'Gujarat',
          items: [{ sku: 'KURTI-M', qty: 2, pricePaise: 118_050 }],
        },
      },
    ]);
  });

  it('takes the products of a sale from what the role can open, and else the typed SKU', async () => {
    areas = ['orders', 'stock'];
    show();
    await screen.findByText('OD-a', {}, SLOW);
    fireEvent.click(button('Add own sale'));
    await waitFor(() => expect(asked).toContain('/stock'));
    cleanup();
    asked = [];
    areas = ['orders', 'payments'];
    show();
    await screen.findByText('OD-a');
    fireEvent.click(button('Add own sale'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'ANY-1' } });
    fireEvent.click(button('Add', dialog));
    fireEvent.submit(dialog.querySelector('form')!);
    await waitFor(() => expect(calls[0]?.body).toMatchObject({ items: [{ sku: 'ANY-1', qty: 1, pricePaise: null }] }));
    expect(asked.filter(p => /^\/(stock|products)/.test(p))).toEqual([]);
  });

  it('sends the same request id again when the answer of a sale was lost, and a new one for the next sale', async () => {
    areas = ['orders', 'payments'];
    show();
    await screen.findByText('OD-a', {}, SLOW);
    const fill = () => {
      fireEvent.click(button('Add own sale'));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'ANY-1' } });
      fireEvent.click(button('Add', dialog));
      return dialog.querySelector('form')!;
    };
    saleLost = true;
    const form = fill();
    fireEvent.submit(form);
    await waitFor(() => expect(calls).toHaveLength(1));
    saleLost = false;
    await waitFor(() => expect(isOff(button('Save sale'))).toBe(false));
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.submit(fill());
    await waitFor(() => expect(calls).toHaveLength(3));
    const ids = calls.map(c => (c.body as { requestId: string }).requestId);
    expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
  });

  it('only shows an order of the own Shopify store', async () => {
    orders[0] = order('a', { platformId: 'shopify', status: 'delivered', sla: null });
    show();
    await screen.findByText('OD-a', {}, SLOW);
    expect(screen.getAllByText(/^Own store \(Shopify\)/)).toHaveLength(2); // the filter and the row
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select order OD-a' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all orders on this page' }));
    expect(screen.getByText('1 selected')).toBeTruthy();
    const dialog = await openOrder('OD-a');
    expect(within(dialog).getByText('Managed in Shopify')).toBeTruthy();
    expect(within(dialog).getByText(/Pack, change, cancel or return it in Shopify/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Print|Mark|Cancel order|Record/ })).toBeNull();
    expect(within(dialog).queryByText('Expected payout')).toBeNull();
    for (const group of within(dialog).getAllByRole<HTMLFieldSetElement>('group')) expect(group.disabled).toBe(true);
  });
});

describe('Printing', () => {
  const seller = {
    name: 'Ramanuj Traders',
    gstin: '24ABCDE1234F1Z5',
    address: {
      kind: 'registered' as const,
      line1: '1 MG Road',
      line2: null,
      city: 'Rajkot',
      state: 'Gujarat',
      pincode: '360001',
    },
    state: 'Gujarat',
  };
  const line = {
    sku: 'KURTI-M',
    name: 'Kurti (M)',
    hsn: '6204',
    gstRate: 5,
    qty: 2,
    pricePaise: 49_950,
    taxablePaise: 95_142,
    cgstPaise: 2_379,
    sgstPaise: 2_379,
    igstPaise: 0,
    totalPaise: 99_900,
  };
  const invoice = {
    id: 'a',
    orderId: 'OD-a',
    invoiceNo: 'INV/26-27/00001',
    invoicedAt: '2026-12-29T20:00:00.000Z', // the 30th in India
    orderedAt: '2026-12-29T10:35:00.000Z',
    seller,
    buyer: { name: 'Asha', state: 'Gujarat', stateCode: '24', pincode: '360001' },
    sameState: true,
    lines: [line],
    totals: line,
    amountInWords: 'Nine Hundred Ninety Nine Rupees Only',
  };

  it('says that the number is for good before it makes an invoice', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    fireEvent.click(button('Print invoices'));
    expect(confirm.mock.calls[0][0]).toContain('keeps it for good');
    expect(calls).toEqual([]);
  });

  it('shows the invoices, prints only them, and leads to what the other orders lack', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const print = vi.fn();
    vi.stubGlobal('print', print);
    documents = {
      ...documents,
      seller,
      invoices: [invoice],
      blocked: [
        {
          id: 'b',
          orderId: 'OD-b',
          problems: ["Add the buyer's state to the order.", 'Add the HSN code of K-2 in the catalog.'],
        },
      ],
    };
    show();
    await screen.findByText('OD-a', {}, SLOW);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all orders on this page' }));
    fireEvent.click(button('Print invoices'));
    const dialog = await screen.findByRole('dialog', { name: 'Invoices' });
    const paper = within(dialog).getByRole('article');
    for (const text of [
      'INV/26-27/00001',
      'Ramanuj Traders',
      'Nine Hundred Ninety Nine Rupees Only',
      'Place of supply: Gujarat (24)',
      'Invoice date: 30 Dec 2026',
    ])
      expect(paper.textContent).toContain(text);
    expect(within(paper).getAllByText('2.5%')).toHaveLength(2);
    expect(within(paper).queryByText('IGST')).toBeNull();
    fireEvent.click(button('Print', dialog));
    expect(print).toHaveBeenCalledTimes(1);

    // The print rule itself, tried on the page: jsdom does not print.
    const css = readFileSync('src/components/seller-hub/orders/orders.css', 'utf8');
    const hides = /\n {2}(body:has[^{]+?) \{\n {4}display: none/.exec(css)![1];
    const hidden = [...document.querySelectorAll(hides)];
    const gone = (e: Element) => hidden.some(h => h.contains(e));
    expect(gone(screen.getByText('Menu of the app'))).toBe(true);
    expect(gone(button('Print', dialog))).toBe(true);
    expect(gone(within(dialog).getByRole('alert'))).toBe(true);
    expect(gone(paper)).toBe(false);
    expect([...paper.querySelectorAll('*')].some(gone)).toBe(false);

    expect(button('Open the catalog', dialog)).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'OD-b' })[0]);
    expect(screen.queryByRole('dialog', { name: 'Invoices' })).toBeNull();
    expect(await screen.findByRole('dialog', { name: 'Order OD-b' })).toBeTruthy();
  });

  it('puts the PIN, the AWB and the return address on a label, and counts the items that do not fit', async () => {
    const items = Array.from({ length: 8 }, (_, n) => ({ sku: `S-${n + 1}`, name: 'Kurti', qty: 2 }));
    const buyer = { name: 'Asha', state: 'Gujarat', pincode: '380015' };
    const label = { id: 'a', orderId: 'OD-a', platformId: 'meesho', buyer, awb: '111', courier: 'Delhivery', items };
    documents = { ...documents, kind: 'label', seller, labels: [label] };
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    let done = () => {};
    papersReady = new Promise(resolve => (done = resolve));
    fireEvent.click(button('Print labels'));
    await waitFor(() => expect(isOff(button('Print labels'))).toBe(true));
    expect(button('Print labels').disabled).toBe(false); // it would lose the keyboard, and the window gives it back here
    fireEvent.click(button('Print labels'));
    expect(calls).toHaveLength(1);
    done();
    const text = (await screen.findByRole('article')).textContent;
    for (const part of ['Asha', 'PIN 380015', '111', 'Delhivery', '(Meesho)', '1 MG Road', 'and 4 more pieces'])
      expect(text).toContain(part);
    expect(text).not.toContain('S-7');
  });

  it('prints one list for each courier, with room for the signatures', async () => {
    const row = { id: 'a', orderId: 'OD-a', awb: '111', pincode: '380015', state: 'Gujarat', pieces: 2 };
    const manifests = [
      { courier: 'Delhivery', orders: [row] },
      { courier: null, orders: [{ ...row, id: 'b', orderId: 'OD-b', awb: null }] },
    ];
    documents = { ...documents, kind: 'manifest', seller, manifests };
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    fireEvent.click(button('Print courier list'));
    const [first, second] = await screen.findAllByRole('article');
    expect(first.textContent).toContain('Courier: Delhivery');
    expect(first.textContent).toContain('Received by the courier (name, signature, time)');
    expect(first.textContent).not.toContain('OD-b');
    expect(second.textContent).toContain('Courier: not written down');
  });

  it('shows no button to a tab the role cannot open', async () => {
    areas = ['orders', 'stock'];
    documents = {
      ...documents,
      kind: 'label',
      blocked: [{ id: 'a', orderId: 'OD-a', problems: ['Add your pickup address in the business details.'] }],
    };
    show();
    await screen.findByText('OD-a', {}, SLOW);
    pick('OD-a');
    fireEvent.click(button('Print labels'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Ask the owner of the business/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Open business details' })).toBeNull();
    expect(button('Print', dialog).disabled).toBe(true);
  });
});

describe('Returns', () => {
  it('shows the rate and the reasons, and asks again for other days', async () => {
    returns = {
      days: 30,
      shipped: 20,
      returned: 3,
      rto: 1,
      ratePct: 20,
      byReason: [
        { reason: null, orders: 3 },
        { reason: 'size_fit', orders: 1 },
      ],
      bySku: [{ sku: 'KURTI-M', name: 'Kurti (M)', sold: 10, returned: 4, ratePct: 40 }],
      byPlatform: [{ platformId: 'direct', sold: 20, returned: 4, ratePct: 20 }],
    };
    show('/seller-hub?tab=returns');
    expect(await screen.findByText('Came back', {}, SLOW)).toBeTruthy();
    expect(screen.getByText('Check the size chart in the listing against the real pieces.')).toBeTruthy();
    expect(within(screen.getByText('Size or fit').closest('tr')!).getByText('25%')).toBeTruthy();
    expect(screen.getByText('Own sale')).toBeTruthy();
    fireEvent.click(button('90 days'));
    await waitFor(() => expect(asked).toContain('/orders/returns?days=90'));
  });
});
