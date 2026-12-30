import { setTimeout as sleep } from 'node:timers/promises';
import type { Repository } from 'typeorm';
import type { AutoScrapeDto } from './dto/scraper.dto';
import type { ScrapeJob, ScrapePage } from './entities/scraper.entity';
import type { Fetched, ScraperFetchService } from './scraper-fetch.service';
import { pageParser } from './scraper-parse';
import { pageProblem } from './scraper-html';
import { addDetails, RecordsPage, Row, sharedValues, toGrid } from './scraper-records';
import { Robots, sameSite, urlKey } from './scraper-urls';

/** One link in, a table of names, phones, emails and the rest out: a list with all its pages, or one site's contacts. */

const MAX_ROWS = 20_000;
const PREVIEW_ROWS = 500;
/** Entries whose own page is opened when the list itself says no phone or email. */
const MAX_DETAIL_PAGES = 500;
/** How many of them at a time. */
const DETAIL_LANES = 3;
/** Contact, about, team and branch pages read for one site. */
const MAX_SITE_PAGES = 8;
const SAVE_CHUNK = 500;

/** Sites with a tab of their own here; read as plain pages they only show a login. */
const OWN_TABS: [RegExp, string][] = [
  [/(^|\.)instagram\.com$/i, 'Instagram'],
  [/(^|\.)(youtube\.com|youtu\.be)$/i, 'YouTube'],
  [/(^|\.)(t\.me|telegram\.me)$/i, 'Telegram'],
];
const CONTACT_PATH = /contact|reach-?us|about|imprint|impressum|संपर्क|સંપર્ક/i;

export interface AutoDeps {
  fetcher: ScraperFetchService;
  /** Where the rows are saved; left out by a caller that only reads `job.result`. */
  pages?: Repository<ScrapePage>;
  robots: (origin: string, signal: AbortSignal) => Promise<Robots>;
  savedNow: () => Date;
  /** A failure in words that are safe to show. */
  reason: (err: unknown) => string;
  problemText: (problem: NonNullable<Fetched['problem']>) => string;
}

interface Read {
  page: RecordsPage;
  url: string;
  engine: Fetched['engine'];
  gone: boolean;
  blocked: boolean;
  /** What still looked wrong with the page (it needs JavaScript, it is empty), if anything. */
  problem?: Fetched['problem'];
}

/** The tab that reads this address better, if there is one. */
export function ownTab(url: string): string | undefined {
  const { hostname } = new URL(url);
  return OWN_TABS.find(([host]) => host.test(hostname))?.[1];
}

