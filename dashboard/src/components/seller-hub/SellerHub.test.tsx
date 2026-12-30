import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n';
import { RoleProvider, useRole } from '../../hooks/useRole';
import { Notifications } from '../../pages/Notifications';
import { SellerHub } from '../../pages/SellerHub';
import type {
  PlatformReadiness,
  SaveChannel,
  SellerChannel,
  SellerDocument,
  SellerPlatform,
  SellerProfile,
} from '../../types/sellerHub';
import { ToastProvider } from '../Toast';
import { TAB_AREA, type SellerArea } from './hub';
import { indiaToday } from './labels';

const platform = (id: string, name: string, isActive = true): SellerPlatform => ({
  id,
  name,
  category: 'all',
  needsApproval: false,
  modes: ['file'],
  feeRules: [],
  gstOnFeesPct: 18,
  listingRules: {},
  imageRules: {},
  dispatchSlaHours: 48,
  capabilities: [],
  apiNote: '',
  requirements: [
    { key: 'gstin', need: 'must' },
    { key: 'other', need: 'if', note: 'Drug licence' },
  ],
  feeNotes: '',
  signupUrl: 'https://example.com/join',
  panelUrl: null,
  feeSourceUrl: null,
  docsSourceUrl: null,
  lastVerifiedAt: '2026-12-29',
  isActive,
  sortOrder: 10,
  createdAt: '2026-12-29T00:00:00.000Z',
  updatedAt: '2026-12-29T00:00:00.000Z',
});

const emptyProfile: SellerProfile = {
  legalName: null,
  businessType: null,
  gstin: null,
  enrolmentId: null,
  pan: null,
  brandName: null,
  trademarkNo: null,
  bankHolder: null,
  bankLast4: null,
  bankIfsc: null,
  email: null,
  phone: null,
  addresses: [],
};

const paper = (id: string, patch: Partial<SellerDocument> = {}): SellerDocument => ({
  id,
  type: 'fssai',
  label: null,
  number: null,
  expiresOn: null,
  notes: null,
  hasFile: false,
  ...patch,
});

/** A day counted from today in India, YYYY-MM-DD. */
const inDays = (n: number) => indiaToday(new Date(Date.now() + n * 86_400_000));

/** Meesho's papers: the GSTIN is ready once the details hold one. */
const readiness = (): PlatformReadiness[] => [
  {
    platformId: 'meesho',
    percent: profile.gstin ? 100 : 0,
    items: [
      { key: 'gstin', need: 'must', state: profile.gstin ? 'ready' : 'missing' },
      { key: 'fssai', need: 'if', state: 'expired' },
      { key: 'other', need: 'if', note: 'Drug licence', state: 'check' },
    ],
  },
];

/** A small server that keeps what is saved. With `refusal` set, a save waits for it and then fails. */
let rows: SellerChannel[];
let refusal: Promise<void> | null;
let puts: { path: string; body: Record<string, unknown> }[];
let profile: SellerProfile;
let papers: SellerDocument[];
/** Every save and delete of a paper. */
let paperCalls: { method: string; id: string; body: unknown }[];
/** Why the server cannot keep copies; null when it can. */
let blocked: string | null;
/** What the server answers when a copy is asked for. */
let copy: () => Promise<Response>;
/** Every part of the Seller Hub that was asked for. */
let asked: Set<string>;
/** What the role of this person opens. */
let areas: SellerArea[];
const ALL_AREAS = [...new Set(Object.values(TAB_AREA))];

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  rows = [];
  refusal = null;
  puts = [];
  profile = emptyProfile;
  papers = [];
  paperCalls = [];
  blocked = null;
  asked = new Set();
  areas = ALL_AREAS;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const [part, id = '', file] = input.split('/seller-hub/')[1].split('/');
    asked.add(part);
    if (part === 'team') return json({ role: 'owner', areas });
    if (part === 'readiness') return json({ items: readiness() });
    if (part === 'profile') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Partial<SellerProfile>;
        puts.push({ path: input, body });
        profile = { ...profile, ...body, gstin: (body.gstin ?? profile.gstin)?.toUpperCase() ?? null };
      }
      return json(profile);
    }
    if (part === 'documents') {
      if (file) return copy();
      if (!init?.method) return json({ items: papers, canUpload: !blocked, uploadBlockedReason: blocked });
      paperCalls.push({ method: init.method, id, body: init.body ? JSON.parse(String(init.body)) : null });
      if (init.method === 'DELETE') papers = papers.filter(d => d.id !== id);
      return init.method === 'DELETE' ? Promise.resolve(new Response(null, { status: 204 })) : json(paper('new'));
    }
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as SaveChannel & Record<string, unknown>;
      puts.push({ path: input, body });
      if (refusal) return refusal.then(() => json({ message: 'Server says no' }, 400));
      const platformId = input.split('/').pop()!;
      const old = rows.find(r => r.platformId === platformId);
      rows = [
        ...rows.filter(r => r !== old),
        { status: 'not_started', doneSteps: [], ...old, ...body, platformId } as SellerChannel,
      ];
      return json(rows[rows.length - 1]);
    }
    if (input.endsWith('/seller-hub/platforms'))
      return json({
        items: [platform('meesho', 'Meesho'), platform('ajio', 'AJIO'), platform('old', 'Oldmart', false)],
      });
    // No reload after a refusal: the page itself must put the card back.
    return refusal && puts.length ? new Promise(() => {}) : json({ items: rows });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const show = (page: ReactNode, at = '/seller-hub?tab=onboarding') =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoleProvider>
          <ToastProvider>{page}</ToastProvider>
        </RoleProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

