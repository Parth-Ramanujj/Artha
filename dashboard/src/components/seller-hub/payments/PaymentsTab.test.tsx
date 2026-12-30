import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../../i18n';
import type { SellerPlatform } from '../../../types/sellerHub';
import { ToastProvider } from '../../Toast';
import { HubContext, type SellerArea } from '../hub';
import PaymentsTab from './PaymentsTab';
import type { PaymentImport, Settlement, SettlementList } from './types';

const platforms = [
  { id: 'meesho', name: 'Meesho' },
  { id: 'flipkart', name: 'Flipkart' },
] as SellerPlatform[];

const order = (orderId: string, patch: Partial<Settlement>): Settlement => ({
  id: orderId,
  platformId: 'meesho',
  orderId,
  status: 'delivered',
  orderedAt: '2026-12-29T20:00:00.000Z', // the 30th in India
  expectedPaise: 31_000,
  paidPaise: null,
  differencePaise: null,
  state: null,
  payments: [],
  ...patch,
});
const SHORT = order('OD-1', {
  paidPaise: 26_000,
  differencePaise: -5_000,
  state: 'short',
  payments: [
    { ref: 'UTR77', paise: 30_000, on: '2026-12-28' },
    { ref: 'row-0a1b', paise: -4_000, on: null },
  ],
});

/** A small server: the payments that were asked for, and the file that was sent. */
let items: Settlement[];
let asked: URLSearchParams[];
let sent: { path: string; body: FormData }[];
let result: PaymentImport;
let failure: string | null;

beforeEach(() => {
  items = [SHORT, order('OD-2', {}), order('OD-3', { status: 'rto', expectedPaise: null, paidPaise: 0 })];
  asked = [];
  sent = [];
  failure = null;
  result = {
    updated: 3,
    unchanged: 1,
    states: { matched: 1, short: 2, over: 0, unchecked: 1 },
    unknownOrders: ['X-9'],
    unknownCount: 1,
    rowsWithoutOrder: 2,
    errors: ['Row 7 (order OD-8): "abc" is not an amount'],
    errorCount: 1,
  };
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    const answer = (value: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status }));
    if (init?.method === 'POST') {
      sent.push({ path: url.pathname, body: init.body as FormData });
      if (failure) return answer({ message: failure }, 400);
      return answer(
        url.pathname.endsWith('/preview')
          ? {
              headings: ['Order ID', 'Fee', 'Net'],
              columns: { orderId: 0 },
              rows: [['OD-1', '-40', '260']],
              rowCount: 1200,
            }
          : result,
      );
    }
    asked.push(url.searchParams);
    return answer({
      items: items.filter(i => !url.searchParams.get('state') || i.state === url.searchParams.get('state')),
      total: items.length,
      page: 1,
      limit: 50,
      counts: { matched: 0, short: 1, over: 0, unpaid: 1, unchecked: 1 },
      totals: { expectedPaise: 62_000, paidPaise: 26_000, differencePaise: -5_000 },
    } satisfies SettlementList);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = vi.fn();