export async function runAuto(job: ScrapeJob, dto: AutoScrapeDto, signal: AbortSignal, deps: AutoDeps): Promise<void> {
  const start = dto.url;
  const maxPages = dto.maxPages ?? 100;
  /** The start page's address, after a redirect the new one. */
  let home = start;
  let robots = await deps.robots(new URL(home).origin, signal);
  // Another subdomain has a robots.txt of its own, so its pages are left alone.
  const allowed = (url: string) => sameSite(url, home) && (dto.ignoreRobots || robots.allowed(url));
  const mayStart = () => {
    if (allowed(home)) return;
    throw new Error('This site’s robots.txt asks programs not to read this page, so it was not read.');
  };
  mayStart();
  const delayMs = () => Math.max(300, Math.min((robots.crawlDelay ?? 0) * 1000, 10_000));

  const records: Row[] = [];
  const seen = new Map<string, Row>();
  const notes = new Set<string>();
  const table = { headers: [] as string[], rows: [] as string[][], total: 0, pages: 0, repeated: 0, note: '' };
  job.result = table;
  const show = (doing = '') => {
    Object.assign(table, toGrid(records.slice(0, PREVIEW_ROWS)));
    table.total = records.length;
    table.note = [...notes].join(' ');
    job.found = job.done + job.failed;
    job.progress = `${records.length} found${doing && `, ${doing}`}`;
  };
  const limit = () => notes.add(`Stopped after ${maxPages} pages, the most you allowed. There may be more.`);
  /** Adds the entries that were not there yet; returns how many. */
  const add = (rows: Row[]) => {
    let added = 0;
    for (const row of rows) {
      const key = JSON.stringify(Object.entries(row).sort());
      if (seen.has(key)) {
        table.repeated++;
      } else if (records.length < MAX_ROWS) {
        seen.set(key, row);
        records.push(row);
        added++;
      } else {
        notes.add(`Stopped at ${MAX_ROWS} entries. There may be more.`);
      }
    }
    return added;
  };

  let engine: 'auto' | 'browser' = 'auto';
  let reads = 0;
  const readOnce = async (url: string, how: 'auto' | 'browser', shape?: string): Promise<Read> => {
    if (reads++) await sleep(delayMs(), undefined, { signal });
    const got = await deps.fetcher.fetch(url, { engine: how, proxy: 'never', direct: true, signal });
    const page =
      got.markdown !== undefined && !got.html
        ? await pageParser.run('recordsText', got.markdown, got.url, got.title)
        : await pageParser.run('recordsPage', got.html, got.url, shape);
    if (got.problem) notes.add(`${url} could not be read (${deps.problemText(got.problem)}).`);
    return {
      page,
      url: got.url,
      engine: got.engine,
      gone: got.problem === 'gone',
      blocked: got.problem === 'blocked',
      problem: got.problem,
    };
  };
  const read = async (url: string, how = engine, shape?: string): Promise<Read | null> => {
    try {
      const got = await readOnce(url, how, shape);
      if (got.gone || got.blocked) job.failed++;
      else job.done++;
      return got;
    } catch (err) {
      if (signal.aborted) return null;
      job.failed++;
      notes.add(`${url} could not be read (${deps.reason(err)}).`);
      return null;
    }
  };
  /** How much a reading of the first page gives, to choose between two. */
  const worth = ({ page }: Read) =>
    (page.list?.rows ?? []).reduce((sum, row) => sum + 1 + reach(row) * 3, 0) + reach(page.site) + reach(page.subject);

  /** The first page, as plain HTML when that has it all, else as a visitor's browser shows it, scrolled to the end. */
  const readFirst = async (): Promise<Read | null> => {
    const plain = await read(start, 'auto');
    if (!plain || plain.gone || plain.blocked) return plain;
    const { list, next, hidden, site } = plain.page;
    if (list && next && !hidden) return plain;
    if (!list && !hidden && reach(site) && CONTACT_PATH.test(new URL(start).pathname)) return plain;
    job.progress = 'Opening the page in a browser…';
    let shown: Read | null = null;
    await deps.fetcher
      .eachPagedHtml(start, { infiniteScroll: true, maxPages, signal }, async (html, _, status) => {
        if (pageProblem(status, html) === 'blocked') return false;
        const page = await pageParser.run('recordsPage', html, plain.url);
        shown = { page, url: plain.url, engine: 'browser', gone: false, blocked: false };
        return false;
      })
      .then(more => more && limit())
      .catch((err: unknown) => {
        if (signal.aborted) return;
        notes.add(
          `The page could not be opened in a browser (${deps.reason(err)}), so what loads later may be missing.`,
        );
      });
    // Read in a callback, which the compiler does not follow.
    const seenInBrowser = shown as Read | null;
    if (!seenInBrowser || worth(seenInBrowser) <= worth(plain)) return plain;
    engine = 'browser';
    return seenInBrowser;
  };

  const readList = async (first: Read) => {
    const shape = first.page.list!.shape;
    const visited = new Set([urlKey(start), urlKey(first.url)]);
    add(first.page.list!.rows);
    table.pages = 1;
    show();
    // One page with nothing new is no end: some lists link from their start page to page 1, the same page again.
    let dry = 0;
    const takePage = (rows: Row[]) => {
      const { repeated } = table;
      const added = add(rows);
      if (added) table.pages++;
      else table.repeated = repeated; // the same page again, not entries listed twice
      dry = added ? 0 : dry + 1;
      return dry < 2 && records.length < MAX_ROWS;
    };
    let next = first.page.next;
    if (!next && first.page.button) {
      const more = await deps.fetcher
        .eachPagedHtml(start, { maxPages, signal }, async (html, i) => {
          if (!i) return true;
          const { list } = await pageParser.run('recordsPage', html, start, shape);
          job.done++;
          const more = takePage(list?.rows ?? []);
          show();
          return more;
        })
        .catch((err: unknown) => {
          if (!signal.aborted) notes.add(`The Next button could not be used (${deps.reason(err)}). There may be more.`);
          return false;
        });
      if (more) limit();
      if (dry > 1 && !first.page.total) {
        notes.add('The Next button stopped bringing new entries. If the site shows more, run it again.');
      }
      return;
    }
    for (let i = 1; next && !signal.aborted; i++) {
      if (visited.has(urlKey(next))) return;
      if (i >= maxPages) return void limit();
      if (!allowed(next)) {
        notes.add('The next page is on another site, or robots.txt asks programs not to read it. There may be more.');
        return;
      }
      visited.add(urlKey(next));
      const got: Read | null = await read(next, engine, shape);
      if (!got || got.gone || got.blocked) return;
      const more = takePage(got.page.list?.rows ?? []);
      show();
      if (!more) return;
      next = got.page.next;
    }
  };

  /** Opens the entries' own pages when that is where their phone and email are; three are tried first. */
  const readDetails = async (first: Read) => {
    const rows = records.filter(r => r.Link && !reach(r) && allowed(r.Link) && urlKey(r.Link) !== urlKey(start));
    const alone = new Set([...new Map(rows.map(r => [urlKey(r.Link), r])).values()]);
    const todo = rows.filter(r => alone.has(r));
    if (todo.length < 2 || todo.length < records.length * 0.3) return;
    const own = new Map<Row, Row>();
    const open = async (row: Row) => {
      const got = await read(row.Link);
      if (got && !got.gone && !got.blocked) own.set(row, got.page.subject);
      return !got?.blocked;
    };
    const tries = [...new Set([todo[0], todo[Math.floor(todo.length / 2)], todo[todo.length - 1]])];
    for (const row of tries) if (signal.aborted || !(await open(row))) return;
    // The site's own numbers, on every page of it, are not an entry's.
    const shared = sharedValues([...own.values(), first.page.site, first.page.site]);
    for (const [row, subject] of own) addDetails(row, subject, shared);
    if (!tries.some(reach)) return;
    const rest = todo.filter(r => !own.has(r));
    if (rest.length > MAX_DETAIL_PAGES) {
      notes.add(`Only ${MAX_DETAIL_PAGES} entries' own pages were opened; the others show what the list says.`);
      rest.length = MAX_DETAIL_PAGES;
    }
    const all = rest.length;
    const lane = async () => {
      for (let row = rest.shift(); row && !signal.aborted; row = rest.shift()) {
        // Asking on after a refusal only makes it worse.
        if (!(await open(row))) rest.length = 0;
        const subject = own.get(row);
        if (subject) addDetails(row, subject, shared);
        show(`${all - rest.length} of ${all} own pages opened`);
      }
    };
    await Promise.all(Array.from({ length: robots.crawlDelay ? 1 : DETAIL_LANES }, lane));
  };

  /** One company, school or office: its contacts, then the people and branches its own pages list. */
  const readSite = async (first: Read) => {
    const site: Row = { ...first.page.site };
    const lists: Row[] = [];
    const take = (got: Read) => {
      if (new URL(got.url).pathname === '/') site.Name = got.page.site.Name;
      for (const key of ['Phone', 'Email', 'Social']) {
        const all = [site[key], got.page.site[key]].filter(Boolean).join(', ').split(', ');
        if (all[0])
          site[key] = [...new Map(all.map(v => [v.replace(/^\+91\D*|[^\w@.]/g, '').toLowerCase(), v])).values()].join(
            ', ',
          );
      }
      if (got.page.site.Address) site.Address ??= got.page.site.Address;
      if (got.page.list?.contacts) lists.push(...got.page.list.rows.filter(reach).map(r => ({ Link: got.url, ...r })));
    };
    const queue = [...first.page.contactPages];
    // The home page has the name of the whole, and often a number in its footer.
    if (new URL(home).pathname !== '/') queue.splice(1, 0, new URL('/', home).href);
    const done = new Set([urlKey(first.url), urlKey(start)]);
    take(first);
    for (const url of queue) {
      if (signal.aborted || done.size > MAX_SITE_PAGES) break;
      if (done.has(urlKey(url)) || !allowed(url)) continue;
      done.add(urlKey(url));
      job.progress = `Reading ${new URL(url).pathname}`;
      const got = await read(url);
      if (got?.blocked) break;
      if (got && !got.gone) take(got);
    }
    site.Website = new URL(home).origin;
    add([site, ...lists]);
    table.pages = done.size;
  };

  try {
    const first = await readFirst();
    if (!first) return;
    if (new URL(first.url).origin !== new URL(home).origin) {
      robots = await deps.robots(new URL(first.url).origin, signal);
      home = first.url;
      mayStart();
    }
    if (first.gone || first.blocked) return; // the note says which
    // A page that did not render gives its title and nothing else: no row named after a loading or bot-check screen.
    if (first.problem && !first.page.list && !reach(first.page.site) && !reach(first.page.subject)) return;
    const { list, subject, site } = first.page;
    const path = new URL(start).pathname;
    const about = path === '/' || CONTACT_PATH.test(path);
    const isList =
      !!list &&
      dto.want !== 'site' &&
      (dto.want === 'list' ||
        (about ? list.contacts >= 5 : !!list.contacts || list.rows.length >= 8 || !reach(subject)));
    if (dto.want === 'list' && !list) notes.add('No list was found on this page.');
    if (isList) {
      await readList(first);
      const { total = 0 } = first.page;
      if (records.length + table.repeated < total && !signal.aborted) {
        notes.add(`Not complete: the page says ${total} entries, ${records.length} were read.`);
      }
      if (!signal.aborted) await readDetails(first);
    } else if (dto.want === 'list') {
      return;
    } else if (!about && reach(subject) && dto.want !== 'site') {
      add([{ ...subject, Name: subject.Name ?? site.Name, Link: first.url }]);
      table.pages = 1;
    } else {
      await readSite(first);
      // A shop's home page without a number on it: its list is what there is.
      if (list && dto.want !== 'site' && !records.some(reach) && !signal.aborted) {
        records.length = 0;
        seen.clear();
        await readList(first);
      }
    }
    if (records.length && !records.some(reach)) {
      notes.add('No phone number or email is written on these pages.');
    }
    if (!records.length) notes.add('Nothing to list was found on this page.');
  } finally {
    // Kept in memory until here, as an entry's own page adds to it later.
    // shortcut: a server restart in the middle loses the rows, save per page if long runs become usual
    show();
    const grid = toGrid(records);
    Object.assign(table, { headers: grid.headers, rows: grid.rows.slice(0, PREVIEW_ROWS) });
    const pages = deps.pages;
    for (let i = 0; pages && i < grid.rows.length; i += SAVE_CHUNK) {
      await pages.save(
        pages.create({
          jobId: job.id,
          businessId: job.businessId,
          url: start.slice(0, 2000),
          status: 200,
          engine,
          title: '',
          markdown: '',
          error: null,
          data: { table: grid.rows.slice(i, i + SAVE_CHUNK) },
          createdAt: deps.savedNow(),
        }),
      );
    }
  }
}

/** 0 when the entry says no phone and no email. */
const reach = (row: Row) => (row.Phone ? 1 : 0) + (row.Email ? 1 : 0);
