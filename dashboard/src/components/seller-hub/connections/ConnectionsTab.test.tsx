import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18n from '../../../i18n';
import { showHub, type Sent } from './testHub';
import type { Adapter, Connection, ConnectionStatus, Job } from './types';

const practice: Adapter = {
  id: 'sandbox',
  label: 'Practice (nothing is sent)',
  platformIds: null,
  unproven: false,
  docsUrl: null,
  howToGetAccess: 'You need no account.',
  configFields: [
    { key: 'orders', label: 'Example orders', optional: true, options: [{ value: '3', label: '3' }] },
    { key: 'fail', label: 'Act as if it fails', optional: true, options: [{ value: 'access', label: 'Wrong keys' }] },
  ],
  secretFields: [],
  loginRedirectUri: null,
};
const etsy: Adapter = {
  ...practice,
  id: 'etsy',
  label: 'Etsy Open API',
  platformIds: ['etsy'],
  unproven: true,
  docsUrl: 'https://developers.etsy.com/documentation/',
  howToGetAccess: 'Make an app at Etsy.',
  configFields: [{ key: 'keystring', label: 'Keystring' }],
  secretFields: [{ key: 'sharedSecret', label: 'Shared secret' }],
  loginRedirectUri: 'https://artha.example/api/seller-callback/etsy',
};
const connection = (patch: Partial<Connection> = {}): Connection => ({
  id: 'c1',
  platformId: 'meesho',
  adapter: 'sandbox',
  label: 'My shop',
  config: {},
  secretsSet: [],
  needsLogin: false,
  buffer: 0,
  status: 'ok',
  lastError: null,
  lastCheckAt: '2026-12-30T10:00:00.000Z',
  lastSyncAt: null,
  ...patch,
});
const job = (patch: Partial<Job> = {}): Job => ({
  id: 'j1',
  connectionId: 'c1',
  type: 'push_stock',
  status: 'dead',
  payload: { sku: 'KUR-1', qty: 3 },
  attempts: 6,
  maxAttempts: 6,
  nextRunAt: null,
  lastError: 'The marketplace refuses this value.',
  finishedAt: '2026-12-30T10:00:00.000Z',
  ...patch,
});

let adapters: Adapter[];
let rows: Connection[];
let jobs: Job[];
/** What POST, PUT and DELETE answer, by "METHOD path"; the rest is done by `server`. */
let special: Record<string, unknown>;

function server({ method, path, body }: Sent): unknown {
  const key = `${method} ${path}`;
  if (key in special) return special[key];
  if (path === 'connections/adapters') return adapters;
  if (path.startsWith('connections/jobs?')) {
    const status = new URLSearchParams(path.split('?')[1]).get('status');
    const items = jobs.filter(j => !status || j.status === status);
    return { items, total: items.length, page: 1, pageSize: 50 };
  }
  if (path.startsWith('connections/calls')) return { items: [], total: 0, page: 1, pageSize: 50 };
  const change = /^connections\/jobs\/(\w+)\/(retry|cancel)$/.exec(path);
  if (change) {
    jobs = jobs.map(j =>
      j.id === change[1] ? { ...j, status: change[2] === 'retry' ? 'queued' : 'cancelled', lastError: null } : j,
    );
    return jobs.find(j => j.id === change[1]);
  }
  if (path === 'connections' && method === 'POST') rows = [...rows, connection({ id: 'new', ...(body as object) })];
  if (path === 'connections') return method === 'POST' ? rows[rows.length - 1] : rows;
  const id = path.split('/')[1];
  if (method === 'PUT') {
    const { isOn, ...patch } = body as { isOn?: boolean };
    const status: ConnectionStatus = isOn === false ? 'off' : 'ok';
    rows = rows.map(r => (r.id === id ? { ...r, ...patch, status } : r));
    return rows.find(r => r.id === id);
  }
  if (method === 'DELETE') rows = rows.filter(r => r.id !== id);
  return method === 'DELETE' ? null : undefined;
}

const writes = (sent: Sent[]) => sent.filter(s => s.method !== 'GET');
const show = (filters = '') => showHub(`/seller-hub?tab=connections${filters}`, server);
const save = () => fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);

