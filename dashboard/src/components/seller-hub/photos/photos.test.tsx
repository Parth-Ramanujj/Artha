import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import '../../../i18n';
import type { SellerPlatform } from '../../../types/sellerHub';
import { ToastProvider } from '../../Toast';
import { HubContext, type Hub } from '../hub';
import PhotosTab from './PhotosTab';
import { ProductPhotos } from './ProductPhotos';
import type { Photo, PhotoRow } from './types';

const photo = (id: string, patch: Partial<Photo> = {}): Photo => ({
  id,
  url: null,
  src: `/api/seller-media/${id}.jpg`,
  width: 1200,
  height: 900,
  bytes: 200 * 1024,
  format: 'jpeg',
  whitePct: 50,
  alt: null,
  ...patch,
});

/** A small server that keeps the photos of one product. */
let photos: Photo[];
let blocked: string | null;
let calls: { method: string; path: string; body: unknown }[];
let refusal: string | null;
let uploaded: string[];
let rows: PhotoRow[];
let client: QueryClient;
/** The product as it is now is sent, but arrives only after this. */
let late: Promise<unknown>;

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

class FakeXhr {
  upload: { onprogress?: (e: unknown) => void } = {};
  status = 0;
  responseText = '';
  onload = () => {};
  open() {}
  setRequestHeader() {}
  send(form: FormData) {
    const { name } = form.get('file') as File;
    uploaded.push(name);
    const refused = name === 'broken.jpg';
    this.status = refused ? 400 : 201;
    if (!refused) photos = [...photos, photo(name)];
    this.responseText = JSON.stringify(refused ? { message: 'This photo could not be read.' } : { items: photos });
    setTimeout(() => this.onload());
  }
}

beforeEach(() => {
  photos = [photo('a'), photo('b'), photo('c')];
  blocked = null;
  calls = [];
  refusal = null;
  uploaded = [];
  rows = [];
  late = Promise.resolve();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = input.split('/seller-hub')[1];
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    calls.push({ method, path, body });
    if (refusal && (method !== 'GET' || path.includes('/zip'))) return answer({ message: refusal }, 400);
    if (path.includes('/zip')) return Promise.resolve(new Response('zip'));
    if (path.startsWith('/assist/photos'))
      return answer({
        items: rows,
        total: rows.length,
        counts: { all: 3, ok: 0, problems: 2, none: 1 },
        rules: { minPhotos: 2, maxPhotos: 2, minPx: 1000, maxKb: 500, aspect: '1:1', whiteMain: true },
      });
    if (path === '/products?limit=1') return answer({ uploadBlockedReason: blocked });
    if (method === 'PUT') {
      const { images } = body as { images: { id: string; alt?: string | null }[] };
      photos = images.map(i => ({ ...photos.find(p => p.id === i.id)!, ...i }));
    }
    if (method === 'DELETE') photos = photos.filter(p => !path.endsWith(p.id));
    if (path.endsWith('/link')) photos = [...photos, photo('new', { url: (body as { url: string }).url })];
    if (method !== 'GET') return answer({ items: photos });
    const now = { id: 'p1', name: 'Blue kurta', images: photos };
    return late.then(() => answer(now));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const platform = (id: string, name: string) => ({ id, name }) as SellerPlatform;
const hub: Hub = {
  role: 'owner',
  can: () => true,
  platforms: [platform('meesho', 'Meesho'), platform('ajio', 'AJIO')],
  platformName: id => ({ meesho: 'Meesho', ajio: 'AJIO' })[id] ?? id,
  open: () => {},
};
const show = (page: ReactNode, at = '/seller-hub?tab=photos') => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[at]}>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <HubContext value={hub}>{page}</HubContext>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
};
const changes = () => calls.filter(c => c.method !== 'GET');
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });

