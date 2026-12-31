import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import puppeteer, { Browser, BrowserContext, HTTPRequest, KeyInput, Page } from 'puppeteer';
import { fetch as undiciFetch, ProxyAgent, type RequestInit, type Response } from 'undici';
import {
  assertSafeFetchUrl,
  isSsrfProtectionEnabled,
  redactSsrfError,
  SsrfBlockedError,
  withSafeFetch,
} from '../../common/security/ssrf-guard';
import { docKind } from './scraper-docs';
import { EgressProxy } from './scraper-egress';
import {
  MORE_TEXT,
  NEXT_TEXTS,
  NOT_PAGING,
  NOT_READY,
  pageProblem,
  PageProblem,
  visibleTextLength,
} from './scraper-html';
import { pageParser } from './scraper-parse';
import { isTracker, siteOf } from './scraper-urls';

export type Engine = 'http' | 'browser' | 'reader';
export type EngineChoice = 'auto' | Engine;
/** auto: go through a proxy only after the site refused this server's own address (proxy data is paid for). */
export type ProxyChoice = 'auto' | 'always' | 'never';

/** Things to do in the browser before the page is read (browser engine only). */
export type PageAction =
  | { type: 'click'; selector: string }
  | { type: 'type'; selector: string; text: string }
  | { type: 'press'; key: string }
  | { type: 'wait'; ms: number }
  | { type: 'scroll' };

export interface FetchOptions {
  engine?: EngineChoice;
  proxy?: ProxyChoice;
  /** Extra wait after the page settles, for content that appears late. */
  waitMs?: number;
  /** Scroll to the bottom until nothing new loads (lazy lists, infinite scroll). */
  scroll?: boolean;
  actions?: PageAction[];
  /** Values the page must show before it is read (browser engine only). */
  waitFor?: { selector: string; attr?: string }[];
  /** A picture of the whole page (uses the browser). */
  screenshot?: boolean;
  /** Only this server's own visits: when the site refuses them, the outside reader is not asked instead. */
  direct?: boolean;
  signal?: AbortSignal;
}

export interface Fetched {
  /** Final URL after redirects. */
  url: string;
  status: number;
  html: string;
  engine: Engine;
  /** Set by the reader engine, which returns the page already as markdown. */
  markdown?: string;
  title?: string;
  /** JPEG of the page, when asked for. */
  screenshot?: Buffer;
  /** What still looks wrong with the best answer any engine gave, if anything. */
  problem: PageProblem | null;
  /** Engines tried, in order, e.g. ["http: blocked", "browser: blocked", "http+proxy: ok"]. */
  tried: string[];
}

type RawPage = Pick<Fetched, 'url' | 'status' | 'html' | 'markdown' | 'title' | 'screenshot'>;
type Route = { engine: Engine; proxy: boolean };

const MAX_HTML_BYTES = 5_000_000;
const MAX_DOC_BYTES = 20_000_000;
const MAX_SHOT_HEIGHT = 6000;
const NAV_TIMEOUT_MS = 30_000;
const BROWSER_IDLE_MS = 60_000;
/** The few tabs are shared by every customer: how many may wait for one, how long, and how long a page may hold it. */
const MAX_WAITING = 20;
const TAB_WAIT_MS = 60_000;
const TAB_MS = 120_000;
/** A list walked with its Next button stays in one tab the whole time. */
const PAGING_TAB_MS = 20 * 60_000;
const WAIT_FOR_MS = 15_000;
/** When a page counts as ready: how long its text stands still, by what it is still loading. */
const SETTLE = {
  maxMs: 8000,
  loadedMs: 250,
  textMs: 500,
  emptyMs: 1500,
  netMs: 200,
  otherMs: 1500,
  ownMs: 2500,
  spinnerMs: 5000,
};
/** What a page shows while a part of it is still on its way. */
const SPINNERS =
  '[aria-busy="true"], [class*="skeleton" i], [class*="spinner" i], [class*="loader" i], [class*="loading" i]';
const SANDBOX_OFF = ['--no-sandbox', '--disable-setuid-sandbox'];
const ENGINE_MEMORY_MS = 15 * 60_000;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** What Chrome sends when a person clicks a search result: plain bot-looking requests get refused far more often. */
const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': CHROME_UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
  Referer: 'https://www.google.com/',
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/** Proxy addresses from SCRAPER_PROXIES ("http://user:pass@host:port, …"); anything else in the list is dropped. */
export function parseProxies(raw = process.env.SCRAPER_PROXIES ?? ''): string[] {
  return raw.split(/[\s,]+/).filter(p => {
    try {
      return /^(https?|socks5):$/.test(new URL(p).protocol);
    } catch {
      return false;
    }
  });
}

