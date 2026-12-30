import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../../i18n';
import { RoleProvider } from '../../../hooks/useRole';
import { SellerHub } from '../../../pages/SellerHub';
import { ToastProvider } from '../../Toast';
import type { SellerArea } from '../hub';
import type { ListingPreview, ListingRow, ListingState, Mapping, MarketplaceAnswer } from './types';

const row = (sku: string, patch: Partial<ListingRow> = {}): ListingRow => ({
  skuId: `id-${sku}`,
  productId: `product-${sku}`,
  sku,
  name: 'Cotton kurti',
  color: 'Red',
  size: 'M',
  photo: null,
  state: 'ready',
  reason: null,
  title: 'Cotton kurti for women',
  pricePaise: 49900,
  mrpPaise: 99900,
  ownTitle: null,
  ownPricePaise: null,
  channelListingId: null,
  paused: false,
  submittedAt: null,
  problems: [],
  warnings: [],
  cells: [sku, 499],
  ...patch,
});

const emptyMapping: Mapping = {
  categories: {},
  columns: [],
  sheetName: null,
  headerRow: null,
  standardColumns: [
    { key: 'sku', label: 'SKU' },
    { key: 'price', label: 'Price' },
  ],
  fields: [
    { key: 'sku', label: 'SKU' },
    { key: 'color', label: 'Colour' },
    { key: 'price', label: 'Price' },
  ],
  ownCategories: ['Kurti'],
};

/** A small server that remembers. */
let rows: ListingRow[];
let byHand: boolean;
let areas: SellerArea[];
let mapping: Mapping;
let answer: MarketplaceAnswer;
/** A sentence with which every change and file is refused. */
let refusal: string | null;
let channels: object[];
let calls: { method: string; path: string; body: unknown }[];
const sent = () => calls.filter(c => c.method !== 'GET' || c.path.includes('file'));
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

const count = () => {
  const counts: Record<ListingState, number> = { ready: 0, problems: 0, submitted: 0, live: 0, rejected: 0 };
  for (const r of rows) counts[r.state]++;
  return counts;
};
const markSent = () => {
  if (!byHand) rows = rows.map(r => (r.state === 'ready' ? { ...r, state: 'submitted' } : r));
};

