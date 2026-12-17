import { EventEmitter } from 'events';
import puppeteer from 'puppeteer';
import { ScraperFetchService } from './scraper-fetch.service';

/** The shared tabs: waiting for one, giving it back, and the Chrome they live in. */
describe('the scraper tabs', () => {
  const env = { ws: process.env.SCRAPER_BROWSER_WS, tabs: process.env.SCRAPER_BROWSER_PAGES };
  let browsers: EventEmitter[];
  let pages: EventEmitter[];
  let service: ScraperFetchService;
  const inside = () =>
    service as unknown as {
      openPages: number;
      slots: number;
      waiting: unknown[];
      chrome: unknown;
      launch(): Promise<unknown>;
      closeBrowser(): Promise<void>;
    };
  const set = (name: string, value?: string) =>
    value === undefined ? delete process.env[name] : (process.env[name] = value);

  beforeEach(() => {
    set('SCRAPER_BROWSER_WS', 'ws://browser.test');
    set('SCRAPER_BROWSER_PAGES', '1');
    browsers = [];
    pages = [];
    jest.spyOn(puppeteer, 'connect').mockImplementation((() => {
      const ok = () => Promise.resolve();
      const newPage = () => {
        const page = Object.assign(new EventEmitter(), {
          setUserAgent: ok,
          setViewport: ok,
          setRequestInterception: ok,
          close: ok,
        });
        pages.push(page);
        return Promise.resolve(page);
      };
      const browser = Object.assign(new EventEmitter(), {
        createBrowserContext: () => Promise.resolve({ newPage, close: ok }),
        userAgent: () => Promise.resolve('HeadlessChrome/131.0'),
        close: ok,
      });
      browsers.push(browser);
      return Promise.resolve(browser);
    }) as never);
    service = new ScraperFetchService();
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    jest.restoreAllMocks();
    jest.useRealTimers();
    set('SCRAPER_BROWSER_WS', env.ws);
    set('SCRAPER_BROWSER_PAGES', env.tabs);
  });

  /** Takes the only tab until the returned function is called. */
  const hold = async () => {
    let free = () => {};
    const open = new Promise<void>(started => {
      void service.withPage(undefined, () => {
        started();
        return new Promise<void>(resolve => (free = resolve));
      });
    });
    await open;
    return () => free();
  };

  it('a stopped job leaves the line at once and the count of open tabs stays right', async () => {
    const free = await hold();
    const abort = new AbortController();
    const waiting = service.withPage(abort.signal, () => Promise.resolve());
    abort.abort();
    await expect(waiting).rejects.toThrow('Stopped');
    expect(inside().waiting).toHaveLength(0);
    free();
    await expect(service.withPage(undefined, () => Promise.resolve('read'))).resolves.toBe('read');
    expect(inside()).toMatchObject({ openPages: 0, slots: 1 });
  });

  it('nobody waits forever, and the line has an end', async () => {
    const free = await hold();
    jest.useFakeTimers();
    const waiting = Array.from({ length: 20 }, () => service.withPage(undefined, () => Promise.resolve()));
    const refused = Promise.all(waiting.map(w => expect(w).rejects.toThrow(/browser is busy/)));
    await expect(service.withPage(undefined, () => Promise.resolve())).rejects.toThrow(/browser is busy/);
    await jest.advanceTimersByTimeAsync(60_000);
    await refused;
    jest.useRealTimers();
    free();
    await service.withPage(undefined, () => Promise.resolve());
    expect(inside()).toMatchObject({ openPages: 0, slots: 1 });
  });

  it('a page that never ends gives its tab back', async () => {
    const stuck = service.withPage(undefined, () => new Promise(() => {}), { maxMs: 20 });
    await expect(stuck).rejects.toThrow(/took too long/);
    expect(inside()).toMatchObject({ openPages: 0, slots: 1 });
  });

  it('an alert() is answered', async () => {
    const dismiss = jest.fn(() => Promise.resolve());
    const accept = jest.fn(() => Promise.resolve());
    await service.withPage(undefined, () => {
      pages[0].emit('dialog', { type: () => 'alert', dismiss, accept });
      return Promise.resolve();
    });
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(accept).not.toHaveBeenCalled();
  });

  it('a Chrome that closes late does not make the next one forgotten', async () => {
    await inside().launch();
    await inside().closeBrowser();
    await inside().launch();
    browsers[0].emit('disconnected');
    expect(inside().chrome).not.toBeNull();
    browsers[1].emit('disconnected');
    expect(inside().chrome).toBeNull();
  });
});