describe('the photos of one product', () => {
  const file = (name: string, size = 10) => {
    const f = new File(['x'], name, { type: 'image/jpeg' });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };

  it('uploads several, says which one did not go, and does not send a photo that is too big', async () => {
    show(<ProductPhotos productId="p1" />);
    await screen.findByText('3 of 20 photos');
    expect(within(screen.getAllByRole('listitem')[0]).getByText('Main photo')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Upload photos', { selector: 'input' }), {
      target: { files: [file('broken.jpg'), file('front.jpg'), file('huge.jpg', 9 * 1024 * 1024), file('back.jpg')] },
    });
    await screen.findByText('5 of 20 photos');
    await screen.findByText('broken.jpg: This photo could not be read.', { selector: 'li' });
    screen.getByText('huge.jpg: This photo is over 8 MB. Make it smaller first.');
    expect(uploaded).toEqual(['broken.jpg', 'front.jpg', 'back.jpg']);
  });

  it('a photo that did not go does not take the last place', async () => {
    photos = Array.from({ length: 19 }, (_, n) => photo(`p${n}`));
    show(<ProductPhotos productId="p1" />);
    await screen.findByText('19 of 20 photos');
    fireEvent.change(screen.getByLabelText('Upload photos', { selector: 'input' }), {
      target: { files: [file('huge.jpg', 9 * 1024 * 1024), file('front.jpg'), file('back.jpg')] },
    });
    await screen.findByText('20 of 20 photos');
    await screen.findByText(/^back\.jpg: A product can have 20 photos/, { selector: 'li' });
    expect(uploaded).toEqual(['front.jpg']);
  });

  it('an answer from before a move does not bring the old order back', async () => {
    let arrive = () => {};
    show(<ProductPhotos productId="p1" />);
    const right = await screen.findByRole('button', { name: 'Move photo 1 to the right' });
    late = new Promise<void>(done => (arrive = done));
    void client.invalidateQueries({ queryKey: ['seller-hub', 'photos'] });
    fireEvent.click(right);
    await screen.findByText('This is photo 2 now');
    await act(async () => {
      arrive();
      await late;
      await new Promise(done => setTimeout(done, 20));
    });
    expect(screen.getAllByRole('listitem')[0].querySelector('img')!.src).toContain('/b.jpg');
  });

  it('does not put an old description over one that was written elsewhere meanwhile', async () => {
    const { unmount } = show(<ProductPhotos productId="p1" />);
    const first = (await screen.findAllByLabelText<HTMLInputElement>('What the photo shows'))[0];
    photos = photos.map(p => (p.id === 'a' ? { ...p, alt: 'Front' } : p));
    await act(() => client.invalidateQueries({ queryKey: ['seller-hub', 'photos'] }));
    await waitFor(() => expect(first.value).toBe('Front'));
    unmount();
    await new Promise(done => setTimeout(done, 20));
    expect(changes()).toEqual([]);
  });

  it('moves a photo twice when the button is pressed twice, before the first answer', async () => {
    show(<ProductPhotos productId="p1" />);
    const right = await screen.findByRole('button', { name: 'Move photo 1 to the right' });
    fireEvent.click(right);
    fireEvent.click(right);
    await waitFor(() => expect(photos.map(p => p.id)).toEqual(['b', 'c', 'a']));
    await screen.findByText('This is photo 3 now');
    expect(changes()).toHaveLength(2);
  });

  it('saves a description when the field is left, also by closing the window around it, for that photo only', async () => {
    const { unmount } = show(<ProductPhotos productId="p1" />);
    const second = (await screen.findAllByLabelText<HTMLInputElement>('What the photo shows'))[1];
    fireEvent.change(second, { target: { value: 'Back of the kurta ' } });
    fireEvent.blur(second);
    await waitFor(() => expect(photos[1].alt).toBe('Back of the kurta'));
    expect(changes()[0].body).toEqual({ images: [{ id: 'a' }, { id: 'b', alt: 'Back of the kurta' }, { id: 'c' }] });
    await screen.findByText('Saved');
    fireEvent.blur(second); // nothing new
    expect(changes()).toHaveLength(1);
    fireEvent.change(screen.getAllByLabelText('What the photo shows')[0], { target: { value: 'Front' } });
    unmount();
    await waitFor(() => expect(photos[0].alt).toBe('Front'));
    expect(changes()).toHaveLength(2);
  });

  it('offers the link when the server cannot keep photos, and keeps a link that was refused', async () => {
    blocked = 'This server has no permanent file storage yet. Add the photo by a link instead.';
    show(<ProductPhotos productId="p1" />);
    await screen.findByText(blocked);
    expect(screen.queryByRole('button', { name: 'Upload photos' })).toBeNull();
    const link = screen.getByLabelText<HTMLInputElement>('Link to a photo, starting with https://');
    refusal = 'No photo could be opened at this link.';
    fireEvent.change(link, { target: { value: 'https://example.com/a.jpg' } });
    fireEvent.keyDown(link, { key: 'Enter' });
    await screen.findByText(refusal);
    expect(link.value).toBe('https://example.com/a.jpg');
    refusal = null;
    fireEvent.click(button('Add by link'));
    await screen.findByText('Only a link');
    expect(link.value).toBe('');
  });

  it('asks before it deletes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    show(<ProductPhotos productId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete photo 2' }));
    expect(changes()).toEqual([]);
    confirm.mockReturnValue(true);
    // A description that is still being saved does not swallow the click.
    const first = screen.getAllByLabelText('What the photo shows')[0];
    fireEvent.change(first, { target: { value: 'Front' } });
    fireEvent.blur(first);
    fireEvent.click(button('Delete photo 2'));
    await screen.findByText('2 of 20 photos');
    expect(photos.map(p => [p.id, p.alt])).toEqual([
      ['a', 'Front'],
      ['c', null],
    ]);
  });
});