beforeEach(() => {
  rows = [];
  byHand = false;
  areas = ['listings', 'catalog'];
  mapping = emptyMapping;
  refusal = null;
  channels = [];
  calls = [];
  vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
    const path = input.split('/seller-hub/')[1];
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : init.body;
    if (path === 'team/me') return json({ role: 'catalog', areas });
    if (path === 'platforms')
      return json({
        items: [
          {
            id: 'meesho',
            name: 'Meesho',
            isActive: true,
            listingRules: { titleMax: 25 },
            panelUrl: 'https://m.example',
          },
        ],
      });
    if (path === 'channels') return json({ items: channels });
    if (path === 'assist/status') return json({ ready: false });
    calls.push({ method, path, body });
    if (path === 'listings/summary')
      return json({
        skus: rows.length,
        platforms: [{ platformId: 'meesho', name: 'Meesho', byHand, inFile: 0, ...count() }],
      });
    if (path.startsWith('listings/matrix'))
      return json({
        total: rows.length,
        page: 1,
        pageSize: 50,
        platforms: [{ platformId: 'meesho', name: 'Meesho' }],
        rows: rows.map(r => ({
          skuId: r.skuId,
          sku: r.sku,
          name: r.name,
          cells: [{ state: r.state, problems: r.problems.length }],
        })),
      });
    if (path.startsWith('listings/preview')) {
      const state = new URLSearchParams(path.split('?')[1]).get('state');
      const shown = rows.filter(r => !state || r.state === state);
      const preview: ListingPreview = {
        platformId: 'meesho',
        byHand,
        counts: count(),
        inFile: rows.filter(r => !r.problems.length && r.state !== 'live').length,
        total: shown.length,
        page: 1,
        pageSize: 50,
        columns: ['SKU*', 'Selling price'],
        rows: shown,
      };
      return json(preview);
    }
    if (path === 'listings/mapping/meesho' && method === 'GET') return json(mapping);
    if (path.startsWith('products/')) return json({ name: 'Cotton kurti', title: 'Kurti', skus: [] });
    if (refusal) return json({ message: refusal }, 400);
    if (path === 'listings/mapping/meesho') return json((mapping = { ...mapping, ...(body as object) }));
    if (path === 'listings/mapping/meesho/template')
      return json({
        sheetName: 'Template',
        headerRow: 3,
        leftOut: 2,
        columns: [
          { name: 'SKU*', field: 'sku', fixed: null, required: true, values: {} },
          { name: 'Fabric*', field: null, fixed: null, required: true, values: {} },
        ],
      });
    if (path === 'listings/status') {
      const { skuIds, status } = body as { skuIds: string[]; status: ListingState };
      rows = rows.map(r => (skuIds.includes(r.skuId) ? { ...r, state: status } : r));
      return json({ changed: skuIds.length });
    }
    if (path.startsWith('listings/meesho/result')) {
      rows = rows.map(r => ({ ...r, state: 'rejected', reason: 'Photo is blurred' }));
      return json(answer);
    }
    if (method === 'PUT') return json(rows[0]);
    if (!path.includes('stock-file')) markSent();
    return Promise.resolve(new Response('file'));
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const address = () => screen.getByTestId('address').textContent;

function start(filters: string) {
  localStorage.setItem('artha_user_role', 'operator');
  localStorage.setItem('artha_allowed_features', JSON.stringify(['sellerHub']));
  render(
    <MemoryRouter initialEntries={[`/seller-hub?tab=listings${filters}`]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoleProvider>
          <ToastProvider>
            <SellerHub />
            <Address />
          </ToastProvider>
        </RoleProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
const SLOW = { timeout: 5000 }; // the first test also loads the tab itself
async function show(filters = '&platform=meesho', heading = 'Products on Meesho') {
  start(filters);
  await screen.findByRole('heading', { name: heading }, SLOW);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const file = (name: string, size = 10) => {
  const f = new File(['x'], name);
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
/** Chooses a file in the window that the button opens. */
const choose = (name: string, f: File) =>
  fireEvent.change(button(name).nextElementSibling as HTMLInputElement, { target: { files: [f] } });

describe('Listings: all marketplaces', () => {
  it('opens a marketplace from the table, with the state an alert asked for', async () => {
    rows = [row('A1'), row('B2', { state: 'rejected', reason: 'Wrong size chart' })];
    start('&state=rejected');
    fireEvent.click(await screen.findByRole('button', { name: 'Meesho' }, SLOW));
    await screen.findByRole('heading', { name: 'Products on Meesho' });
    expect(address()).toBe('?tab=listings&platform=meesho&state=rejected');
    expect(await screen.findByText('Wrong size chart')).toBeTruthy();
    expect(screen.getByText('Fix what the reason says. It goes in the next file again.')).toBeTruthy();
    expect(screen.queryByRole('rowheader', { name: /A1/ })).toBeNull();
  });

  it('shows each SKU on every marketplace, and opens it there', async () => {
    rows = [row('A1'), row('B2', { state: 'rejected', reason: 'Wrong size chart' })];
    start('');
    fireEvent.click(await screen.findByRole('button', { name: 'B2, Meesho: Refused' }, SLOW));
    await screen.findByRole('heading', { name: 'Products on Meesho' });
    expect(address()).toBe('?tab=listings&platform=meesho&q=B2');
  });

  it('sends a person without products to the catalog', async () => {
    start('');
    fireEvent.click(await screen.findByRole('button', { name: 'Open the catalog' }, SLOW));
    await waitFor(() => expect(address()).toBe('?tab=catalog'));
  });
});

describe('Listings: one marketplace', () => {
  const hsn = { code: 'hsn_missing', message: 'The HSN code is missing', fixIn: 'catalog' as const, field: 'hsn' };

  it('says what is wrong with a SKU and goes to where it is fixed', async () => {
    rows = [
      row('B2', {
        state: 'problems',
        problems: [hsn, { code: 'photos_few', message: 'There are 0 photos, Meesho needs 1', fixIn: 'images' }],
      }),
    ];
    await show();
    expect(screen.getByText(/The HSN code is missing/).textContent).toContain('Must fix');
    fireEvent.click(button('Fix in photos: B2'));
    await waitFor(() => expect(address()).toBe('?tab=photos&platform=meesho&q=B2'));
    cleanup();
    await show();
    fireEvent.click(button('Fix in the catalog: B2'));
    await waitFor(() => expect(address()).toBe('?tab=catalog&product=product-B2'));
  });

  it('has no button to a part that the role cannot open', async () => {
    areas = ['listings'];
    rows = [row('B2', { state: 'problems', problems: [hsn] })];
    await show();
    expect(screen.getByText(/The HSN code is missing/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Fix in the catalog/ })).toBeNull();
  });

  it('downloads the upload file and then shows its SKUs as Sent, the one with a problem not', async () => {
    rows = [row('A1'), row('B2', { state: 'problems', problems: [hsn] })];
    await show();
    expect(screen.getByText('SKUs in it: 1, all without a problem. They become Sent.')).toBeTruthy();
    fireEvent.click(button('Excel (XLSX)'));
    await waitFor(() => expect(button('Sent (1)')).toBeTruthy());
    expect(sent().map(c => c.path)).toEqual(['listings/meesho/file?format=xlsx&live=false']);
    expect(button('Has problems (1)')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Also put in the SKUs that are live/ }));
    fireEvent.click(button('CSV'));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].path).toBe('listings/meesho/file?format=csv&live=true');
  });

  it("shows the server's sentence when a file cannot be made", async () => {
    rows = [row('B2', { state: 'problems', problems: [hsn] })];
    refusal = 'No product is ready for Meesho: 1 have problems to fix first';
    await show();
    fireEvent.click(button('Excel (XLSX)'));
    expect((await screen.findByRole('alert')).textContent).toContain(refusal);
  });

  it("fills the marketplace's own file, and does not send one over 5 MB", async () => {
    rows = [row('A1')];
    await show();
    choose("Fill the marketplace's own file", file('big.xlsx', 6 * 1024 * 1024));
    expect((await screen.findByRole('alert')).textContent).toContain('The file is over 5 MB.');
    expect(sent()).toHaveLength(0);
    choose("Fill the marketplace's own file", file('Meesho.xlsm'));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ method: 'POST', path: 'listings/meesho/fill?live=false' });
    expect(((sent()[0].body as FormData).get('file') as File).name).toBe('Meesho.xlsm');
  });

  it('reads the answer file and says what it did not understand', async () => {
    rows = [row('A1', { state: 'submitted' })];
    answer = {
      live: 0,
      rejected: 1,
      waiting: 3,
      columns: { sku: 'SKU', status: 'QC status', reason: 'Remarks', channelListingId: null },
      unknownWords: [{ word: 'On hold', rows: 2 }],
      unknownSkus: ['ZZ9'],
      unknownSkuCount: 1,
      notRead: 0,
    };
    await show();
    choose('Choose the answer file', file('answer.csv'));
    const dialog = await screen.findByRole('dialog', { name: 'Answer of Meesho' });
    for (const text of ['Refused: 1', 'On hold, rows: 2', 'ZZ9', 'Columns that were read: SKU, QC status, Remarks'])
      expect(within(dialog).getByText(text)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the refused SKUs' }));
    expect(await screen.findByText('Photo is blurred')).toBeTruthy();
    expect(address()).toContain('state=rejected');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Products on Meesho'));
  });

  it('a marketplace without bulk upload gets a listing sheet, which sends nothing', async () => {
    byHand = true;
    rows = [row('A1')];
    await show();
    expect(screen.getByText('SKUs in it: 1, all without a problem.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: "Fill the marketplace's own file" })).toBeNull();
    fireEvent.click(button('Excel (XLSX)'));
    await screen.findByText('File downloaded');
    expect(button('Ready (1)')).toBeTruthy();
  });

  it('changes the status of the ticked rows', async () => {
    rows = [row('A1'), row('B2'), row('C3')];
    await show();
    fireEvent.click(button('Change the status')); // nothing is ticked yet
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tick all rows of this page' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tick B2' }));
    type('New status of the ticked rows', 'live');
    fireEvent.click(button('Change the status'));
    await waitFor(() => expect(button('Live (2)')).toBeTruthy());
    expect(sent()).toEqual([
      {
        method: 'POST',
        path: 'listings/status',
        body: { platformId: 'meesho', skuIds: ['id-A1', 'id-C3'], status: 'live' },
      },
    ]);
    expect(screen.getByText('Ticked rows: 0')).toBeTruthy();
  });

  it('shows every column exactly as it goes in the file', async () => {
    rows = [row('A1')];
    await show();
    fireEvent.click(button('All columns: A1'));
    const dialog = screen.getByRole('dialog');
    expect([...dialog.querySelectorAll('dt, dd')].map(e => e.textContent)).toEqual([
      'SKU*',
      'A1',
      'Selling price',
      '499',
    ]);
  });
});

