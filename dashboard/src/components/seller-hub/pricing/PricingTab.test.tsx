import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../../i18n';
import type { SellerPlatform } from '../../../types/sellerHub';
import { ToastProvider } from '../../Toast';
import { HubContext, type SellerArea } from '../hub';
import PricingTab from './PricingTab';
import type { ApplyPrice, Payout, PriceCell, PriceRow, PricingSettings } from './types';

const KNOWN = [
  { kind: 'referral', value: 10 },
  { kind: 'shipping', value: 5000 },
] as const;
const platforms = [
  { id: 'meesho', name: 'Meesho', feeRules: KNOWN },
  { id: 'flipkart', name: 'Flipkart', feeRules: KNOWN },
  { id: 'ajio', name: 'AJIO', feeRules: [{ kind: 'referral', value: 10 }] },
] as unknown as SellerPlatform[];

const payout = (pricePaise: number, costPaise: number | null, missing: Payout['missing'] = []): Payout => {
  const priceWithoutGst = Math.round(pricePaise / 1.05);
  const profit = costPaise === null ? null : priceWithoutGst - 9000 - costPaise;
  return {
    pricePaise,
    priceWithoutGst,
    fees: [
      { kind: 'referral', paise: 4000, rule: { kind: 'referral', value: 10 } },
      { kind: 'shipping', paise: 5000, rule: { kind: 'shipping', value: 5000 } },
    ],
    feesTotal: 9000,
    feeGst: 1620,
    tcs: 190,
    tds: 40,
    payout: pricePaise - 9000 - 1620 - 230,
    profit,
    marginPct: profit === null ? null : (profit / priceWithoutGst) * 100,
    missing,
  };
};

/** A small server that keeps the prices. */
let rows: PriceRow[];
let settings: PricingSettings;
let refuse: Record<string, string>;
let applied: ApplyPrice[][];
let saved: unknown[];
let asked: URL[];
let slow: boolean;

const row = (n: number, costPaise: number | null, suggested: Partial<PriceCell['suggestion']> = {}): PriceRow => {
  const cell = (platformId: string, missing: Payout['missing'] = []): PriceCell => ({
    platformId,
    pricePaise: 40_000,
    ownPrice: false,
    payout: payout(40_000, costPaise, missing),
    suggestion:
      costPaise === null || missing.length
        ? null
        : { pricePaise: 44_900, marginPct: 20, capped: false, belowMin: false, ...suggested },
  });
  return {
    skuId: `id-${n}`,
    productId: `p-${n}`,
    sku: `SKU-${n}`,
    name: 'Kurti',
    color: 'Red',
    size: 'M',
    mrpPaise: 99_900,
    pricePaise: 40_000,
    costPaise,
    gstRate: 5,
    best: costPaise === null ? null : 'flipkart',
    cells: [cell('meesho'), cell('flipkart'), cell('ajio', ['shipping'])],
  };
};

