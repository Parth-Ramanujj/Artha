import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { RoleProvider } from '../../../hooks/useRole';
import { Notifications } from '../../../pages/Notifications';
import { Layout } from '../../Layout';
import { ToastProvider } from '../../Toast';
import { showHub, type Sent } from '../connections/testHub';
import type { AlertSettings, Overview, SellerAlert } from './types';

const alert = (id: string, patch: Partial<SellerAlert> = {}): SellerAlert => ({
  id,
  level: 'warning',
  text: `Alert ${id}`,
  link: `orders?q=${id}`,
  readAt: null,
  createdAt: '2026-12-30T10:00:00.000Z',
  ...patch,
});

let overview: Overview;
let settings: AlertSettings;
let testAnswer: unknown;

function server({ method, path, body }: Sent): unknown {
  if (path === 'insights/overview') return overview;
  if (path === 'insights/alerts/read') {
    const { ids } = body as { ids?: string[] };
    const alerts = overview.alerts.map(a => (!ids || ids.includes(a.id) ? { ...a, readAt: a.createdAt } : a));
    overview = { ...overview, alerts, unread: alerts.filter(a => !a.readAt).length };
    return { unread: overview.unread };
  }
  if (path.startsWith('insights/alerts'))
    return { items: overview.alerts, total: 120, unread: overview.unread, page: 1, pageSize: 50 };
  if (path === 'insights/alert-settings/test') return testAnswer;
  if (path === 'insights/alert-settings') {
    if (method === 'PUT') {
      const { telegramToken, webhookSecret, ...rest } = body as Record<string, string | null>;
      settings = { ...settings, ...rest };
      if (telegramToken !== undefined) settings.hasTelegramToken = !!telegramToken;
      if (webhookSecret !== undefined) settings.hasWebhookSecret = !!webhookSecret;
    }
    return settings;
  }
  return undefined;
}

const show = (options?: Parameters<typeof showHub>[2]) => showHub('/seller-hub', server, options);
const address = () => screen.getByLabelText('address').textContent;
const writes = (sent: Sent[]) => sent.filter(s => s.method !== 'GET');