async function open(features: string[] | null = ['sellerHub', 'sellerPapers']) {
  localStorage.setItem('artha_user_role', features ? 'operator' : 'admin');
  if (features) localStorage.setItem('artha_allowed_features', JSON.stringify(features));
  show(<SellerHub />);
  await screen.findByRole('combobox', { name: 'Status of Meesho' });
}

const column = (name: RegExp) => screen.getByRole('region', { name });
const meesho = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Status of Meesho' });

/** One digit too many while typing turns the year 2026 into 0261. */
const refusesWrongYears = (label: string) => {
  const input = screen.getByLabelText<HTMLInputElement>(label);
  for (const day of ['0261-12-29', '2100-01-01']) {
    fireEvent.change(input, { target: { value: day } });
    expect(input.checkValidity(), `${label}: ${day}`).toBe(false);
  }
};

describe('Seller Hub', () => {
  it('moves a card to the column of its new status, saves it, and keeps the keyboard focus on it', async () => {
    await open();
    meesho().focus();
    fireEvent.change(meesho(), { target: { value: 'applied' } });
    await within(column(/^Applied/)).findByText('Meesho');
    await waitFor(() => expect(document.activeElement).toBe(meesho()));
    await waitFor(() => expect(rows).toHaveLength(1));
    expect(puts).toEqual([
      { path: expect.stringMatching(/\/seller-hub\/channels\/meesho$/), body: { status: 'applied' } },
    ]);
    expect(screen.getByText('0 live, 1 in progress, 2 marketplaces')).toBeTruthy();
  });

  it('puts the card back, with an error and the focus, when the save is refused', async () => {
    let answer = () => {};
    refusal = new Promise(resolve => (answer = resolve));
    await open();
    meesho().focus();
    fireEvent.change(meesho(), { target: { value: 'live' } });
    await within(column(/^Live/)).findByText('Meesho');
    answer();
    expect((await screen.findByRole('alert')).textContent).toContain('Server says no');
    await within(column(/^Not started/)).findByText('Meesho');
    await waitFor(() => expect(document.activeElement).toBe(meesho()));
  });

  it('leaves hidden marketplaces off the board, also for the super admin', async () => {
    await open(null);
    expect(screen.queryByText('Oldmart')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplaces' }));
    expect(screen.getByText('Oldmart')).toBeTruthy();
  });

  it('saves only what was changed in Details, and an emptied date as null', async () => {
    rows = [
      {
        platformId: 'meesho',
        status: 'applied',
        doneSteps: [],
        appliedOn: '2026-12-01',
        notes: 'Call Ravi',
      } as unknown as SellerChannel,
    ];
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    const dialog = screen.getByRole('dialog', { name: 'Meesho' });
    expect(within(dialog).getByText('Drug licence')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Status'), { target: { value: 'live' } });
    refusesWrongYears('Applied on');
    fireEvent.change(within(dialog).getByLabelText('Applied on'), { target: { value: '' } });
    fireEvent.submit(dialog.querySelector('form')!);
    await within(column(/^Live/)).findByText('Meesho');
    expect(puts[0].body).toEqual({ status: 'live', appliedOn: null });
    await waitFor(() => expect(document.activeElement).toBe(meesho()));
  });

  it("saves the seller panel of the business, and links to it instead of the marketplace's own", async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    expect(screen.queryByRole('link', { name: 'Seller panel' })).toBeNull(); // Meesho has no shared address here
    const input = screen.getByLabelText<HTMLInputElement>('Your own seller panel');
    fireEvent.change(input, { target: { value: 'http://panel.example' } });
    expect(input.checkValidity()).toBe(false);
    fireEvent.change(input, { target: { value: 'https://panel.example/me' } });
    expect(input.checkValidity()).toBe(true);
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(puts[0]?.body).toEqual({ panelUrl: 'https://panel.example/me' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => {
      if (!screen.queryByRole('dialog')) fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
      expect(screen.getByRole('link', { name: 'Seller panel' }).getAttribute('href')).toBe('https://panel.example/me');
    });
  });

  it('leaves the same window open when it was closed and opened again while its save ran', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await open();
    const details = () => fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    details();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'first' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    details();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'second' } });
    await screen.findByText('Saved');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('second');
  });

  it('asks before typed text is thrown away', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'half a note' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    confirm.mockRestore();
  });

  it('lets only the super admin change the marketplaces, with the fields the API accepts', async () => {
    await open();
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplaces' }));
    expect(screen.queryByRole('button', { name: /^(Edit|Add marketplace)/ })).toBeNull();
    cleanup();
    localStorage.clear();

    await open(null);
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplaces' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit: Meesho' }));
    refusesWrongYears('Checked on');
    fireEvent.click(screen.getByRole('button', { name: 'I checked this today' }));
    fireEvent.change(screen.getByLabelText('Fees'), { target: { value: '0%' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].path).toMatch(/\/seller-hub\/platforms\/meesho$/);
    expect(puts[0].body.feeNotes).toBe('0%');
    for (const refused of ['id', 'sortOrder', 'createdAt', 'updatedAt'])
      expect(puts[0].body).not.toHaveProperty(refused);
  });
});