beforeEach(() => {
  rows = [row(1, 20_000), row(2, 20_000, { capped: true, belowMin: true }), row(3, null)];
  settings = {
    targetMarginPct: 20,
    minMarginPct: 5,
    roundTo9: true,
    zone: 'national',
    tcsPct: 0.5,
    tdsPct: 0.1,
    claimFeeGst: true,
    tolerancePaise: 500,
    multipliers: { meesho: 1.1 },
  };
  refuse = {};
  applied = [];
  saved = [];
  asked = [];
  slow = false;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    asked.push(url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const answer = (value: unknown) => Promise.resolve(new Response(JSON.stringify(value)));
    if (url.pathname.endsWith('/pricing/settings')) {
      if (init?.method === 'PUT') saved.push(body);
      else if (slow) return new Promise(() => {});
      return answer((settings = { ...settings, ...body }));
    }
    if (url.pathname.endsWith('/pricing/apply')) {
      const items = body.items as ApplyPrice[];
      applied.push(items);
      const refused = items.filter(i => refuse[i.skuId]).map(i => ({ ...i, reason: refuse[i.skuId] }));
      const ok = items.filter(i => !refuse[i.skuId]);
      rows = rows.map(r => ({
        ...r,
        cells: r.cells.map(c => {
          const item = ok.find(i => i.skuId === r.skuId && i.platformId === c.platformId);
          if (!item) return c;
          const pricePaise = item.pricePaise ?? r.pricePaise!;
          return { ...c, pricePaise, ownPrice: item.pricePaise !== null, payout: payout(pricePaise, r.costPaise) };
        }),
      }));
      return answer({ saved: ok.length, refused });
    }
    const ids = url.searchParams.get('platformIds')!.split(',');
    const found = rows.filter(r => r.sku.includes(url.searchParams.get('search') ?? ''));
    return answer({
      platforms: platforms.filter(p => ids.includes(p.id)).map(({ id, name }) => ({ id, name })),
      items: found.map(r => ({ ...r, cells: r.cells.filter(c => ids.includes(c.platformId)) })),
      total: found.length,
      page: 1,
      pageSize: 50,
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = vi.fn();
const show = (filters = '&platforms=meesho,flipkart,ajio', closed: SellerArea[] = []) =>
  render(
    <MemoryRouter initialEntries={[`/seller-hub?tab=pricing${filters}`]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <HubContext
            value={{
              role: 'owner',
              can: area => !closed.includes(area),
              platforms,
              platformName: id => platforms.find(p => p.id === id)?.name ?? id,
              open,
            }}
          >
            <PricingTab />
          </HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
const line = async (sku: string) => within(await screen.findByRole('row', { name: new RegExp(sku) }));

it('shows payout, profit and the best marketplace, and no profit where a fee is not known', async () => {
  show();
  const first = await line('SKU-1');
  expect(first.getAllByText('To your bank: ₹291.50')).toHaveLength(2);
  expect(first.getAllByText('Profit: ₹90.95 (23.9%)')).toHaveLength(2);
  expect(first.getAllByText('Best margin')).toHaveLength(1);
  const cells = first.getAllByRole('cell');
  expect(within(cells[4]).getByText('Best margin')).toBeTruthy();
  expect(cells[5].textContent).toContain('Profit not known. Missing: Shipping');
  expect(cells[5].textContent).not.toMatch(/To your bank|Suggested/);
});

it('shows only marketplaces with known fees until some are chosen', async () => {
  show('');
  await line('SKU-1');
  expect(asked.find(u => u.pathname.endsWith('/table'))!.searchParams.get('platformIds')).toBe('meesho,flipkart');
  fireEvent.click(screen.getByRole('button', { name: 'Flipkart' }));
  await waitFor(() => expect(screen.queryByRole('columnheader', { name: 'Flipkart' })).toBeNull());
  // The last one stays: without any the page would show the first three again.
  fireEvent.click(screen.getByRole('button', { name: 'Meesho' }));
  expect(screen.getByRole('columnheader', { name: 'Meesho' })).toBeTruthy();
});

it('asks for the cost price instead of a profit, only where the catalog is open', async () => {
  show();
  const third = await line('SKU-3');
  expect(third.queryByText(/Profit: |Suggested/)).toBeNull();
  fireEvent.click(third.getByRole('button', { name: 'Add the cost price: SKU-3' }));
  expect(open).toHaveBeenCalledWith('catalog?product=p-3');
  cleanup();
  show(undefined, ['catalog']);
  expect((await line('SKU-3')).queryByRole('button', { name: /Add the cost price/ })).toBeNull();
});

it('uses one suggested price, and keeps the keyboard focus in the cell', async () => {
  show();
  fireEvent.click((await line('SKU-1')).getByRole('button', { name: 'Use it: ₹449.00, SKU-1, Meesho' }));
  await waitFor(() => expect(applied).toEqual([[{ skuId: 'id-1', platformId: 'meesho', pricePaise: 44_900 }]]));
  const price = await screen.findByRole('button', { name: '₹449.00, SKU-1, Meesho: Show the calculation' });
  expect(document.activeElement).toBe(price);
  expect((await line('SKU-1')).getByText('Own price')).toBeTruthy();
});

it('asks how many prices change before it uses the suggestions of the marked rows, and shows the refused ones', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  refuse = { 'id-2': 'The price is above the MRP' };
  show();
  await line('SKU-1');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Mark all products on this page' }));
  const ajio = screen.getByRole('button', { name: 'AJIO (0)' });
  fireEvent.click(ajio);
  expect(confirm).not.toHaveBeenCalled();
  const meesho = screen.getByRole('button', { name: 'Meesho (2)' });
  fireEvent.click(meesho);
  expect(confirm.mock.calls[0][0]).toContain('Prices to change on Meesho: 2.');
  expect(confirm.mock.calls[0][0]).toContain('Still under your minimum margin, because the MRP allows no more: 1');
  expect(applied).toEqual([]);
  fireEvent.click(meesho);
  await waitFor(() => expect(applied[0].map(i => i.skuId)).toEqual(['id-1', 'id-2']));
  expect(await screen.findByText('SKU-2, Meesho: The price is above the MRP')).toBeTruthy();
});

it('explains the calculation line by line and saves an own price in paise', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, Meesho: Show the calculation' }));
  const dialog = within(screen.getByRole('dialog', { name: 'SKU-1: Meesho' }));
  const amount = (name: string) =>
    dialog.getAllByRole('row', { name: new RegExp(name) })[0].lastElementChild!.textContent;
  expect(amount('Price the buyer pays')).toBe('₹400.00');
  expect(amount('Commission 10%')).toBe('−₹40.00');
  expect(amount('TCS')).toBe('−₹1.90');
  expect(amount('Comes to your bank')).toBe('₹291.50');
  expect(amount('Cost price')).toBe('−₹200.00');
  expect(amount('Profit')).toBe('₹90.95');
  expect(dialog.getAllByRole('row', { name: /GST on these fees/ })).toHaveLength(1); // he gets it back: no cost

  const input = dialog.getByRole('textbox', { name: 'Your price on Meesho (₹)' });
  fireEvent.change(input, { target: { value: '12rs' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save the price' }));
  expect(dialog.getByRole('alert').textContent).toBe('Write a price in rupees, such as 499.');
  expect(applied).toEqual([]);

  refuse = { 'id-1': 'The price is above the MRP' };
  fireEvent.change(input, { target: { value: '₹1,180.50' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save the price' }));
  await dialog.findByText('The price is above the MRP');
  expect(applied).toEqual([[{ skuId: 'id-1', platformId: 'meesho', pricePaise: 118_050 }]]);

  refuse = {};
  fireEvent.change(input, { target: { value: '500' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save the price' }));
  fireEvent.click(await dialog.findByRole('button', { name: 'Back to the catalog price' }));
  await waitFor(() => expect(applied).toHaveLength(3));
  await waitFor(() => expect(dialog.queryByRole('button', { name: 'Back to the catalog price' })).toBeNull());
  expect(document.activeElement).toBe(input);
  expect(applied[2]).toEqual([{ skuId: 'id-1', platformId: 'meesho', pricePaise: null }]);
});

it('keeps a price that is typed while another one is being saved', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, Meesho: Show the calculation' }));
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Your price on Meesho (₹)' });
  fireEvent.change(input, { target: { value: '500' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save the price' }));
  fireEvent.change(input, { target: { value: '520' } });
  await screen.findByText('Saved');
  expect(applied).toEqual([[{ skuId: 'id-1', platformId: 'meesho', pricePaise: 50_000 }]]);
  expect(input.value).toBe('520');
});

it('counts the GST on fees as a cost when the seller does not get it back', async () => {
  rows = rows.map(r => ({
    ...r,
    cells: r.cells.map(c => ({ ...c, payout: { ...c.payout!, profit: c.payout!.profit! - 1620 } })),
  }));
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, Meesho: Show the calculation' }));
  expect(screen.getAllByRole('row', { name: /GST on these fees/ })).toHaveLength(2);
});

it('says why a fee is missing: not in Artha, or no rule for this product', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, AJIO: Show the calculation' }));
  expect(screen.getByText('Artha does not have these fees of AJIO yet: Shipping')).toBeTruthy();
  cleanup();
  rows = rows.map(r => ({ ...r, cells: r.cells.map(c => ({ ...c, payout: payout(40_000, null, ['shipping']) })) }));
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, Meesho: Show the calculation' }));
  expect(
    screen.getByText('No rule of Meesho fits this product: Shipping. Check its category and weight.'),
  ).toBeTruthy();
});

it('sends only the settings that changed, and the whole list of multiples', async () => {
  show();
  await line('SKU-1');
  fireEvent.click(screen.getByRole('button', { name: 'Margin and tax settings' }));
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByRole('spinbutton', { name: label }), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(saved).toEqual([]);
  type('Target margin (%)', '25.5');
  type('Allowed difference in payments (₹)', '7.5');
  type('Flipkart', '0.95');
  slow = true;
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(saved).toEqual([
      { targetMarginPct: 25.5, tolerancePaise: 750, multipliers: { meesho: 1.1, flipkart: 0.95 } },
    ]),
  );
  // Opened again at once: with the old list the next save would take the 0.95 away.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Margin and tax settings' }));
  expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Flipkart' }).value).toBe('0.95');
});

it('keeps the keyboard on the page when all products are shown again', async () => {
  show('&q=nothing');
  fireEvent.click(await screen.findByRole('button', { name: 'Show all products' }));
  expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  expect(await screen.findByRole('checkbox', { name: /SKU-1/ })).toBeTruthy();
});

it('says that a price over one crore is too much, and sends nothing', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: '₹400.00, SKU-1, Meesho: Show the calculation' }));
  const input = screen.getByRole('textbox', { name: 'Your price on Meesho (₹)' });
  fireEvent.change(input, { target: { value: '10000000.01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save the price' }));
  expect(screen.getByText('A price can be ₹1,00,00,000.00 at most.')).toBeTruthy();
  expect(applied).toEqual([]);
  fireEvent.change(input, { target: { value: '10000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save the price' }));
  await waitFor(() => expect(applied).toHaveLength(1));
});

it('takes as many decimals of a percent as the server keeps', async () => {
  show();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Margin and tax settings' })).toHaveProperty('disabled', false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Margin and tax settings' }));
  const input = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'TCS (%)' });
  for (const [value, right] of [
    ['0.125', true],
    ['0.1255', false],
  ] as const) {
    fireEvent.change(input, { target: { value } });
    expect(input.checkValidity(), value).toBe(right);
  }
});