beforeEach(() => {
  testAnswer = { results: [] };
  settings = {
    hasTelegramToken: false,
    telegramChatId: null,
    webhookHost: null,
    hasWebhookSecret: false,
    alertEmail: null,
    canEmail: false,
    canSaveSecrets: true,
  };
  overview = {
    role: 'owner',
    readiness: [
      { platformId: 'meesho', name: 'Meesho', percent: 60, missing: 2 },
      { platformId: 'etsy', name: 'Etsy', percent: 100, missing: 0 },
    ],
    listings: [{ platformId: 'meesho', name: 'Meesho', draft: 1, submitted: 2, live: 1200, rejected: 0 }],
    actions: [
      { text: '2 orders are late for dispatch', level: 'error', link: 'orders?sla=breached' },
      { text: '1 paper has expired', level: 'error', link: 'documents' },
    ],
    gettingStarted: [
      { key: 'details', done: true, link: 'profile' },
      { key: 'product', done: false, link: 'catalog' },
    ],
    alerts: [alert('A1'), alert('A2', { readAt: '2026-12-30T11:00:00.000Z' })],
    unread: 1,
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('Overview', () => {
  it('says what needs the person, and opens the place that fixes it', async () => {
    show();
    const row = (await screen.findByText('2 orders are late for dispatch')).closest('li')!;
    expect(within(row).getByText('Urgent')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button'));
    await waitFor(() => expect(address()).toBe('/seller-hub?tab=orders&sla=breached'));
  });

  it('moves the keyboard focus to the tab it opens, also when that tab still has to load', async () => {
    overview.actions = [
      { text: '1 order was paid less than expected', level: 'warning', link: 'payments?state=short' },
    ];
    show(); // no other test of this file opens Payments, so its code is not there yet
    const row = (await screen.findByText('1 order was paid less than expected')).closest('li')!;
    const button = within(row).getByRole('button');
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Payments' })), {
      timeout: 4000,
    });
  });

  it('shows the first steps until all are done', async () => {
    show();
    expect(await screen.findByText('Getting started: 1 of 2 done')).toBeTruthy();
    cleanup();
    overview.gettingStarted[1].done = true;
    show();
    await screen.findByText('What needs you now');
    expect(screen.queryByText(/^Getting started/)).toBeNull();
  });

  it('shows the papers and listings of each marketplace in words and numbers', async () => {
    show();
    const meesho = (await screen.findByText('60% ready')).closest('li')!;
    expect(within(meesho).getByText('2 still missing')).toBeTruthy();
    const cells = within(screen.getByRole('table')).getAllByRole('cell');
    expect(cells.map(c => c.textContent)).toEqual(['1,200', '2', '0', '1']);
  });

  it('leaves out what the role or the permissions do not open, and does not ask for the settings', async () => {
    overview = { ...overview, readiness: null, listings: null };
    const sent = show({ areas: ['overview', 'orders', 'papers'], features: ['sellerHub'] });
    await screen.findByText('2 orders are late for dispatch');
    expect(screen.queryByText('1 paper has expired')).toBeNull();
    expect(screen.queryByText(/^(Getting started|Papers and details|Your products on each|Get the alerts)/)).toBeNull();
    expect(sent.some(s => s.path.includes('alert-settings'))).toBe(false);
  });

  it('marks an alert as read when it is opened', async () => {
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Open: Alert A1' }));
    await waitFor(() => expect(address()).toBe('/seller-hub?tab=orders&q=A1'));
    await waitFor(() =>
      expect(writes(sent)).toEqual([{ method: 'POST', path: 'insights/alerts/read', body: { ids: ['A1'] } }]),
    );
  });

  it('marks all as read, and keeps the keyboard focus', async () => {
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull());
    expect(writes(sent)[0].body).toEqual({});
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Alerts' }));
  });

  it('shows every alert, page by page', async () => {
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show all alerts' }));
    expect(await screen.findByText('1 to 50 of 120')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(sent.map(s => s.path)).toContain('insights/alerts?page=2'));
  });

  it('brings a new alert into the open list as soon as it is counted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Show all alerts' }));
      await screen.findByText('1 to 50 of 120');
      overview = { ...overview, alerts: [alert('A3'), ...overview.alerts], unread: 2 };
      await vi.advanceTimersByTimeAsync(61_000);
      expect(await screen.findByText('2 new alerts')).toBeTruthy();
      expect(await screen.findByText('Alert A3')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Overview: where the alerts go', () => {
  const edit = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name }));
    return within(screen.getByRole('dialog'));
  };
  const save = () => fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);

  it('saves Telegram, and asks for the chat id with the token', async () => {
    const sent = show();
    const dialog = await edit('Set up');
    fireEvent.change(dialog.getByLabelText('Bot token'), { target: { value: '12345:abcdefghijklmnopqrstuvwxyz' } });
    expect(dialog.getByLabelText<HTMLInputElement>('Chat id').required).toBe(true);
    fireEvent.change(dialog.getByLabelText('Chat id'), { target: { value: '99' } });
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(sent)[0].body).toEqual({
      telegramToken: '12345:abcdefghijklmnopqrstuvwxyz',
      telegramChatId: '99',
    });
    expect(within(screen.getByText('Telegram').closest('li')!).getByText('On')).toBeTruthy();
  });

  it('never shows a saved secret, keeps it when left empty, and removes it when asked', async () => {
    settings = { ...settings, webhookHost: 'a.example', hasWebhookSecret: true };
    const sent = show();
    let dialog = await edit('Change');
    expect(dialog.getByLabelText<HTMLInputElement>('Secret (optional)').value).toBe('');
    fireEvent.change(dialog.getByLabelText('Webhook address'), { target: { value: 'https://b.example/hook' } });
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(sent)[0].body).toEqual({ webhookUrl: 'https://b.example/hook' });
    dialog = await edit('Change');
    fireEvent.click(dialog.getByLabelText('Remove the saved secret'));
    save();
    await waitFor(() => expect(writes(sent)).toHaveLength(2));
    expect(writes(sent)[1].body).toEqual({ webhookSecret: null });
  });

  it('stops Telegram with both of its fields', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    settings = { ...settings, hasTelegramToken: true, telegramChatId: '99' };
    const sent = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove: Telegram' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove: Telegram' })).toBeNull());
    expect(writes(sent)[0].body).toEqual({ telegramToken: null, telegramChatId: null });
  });

  it('says why a token cannot be saved, and what email needs', async () => {
    settings = { ...settings, canSaveSecrets: false };
    show();
    const dialog = await edit('Set up');
    expect(dialog.getByText(/GOOGLE_TOKEN_ENCRYPTION_KEY/)).toBeTruthy();
    expect(dialog.getByLabelText<HTMLInputElement>('Bot token').disabled).toBe(true);
    expect(dialog.getByText(/^First connect an email account/)).toBeTruthy();
    expect(dialog.queryByLabelText('Email address for alerts')).toBeNull();
  });

  it('shows what each way answered to a test', async () => {
    settings = { ...settings, hasTelegramToken: true, telegramChatId: '99', webhookHost: 'a.example' };
    testAnswer = {
      results: [
        { channel: 'telegram', error: null },
        { channel: 'webhook', error: 'No answer in time' },
      ],
    };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test' }));
    expect((await screen.findByText('The test was sent')).closest('li')!.textContent).toContain('Telegram');
    expect(screen.getByText(/No answer in time/).textContent).toContain('Webhook');
  });
});

