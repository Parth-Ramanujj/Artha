import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../../i18n';
import type { SellerPlatform } from '../../../types/sellerHub';
import { ToastProvider } from '../../Toast';
import { HubContext, type Hub } from '../hub';
import { AiDraft } from './AiDraft';

const written = {
  title: 'Best blue kurta',
  bullets: ['Pure cotton', 'Easy to wash'],
  description: 'A kurta for every day.',
  keywords: ['kurta', 'cotton kurta'],
  hsn: { code: '6211', verify: true },
  attributes: [{ name: 'Sleeve length', value: null }],
  bannedWords: ['best'],
  warnings: ['Only 2 keywords. Add some, 5 to 15 is good.'],
  provider: 'Claude',
};

let status: { ready: boolean; message: string | null };
let product: Record<string, string | null>;
/** What the next draft or save is refused with. */
let refusal: string | null;
/** The next draft waits for this. */
let hold: Promise<unknown>;
let drafts: unknown[];
let saves: { reason: string; products: { fields: Record<string, string> }[] }[];

const answer = (body: unknown, code = 200) => Promise.resolve(new Response(JSON.stringify(body), { status: code }));

beforeEach(() => {
  status = { ready: true, message: null };
  product = { id: 'p1', name: 'Blue kurta', title: 'Kurta', bullets: 'Old|Points', hsn: null };
  refusal = null;
  hold = Promise.resolve();
  drafts = [];
  saves = [];
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = input.split('/seller-hub')[1];
    const body = init?.body ? (JSON.parse(String(init.body)) as never) : undefined;
    if (path === '/assist/status') return answer(status);
    if (path === '/assist/draft') {
      drafts.push(body);
      return hold.then(() => (refusal ? answer({ message: refusal }, 429) : answer(written)));
    }
    if (path === '/products/bulk') {
      saves.push(body!);
      if (refusal) return answer({ saved: 0, unchanged: 0, errors: [{ message: refusal }] }); // 200, as the server does
      Object.assign(product, saves.at(-1)!.products[0].fields);
      return answer({ saved: 1, unchanged: 0, errors: [] });
    }
    return answer({ ...product, images: [] });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hub: Hub = {
  role: 'owner',
  can: () => true,
  platforms: [
    { id: 'meesho', name: 'Meesho', listingRules: { titleMax: 60 } } as SellerPlatform,
    { id: 'ajio', name: 'AJIO', listingRules: {} } as SellerPlatform,
  ],
  platformName: id => ({ meesho: 'Meesho', ajio: 'AJIO' })[id] ?? id,
  open: () => {},
};
const onApplied = vi.fn();
const onEdited = vi.fn();
const show = (platformId?: string) => {
  onApplied.mockClear();
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <HubContext value={hub}>
            <AiDraft productId="p1" platformId={platformId} onApplied={onApplied} onEdited={onEdited} />
          </HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
};
const write = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Write a draft' }));
  await screen.findByRole('button', { name: 'Use this title' });
};
const field = (name: string) => screen.getByRole<HTMLTextAreaElement>('textbox', { name: `${name} Draft` });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('AI draft', () => {
  it('shows the message of the server when no AI is set up', async () => {
    status = { ready: false, message: 'No AI key is set on this server.' };
    show();
    await screen.findByText('No AI key is set on this server.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('saves nothing by itself, and with a button only that part, as it was edited', async () => {
    show();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Marketplace' }), { target: { value: 'ajio' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'gu' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes for the AI (optional)' }), {
      target: { value: ' Soft ' },
    });
    await write();
    expect(drafts).toEqual([{ productId: 'p1', platformId: 'ajio', language: 'gu', notes: 'Soft' }]);
    expect(saves).toEqual([]);

    fireEvent.change(field('Bullet points'), { target: { value: 'Pure cotton\n\n Cool ' } });
    press('Use these bullet points');
    await screen.findByText('On the product');
    expect(saves).toEqual([{ reason: 'ai', products: [{ productId: 'p1', fields: { bullets: 'Pure cotton|Cool' } }] }]);
    expect(onApplied).toHaveBeenCalledTimes(1);
    screen.getByText('You can undo it in the history of the product.');
    press('Use these bullet points'); // the product has it already
    expect(saves).toHaveLength(1);
  });

  it('shows a save that was refused, although the answer is 200', async () => {
    show('meesho');
    await write();
    refusal = 'HSN has 4 to 8 digits';
    press('Use this HSN code');
    await screen.findByText(refusal);
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.queryByText('On the product')).toBeNull();
  });

  it('warns at the part with a word the marketplace does not allow, until it is taken out', async () => {
    show('meesho');
    await write();
    expect(screen.queryByRole('combobox', { name: 'Marketplace' })).toBeNull();
    const warning = () => screen.queryByText('Meesho does not allow: best. Take it out first.');
    expect(warning()?.closest('section')).toBe(field('Title').closest('section'));
    screen.getByText('15 of 60 characters');
    fireEvent.change(field('Title'), { target: { value: 'Blue kurta' } });
    expect(warning()).toBeNull();
  });

  it('keeps the draft when the next one fails, and asks before edited text is lost', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    show('meesho');
    await write();
    fireEvent.change(field('Title'), { target: { value: 'My own title' } });
    press('Write a new draft');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(drafts).toHaveLength(1);
    confirm.mockReturnValue(true);
    refusal = 'The limit of AI texts for today is reached.';
    press('Write a new draft');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(refusal));
    expect(field('Title').value).toBe('My own title');
  });

  it('takes no text in the old draft while the next one is written: it would be lost', async () => {
    let arrive = () => {};
    show('meesho');
    await write();
    hold = new Promise<void>(done => (arrive = done));
    press('Write a new draft');
    await screen.findByText('Writing… This can take a minute.');
    expect(screen.queryByRole('textbox', { name: 'Title Draft' })).toBeNull();
    arrive();
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Title Draft' })).value).toBe(
      written.title,
    );
  });

  it('tells the window around it while an edited part is not saved', async () => {
    show('meesho');
    await write();
    expect(onEdited).toHaveBeenLastCalledWith(false); // what the AI wrote can be written again
    fireEvent.change(field('Title'), { target: { value: 'My own title' } });
    expect(onEdited).toHaveBeenLastCalledWith(true);
    press('Use this title');
    await screen.findByText('On the product');
    expect(onEdited).toHaveBeenLastCalledWith(false);
  });
});