/** Bytes as text in the page's own charset (header, then <meta>), so non-UTF-8 sites are not garbled. */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1');
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // a charset name this Node does not know
  }
}

/**
 * Gets a page with the cheapest engine that works, in the manner of Firecrawl's engine waterfall:
 * plain HTTP → this server's headless Chrome (JavaScript sites, bot walls) → the same two through a
 * proxy when the site refused this server's address → a public reader service.
 * It remembers per site which route worked, so the rest of a crawl does not repeat the failed tries.
 */
/** What a list page says, read in the page: its tables, or all of it when it has none. */
const listText = () =>
  document.readyState === 'loading'
    ? ''
    : [...document.querySelectorAll('table')].map(t => t.textContent).join() || (document.body?.innerText ?? '');

@Injectable()
export class ScraperFetchService implements OnModuleDestroy {
  private readonly logger = new Logger(ScraperFetchService.name);
  private readonly routeFor = new Map<string, { route: Route; at: number }>();
  private readonly proxies = parseProxies();
  private readonly egress = new EgressProxy();
  private proxyTurn = 0;
  private chrome: Promise<Browser> | null = null;
  /** Set once this host proved unable to run Chrome's sandbox. */
  private noSandbox = false;
  private openPages = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private slots = Math.max(1, Number(process.env.SCRAPER_BROWSER_PAGES) || 2);
  private readonly waiting: Array<() => void> = [];

  async onModuleDestroy(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    await this.closeBrowser();
    await this.egress.close();
    await pageParser.close();
  }

  get hasProxy(): boolean {
    return this.proxies.length > 0;
  }

  /** The next proxy in turn, or nothing when none is set up. */
  nextProxy(): string | undefined {
    return this.proxies.length ? this.proxies[this.proxyTurn++ % this.proxies.length] : undefined;
  }

  /** Read this site with the browser from now on: its plain HTML answers, but without the values. */
  preferBrowser(url: string): void {
    this.routeFor.set(new URL(url).hostname, { route: { engine: 'browser', proxy: false }, at: Date.now() });
  }

  async fetch(rawUrl: string, opts: FetchOptions = {}): Promise<Fetched> {
    const choice = opts.engine ?? 'auto';
    const host = new URL(rawUrl).hostname;
    const needsBrowser = !!(opts.actions?.length || opts.scroll || opts.screenshot);
    if (opts.proxy === 'always' && !this.hasProxy) throw new Error('No proxy is set up on this server');
    const proxyChoice = this.hasProxy ? (opts.proxy ?? 'auto') : 'never';
    let order: Engine[];
    if (choice !== 'auto') order = [choice];
    else if (needsBrowser) order = ['browser'];
    else if (opts.direct || process.env.SCRAPER_READER === 'false') order = ['http', 'browser'];
    else order = ['http', 'browser', 'reader'];
    const own = order.filter(e => e !== 'reader'); // the reader is someone else's server: a proxy means nothing to it
    const routes: Route[] = [
      ...(proxyChoice !== 'always' ? own.map(engine => ({ engine, proxy: false })) : []),
      ...(proxyChoice !== 'never' ? own.map(engine => ({ engine, proxy: true })) : []),
      ...(order.includes('reader') ? [{ engine: 'reader' as const, proxy: false }] : []),
    ];
    const known = this.routeFor.get(host);
    if (known && Date.now() - known.at < ENGINE_MEMORY_MS) {
      const at = routes.findIndex(r => r.engine === known.route.engine && r.proxy === known.route.proxy);
      if (at > 0) routes.unshift(...routes.splice(at, 1));
    }

    const engines = {
      http: (u: string, o: FetchOptions, proxy?: string) => this.http(u, o, proxy),
      browser: (u: string, o: FetchOptions, proxy?: string) => this.viaBrowser(u, o, proxy),
      reader: (u: string, o: FetchOptions) => this.reader(u, o),
    };
    const tried: string[] = [];
    let best: Fetched | null = null;
    let lastError: unknown;
    let refused = routes[0]?.proxy ?? false; // a remembered proxy route: this site refused us before
    for (const { engine, proxy } of routes) {
      if (opts.signal?.aborted) break;
      // Chrome cannot show a PDF or a download; only the reader can still make text of it.
      if (engine === 'browser' && best?.problem === 'not-html') continue;
      if (proxy && proxyChoice === 'auto' && !refused) continue;
      const label = proxy ? `${engine}+proxy` : engine;
      try {
        const got = await engines[engine](rawUrl, opts, proxy ? this.nextProxy() : undefined);
        let problem = pageProblem(got.status, got.markdown ?? got.html, got.markdown !== undefined);
        // Chrome already ran the scripts: a short page is then simply a short page.
        // A PDF or Word file was read whole: a one-line document is not an empty page.
        if (engine === 'http' && got.markdown?.trim()) problem = null;
        if (engine === 'browser' && problem === 'javascript')
          problem = visibleTextLength(got.html) < 20 ? 'empty' : null;
        tried.push(`${label}: ${problem ?? 'ok'}`);
        const result: Fetched = { ...got, engine, problem, tried };
        if (!problem) {
          if (choice === 'auto') this.routeFor.set(host, { route: { engine, proxy }, at: Date.now() });
          return result;
        }
        if (problem === 'blocked') refused = true;
        if (!best || this.better(result, best)) best = result;
        if (problem === 'gone') break; // the page does not exist: no other engine will find it
      } catch (err) {
        lastError = err;
        tried.push(`${label}: ${redactSsrfError(err).slice(0, 120)}`);
        this.logger.debug(`${label} failed for ${rawUrl}: ${err instanceof Error ? err.message : String(err)}`);
        if (err instanceof SsrfBlockedError) break; // an internal address stays refused whatever the engine
      }
    }
    if (best) return best;
    throw lastError instanceof Error ? lastError : new Error('Stopped');
  }