describe('Listings: the seller panel', () => {
  const panel = () => screen.findByRole('link', { name: 'Seller panel' });

  it('links to the address of the business where it saved one, otherwise to that of the marketplace', async () => {
    rows = [row('A1')];
    channels = [{ platformId: 'meesho', panelUrl: 'https://own.example/shop' }];
    await show();
    expect((await panel()).getAttribute('href')).toBe('https://m.example'); // this role does not open the applications
    cleanup();
    areas = ['listings', 'onboarding'];
    await show();
    await waitFor(async () => expect((await panel()).getAttribute('href')).toBe('https://own.example/shop'));
  });
});

describe('Listings: the window of one SKU', () => {
  it('does not take a price above the MRP, and saves only what was changed, in paise', async () => {
    rows = [row('A1')];
    await show();
    fireEvent.click(button('Edit: A1'));
    const dialog = screen.getByRole('dialog', { name: 'A1 on Meesho' });
    expect(dialog.textContent).toContain('In the catalog: Cotton kurti for women');
    type('Own title', 'Red kurti for women, size M');
    expect(dialog.textContent).toContain('27 of 25 characters · Too long');
    type('Own price (₹)', '1,000');
    expect(dialog.textContent).toContain('It cannot be more than the MRP, ₹999.00.');
    fireEvent.click(button('Save'));
    expect(sent()).toEqual([]);
    type('Own title', 'Red kurti');
    type('Own price (₹)', '450.50');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([
      { method: 'PUT', path: 'listings/meesho/id-A1', body: { title: 'Red kurti', pricePaise: 45050 } },
    ]);
  });

  it('goes back to the catalog price with an empty field, and keeps the window open when the save is refused', async () => {
    rows = [row('A1', { ownPricePaise: 45000, state: 'submitted' })];
    refusal = 'Server says no';
    await show();
    fireEvent.click(button('Edit: A1'));
    type('Own price (₹)', '');
    type('Status', 'rejected');
    type('Why it was refused', 'Blurred photo');
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toContain('Server says no');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(sent()[0].body).toEqual({ pricePaise: null, status: 'rejected', reason: 'Blurred photo' });
  });
});