function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
const address = () => screen.getByTestId('address').textContent;
const show = (filters = '', closed: SellerArea[] = []) =>
  render(
    <MemoryRouter initialEntries={[`/seller-hub?tab=payments${filters}`]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <HubContext
            value={{
              role: 'accountant',
              can: area => !closed.includes(area),
              platforms,
              platformName: id => platforms.find(p => p.id === id)?.name ?? id,
              open,
            }}
          >
            <PaymentsTab />
            <Address />
          </HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

it('shows what should come, what came and the difference, with the payments of the order', async () => {
  show();
  const row = await screen.findByRole('row', { name: /OD-1/ });
  expect(
    within(row)
      .getAllByRole('cell')
      .slice(0, 5)
      .map(c => c.textContent),
  ).toEqual(['Delivered', '₹310.00', '₹260.00', '−₹50.00', 'Paid too little']);
  expect(row.textContent).toContain('Meesho, 30 Dec 2026');
  const payments = within(row).getAllByRole('listitem', { hidden: true });
  expect(payments.map(p => p.textContent)).toEqual(['₹300.00, 28 Dec 2026UTR77', '−₹40.00']);
  expect(screen.getByRole('row', { name: /OD-2/ }).textContent).toContain('Not paid yet');
  expect(screen.getByRole('row', { name: /OD-3/ }).textContent).toContain('The order was cancelled or came back');
  fireEvent.click(within(row).getByRole('button', { name: 'Open order OD-1' }));
  expect(open).toHaveBeenCalledWith('orders?q=OD-1');
});

it('reads the filters of a link and keeps the choice in the address', async () => {
  show('&state=short&platform=meesho&from=2026-12-01&page=2');
  await screen.findByRole('row', { name: /OD-1/ });
  expect(Object.fromEntries(asked[0])).toEqual({
    state: 'short',
    platformId: 'meesho',
    from: '2026-12-01',
    page: '2',
  });
  expect(screen.getByRole('button', { name: 'Paid too little (1)' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Not paid yet (1)' }));
  await waitFor(() => expect(asked[asked.length - 1].get('state')).toBe('unpaid'));
  expect(address()).toBe('?tab=payments&state=unpaid&platform=meesho&from=2026-12-01');
});

it('imports a file only with a marketplace and both needed columns, and shows the result', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Add a payment file' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Add a payment file' }));
  const file = new File(['x'], 'december.csv');
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  await dialog.findByText('december.csv, 1,200 rows');
  expect(dialog.getByText('Choose the column of: Amount paid')).toBeTruthy();

  const check = dialog.getByRole('button', { name: 'Check the payments' });
  fireEvent.click(check);
  fireEvent.change(dialog.getByRole('combobox', { name: 'What is in the column Net' }), {
    target: { value: 'amount' },
  });
  fireEvent.click(check);
  expect(sent.map(s => s.path)).toEqual(['/api/seller-hub/orders/settlements/import/preview']);

  fireEvent.change(dialog.getByRole('combobox', { name: 'Marketplace' }), { target: { value: 'meesho' } });
  check.focus();
  const refreshed = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
  fireEvent.click(check);
  await dialog.findByText('Orders of this file found in Artha: 4. New payments saved for: 3.');
  expect(refreshed).toHaveBeenCalledWith({ queryKey: ['seller-hub', 'alerts'] }); // the server warns of short payments
  expect(sent[1].body.get('platformId')).toBe('meesho');
  expect(JSON.parse(String(sent[1].body.get('columns')))).toEqual({ orderId: 0, amount: 2 });
  expect((sent[1].body.get('file') as File).name).toBe('december.csv');
  expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Done' }));
  expect(dialog.getByText('Row 7 (order OD-8): "abc" is not an amount')).toBeTruthy();
  expect(dialog.getByText('X-9')).toBeTruthy();

  fireEvent.click(dialog.getByRole('button', { name: 'Show the orders that were paid too little' }));
  await waitFor(() => expect(address()).toBe('?tab=payments&state=short'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows why a file was refused and lets another one be chosen', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Add a payment file' }));
  failure = 'This file has no rows under its headings.';
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.csv')] } });
  expect(await screen.findByText('This file has no rows under its headings.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Choose the file' }).disabled).toBe(false);
});

it('gives no link to an order to a person who cannot open the orders', async () => {
  show('', ['orders']);
  await screen.findByRole('row', { name: /OD-1/ });
  expect(screen.queryByRole('button', { name: /Open order/ })).toBeNull();
});

it('keeps the keyboard on the page when all orders are shown again', async () => {
  items = [];
  show('&q=nothing');
  fireEvent.click(await screen.findByRole('button', { name: 'Show all orders' }));
  expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  expect(address()).not.toContain('q=');
});