describe('outside the Seller Hub', () => {
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const Address = () => {
    const { pathname, search } = useLocation();
    return <output aria-label="address">{pathname + search}</output>;
  };
  const page = (element: ReactNode, features: string[]) => {
    localStorage.setItem('artha_user_role', 'operator');
    localStorage.setItem('artha_allowed_features', JSON.stringify(features));
    return render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <RoleProvider>
            <ToastProvider>
              {element}
              <Address />
            </ToastProvider>
          </RoleProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  };
  const layout = (features: string[]) => {
    Element.prototype.scrollIntoView = () => {}; // jsdom has none
    return page(
      <Routes>
        <Route
          path="*"
          element={<Layout closed={null} checked onLogout={() => {}} userRole="operator" allowedFeatures={features} />}
        />
      </Routes>,
      features,
    );
  };

  it('counts the unread alerts in the menu, also while its section is closed', async () => {
    vi.stubGlobal('fetch', (url: string) =>
      url.endsWith('/seller-hub/insights/alerts?unread=true') ? json({ unread: 3 }) : json([]),
    );
    layout(['sellerHub']);
    const header = await screen.findByRole('button', { name: /3 new alerts/ });
    fireEvent.click(header);
    expect(screen.getByRole('link', { name: /^Seller Hub ?3 new alerts$/ })).toBeTruthy();
    expect(screen.getAllByRole('img', { name: '3 new alerts' })).toHaveLength(1);
  });

  it('asks for no alerts without the permission, and says nothing when they fail', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return url.includes('/insights/') ? json({ message: 'Down' }, 500) : json([]);
    });
    layout(['sellerPapers']);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(asked.some(u => u.includes('/insights/'))).toBe(false);
    cleanup();
    layout(['sellerHub']);
    await waitFor(() => expect(asked.some(u => u.includes('/insights/'))).toBe(true));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('img', { name: /new alert/ })).toBeNull();
  });

  it('opens the tab an alert in the bell is about', async () => {
    const note = {
      id: 'n1',
      type: 'seller_alert',
      title: 'New order OD1',
      message: 'Seller Hub',
      data: { level: 'info', link: '/seller-hub?tab=orders&q=OD1' },
      read: true,
      createdAt: '2026-12-30T10:00:00.000Z',
    };
    vi.stubGlobal('fetch', () => json([note]));
    page(<Notifications />, ['sellerHub', 'notifications']);
    fireEvent.click(await screen.findByRole('button', { name: /View in module/ }));
    expect(address()).toBe('/seller-hub?tab=orders&q=OD1');
  });
});