describe('Photos tab', () => {
  const checked = (id: string, wrong: Partial<PhotoRow['images'][number]['check']> = {}, stored = true) => ({
    ...photo(id),
    link: `/api/seller-media/${id}.jpg`,
    stored,
    check: { sent: true, minPx: true, maxKb: true, aspect: true, whiteBackground: true, ...wrong },
  });
  beforeEach(() => {
    rows = [
      {
        productId: 'p1',
        name: 'Blue kurta',
        sku: 'KUR-1',
        state: 'problems',
        tooFew: false,
        images: [
          checked('a', { aspect: false, whiteBackground: false }),
          checked('b', { aspect: false }),
          checked('c', { sent: false, minPx: false }),
        ],
      },
      {
        productId: 'p2',
        name: 'Red saree',
        sku: 'SAR-1',
        state: 'problems',
        tooFew: true,
        images: [checked('d', {}, false)],
      },
    ];
  });

  it('says what is wrong with which photo, and not for a photo that is not sent', async () => {
    show(<PhotosTab />);
    const kurta = (await screen.findByText('Blue kurta')).closest('li')!;
    expect(kurta.textContent).toContain('Photo 1, 2: Wrong shape: it must be square.');
    expect(kurta.textContent).toContain('Photo 1: The background is not white.');
    expect(kurta.textContent).toContain('Photo 3: Not sent: Meesho takes only the first 2.');
    expect(kurta.textContent).not.toContain('Too small');
    expect(screen.getByText('Red saree').closest('li')!.textContent).toContain('Too few photos: 1 now');
    screen.getByText(/Meesho takes 2 to 2 photos, each at least 1,000 px .* Photos must be square\./);
  });

  it('asks the server for the marketplace, filter and search of the address', async () => {
    show(<PhotosTab />, '/seller-hub?tab=photos&platform=ajio&state=none&q=red');
    await screen.findByText('Red saree');
    expect(calls[0].path).toBe('/assist/photos?platformId=ajio&state=none&search=red&page=1&limit=50');
    fireEvent.click(button('With problems (2)'));
    await waitFor(() => expect(calls.at(-1)!.path).toContain('state=problems'));
  });

  it('puts only chosen products in the zip, and none whose photos are all links', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:zip');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    show(<PhotosTab />);
    await screen.findByText('Blue kurta');
    expect(screen.queryByRole('checkbox', { name: 'Put Red saree in the zip' })).toBeNull();
    fireEvent.click(button('Download zip for Meesho')); // nothing is chosen yet
    fireEvent.click(button('Choose all on this page'));
    screen.getByText('Products chosen: 1');
    refusal = 'File storage is not reachable. Try again in a few minutes.';
    fireEvent.click(button('Download zip for Meesho'));
    await screen.findByText(refusal);
    expect(click).not.toHaveBeenCalled();
    refusal = null;
    fireEvent.click(await screen.findByRole('button', { name: 'Download zip for Meesho' }));
    await screen.findByText('The zip is downloaded');
    expect(calls.filter(c => c.path.includes('/zip')).map(c => c.path)).toEqual(
      Array(2).fill('/assist/photos/meesho/zip?productIds=p1'),
    );
  });
});