describe('Listings: categories and columns', () => {
  const open = () => show('&platform=meesho&view=mapping', 'Meesho: categories and columns');

  it("reads the marketplace's template, saves nothing before Save, and says which column is still empty", async () => {
    await open();
    await screen.findByText('Categories still to fill in: 1');
    type('Kurti', 'Women > Kurtis');
    expect(screen.getByText('All your categories are filled in')).toBeTruthy();
    choose("Read the marketplace's own template", file('template.xlsx'));
    fireEvent.click(await screen.findByRole('button', { name: 'Fabric*' }));
    expect(document.activeElement).toHaveProperty('value', 'Fabric*');
    expect(screen.getByText(/2 that Artha does not know were left out/)).toBeTruthy();
    expect(sent().map(c => c.method)).toEqual(['POST']);

    type('Fixed text: Fabric*', 'Cotton');
    expect(screen.queryByRole('button', { name: 'Fabric*' })).toBeNull();
    fireEvent.click(button('Change words (0): SKU*'));
    fireEvent.click(button('Add a word'));
    type('Word 1 in the catalog', 'Red');
    type('Word 1 in the file', 'RED');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toEqual({
      categories: { Kurti: 'Women > Kurtis' },
      columns: [
        { name: 'SKU*', field: 'sku', fixed: null, required: true, values: { Red: 'RED' } },
        { name: 'Fabric*', field: null, fixed: 'Cotton', required: true, values: {} },
      ],
      sheetName: 'Template',
      headerRow: 3,
    });
    await waitFor(() => expect(screen.queryByText('Not saved yet')).toBeNull());
  });

  it('starts from the standard columns, and asks before unsaved changes are left', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    rows = [row('A1')];
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Change the standard columns' }));
    fireEvent.click(button('Remove: SKU'));
    expect(document.activeElement).toHaveProperty('value', 'Price');
    fireEvent.click(button('Add a column'));
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toContain('A column has no heading.');
    fireEvent.click(button('Back to the products'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(address()).toContain('view=mapping');
    confirm.mockReturnValue(true);
    fireEvent.click(button('Back to the products'));
    await screen.findByRole('heading', { name: 'Products on Meesho' });
    expect(sent()).toHaveLength(0);
  });
});
