import { EventEmitter } from 'events';
import type { Page } from 'puppeteer';
import { ScraperFetchService } from './scraper-fetch.service';
import { isTracker, siteOf } from './scraper-urls';

const URL_ = 'https://www.shop.co.in/';

describe('when a page is ready to be read', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const request = (url: string, type = 'fetch') => ({ url: () => url, resourceType: () => type });

  /** Opens a page whose text and requests follow `script`; gives the time it took and the text it had by then. */
  async function open(script: (page: EventEmitter & { text: string }) => void) {
    const page = Object.assign(new EventEmitter(), {
      text: 'Menu '.repeat(100),
      goto: () => {
        script(page);
        return Promise.resolve({ status: () => 200 });
      },
      evaluate: () =>
        Promise.resolve({ length: page.text.length, loaded: true, waiting: page.text.includes('Loading') }),
      title: () => Promise.resolve('Shop'),
      isClosed: () => false,
    });
    const from = Date.now();
    let took = -1;
    const done = new ScraperFetchService().open(page as unknown as Page, URL_).then(() => (took = Date.now() - from));
    for (let i = 0; i < 200 && took < 0; i++) await jest.advanceTimersByTimeAsync(50);
    await done;
    return { took, text: page.text, listeners: page.listenerCount('request') };
  }

  it('a still page is read after a moment, and is no longer watched', async () => {
    const { took, listeners } = await open(() => undefined);
    expect(took).toBeLessThan(500);
    expect(listeners).toBe(0);
  });

  it('a request of another site that never ends does not hold a page whose text stands still', async () => {
    const { took } = await open(page => page.emit('request', request('https://ads.other.com/poll')));
    expect(took).toBeGreaterThanOrEqual(1500);
    expect(took).toBeLessThan(2000);
  });

  it('data of the site itself is waited for longer while the page says it is loading', async () => {
    const { text } = await open(page => {
      page.text += 'Loading';
      const prices = request('https://api.shop.co.in/prices');
      page.emit('request', prices);
      setTimeout(() => {
        page.emit('requestfinished', prices);
        setTimeout(() => (page.text += 'Price '.repeat(100)), 100);
      }, 4000);
    });
    expect(text).toContain('Price');
  });

  it('text that keeps coming is waited for, but never longer than eight seconds', async () => {
    const { took } = await open(page => {
      setInterval(() => (page.text += 'More text of the page. '.repeat(10)), 200);
    });
    expect(took).toBeGreaterThanOrEqual(8000);
    expect(took).toBeLessThan(8600);
  });
});

describe('what the scraper tabs do not load', () => {
  async function loads(skip: string[], url: string, type: string, main = false): Promise<boolean> {
    const top = {};
    const page = Object.assign(new EventEmitter(), {
      setRequestInterception: () => Promise.resolve(),
      mainFrame: () => top,
      url: () => URL_,
    });
    const before = process.env.WEBHOOK_SSRF_PROTECT;
    process.env.WEBHOOK_SSRF_PROTECT = 'false'; // no name lookups here: the address check has its own tests
    await (
      new ScraperFetchService() as unknown as { guardRequests(p: unknown, s: string[]): Promise<void> }
    ).guardRequests(page, skip);
    if (before === undefined) delete process.env.WEBHOOK_SSRF_PROTECT;
    else process.env.WEBHOOK_SSRF_PROTECT = before;
    return new Promise(resolve => {
      page.emit('request', {
        url: () => url,
        resourceType: () => type,
        frame: () => (main ? top : {}),
        isNavigationRequest: () => type === 'document',
        abort: () => Promise.resolve(resolve(false)),
        continue: () => Promise.resolve(resolve(true)),
      });
    });
  }
  const text = ['image', 'media', 'font'];

  it('are trackers and the frames of other sites, never the page, its own frames or a bot check', async () => {
    expect(await loads(text, 'https://www.google-analytics.com/g/collect', 'script')).toBe(false);
    expect(await loads(text, 'https://frames.ads.com/slot', 'document')).toBe(false);
    expect(await loads(text, 'https://pay.shop.co.in/widget', 'document')).toBe(true);
    expect(await loads(text, 'https://challenges.cloudflare.com/turnstile', 'document')).toBe(true);
    expect(await loads(text, 'https://www.hotjar.com/', 'document', true)).toBe(true);
    expect(await loads(text, 'https://cdn.other.com/app.js', 'script')).toBe(true);
  });

  it('do include the frames of other sites when somebody looks at the page', async () => {
    expect(await loads(['media'], 'https://maps.other.com/embed', 'document')).toBe(true);
  });

  it('are named by whole host names', () => {
    expect(isTracker('https://stats.g.doubleclick.net/x')).toBe(true);
    expect(isTracker('https://notclarity.ms/')).toBe(false);
    expect(siteOf('https://api.shop.co.in/x')).toBe('shop.co.in');
    expect(siteOf('https://www.shop.com')).toBe('shop.com');
    expect(siteOf('http://127.0.0.1:80/')).toBe('127.0.0.1');
    expect(siteOf('nonsense')).toBe('');
  });
});
