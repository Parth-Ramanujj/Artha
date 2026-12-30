import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../../i18n';
import { HubContext, type SellerArea } from '../hub';
import AnalyticsTab from './AnalyticsTab';
import type { Analytics } from './types';

const sums = {
  orders: 4,
  revenuePaise: 160_000,
  returns: 1,
  returnsPaise: 40_000,
  feesPaise: 12_000,
  feeGstPaise: 2_160,
  gstPaise: 5_714,
  costPaise: 60_000,
  profitPaise: 42_286,
  marginPct: 37.0003,
  pieces: 3,
  piecesWithoutCost: 0,
  piecesWithoutFees: 0,
};
const full: Analytics = {
  ...sums,
  days: 30,
  from: '2026-12-01',
  to: '2026-12-30',
  ordersToday: 1,
  marketplaces: [
    { ...sums, platformId: 'meesho', missing: [] },
    { ...sums, platformId: 'direct', missing: [], profitPaise: -1_000, marginPct: -2 },
  ],
  topSkus: [{ sku: 'SKU-1', name: 'Kurti', pieces: 3, revenuePaise: 120_000, profitPaise: null }],
  daily: [
    { day: '2026-12-29', orders: 3, revenuePaise: 120_000, profitPaise: 42_286 },
    { day: '2026-12-30', orders: 1, revenuePaise: 40_000, profitPaise: null },
  ],
  liveListings: 12,
  stockOuts: 2,
  failedSyncs: 0,
};

let answer: Analytics;
let asked: string[];
beforeEach(() => {
  answer = full;
  asked = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('fetch', (input: string) => {
    if (input.endsWith('/seller-hub/readiness'))
      return Promise.resolve(new Response(JSON.stringify({ items: [{ percent: 100 }, { percent: 60 }] })));
    asked.push(input.split('?')[1]);
    return Promise.resolve(new Response(JSON.stringify(answer)));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = vi.fn();
const show = (filters = '', closed: SellerArea[] = []) =>
  render(
    <MemoryRouter initialEntries={[`/seller-hub?tab=analytics${filters}`]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <HubContext
          value={{
            role: 'owner',
            can: area => !closed.includes(area),
            platforms: [],
            platformName: id => (id === 'direct' ? 'Own sale' : 'Meesho'),
            open,
          }}
        >
          <AnalyticsTab />
        </HubContext>
      </QueryClientProvider>
    </MemoryRouter>,
  );
/** What a tile says under its name. */
const tile = (name: string) =>
  screen.getAllByRole('term').find(t => t.textContent === name)!.nextElementSibling!.textContent;

it('shows the tiles, profit and loss per marketplace, and the numbers of the charts as a table', async () => {
  show();
  await screen.findByText('1 Dec 2026 to 30 Dec 2026');
  expect(tile('Profit')).toBe('₹422.86Margin 37%');
  expect(tile('Returns')).toBe('125% of the orders, ₹400.00');
  const own = within(screen.getByRole('row', { name: /Own sale/ })).getAllByRole('cell');
  expect(own.map(c => c.textContent)).toEqual([
    '4',
    '₹1,600.00',
    '−₹400.00Orders returned: 1',
    '−₹57.14',
    '−₹120.00',
    '−₹21.60',
    '−₹600.00',
    '−₹10.00',
    '−2%',
  ]);
  expect(screen.getByRole('row', { name: /29 Dec 2026/, hidden: true }).textContent).toContain('₹1,200.00₹422.86');
  expect(screen.queryByText(/real profit is lower/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
  expect(open).toHaveBeenCalledWith('stock?issue=out');
});

it('says how many marketplaces have all their papers, and links to what is missing', async () => {
  show();
  await waitFor(() => expect(tile('Ready marketplaces')).toBe('1 of 2See what is missing'));
  fireEvent.click(screen.getByRole('button', { name: 'See what is missing' }));
  expect(open).toHaveBeenCalledWith('onboarding');
});

it('hides the profit until cost prices exist, and says how many pieces have none', async () => {
  answer = {
    ...full,
    profitPaise: null,
    marginPct: null,
    costPaise: 0,
    piecesWithoutCost: 3,
    marketplaces: [
      {
        ...sums,
        platformId: 'meesho',
        missing: [],
        profitPaise: null,
        marginPct: null,
        costPaise: 0,
        piecesWithoutCost: 3,
      },
    ],
  };
  show();
  await screen.findByText(/Pieces sold without a cost price: 3 of 3/);
  expect(tile('Profit')).toBe('Not knownShown when cost prices are filled in');
  const top = screen.getByRole('region', { name: 'Top 10 products' });
  expect(within(top).queryByRole('columnheader', { name: 'Profit' })).toBeNull();
  expect(screen.getByRole('row', { name: /Meesho/ }).textContent).toContain('Not known');
  fireEvent.click(screen.getByRole('button', { name: 'Add cost prices' }));
  expect(open).toHaveBeenCalledWith('catalog?issue=cost');
});

it('marks a marketplace whose fees are missing: its profit is too high', async () => {
  answer = {
    ...full,
    piecesWithoutFees: 2,
    marketplaces: [{ ...full.marketplaces[0], piecesWithoutFees: 2, missing: ['shipping'] }],
  };
  show();
  await screen.findByText('Pieces with a fee or GST % that is not known: 2. The real profit is lower than shown.');
  const row = screen.getByRole('row', { name: /Meesho/ });
  expect(row.textContent).toContain('Missing: Shipping');
  expect(row.textContent).toContain('The real profit is lower');
});

it('asks for the chosen period, and for 30 days when the address has another number', async () => {
  show('&days=45');
  await screen.findByText('1 Dec 2026 to 30 Dec 2026');
  expect(asked).toEqual(['days=30']);
  fireEvent.click(screen.getByRole('button', { name: 'Last 90 days' }));
  await waitFor(() => expect(asked).toEqual(['days=30', 'days=90']));
});

it('offers no links to tabs that are closed for this person', async () => {
  answer = { ...full, piecesWithoutCost: 1, failedSyncs: 3 };
  show('', ['catalog', 'stock', 'connections']);
  await screen.findByText(/Pieces sold without a cost price/);
  expect(screen.queryByRole('button', { name: /Show them|Add cost prices|See what failed/ })).toBeNull();
});

it('draws one bar a day in each of the two charts, hidden from screen readers', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 220));
  show();
  const chart = (await screen.findByText('Revenue per day (₹)')).closest('figure')!;
  await waitFor(() => expect(chart.querySelectorAll('.recharts-bar-rectangle path')).toHaveLength(2));
  expect(chart.textContent).toMatch(/30 ?Dec/);
  expect(chart.querySelector('svg')!.closest('[aria-hidden=true]')).toBeTruthy();
  expect(document.querySelectorAll('.recharts-bar-rectangle path')).toHaveLength(4);
  expect(document.querySelector('figure [tabindex="0"]')).toBeNull();
});