beforeEach(() => {
  adapters = [practice, etsy];
  rows = [];
  jobs = [];
  special = {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('Connections: accounts', () => {
  it('adds the practice marketplace, with the pieces kept back and a name made by Artha', async () => {
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add connection' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: /^Practice/ }).checked).toBe(true);
    fireEvent.change(dialog.getByLabelText('Marketplace'), { target: { value: 'meesho' } });
    fireEvent.change(dialog.getByLabelText('Example orders (optional)'), { target: { value: '3' } });
    fireEvent.change(dialog.getByLabelText('Pieces kept back'), { target: { value: '2' } });
    save();
    expect(await screen.findByRole('region', { name: 'Practice: Meesho' })).toBeTruthy();
    expect(writes(sent)).toEqual([
      {
        method: 'POST',
        path: 'connections',
        body: {
          platformId: 'meesho',
          adapter: 'sandbox',
          label: 'Practice: Meesho',
          config: { orders: '3' },
          secrets: {},
          buffer: 2,
        },
      },
    ]);
  });

  it('says how a real marketplace is switched on when only the practice one is there', async () => {
    adapters = [practice];
    show();
    expect(await screen.findByText(/SELLER_HUB_ADAPTERS/)).toBeTruthy();
  });

  it('marks a kind that was never tried, asks its secret as a password, and keeps the answer of the server in sight', async () => {
    special['POST connections'] = new Error('This server cannot keep keys safely yet.');
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add connection' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('radio', { name: /^Etsy.*Not yet tried with a real account/ }));
    expect(dialog.getByLabelText<HTMLSelectElement>('Marketplace').value).toBe('etsy');
    expect(dialog.getByLabelText<HTMLInputElement>('Callback address').value).toBe(etsy.loginRedirectUri);
    expect(dialog.getByRole('link').getAttribute('href')).toBe(etsy.docsUrl);
    expect(dialog.getByLabelText<HTMLInputElement>('Shared secret').type).toBe('password');
    fireEvent.change(dialog.getByLabelText('Keystring'), { target: { value: 'abc' } });
    fireEvent.change(dialog.getByLabelText('Shared secret'), { target: { value: 'typed-secret' } });
    save();
    expect((await dialog.findByRole('alert')).textContent).toContain('This server cannot keep keys safely yet.');
    expect(dialog.getByLabelText<HTMLInputElement>('Shared secret').value).toBe('typed-secret');
  });

  it('never fills in a saved secret, and sends only what was changed', async () => {
    rows = [
      connection({ platformId: 'etsy', adapter: 'etsy', config: { keystring: 'k1' }, secretsSet: ['sharedSecret'] }),
    ];
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: My shop' }));
    const dialog = within(screen.getByRole('dialog'));
    const secret = dialog.getByLabelText<HTMLInputElement>('Shared secret');
    expect([secret.value, secret.required]).toEqual(['', false]);
    expect(dialog.getByText('Saved. Leave it empty to keep it.')).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('Pieces kept back'), { target: { value: '4' } });
    save();
    await waitFor(() => expect(writes(sent)).toHaveLength(1));
    expect(writes(sent)[0]).toEqual({ method: 'PUT', path: 'connections/c1', body: { buffer: 4 } });
  });

  it('still offers the fields of a connection when its marketplace was hidden', async () => {
    adapters = [practice, { ...etsy, platformIds: ['hidden'] }];
    rows = [connection({ platformId: 'hidden', adapter: 'etsy', secretsSet: ['sharedSecret'] })];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: My shop' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('Shared secret')).toBeTruthy();
  });

  it('shows why a connection does not work, and what a sync did', async () => {
    rows = [connection({ status: 'error', lastError: 'The keys are wrong.' })];
    special['POST connections/c1/sync'] = { done: 4, failed: 1, waiting: 7 };
    show();
    const card = within(await screen.findByRole('region', { name: 'My shop' }));
    expect(card.getByText('Does not work')).toBeTruthy();
    expect(card.getByText('The keys are wrong.')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Sync now: My shop' }));
    expect(await card.findByText(/^4 done, 1 failed, 7 still waiting\./)).toBeTruthy();
  });

  it('switches off with the focus kept, and then offers no sync', async () => {
    rows = [connection()];
    const sent = show();
    const off = await screen.findByRole('button', { name: 'Switch off: My shop' });
    off.focus();
    fireEvent.click(off);
    const on = await screen.findByRole('button', { name: 'Switch on: My shop' });
    expect(document.activeElement).toBe(on);
    expect(writes(sent)[0].body).toEqual({ isOn: false });
    expect(screen.queryByRole('button', { name: /^(Sync now|Check):/ })).toBeNull();
  });

  it('deletes only after a question', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    rows = [connection()];
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete: My shop' }));
    expect(writes(sent)).toEqual([]);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete: My shop' }));
    expect(await screen.findByText(/^No connection yet/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add connection' }));
  });

  it('logs in at the marketplace in this tab, with the cookie of the server', async () => {
    const go = vi.spyOn(window, 'open').mockReturnValue(null);
    rows = [connection({ platformId: 'etsy', adapter: 'etsy', status: 'new', needsLogin: true })];
    special['GET connections/c1/login'] = { url: 'https://www.etsy.com/oauth/connect?x=1' };
    const sent = show();
    expect(await screen.findByText('Log in at the marketplace to finish')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Check:/ })).toBeNull(); // the server refuses it before the login
    fireEvent.click(screen.getByRole('button', { name: 'Log in at the marketplace: My shop' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://www.etsy.com/oauth/connect?x=1', '_self'));
    expect(sent.find(s => s.path.endsWith('/login'))?.credentials).toBe('include');
  });

  it('says how the login ended, until it is closed', async () => {
    show('&loginError=The+login+was+cancelled.');
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/The login was cancelled/)).toBeNull();
    expect(screen.getByLabelText('address').textContent).toBe('/seller-hub?tab=connections');
  });

  it('says why the login did not work in the language of the screen', async () => {
    await i18n.changeLanguage('hi');
    try {
      show('&loginError=The+login+was+cancelled.');
      expect(await screen.findByText(/लॉगिन रद्द हो गया।/)).toBeTruthy();
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('Connections: updates', () => {
  it('opens what stopped from the link of an alert, and tries it again', async () => {
    rows = [connection()];
    jobs = [job(), job({ id: 'j2', status: 'done', payload: { sku: 'KUR-2', qty: 1 }, lastError: null })];
    const sent = show('&jobs=dead');
    const row = within((await screen.findByText('Stock of KUR-1: 3')).closest('tr')!);
    expect(row.getByText('The marketplace refuses this value.')).toBeTruthy();
    expect(row.getByText('6 of 6')).toBeTruthy();
    expect(screen.queryByText('Stock of KUR-2: 1')).toBeNull();
    const again = row.getByRole('button', { name: 'Try again: Stock of KUR-1: 3' });
    again.focus();
    fireEvent.click(again);
    expect(await screen.findByText('Nothing here for this choice.')).toBeTruthy();
    expect(writes(sent)).toEqual([{ method: 'POST', path: 'connections/jobs/j1/retry' }]);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(screen.getByText('1 waiting')).toBeTruthy();
  });

  it('cancels a waiting one only after a question, and shows prices in rupees', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    rows = [connection()];
    jobs = [job({ type: 'push_price', status: 'queued', payload: { sku: 'KUR-1', pricePaise: 49950 }, attempts: 1 })];
    const sent = show('&view=jobs');
    const cancel = await screen.findByRole('button', { name: /^Cancel: Price of KUR-1: ₹\s?499\.50$/ });
    fireEvent.click(cancel);
    expect(writes(sent)).toEqual([]);
    confirm.mockReturnValue(true);
    fireEvent.click(cancel);
    await waitFor(() => expect(writes(sent)).toEqual([{ method: 'POST', path: 'connections/jobs/j1/cancel' }]));
    expect(await screen.findByText('Nothing is waiting')).toBeTruthy();
  });

  it('asks again by itself every 15 seconds while something waits, and stops after that', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      rows = [connection()];
      jobs = [job({ status: 'queued', attempts: 0, lastError: null })];
      const sent = show('&view=jobs');
      await screen.findByText('1 waiting');
      jobs = [job({ status: 'done', lastError: null })];
      await vi.advanceTimersByTimeAsync(15_500);
      expect(await screen.findByText('Nothing is waiting')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(16_000);
      const before = sent.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a filter to the server and keeps it in the address', async () => {
    rows = [connection()];
    const sent = show('&view=jobs');
    fireEvent.change(await screen.findByRole('combobox', { name: 'Connection' }), { target: { value: 'c1' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), { target: { value: 'pull_orders' } });
    await waitFor(() =>
      expect(sent.map(s => s.path)).toContain('connections/jobs?connectionId=c1&type=pull_orders&page=1'),
    );
    expect(screen.getByLabelText('address').textContent).toContain('connection=c1&type=pull_orders');
  });

  it.each(['jobs', 'calls'])('shows %s of all connections when the one in the address was deleted', async view => {
    rows = [connection()];
    const sent = show(`&view=${view}&connection=gone`);
    await screen.findByRole('combobox', { name: 'Connection' });
    await waitFor(() => expect(sent.some(s => s.path.startsWith(`connections/${view}?`))).toBe(true));
    expect(sent.filter(s => s.path.includes('gone'))).toEqual([]);
  });
});

it('does not ask for connections when the role has none', async () => {
  const sent = showHub('/seller-hub?tab=connections', server, { areas: ['overview', 'orders'] });
  expect(await screen.findByText(/^Your role in the Seller Hub does not include this/)).toBeTruthy();
  expect(sent.filter(s => s.path.startsWith('connections'))).toEqual([]);
});