describe('Seller Hub: rules of a marketplace', () => {
  const edit = async () => {
    await open(null);
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplaces' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit: Meesho' }));
    return within(screen.getByRole('dialog'));
  };
  const type = (label: HTMLElement, value: string) => fireEvent.change(label, { target: { value } });

  it('sends fees in paise and percent, and only the limits that were changed', async () => {
    const dialog = await edit();
    fireEvent.click(dialog.getByRole('button', { name: 'Add fee' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Add fee' }));
    const [first, second] = dialog.getAllByRole('group', { name: /^Fee \d/ }).map(g => within(g));
    type(first.getByLabelText('Percent'), '2.5');
    type(first.getByLabelText('Price below (₹)'), '1,000');
    type(second.getByLabelText('Percent'), '10');
    type(second.getByLabelText('Kind'), 'shipping');
    expect(second.getByLabelText<HTMLInputElement>('Rupees').value).toBe('0'); // 10% is not 10 paise
    type(second.getByLabelText('Rupees'), '60.50');
    type(dialog.getByLabelText('Longest title (characters)'), '90');
    type(dialog.getByLabelText('Words that are not allowed, one on each line'), 'best\n\n sale \n');
    fireEvent.click(dialog.getByLabelText('The first photo needs a white background'));
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toMatchObject({
      feeRules: [
        { kind: 'referral', value: 2.5, maxPaise: 100000 },
        { kind: 'shipping', value: 6050 },
      ],
      listingRules: { titleMax: 90, bannedWords: ['best', 'sale'] },
      imageRules: { whiteMain: true },
    });
  });

  it('has a tick for every way products get there, one at least, and a main one', async () => {
    const dialog = await edit();
    fireEvent.click(dialog.getByLabelText('Excel upload'));
    const form = screen.getByRole('dialog').querySelector('form')!;
    expect(form.checkValidity()).toBe(false); // none is ticked
    fireEvent.click(dialog.getByLabelText('Excel upload'));
    expect(form.checkValidity()).toBe(true);
    expect(dialog.queryByLabelText('The main way')).toBeNull();
    fireEvent.click(dialog.getByLabelText('API'));
    type(dialog.getByLabelText('The main way'), 'api');
    fireEvent.submit(form);
    await waitFor(() => expect(puts[0]?.body.modes).toEqual(['api', 'file']));
  });

  it('keeps a note on a fee, and offers the two brand papers but not the old one', async () => {
    const dialog = await edit();
    fireEvent.click(dialog.getByRole('button', { name: 'Add fee' }));
    type(dialog.getByLabelText('Note'), 'From the panel');
    const papers = [...dialog.getByLabelText<HTMLSelectElement>('Paper 1').options].map(o => o.value);
    expect(papers).toEqual(expect.arrayContaining(['trademark', 'brand_authorisation']));
    expect(papers).not.toContain('brand_proof');
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(puts[0]?.body.feeRules).toMatchObject([{ kind: 'referral', note: 'From the panel' }]));
  });

  it('does not accept a fee that is not an amount', async () => {
    const dialog = await edit();
    fireEvent.click(dialog.getByRole('button', { name: 'Add fee' }));
    type(dialog.getByLabelText('Kind'), 'fixed');
    const rupees = dialog.getByLabelText<HTMLInputElement>('Rupees');
    for (const [text, good] of [
      ['5', true],
      ['5,000.50', true],
      ['', false],
      ['abc', false],
      ['1.234', false],
      ['.5', false],
      ['1234567890', false],
    ] as const) {
      type(rupees, text);
      expect(rupees.checkValidity(), text).toBe(good);
      expect(rupees.value).toBe(text);
    }
  });

  it('keeps the steps of an application, and asks for approval only where it is needed', async () => {
    await open();
    expect(within(column(/^Not started/)).getAllByText('Steps 0 of 4')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Meesho' }));
    expect(dialog.queryByLabelText('Brand or category approved')).toBeNull();
    fireEvent.click(dialog.getByLabelText('Pickup address verified'));
    fireEvent.click(dialog.getByLabelText('Seller account created'));
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(puts[0]?.body).toEqual({ doneSteps: ['account', 'pickup'] }));
    expect(await screen.findByText('Steps 2 of 4')).toBeTruthy();
  });
});