  /** A 200 with more readable text beats an error page. */
  private better(a: Fetched, b: Fetched): boolean {
    const score = (f: Fetched) => (f.status < 400 ? 1_000_000 : 0) + (f.markdown?.length ?? visibleTextLength(f.html));
    return score(a) > score(b);
  }

  /** One plain HTTP read (also used for robots.txt and sitemaps). */
  async http(url: string, opts: FetchOptions = {}, proxy?: string): Promise<RawPage> {
    const bytes = async (res: Response, max: number): Promise<Buffer> => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
        size += chunk.length;
        if (size > max) break;
      }
      return Buffer.concat(chunks);
    };
    const read = async (res: Response): Promise<RawPage> => {
      const type = res.headers.get('content-type') ?? '';
      const at = res.url || url;
      const doc = res.ok ? docKind(type, at) : null;
      if (doc) {
        try {
          const file = await bytes(res, MAX_DOC_BYTES);
          const text = await pageParser.run(doc === 'pdf' ? 'pdfToMarkdown' : 'docxToMarkdown', new Uint8Array(file));
          const name = decodeURIComponent(new URL(at).pathname.split('/').pop() ?? '');
          return { url: at, status: 200, html: '', title: name, markdown: text.slice(0, MAX_HTML_BYTES) };
        } catch (err) {
          // Too big, scanned or damaged: say "not a web page" so the reader service still gets its try.
          this.logger.debug(`Could not read the ${doc} at ${at}: ${(err as Error).message}`);
          return { url: at, status: 415, html: '' };
        }
      }
      if (res.ok && type && !/html|xml|text\/plain/i.test(type)) {
        return { url: at, status: 415, html: '' }; // an image or a download
      }
      return { url: at, status: res.status, html: decodeHtml(await bytes(res, MAX_HTML_BYTES), type) };
    };
    const once = () => {
      const init: RequestInit = {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(opts.signal ? [opts.signal] : [])]),
      };
      return proxy
        ? this.throughProxy(url, proxy, init, read)
        : withSafeFetch(url, init, read, { guard: isSsrfProtectionEnabled(), followRedirects: true });
    };
    try {
      const first = await once();
      // One patient retry for a busy server; a bot wall answers the same again and goes to the browser.
      if (![429, 500, 502, 503, 504].includes(first.status)) return first;
    } catch (err) {
      if (opts.signal?.aborted || (err as Error).name === 'SsrfBlockedError') throw err;
    }
    await sleep(1500, opts.signal);
    return once();
  }

  /** The same read through a proxy. The proxy looks the name up, not this server, so every hop is checked first. */
  private async throughProxy<T>(
    url: string,
    proxy: string,
    init: RequestInit,
    use: (res: Response) => Promise<T>,
  ): Promise<T> {
    const dispatcher = new ProxyAgent(proxy);
    try {
      let current = url;
      for (let hop = 0; hop < 6; hop++) {
        if (isSsrfProtectionEnabled()) await assertSafeFetchUrl(current, init.signal);
        const res = await undiciFetch(current, { ...init, redirect: 'manual', dispatcher });
        const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (!next) return await use(res);
        await res.body?.cancel().catch(() => undefined);
        current = new URL(next, current).href;
      }
      throw new Error('Too many redirects');
    } finally {
      await dispatcher.destroy().catch(() => undefined);
    }
  }

  private async reader(url: string, opts: FetchOptions): Promise<RawPage> {
    if (isSsrfProtectionEnabled()) await assertSafeFetchUrl(url, opts.signal); // never hand an internal address out
    const res = await fetch(`https://r.jina.ai/${url}`, {
      headers: { Accept: 'text/plain', 'X-Return-Format': 'markdown' },
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(opts.signal ? [opts.signal] : [])]),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Reader service answered HTTP ${res.status}`);
    const at = text.indexOf('Markdown Content:');
    return {
      url,
      status: 200,
      html: '',
      title: /^Title:\s*(.+)$/m.exec(text)?.[1]?.trim(),
      markdown: (at >= 0 ? text.slice(at + 'Markdown Content:'.length) : text).trim().slice(0, MAX_HTML_BYTES),
    };
  }

  private async viaBrowser(url: string, opts: FetchOptions, proxy?: string): Promise<RawPage> {
    return this.withPage(
      opts.signal,
      async page => {
        const status = await this.open(page, url);
        if (opts.waitMs) await sleep(Math.min(opts.waitMs, 15_000), opts.signal);
        for (const action of (opts.actions ?? []).slice(0, 20)) await this.act(page, action, opts.signal);
        if (opts.scroll) await this.scrollToEnd(page, opts.signal);
        if (opts.waitFor?.length) await this.waitForValues(page, opts.waitFor, opts.signal);
        const html = (await page.content()).slice(0, MAX_HTML_BYTES);
        if (!opts.screenshot) return { url: page.url(), status, html };
        const height = await page.evaluate(() => document.documentElement.scrollHeight);
        const shot = await page.screenshot({
          type: 'jpeg',
          quality: 70,
          clip: { x: 0, y: 0, width: 1366, height: Math.min(Math.max(height, 900), MAX_SHOT_HEIGHT) },
        });
        return { url: page.url(), status, html, screenshot: Buffer.from(shot) };
      },
      { proxy, pictures: opts.screenshot },
    );
  }

  /** Navigates and waits for the page to settle; returns the HTTP status. */
  async open(page: Page, url: string): Promise<number> {
    const loading = this.watchLoading(page, siteOf(url));
    try {
      return await this.openAndSettle(page, url, loading);
    } finally {
      loading.stop();
    }
  }

  /** The scripts and data a page is waiting for, apart for its own site and for others. */
  private watchLoading(page: Page, site: string) {
    const open = new Map<HTTPRequest, boolean>();
    const last = { own: 0, other: 0 };
    const mark = (own: boolean) => (last[own ? 'own' : 'other'] = Date.now());
    const began = (r: HTTPRequest) => {
      if (!['script', 'xhr', 'fetch'].includes(r.resourceType())) return;
      const own = siteOf(r.url()) === site;
      open.set(r, own);
      mark(own);
    };
    const ended = (r: HTTPRequest) => {
      const own = open.get(r);
      if (own === undefined) return;
      open.delete(r);
      mark(own);
    };
    page.on('request', began).on('requestfinished', ended).on('requestfailed', ended);
    return {
      /** Still loading, or finished so short ago that the page may not have shown it yet. */
      busy: (own: boolean) =>
        [...open.values()].includes(own) || Date.now() - last[own ? 'own' : 'other'] < SETTLE.netMs,
      stop: () => void page.off('request', began).off('requestfinished', ended).off('requestfailed', ended),
    };
  }

  /**
   * Until the text stands still. A quiet network is the wrong sign: ads and counters keep loading for ever, while the
   * text is there within a second. What is still loading only decides how long the text must stand still.
   */
  private async settle(page: Page, loading: { busy(own: boolean): boolean }): Promise<void> {
    const end = Date.now() + SETTLE.maxMs;
    let length = -1;
    let since = Date.now();
    while (Date.now() < end && !page.isClosed()) {
      const seen = await page
        .evaluate(spinners => {
          const text = document.body?.innerText ?? '';
          const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
          return {
            length: text.length,
            loaded: document.readyState === 'complete',
            waiting: /\b(?:loading|please wait)\b/i.test(text) || [...document.querySelectorAll(spinners)].some(shown),
          };
        }, SPINNERS)
        .catch(() => ({ length: -1, loaded: false, waiting: false })); // the page moved on to another address
      const now = seen.length;
      // A clock or a slider changes a few letters all the time: that is not new content.
      if (now < 0 || Math.abs(now - length) > Math.max(length, 1) * 0.01) {
        length = now;
        since = Date.now();
      }
      const own = loading.busy(true);
      let needed = length > 0 ? (seen.loaded ? SETTLE.loadedMs : SETTLE.textMs) : SETTLE.emptyMs;
      if (own || loading.busy(false)) needed = seen.waiting ? SETTLE.spinnerMs : own ? SETTLE.ownMs : SETTLE.otherMs;
      if (Date.now() - since >= needed) return;
      await sleep(50);
    }
  }

  private async openAndSettle(page: Page, url: string, loading: { busy(own: boolean): boolean }): Promise<number> {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch((err: Error) => {
      // guardRequests refused the address: say so the same way the HTTP engine does.
      if (/ERR_BLOCKED_BY_CLIENT/.test(err.message))
        throw new SsrfBlockedError(`Browser navigation to ${url} was blocked`);
      throw err;
    });
    await this.settle(page, loading);
    // An automatic "checking your browser" page forwards by itself within seconds; a real captcha never does.
    if (/just a moment|checking your browser/i.test(await page.title().catch(() => ''))) {
      await page
        .waitForFunction(() => !/just a moment|checking your browser/i.test(document.title), { timeout: 12_000 })
        .catch(() => undefined);
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => undefined);
    }
    const status = res?.status() ?? 200;
    // A cached redirect reports its own 3xx although the page it led to is what loaded.
    return status >= 300 && status < 400 ? 200 : status;
  }

  private async act(page: Page, action: PageAction, signal?: AbortSignal): Promise<void> {
    switch (action.type) {
      case 'click':
        await page.click(action.selector);
        await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => undefined);
        break;
      case 'type':
        await page.type(action.selector, action.text.slice(0, 500), { delay: 20 });
        break;
      case 'press':
        await page.keyboard.press(action.key as KeyInput);
        await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => undefined);
        break;
      case 'wait':
        await sleep(Math.min(Math.max(action.ms, 0), 15_000), signal);
        break;
      case 'scroll':
        await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2));
        await sleep(600, signal);
        break;
    }
  }

  /** Until every value is there, or the page has been quiet long enough that nothing more will come. */
  private async waitForValues(page: Page, wanted: { selector: string; attr?: string }[], signal?: AbortSignal) {
    const ready = () =>
      page
        .evaluate(
          (list, notReady) =>
            list.every(({ selector, attr }) => {
              try {
                const el = document.querySelector(selector);
                const value = ((attr ? el?.getAttribute(attr) : el?.textContent) ?? '').trim();
                return !!value && !new RegExp(notReady, 'i').test(value);
              } catch {
                return true; // a selector only our own parser knows
              }
            }),
          wanted,
          NOT_READY.source,
        )
        .catch(() => false); // the page moved on to another address meanwhile
    const end = Date.now() + WAIT_FOR_MS;
    while (!signal?.aborted && Date.now() < end && !(await ready())) {
      const quiet = await page.waitForNetworkIdle({ idleTime: 1500, timeout: 2000 }).then(
        () => true,
        () => false,
      );
      if (quiet) return;
    }
  }

  /** Scrolls down until nothing new loads; true when it stopped at `rounds` with the page still growing. */
  private async scrollToEnd(page: Page, signal?: AbortSignal, rounds = 15): Promise<boolean> {
    const down = () =>
      page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
        return document.body.scrollHeight;
      });
    let last = await down();
    for (let i = 0; i < rounds && !signal?.aborted; i++) {
      let height = last;
      // A slow server gets three looks before the page counts as whole.
      for (let look = 0; look < 3 && height === last; look++) {
        await sleep(800, signal);
        height = await down();
      }
      if (height === last) return false;
      last = height;
    }
    return true;
  }

  /**
   * Opens a page and hands `onPage` its HTML, then again after each press of its Next button (`nextSelector`, or
   * the one that says so) or once after scrolling to the end. Ends when `onPage` returns false, no usable button is
   * left, or after `maxPages`; returns true in that last case, when there was still a next page.
   */
  async eachPagedHtml(
    url: string,
    o: { nextSelector?: string; infiniteScroll?: boolean; maxPages: number; waitMs?: number; signal?: AbortSignal },
    onPage: (html: string, index: number, status: number) => Promise<boolean>,
  ): Promise<boolean> {
    return this.withPage(
      o.signal,
      async page => {
        const status = await this.open(page, url);
        for (let i = 0; !o.signal?.aborted; i++) {
          if (o.waitMs) await sleep(Math.min(o.waitMs, 15_000), o.signal);
          const growing = !!o.infiniteScroll && (await this.scrollToEnd(page, o.signal, o.maxPages));
          // A page that is just moving on has no content for a moment.
          const html = await page.content().catch(() => sleep(1500, o.signal).then(() => page.content()));
          if (!(await onPage(html.slice(0, MAX_HTML_BYTES), i, status)) || o.infiniteScroll) return growing;
          const last = i + 1 >= o.maxPages;
          const before = await page.evaluate(listText);
          const press = () => this.pressNext(page, o.nextSelector, !last);
          // Asked twice: a list being redrawn has no button for a moment.
          if (!(await press()) && !(await sleep(1500, o.signal).then(press))) return false;
          if (last) return true;
          await this.nextList(page, before, o.signal);
          await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => undefined);
        }
        return false;
      },
      { maxMs: PAGING_TAB_MS },
    );
  }

  /**
   * Waits for another list than `before`, and for all of it: a page that comes in slowly shows its first rows,
   * and no Next button, long before the rest. Ten seconds for a change to begin, 45 for it to be complete.
   */
  private async nextList(page: Page, before: string, signal?: AbortSignal): Promise<void> {
    const from = Date.now();
    let last = '';
    while (!signal?.aborted && Date.now() - from < 45_000) {
      await sleep(200, signal);
      // Nothing to read while the page is loading.
      const now = await page.evaluate(listText).catch(() => '');
      if (now && now !== before && now === last) return;
      if (now === before && Date.now() - from > 10_000) return;
      last = now;
    }
  }

  /** Whether the list has a next page to press for; with `press` it is pressed. */
  private pressNext(page: Page, selector: string | undefined, press: boolean): Promise<boolean> {
    return page.evaluate(
      (sel, texts, notPaging, click) => {
        const find = (): Element | null => {
          if (sel) return document.querySelector(sel);
          const all = [...document.querySelectorAll('a, button, [role="button"], input[type="button"]')].filter(
            el => el.getClientRects().length && !el.closest(notPaging),
          );
          const size = (t: Element) => t.querySelectorAll('tr').length;
          const table = [...document.querySelectorAll('table')].sort((a, b) => size(b) - size(a))[0];
          for (const text of texts) {
            const says = new RegExp(text, 'i');
            const hits = all.filter(el =>
              [el.textContent, el.getAttribute('value'), el.getAttribute('aria-label'), el.getAttribute('title')].some(
                s => says.test((s ?? '').replace(/\s+/g, ' ').trim()),
              ),
            );
            // The list's own button comes after it; one before it can belong to a calendar or a menu.
            const own = hits.find(el => table && table.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
            // Without a table the last one: each card may have a "show more" of its own.
            const hit = own ?? (table ? hits[0] : hits[hits.length - 1]);
            if (hit) return hit;
          }
          return null;
        };
        const el = find();
        if (!el || el.closest('[disabled], [aria-disabled="true"], .disabled')) return false;
        // Clicked from inside the page: a cookie banner lying over the button is not in the way.
        if (click) (el as HTMLElement).click();
        return true;
      },
      selector,
      [...NEXT_TEXTS, MORE_TEXT],
      NOT_PAGING,
      press,
    );
  }

  /**
   * Runs `fn` in a private window of the one shared Chrome (a few at most, next to the WhatsApp sessions'
   * browsers): cookies and logins start empty and are gone with it, as are the pop-ups it opened. Images, media and fonts are not downloaded (`pictures` keeps images and fonts,
   * for an AI that looks at the page); requests to internal addresses are refused like everywhere else.
   * With `proxy` the window goes out through that proxy. It is closed after `maxMs`, whatever it is doing.
   */
  async withPage<T>(
    signal: AbortSignal | undefined,
    fn: (page: Page) => Promise<T>,
    o: { proxy?: string; pictures?: boolean; maxMs?: number } = {},
  ): Promise<T> {
    await this.takeTab(signal);
    this.openPages++;
    let deadline: NodeJS.Timeout | undefined;
    let page: Page | null = null;
    let context: BrowserContext | null = null;
    const onAbort = () => void page?.close().catch(() => undefined);
    try {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      const browser = await this.launch();
      const p = o.proxy ? new URL(o.proxy) : null;
      // A browser elsewhere (SCRAPER_BROWSER_WS) cannot reach this machine's own way out; its tabs are still
      // watched by guardRequests, and what else it can reach is its own network, not this server's.
      const ownWayOut = isSsrfProtectionEnabled() && !process.env.SCRAPER_BROWSER_WS;
      const proxyServer = p ? `${p.protocol}//${p.host}` : ownWayOut ? await this.egress.url() : undefined;
      // Without "<-loopback>" Chrome reaches localhost directly, past any proxy.
      context = await browser.createBrowserContext(
        proxyServer ? { proxyServer, proxyBypassList: ['<-loopback>'] } : {},
      );
      page = await context.newPage();
      // An open alert() freezes its page until someone answers; "leave this page?" is answered with yes.
      page.on('dialog', d => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined));
      if (p?.username) {
        await page.authenticate({
          username: decodeURIComponent(p.username),
          password: decodeURIComponent(p.password),
        });
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      // Headless Chrome names itself in both the User-Agent and the Sec-CH-UA hints; a normal Chrome does not.
      const ua = (await browser.userAgent()).replace('HeadlessChrome/', 'Chrome/');
      const version = /Chrome\/(\d+)/.exec(ua)?.[1] ?? '131';
      await page.setUserAgent(ua, {
        brands: [
          { brand: 'Google Chrome', version },
          { brand: 'Chromium', version },
          { brand: 'Not_A Brand', version: '24' },
        ],
        platform: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
        platformVersion: '',
        architecture: 'x86',
        model: '',
        mobile: false,
      });
      await page.setViewport({ width: 1366, height: 900 });
      // Our own way out checks every address by itself; without it this is the only check there is.
      await this.guardRequests(page, o.pictures ? ['media'] : ['image', 'media', 'font'], !p && ownWayOut);
      const tooLong = new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error('This page took too long in the browser and was closed')),
          o.maxMs ?? TAB_MS,
        );
      });
      return await Promise.race([fn(page), tooLong]);
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      await page?.close().catch(() => undefined);
      await context?.close().catch(() => undefined);
      this.openPages--;
      if (this.openPages === 0) {
        this.idleTimer = setTimeout(() => void this.closeBrowser(), BROWSER_IDLE_MS);
        this.idleTimer.unref();
      }
      const next = this.waiting.shift();
      if (next) next();
      else this.slots++;
    }
  }

  /** Waits for a free tab, not forever: a stopped job leaves the line at once. */
  private async takeTab(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('Stopped');
    if (this.slots > 0) {
      this.slots--;
      return;
    }
    const busy = () => new Error('The browser is busy with other scrapes. Try again in a few minutes.');
    if (this.waiting.length >= MAX_WAITING) throw busy();
    await new Promise<void>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const turn = () => (settle(), resolve());
      const leave = (err: Error) => {
        settle();
        this.waiting.splice(this.waiting.indexOf(turn), 1);
        reject(err);
      };
      const onAbort = () => leave(new Error('Stopped'));
      const timer = setTimeout(() => leave(busy()), TAB_WAIT_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(turn);
    });
  }

  private async guardRequests(page: Page, skip: string[], checkedOnTheWay = false): Promise<void> {
    const guard = isSsrfProtectionEnabled();
    const hosts = new Map<string, Promise<boolean>>();
    // A refusal here gives the caller a clear error; the proxy Chrome goes out through is what holds (EgressProxy).
    const safe = (url: string) => {
      const host = new URL(url).host;
      let verdict = hosts.get(host);
      if (!verdict) {
        verdict = assertSafeFetchUrl(url).then(
          () => true,
          () => false,
        );
        hosts.set(host, verdict);
      }
      return verdict;
    };
    // Another site's frame never gets into the text we read, only into memory; a bot check has to run in one.
    const foreignFrame = (req: HTTPRequest) =>
      skip.includes('image') &&
      req.resourceType() === 'document' &&
      req.frame() !== page.mainFrame() &&
      /^https?:/i.test(req.url()) &&
      siteOf(req.url()) !== siteOf(page.url()) &&
      !/captcha|challenge/i.test(req.url());
    await page.setRequestInterception(true);
    page.on('request', req => {
      void (async () => {
        try {
          const url = req.url();
          if (skip.includes(req.resourceType()) || req.resourceType() === 'ping') return await req.abort();
          if ((isTracker(url) && !req.isNavigationRequest()) || foreignFrame(req)) return await req.abort();
          const check = guard && (!checkedOnTheWay || req.isNavigationRequest());
          if (check && /^https?:/i.test(url) && !(await safe(url))) return await req.abort('blockedbyclient');
          await req.continue();
        } catch {
          /* the tab was closed while the request waited */
        }
      })();
    });
  }

  private launch(): Promise<Browser> {
    // SCRAPER_BROWSER_WS: a browser run elsewhere (a browser service), so Chrome's memory is not this server's.
    const remote = process.env.SCRAPER_BROWSER_WS;
    if (this.chrome) return this.chrome;
    // A Chrome that closes late must not make us forget the one started after it.
    const forget = () => {
      if (this.chrome === started) this.chrome = null;
    };
    const started: Promise<Browser> = (remote ? puppeteer.connect({ browserWSEndpoint: remote }) : this.launchHere())
      .then(browser => {
        browser.once('disconnected', forget);
        return browser;
      })
      .catch(err => {
        forget();
        throw err;
      });
    this.chrome = started;
    return started;
  }

  /**
   * Chrome on this server, with its sandbox wherever the host allows one: it opens websites strangers wrote, unlike
   * the WhatsApp engine's Chrome, whose flags (PUPPETEER_ARGS) switch the sandbox off.
   */
  private async launchHere(): Promise<Browser> {
    const args = [
      ...(process.env.PUPPETEER_ARGS || '--disable-dev-shm-usage,--disable-gpu')
        .split(/[\s,]+/)
        .filter(a => a && !SANDBOX_OFF.includes(a)),
      '--disable-blink-features=AutomationControlled',
      // WebRTC would otherwise send UDP straight out, past the proxy that checks addresses.
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--lang=en-US',
    ];
    const open = (extra: string[]) =>
      puppeteer.launch({
        // Chrome's build without a window: the same engine for about half the memory. An ordinary Chrome also accepts it.
        headless: 'shell',
        // The image ships a current one for this, apart from the Chrome pinned for the WhatsApp engine.
        executablePath: process.env.SCRAPER_EXECUTABLE_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
        args: [...args, ...extra],
      });
    let sandboxRefused = this.noSandbox;
    if (!sandboxRefused) {
      let browser: Browser | undefined;
      try {
        browser = await open([]);
        await (await browser.newPage()).close(); // some hosts start Chrome and then kill its sandboxed tabs
        return browser;
      } catch (err) {
        await browser?.close().catch(() => undefined);
        const reason = err instanceof Error ? err.message : String(err);
        // A timeout or a full memory says nothing about the host: the next start tries the sandbox again.
        sandboxRefused = /sandbox|namespace|zygote/i.test(reason);
        this.logger.warn(
          'Chrome did not start with its sandbox, so scraped websites open without it; a separate browser ' +
            `(SCRAPER_BROWSER_WS) is safer: ${reason.slice(0, 300)}`,
        );
      }
    }
    const browser = await open(SANDBOX_OFF);
    this.noSandbox = sandboxRefused;
    return browser;
  }

  private async closeBrowser(): Promise<void> {
    const browser = this.chrome;
    this.chrome = null;
    if (browser) await (await browser.catch(() => null))?.close().catch(() => undefined);
  }
}
