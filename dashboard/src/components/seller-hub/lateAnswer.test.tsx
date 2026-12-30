import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../i18n';
import type { SellerPlatform } from '../../types/sellerHub';
import { ToastProvider } from '../Toast';
import { ConnectionForm } from './connections/ConnectionForm';
import type { Connection } from './connections/types';
import { DocumentForm } from './DocumentForm';
import { HubContext, type Hub } from './hub';
import { ListingModal } from './listings/ListingModal';
import type { ListingRow } from './listings/types';
import { PlatformForm } from './PlatformForm';
import { PricingSettingsForm } from './pricing/PricingSettingsForm';
import type { PricingSettings } from './pricing/types';

const hub: Hub = {
  role: 'owner',
  can: () => true,
  platforms: [{ id: 'meesho', name: 'Meesho', listingRules: {} } as SellerPlatform],
  platformName: () => 'Meesho',
  open: () => {},
};
const draft = { title: 'Blue', bullets: [], description: '', keywords: [], hsn: null, attributes: [], warnings: [] };

/** A save waits until the test lets it go; everything else answers at once. */
let answerSave: (body: object, status?: number) => void;
let saves: number;
beforeEach(() => {
  saves = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const now = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
    if (input.endsWith('/assist/status')) return now({ ready: true, message: null });
    if (input.endsWith('/assist/draft')) return now(draft);
    if (!init?.method) return now({ id: 'p1', name: 'Kurta', title: null, skus: [], images: [] });
    saves++;
    return new Promise<Response>(resolve => {
      answerSave = (body, status = 200) => resolve(new Response(JSON.stringify(body), { status }));
    });
  });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

const show = (page: ReactNode) =>
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <HubContext value={hub}>{page}</HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);

const listing = (onClose: () => void) => (
  <ListingModal
    platformId="meesho"
    row={
      {
        skuId: 's1',
        productId: 'p1',
        sku: 'KUR-1',
        state: 'ready',
        title: 'Kurta',
        ownTitle: null,
        ownPricePaise: null,
        pricePaise: 100,
        mrpPaise: null,
        problems: [],
      } as unknown as ListingRow
    }
    onClose={onClose}
    onChanged={() => {}}
  />
);
const settings = {
  targetMarginPct: 20,
  minMarginPct: 5,
  tcsPct: 0.5,
  tdsPct: 0.1,
  tolerancePaise: 500,
  multipliers: {},
};
const connection = {
  id: 'c1',
  adapter: 'x',
  platformId: 'meesho',
  label: 'Old',
  config: {},
  secretsSet: [],
  buffer: 0,
};

describe('a window that was closed while its save runs', () => {
  it.each<[string, (onClose: () => void) => ReactNode, label: string, value: string]>([
    ['paper', onClose => <DocumentForm onClose={onClose} />, 'Document', 'iec'],
    ['marketplace', onClose => <PlatformForm onClose={onClose} />, 'Name', 'Tata Cliq'],
    ['listing', listing, 'Own title', 'Blue kurta'],
    [
      'connection',
      onClose => <ConnectionForm connection={connection as unknown as Connection} adapters={[]} onClose={onClose} />,
      'Name of this connection',
      'New',
    ],
    [
      'settings',
      onClose => <PricingSettingsForm settings={settings as unknown as PricingSettings} onClose={onClose} />,
      'TCS (%)',
      '1',
    ],
  ])('does not close another one when the answer comes: %s', async (_name, form, label, value) => {
    const onClose = vi.fn();
    const page = (open: boolean) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ToastProvider>
            <HubContext value={hub}>{open && form(onClose)}</HubContext>
          </ToastProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(page(true));
    type(label, value);
    submit();
    await waitFor(() => expect(saves).toBe(1));
    rerender(page(false));
    await act(async () => answerSave({ ...settings }));
    await screen.findByText('Saved');
    expect(onClose).not.toHaveBeenCalled();

    rerender(page(true)); // still open, the answer closes it
    type(label, value);
    submit();
    await waitFor(() => expect(saves).toBe(2));
    await act(async () => answerSave({ ...settings }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

it('asks before a changed AI text in the window of a listing is lost, and a save there leaves it open', async () => {
  const onClose = vi.fn();
  show(listing(onClose));
  fireEvent.click(await screen.findByRole('button', { name: 'Write a draft' }));
  const title = await screen.findByRole('textbox', { name: 'Title Draft' });
  fireEvent.change(title, { target: { value: 'Blue cotton kurta' } });

  type('Own title', 'Blue kurta');
  submit();
  await waitFor(() => expect(saves).toBe(1));
  await act(async () => answerSave({}));
  await screen.findByText('Saved');
  expect(onClose).not.toHaveBeenCalled();
  submit(); // nothing of the listing is left to save
  expect(saves).toBe(1);

  vi.mocked(window.confirm).mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it('shows why the server refused a save in the language of the screen', async () => {
  show(<DocumentForm onClose={() => {}} />);
  await act(() => i18n.changeLanguage('gu'));
  const sentence = 'You can keep 50 documents. Delete one first.';
  const loaded = () => i18n.getResource('gu', 'marketing', sentence, { keySeparator: false }) as unknown;
  await waitFor(() => expect(loaded()).toBeTruthy());
  const select = await screen.findByLabelText('ડૉક્યુમેન્ટ');
  fireEvent.change(select, { target: { value: 'iec' } });
  submit();
  await waitFor(() => expect(saves).toBe(1));
  await act(async () => answerSave({ message: sentence }, 400));
  expect(await screen.findByText('તમે 50 ડૉક્યુમેન્ટ રાખી શકો છો. પહેલાં એક ડિલીટ કરો.')).toBeTruthy();
});