describe('Seller Hub: roles', () => {
  const tabs = () => screen.getAllByRole('tab').map(t => t.textContent);

  it('shows the tabs of the role, and says so when a link leads to another one', async () => {
    areas = ['overview', 'stock', 'orders'];
    localStorage.setItem('artha_user_role', 'operator');
    show(<SellerHub />, '/seller-hub?tab=pricing');
    expect(await screen.findByText(/^Your role in the Seller Hub does not include this/)).toBeTruthy();
    expect(tabs()).toEqual(['Overview', 'Products', 'Orders']);
    expect([...asked].sort()).toEqual(['platforms', 'team']);
    openTab('Orders');
    expect(tabs()).toEqual(['Overview', 'Products', 'Orders', 'Orders', 'Returns']);
  });
});

describe('Seller Hub: two permissions', () => {
  const tabs = () => screen.getAllByRole('tab').map(t => t.textContent);

  it.each([['sellerHub'], ['/seller-hub']])('%s opens the board, and asks for no detail or paper', async feature => {
    papers = [paper('late', { expiresOn: inDays(-1) })];
    await open([feature]);
    await screen.findByText('Papers 0%');
    expect(tabs().slice(-3)).toEqual(['Onboarding', 'Marketplaces', 'Team']);
    fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Meesho' }));
    expect(within(dialog.getByText('GSTIN').closest('li')!).getByText('Missing')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /^(Business details|Documents):/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show papers' })).toBeNull();
    expect([...asked].sort()).toEqual(['channels', 'platforms', 'readiness', 'team']);
  });

  it.each([['sellerPapers'], ['/seller-papers']])('%s opens the details and papers only', async feature => {
    localStorage.setItem('artha_user_role', 'operator');
    localStorage.setItem('artha_allowed_features', JSON.stringify([feature]));
    show(<SellerHub />, '/seller-hub');
    expect(await screen.findByLabelText('Legal name')).toBeTruthy();
    expect(tabs()).toEqual(['Business details', 'Documents']);
    fireEvent.click(screen.getByRole('tab', { name: 'Documents' }));
    expect(await screen.findByText('No papers yet.')).toBeTruthy();
    expect([...asked].sort()).toEqual(['documents', 'profile']);
  });
});

// The browser first uses the permissions it remembers, which another login may have left there.
it('follows the permissions when the server corrects them, without the old error', async () => {
  const answer = fetch;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
    /platforms|channels|readiness|team/.test(input) ? json({ message: 'Not for this key' }, 403) : answer(input, init),
  );
  const Correct = () => {
    const { setAllowedFeatures } = useRole();
    return <button onClick={() => setAllowedFeatures(['sellerPapers'])}>correct</button>;
  };
  localStorage.setItem('artha_user_role', 'operator');
  show(
    <>
      <Correct />
      <SellerHub />
    </>,
    '/seller-hub',
  );
  await screen.findByText(/Not for this key/);
  fireEvent.click(screen.getByRole('button', { name: 'correct' }));
  expect(await screen.findByLabelText('Legal name')).toBeTruthy();
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Business details');
  expect(screen.queryByText(/Not for this key/)).toBeNull();
});

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
/** The one of the lower row: the tab inside the group. */
const selectedTab = () => screen.getAllByRole('tab', { selected: true }).at(-1)!.textContent;

