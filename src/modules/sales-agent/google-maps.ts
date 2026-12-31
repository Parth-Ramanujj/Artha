import puppeteer from 'puppeteer';

/**
 * Google Maps without an API key: a headless Chrome opens the Maps search, scrolls the result list
 * and reads the result batches the page itself downloads (`/search?tbm=map`, about 20 places each).
 * Technique and field positions from google-maps-scraper-kit v2.3.2 (MIT, Mahanaicoach), checked
 * live on 2026-12-06. Google can move these positions at any time: a batch that parses to nothing
 * is reported as a format change, not as "no businesses".
 */

export interface MapsPlace {
  placeId: string;
  name: string;
  category: string;
  address: string;
  phone: string;
  website: string;
  lat?: number;
  lng?: number;
  rating?: number;
  reviews?: number;
}

export interface MapsSearch {
  query: string;
  lat: number;
  lng: number;
  zoom: number;
  /** ISO country code Google ranks results for. */
  country: string;
  limit: number;
  /** Whole search, in ms. */
  timeoutMs?: number;
  /** Aborted when the owner presses Stop: the scroll ends and Chrome closes. */
  signal?: AbortSignal;
}

const BATCH_URL = /^https:\/\/www\.google\.[a-z.]+\/search\?.*tbm=map/;
// Google's consent page (EU) is skipped when these exist.
const CONSENT_COOKIES = [
  { name: 'CONSENT', value: 'YES+cb.20210720-07-p0.en+FX+410' },
  { name: 'SOCS', value: 'CAISHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiAo_CmBg' },
];
/** Seconds of a still list after a scroll before the list counts as finished. */
const SETTLE_MS = 6_000;

function dig(node: unknown, path: number[]): unknown {
  for (const i of path) {
    if (!Array.isArray(node) || node[i] == null) return null;
    node = node[i];
  }
  return node;
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/** The places in one `/search?tbm=map` response body (with or without Google's `)]}'` prefix). */
export function parseMapsBatch(body: string): MapsPlace[] {
  const text = body.startsWith(")]}'") ? body.slice(body.indexOf('\n') + 1) : body;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const entries = dig(data, [64]);
  if (!Array.isArray(entries)) return [];
  const out: MapsPlace[] = [];
  for (const entry of entries) {
    const e = dig(entry, [1]);
    const name = str(dig(e, [11]));
    if (!name) continue;
    out.push({
      placeId: str(dig(e, [78])) || str(dig(e, [10])),
      name,
      category: str(dig(e, [13, 0])),
      address: str(dig(e, [18])),
      // [178][0][1][1][0] is the international form ("+91 98250 12345"); [178][0][0] the national one.
      phone: str(dig(e, [178, 0, 1, 1, 0])) || str(dig(e, [178, 0, 0])),
      website: str(dig(e, [7, 0])),
      lat: num(dig(e, [9, 2])),
      lng: num(dig(e, [9, 3])),
      rating: num(dig(e, [4, 7])),
      reviews: num(dig(e, [4, 8])),
    });
  }
  return out;
}

export function mapsSearchUrl(s: Pick<MapsSearch, 'query' | 'lat' | 'lng' | 'zoom' | 'country'>): string {
  return (
    `https://www.google.com/maps/search/${encodeURIComponent(s.query)}/@${s.lat},${s.lng},${s.zoom}z` +
    `?hl=en&gl=${encodeURIComponent(s.country.toLowerCase())}`
  );
}

// One Chrome at a time next to the WhatsApp sessions' browsers.
let queue: Promise<unknown> = Promise.resolve();

export function searchGoogleMaps(s: MapsSearch): Promise<MapsPlace[]> {
  const run = queue.then(() => search(s));
  queue = run.catch(() => undefined);
  return run;
}

async function search(s: MapsSearch): Promise<MapsPlace[]> {
  if (s.signal?.aborted) return []; // stopped while waiting its turn: no Chrome at all
  const deadline = Date.now() + (s.timeoutMs ?? 120_000);
  const browser = await puppeteer.launch({
    headless: true,
    // Same binary and flags as the WhatsApp engine (configuration.ts reads the same variables).
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: [
      ...(process.env.PUPPETEER_ARGS || '--no-sandbox,--disable-setuid-sandbox,--disable-dev-shm-usage,--disable-gpu')
        .split(/[\s,]+/)
        .filter(Boolean),
      '--disable-blink-features=AutomationControlled',
      '--lang=en-US',
    ],
  });
  try {
    const page = await browser.newPage();
    // A user agent saying HeadlessChrome gets Google's limited view: no review counts.
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome/', 'Chrome/'));
    await browser.setCookie(...CONSENT_COOKIES.map(c => ({ ...c, domain: '.google.com', path: '/' })));

    const places = new Map<string, MapsPlace>();
    let batches = 0;
    let limited = 0;
    let lastBatchAt = Date.now();
    page.on('response', res => {
      if (!BATCH_URL.test(res.url())) return;
      if (res.status() === 429) {
        limited++;
        return;
      }
      res
        .text()
        .then(body => {
          batches++;
          lastBatchAt = Date.now();
          for (const p of parseMapsBatch(body)) places.set(p.placeId || p.name, p);
        })
        .catch(() => undefined); // a batch the page dropped mid-download
    });

    await page.goto(mapsSearchUrl(s), { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (page.url().includes('/sorry/')) throw blocked();
    const hasFeed = await page.waitForSelector('div[role="feed"]', { timeout: 20_000 }).then(
      () => true,
      () => false,
    );
    if (hasFeed) {
      while (places.size < s.limit && Date.now() < deadline && !s.signal?.aborted) {
        if (limited || page.url().includes('/sorry/')) break;
        const ended = await page.evaluate(() => {
          const f = document.querySelector('div[role="feed"]');
          if (!f) return true;
          f.scrollTo(0, f.scrollHeight);
          return !!f.querySelector('.HlvSq'); // Google's "end of the list" line
        });
        if (ended) break;
        await new Promise(r => setTimeout(r, 1_500));
        if (Date.now() - lastBatchAt > SETTLE_MS) break; // scrolled, and no new batch came
      }
      await new Promise(r => setTimeout(r, 1_000)); // the last batch may still be downloading
    }
    if (!places.size) {
      if (limited) throw blocked();
      const links = await page.evaluate(
        () => document.querySelectorAll('div[role="feed"] a[href*="/maps/place/"]').length,
      );
      if (batches || links) {
        throw new Error('Google Maps changed how it sends results; this source needs an update.');
      }
    }
    return [...places.values()].slice(0, s.limit);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

function blocked(): Error {
  return new Error(
    "Google Maps is limiting this server's internet address right now. Wait an hour, or run the search from another network.",
  );
}