describe('Seller Hub: papers that expire', () => {
  it('warns above the tabs from 30 days before, and opens the list', async () => {
    papers = [
      paper('late', { expiresOn: inDays(-1) }),
      paper('soon', { type: 'iec', expiresOn: inDays(30) }),
      paper('fine', { type: 'cin', expiresOn: inDays(31) }),
      paper('open', { type: 'tan' }),
    ];
    await open();
    const warning = await screen.findByText(/^2 papers expire within 30 days or have expired/);
    expect(warning.closest('[role="status"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show papers' }));
    expect(selectedTab()).toBe('Documents');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Show papers' }).disabled).toBe(true);
    const row = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr')!);
    expect(row('FSSAI licence').getByText('Expired')).toBeTruthy();
    expect(row('Import Export Code (IEC)').getByText('Expires soon')).toBeTruthy();
    expect(row('CIN').queryByText(/^Expire/)).toBeNull();
    expect(row('TAN').queryByText(/^Expire/)).toBeNull();
  });

  it('speaks of one paper in the singular', async () => {
    papers = [paper('late', { expiresOn: inDays(-1) })];
    await open();
    expect(await screen.findByText(/^1 paper expires within 30 days or has expired/)).toBeTruthy();
  });

  it('stays silent when nothing expires', async () => {
    papers = [paper('fine', { expiresOn: inDays(31) })];
    await open();
    openTab('Documents');
    await screen.findByRole('rowheader', { name: 'FSSAI licence' });
    expect(screen.queryByText(/papers? expires? within/)).toBeNull();
  });

  it('shows an urgent warning in red in Notifications, and an early one in amber', async () => {
    localStorage.setItem('artha_user_role', 'admin');
    const one = (id: string, level: string) => ({
      ...{ id, type: 'document_expiring', title: level, data: { level } },
      createdAt: '2026-12-29T00:00:00.000Z',
    });
    vi.stubGlobal('fetch', () => json([one('n1', 'error'), one('n2', 'warning')]));
    show(<Notifications />);
    const tag = async (title: string) =>
      (await screen.findByText(title)).parentElement!.querySelector<HTMLElement>('.notif-type-tag')!.style.color;
    expect(await tag('error')).toBe('rgb(220, 38, 38)');
    expect(await tag('warning')).toBe('rgb(217, 119, 6)');
  });

  it('links from Notifications only for a key that can open the papers', async () => {
    const createdAt = '2026-12-29T00:00:00.000Z';
    vi.stubGlobal('fetch', () => json([{ id: 'n1', type: 'document_expiring', title: 'FSSAI licence', createdAt }]));
    for (const [role, feature, links] of [
      ['operator', 'sellerHub', 0],
      ['operator', 'sellerPapers', 1],
      ['operator', 'conversations', 0],
      ['viewer', 'sellerPapers', 0],
    ] as const) {
      localStorage.setItem('artha_user_role', role);
      localStorage.setItem('artha_allowed_features', JSON.stringify([feature]));
      show(<Notifications />);
      await screen.findByText('FSSAI licence');
      expect(screen.queryAllByRole('button', { name: 'View in module' }), `${role}, ${feature}`).toHaveLength(links);
      cleanup();
    }
  });
});

describe('Seller Hub: documents', () => {
  it('sends the type with only the fields that were changed, and an emptied one as null', async () => {
    papers = [paper('p1', { label: 'Pune kitchen', number: '10012022000123', expiresOn: '2099-01-01', notes: 'Old' })];
    await open();
    openTab('Documents');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: FSSAI licence, Pune kitchen' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit document' }));
    fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'Renewed' } });
    fireEvent.change(dialog.getByLabelText('Expires on'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(paperCalls).toEqual([
      { method: 'PUT', id: 'p1', body: { type: 'fssai', notes: 'Renewed', expiresOn: null } },
    ]);
  });

  it('asks for a number or a copy where a paper has neither', async () => {
    papers = [
      paper('p1'),
      paper('p2', { type: 'iec', number: 'ABCDE1234F' }),
      paper('p3', { type: 'cin', hasFile: true }),
    ];
    await open();
    openTab('Documents');
    const hint = await screen.findByText('Add its number or a copy');
    expect(hint.closest('tr')!.querySelector('th')!.textContent).toBe('FSSAI licence');
  });

  it('still shows and edits a paper of the old kind, trademark or letter in one', async () => {
    papers = [paper('p1', { type: 'brand_proof' })];
    await open();
    openTab('Documents');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Trademark certificate or brand letter' }));
    expect(screen.getByLabelText<HTMLSelectElement>('Document').value).toBe('brand_proof');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add document' }));
    const kinds = [...screen.getByLabelText<HTMLSelectElement>('Document').options].map(o => o.value);
    expect(kinds).toEqual(expect.arrayContaining(['trademark', 'brand_authorisation']));
    expect(kinds).not.toContain('brand_proof');
  });

  it('offers WebP too when a copy is chosen', async () => {
    papers = [paper('p1')];
    await open();
    openTab('Documents');
    await screen.findByText(/PDF, JPG, PNG or WebP, up to 5 MB/);
    expect(screen.getByLabelText<HTMLInputElement>('Upload', { selector: 'input' }).accept).toContain('image/webp');
  });

  it('wants a type for a new paper, and nothing else', async () => {
    await open();
    openTab('Documents');
    fireEvent.click(await screen.findByRole('button', { name: 'Add document' }));
    const form = screen.getByRole('dialog').querySelector('form')!;
    expect(form.checkValidity()).toBe(false);
    fireEvent.change(screen.getByLabelText('Document'), { target: { value: 'gst_certificate' } });
    expect(form.checkValidity()).toBe(true);
    fireEvent.change(screen.getByLabelText('Expires on'), { target: { value: '2100-01-01' } });
    expect(form.checkValidity()).toBe(false);
    refusesWrongYears('Expires on');
    fireEvent.change(screen.getByLabelText('Expires on'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(paperCalls).toEqual([{ method: 'POST', id: '', body: { type: 'gst_certificate' } }]));
  });

  it('deletes only after a yes, and keeps the keyboard focus on the page', async () => {
    papers = [paper('p1')];
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open();
    openTab('Documents');
    const button = await screen.findByRole('button', { name: 'Delete: FSSAI licence' });
    fireEvent.click(button);
    expect(paperCalls).toEqual([]);
    confirm.mockReturnValue(true);
    fireEvent.click(button);
    await screen.findByText('No papers yet.');
    expect(paperCalls).toEqual([{ method: 'DELETE', id: 'p1', body: null }]);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add document' }));
    confirm.mockRestore();
  });
});

describe('Seller Hub: copies of papers', () => {
  /** The browser's upload request. The test answers it: `answer(status, body)`. */
  class FakeUpload {
    static sent: FakeUpload[] = [];
    upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload = () => {};
    status = 0;
    responseText = '';
    url = '';
    form = new FormData();
    open(method: string, url: string) {
      this.url = `${method} ${url}`;
    }
    setRequestHeader() {}
    send(form: FormData) {
      this.form = form;
      FakeUpload.sent.push(this);
    }
    answer(status: number, body: unknown) {
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload();
    }
  }
  const pdf = (content: BlobPart = '%PDF-1.7') =>
    new File([content], 'Ravi Shah 9876543210.pdf', { type: 'application/pdf' });
  const choose = (button: string, file = pdf()) => {
    fireEvent.click(screen.getByRole('button', { name: button }));
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  };
  const openPapers = async () => {
    await open();
    openTab('Documents');
    await screen.findByRole('table');
  };

  beforeEach(() => {
    FakeUpload.sent = [];
    vi.stubGlobal('XMLHttpRequest', FakeUpload);
  });

  it('uploads to the paper whose button was pressed, without the name of the file', async () => {
    papers = [paper('p1'), paper('p2', { type: 'iec' })];
    await openPapers();
    expect(screen.queryByRole('button', { name: /^(View|Replace)/ })).toBeNull();
    expect(screen.getByText(/^Do not upload Aadhaar.* PDF, JPG, PNG or WebP, up to 5 MB\.$/)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Upload: Import Export Code (IEC)' });
    choose('Upload: Import Export Code (IEC)');
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
    const [request] = FakeUpload.sent;
    expect(request.url).toMatch(/^POST .*\/seller-hub\/documents\/p2\/file$/);
    expect((request.form.get('file') as File).name).toBe('document');

    act(() => request.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 4 }));
    const row = within(button.closest('tr')!);
    expect(row.getByText('Uploading…').parentElement!.textContent).toBe('Uploading… 25%');
    // One at a time. Not `disabled`: in a browser that takes the keyboard focus away, which jsdom does not show.
    expect(button).toHaveProperty('disabled', false);
    const openPicker = vi.spyOn(HTMLInputElement.prototype, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Upload: FSSAI licence' }));
    expect(openPicker).not.toHaveBeenCalled();
    openPicker.mockRestore();

    papers = [papers[0], { ...papers[1], hasFile: true }];
    act(() => request.answer(201, papers[1]));
    expect(await screen.findByRole('button', { name: 'Replace copy: Import Export Code (IEC)' })).toBe(button);
    expect(screen.getByRole('button', { name: 'View: Import Export Code (IEC)' })).toBeTruthy();
    expect(screen.queryByText('Uploading…')).toBeNull();
  });

  it('says why an upload was refused', async () => {
    papers = [paper('p1')];
    await openPapers();
    choose('Upload: FSSAI licence');
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
    act(() => FakeUpload.sent[0].answer(400, { message: 'Upload a PDF, JPG or PNG file.' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Upload a PDF, JPG or PNG file.');
    expect(screen.queryByText('Uploading…')).toBeNull();
  });

  it('sends no file over 5 MB, and says so', async () => {
    papers = [paper('p1')];
    await openPapers();
    choose('Upload: FSSAI licence', pdf(new Uint8Array(5 * 1024 * 1024 + 1)));
    expect((await screen.findByRole('alert')).textContent).toContain('The file is over 5 MB.');
    expect(FakeUpload.sent).toHaveLength(0);
    choose('Upload: FSSAI licence', pdf(new Uint8Array(5 * 1024 * 1024)));
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
  });

  it('still shows a running upload, and starts no second one, after another tab was open', async () => {
    papers = [paper('p1'), paper('p2', { type: 'iec' })];
    await openPapers();
    choose('Upload: FSSAI licence');
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
    openTab('Onboarding');
    expect(screen.queryByText('Uploading…')).toBeNull();
    openTab('Documents');
    const button = await screen.findByRole('button', { name: 'Upload: FSSAI licence' });
    // The percentage is not known any more.
    expect(within(button.closest('tr')!).getByText('Uploading…').parentElement!.textContent).toBe('Uploading… ');
    const openPicker = vi.spyOn(HTMLInputElement.prototype, 'click');
    fireEvent.click(button);
    expect(openPicker).not.toHaveBeenCalled();
    openPicker.mockRestore();
    act(() => FakeUpload.sent[0].answer(201, papers[0]));
    await waitFor(() => expect(screen.queryByText('Uploading…')).toBeNull());
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });

  it('hides the upload and says why once, when the server cannot keep copies; an old copy still opens', async () => {
    blocked = 'This server cannot encrypt files yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.';
    papers = [paper('p1', { hasFile: true }), paper('p2', { type: 'iec' })];
    await openPapers();
    expect(screen.getAllByText(blocked)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^(Upload|Replace)/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'View: FSSAI licence' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit: Import Export Code (IEC)' })).toBeTruthy();
    expect(screen.getByText(/^Do not upload Aadhaar/)).toBeTruthy();
    expect(screen.queryByText(/5 MB/)).toBeNull();
  });

  it('says before a delete that the saved copy goes too', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    papers = [paper('p1', { hasFile: true }), paper('p2', { type: 'iec' })];
    await openPapers();
    for (const button of screen.getAllByRole('button', { name: /^Delete/ })) fireEvent.click(button);
    expect(confirm.mock.calls).toEqual([
      ['Delete this paper from the list? Its saved copy is deleted too.'],
      ['Delete this paper from the list?'],
    ]);
    confirm.mockRestore();
  });

  describe('View', () => {
    const tab = { location: { href: '' }, closed: false, close: vi.fn() };
    const openWindow = vi.fn((): unknown => tab);
    const revoke = vi.fn();
    const pressView = async () => {
      papers = [paper('p1', { hasFile: true })];
      await openPapers();
      fireEvent.click(screen.getByRole('button', { name: 'View: FSSAI licence' }));
    };

    beforeEach(() => {
      vi.clearAllMocks();
      tab.location.href = '';
      tab.closed = false;
      vi.stubGlobal('open', openWindow);
      vi.stubGlobal(
        'URL',
        Object.assign(class extends URL {}, { createObjectURL: () => 'blob:paper', revokeObjectURL: revoke }),
      );
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('opens the tab inside the click, fills it when the copy arrives, and lets go of it once the tab is closed', async () => {
      let arrive: (answer: Response) => void = () => {};
      copy = () => new Promise(resolve => (arrive = resolve));
      await pressView();
      expect(openWindow).toHaveBeenCalledTimes(1);
      expect(tab.location.href).toBe('');
      vi.useFakeTimers({ shouldAdvanceTime: true });
      arrive(new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } }));
      await waitFor(() => expect(tab.location.href).toBe('blob:paper'));
      vi.advanceTimersByTime(600_000); // the browser's own Download button still needs it
      expect(revoke).not.toHaveBeenCalled();
      tab.closed = true;
      vi.advanceTimersByTime(5_000);
      expect(revoke.mock.calls).toEqual([['blob:paper']]);
      expect(tab.close).not.toHaveBeenCalled();
    });

    it('closes the empty tab and shows the message when the copy cannot be read', async () => {
      copy = () => json({ message: 'The file is no longer on the server. Upload it again.' }, 404);
      await pressView();
      expect((await screen.findByRole('alert')).textContent).toContain('no longer on the server');
      expect(tab.close).toHaveBeenCalledTimes(1);
      expect(tab.location.href).toBe('');
    });

    it('says so, and asks for no copy, when the browser blocks the tab', async () => {
      copy = vi.fn(() => json({}));
      openWindow.mockReturnValueOnce(null);
      await pressView();
      expect((await screen.findByRole('alert')).textContent).toContain('Allow pop-ups');
      expect(copy).not.toHaveBeenCalled();
    });
  });
});

describe('Seller Hub: business details', () => {
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('saves only what was changed, shows what the server made of it, and counts the papers again', async () => {
    profile = { ...emptyProfile, legalName: 'Asha Foods', brandName: 'Asha' };
    await open();
    expect(screen.getByText('Papers 0%')).toBeTruthy();
    openTab('Business details');
    await screen.findByLabelText('Legal name');
    type('GSTIN', '27aapfu0939f1zv');
    type('Brand name', '');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('GSTIN').value).toBe('27AAPFU0939F1ZV'));
    expect(puts).toEqual([
      { path: expect.stringMatching(/\/seller-hub\/profile$/), body: { gstin: '27aapfu0939f1zv', brandName: null } },
    ]);
    // Saved, so the page may be left without a question.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    openTab('Onboarding');
    expect(await screen.findByText('Papers 100%')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getByRole('cell', { name: '100%' })).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('checks the fields in the browser, because the server only answers "Bad Request"', async () => {
    await open();
    openTab('Business details');
    await screen.findByLabelText('Legal name');
    fireEvent.click(screen.getByRole('button', { name: 'Add address' }));
    const cases: [label: string, good: string, bad: string[]][] = [
      ['Email', 'ravi@asha.in', ['ravi', 'ravi@asha', 'ravi@gmail.c', 'ravi@gmail.123']],
      ['Phone', '+91 98765 43210', ['98765', '98765-43210', '+1234567890123456']],
      ['GSTIN', ' 27AAPFU 0939F1ZV', ['27AAPFU0939F1Z']],
      ['PAN', 'ABCDE 1234 F', ['ABCDE1234']],
      ['IFSC', 'HDFC 0001234', ['HDFC000123']],
      ['Last 4 digits of the account', '0042', ['42', '12a4', '50100012349876']],
      ['Address line 1', '4 MG Road', ['', '  ']],
      ['City', 'Pune', ['', ' ']],
      ['State', 'Maharashtra', ['', ' ']],
      ['Pincode', '411001', ['', '011001', '41100']],
    ];
    for (const [label, good] of cases) type(label, good);
    for (const [label, good, bad] of cases) {
      const input = screen.getByLabelText<HTMLInputElement>(label);
      expect(input.checkValidity(), `${label}: ${good}`).toBe(true);
      for (const value of bad) {
        type(label, value);
        expect(input.checkValidity(), `${label}: ${value}`).toBe(false);
      }
      type(label, good);
    }
    // A maxLength would cut a pasted code in the browser before this check sees it; jsdom does not cut.
    for (const label of ['GSTIN', 'PAN', 'IFSC', 'Last 4 digits of the account'])
      expect(screen.getByLabelText<HTMLInputElement>(label).maxLength, label).toBe(-1);
  });

  it('saves the addresses as a whole list, and an address added and removed again is no change', async () => {
    const shop = {
      kind: 'registered',
      line1: '1 Hill Road',
      line2: null,
      city: 'Pune',
      state: 'MH',
      pincode: '411001',
    };
    profile = { ...emptyProfile, addresses: [shop as SellerProfile['addresses'][number]] };
    await open();
    openTab('Business details');
    fireEvent.click(await screen.findByRole('button', { name: 'Add address' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove address 2' }));
    expect(save.disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add address' }));
    type('Type of address', 'pickup');
    fireEvent.click(save);
    await waitFor(() => expect(puts.map(p => p.body)).toEqual([{ addresses: [{ ...shop, kind: 'pickup' }] }]));
  });

  it('asks before a change of tab throws typed text away', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    papers = [paper('late', { expiresOn: inDays(-1) })];
    await open();
    openTab('Business details');
    await screen.findByLabelText('Legal name');
    type('Legal name', 'Asha Foods');
    openTab('Business details'); // the tab that is already open: nothing to ask
    expect(confirm).not.toHaveBeenCalled();
    openTab('Marketplaces');
    fireEvent.click(screen.getByRole('button', { name: 'Show papers' }));
    expect(confirm).toHaveBeenCalledTimes(2);
    const details = screen.getByRole('tab', { name: 'Business details' });
    details.focus();
    fireEvent.keyDown(details, { key: 'ArrowRight' });
    expect(confirm).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(document.activeElement).toBe(details));
    expect(selectedTab()).toBe('Business details');
    expect(screen.getByLabelText<HTMLInputElement>('Legal name').value).toBe('Asha Foods');
    confirm.mockReturnValue(true);
    openTab('Marketplaces');
    expect(selectedTab()).toBe('Marketplaces');
    openTab('Onboarding'); // thrown away, so it is not asked again
    expect(confirm).toHaveBeenCalledTimes(4);
    confirm.mockRestore();
  });
});

describe('Seller Hub: readiness', () => {
  it('shows each paper in Details with its state, and links to the tab where it is added', async () => {
    await open();
    await screen.findByText('Papers 0%');
    const details = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Details: Meesho' }));
      return within(screen.getByRole('dialog', { name: 'Meesho' }));
    };
    let dialog = details();
    for (const [name, state] of [
      ['GSTIN', 'Missing'],
      ['FSSAI licence', 'Expired'],
      ['Drug licence', 'Check yourself'],
    ])
      expect(within(dialog.getByText(name).closest('li')!).getByText(state)).toBeTruthy();

    fireEvent.click(dialog.getByRole('button', { name: 'Documents: Drug licence' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(selectedTab()).toBe('Documents');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Documents' })));

    openTab('Onboarding');
    dialog = details();
    fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'half a note' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Business details: GSTIN' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Business details: GSTIN' }));
    expect(selectedTab()).toBe('Business details');
    confirm.mockRestore();
  });
});
