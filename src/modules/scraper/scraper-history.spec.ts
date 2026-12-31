import { DataSource } from 'typeorm';
import { ScrapeFingerprint, ScrapeJob, ScrapeKind, ScrapePage } from './entities/scraper.entity';
import { parsePage } from './scraper-html';
import { ParserName, parsers } from './scraper-parsers';
import { ScraperService } from './scraper.service';

// The worker thread has its own spec; here the same parsers run in line.
jest.mock('./scraper-parse', () => ({
  pageParser: {
    run: (name: ParserName, ...args: unknown[]) =>
      Promise.resolve().then(() => (parsers[name] as (...a: unknown[]) => unknown)(...args)),
  },
}));

/** History, retention and the results list against a real database. */
describe('scraper history', () => {
  let ds: DataSource;
  let svc: ScraperService;
  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ScrapeJob, ScrapePage, ScrapeFingerprint],
      synchronize: true,
    });
    await ds.initialize();
    const repo = [ScrapeJob, ScrapePage, ScrapeFingerprint].map(e => ds.getRepository<object>(e)) as never[];
    svc = new ScraperService(repo[0], repo[1], repo[2], {} as never, {} as never, {} as never);
  });
  afterEach(async () => {
    delete process.env.SCRAPER_RETENTION_DAYS;
    await ds.destroy();
  });

  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60_000);
  async function job(kind: ScrapeKind, createdAt: Date, businessId = 'b1') {
    const saved = await ds
      .getRepository(ScrapeJob)
      .save({ businessId, kind, target: 't', input: {}, status: 'done', createdAt });
    await ds
      .getRepository(ScrapePage)
      .save({ jobId: saved.id, businessId, url: 'https://site.test/', markdown: 'text', data: {} });
    return saved.id;
  }

  it('keeps a big crawl when a hundred one-page reads follow it, and still lists it', async () => {
    const crawl = await job('crawl', daysAgo(5));
    for (let i = 0; i < 102; i++) await job('scrape', new Date(Date.now() - i * 1000));
    await (svc as unknown as { prune(b: string): Promise<void> }).prune('b1');
    const listed = await svc.listJobs('b1');
    expect(listed).toHaveLength(101);
    expect(listed.map(j => j.id)).toContain(crawl);
    expect(await ds.getRepository(ScrapePage).count()).toBe(101);
  });

  it('keeps a big crawl when a hundred site maps follow it', async () => {
    const crawl = await job('crawl', daysAgo(5));
    for (let i = 0; i < 101; i++) await job('map', new Date(Date.now() - i * 1000));
    await (svc as unknown as { prune(b: string): Promise<void> }).prune('b1');
    expect((await svc.listJobs('b1')).map(j => j.id)).toContain(crawl);
  });

  it('keeps the learned look of a selector that is still used', async () => {
    const prints = ds.getRepository(ScrapeFingerprint);
    for (const selector of ['h1', 'h2']) {
      await prints.save({ businessId: 'b1', host: 'site.test', selector, fingerprint: {} as never });
    }
    await ds.query(`UPDATE scrape_fingerprints SET updatedAt = '2020-01-01 00:00:00'`);
    type Load = { loadPrints(b: string, host: string, fields: { selector: string }[]): Promise<unknown> };
    await (svc as unknown as Load).loadPrints('b1', 'site.test', [{ selector: 'h1' }]);
    await svc.removeOlderThan(daysAgo(30));
    expect((await prints.find()).map(p => p.selector)).toEqual(['h1']);
  });

  it('lists pages in the order they were read, also within one second', async () => {
    const id = await job('crawl', new Date());
    await ds.getRepository(ScrapePage).clear();
    const html = '<main><p>Text of the page.</p></main>';
    const fetch = (url: string) =>
      Promise.resolve({ url, status: 200, html, engine: 'http', problem: null, tried: [] });
    Object.assign(svc, { fetcher: { fetch } });
    const urls = Array.from({ length: 10 }, (_, i) => `https://site.test/u${i}`);
    type Read = { readAndSave(job: object, url: string, o: object): Promise<unknown> };
    for (const url of urls) await (svc as unknown as Read).readAndSave({ id, businessId: 'b1' }, url, {});
    expect((await svc.listPages('b1', id)).pages.map(p => p.url)).toEqual(urls);
  });

  it('keeps only so much of the results list in memory, and nothing of a deleted scrape', async () => {
    const id = await job('crawl', new Date());
    const rows = (svc as unknown as { summaries: Map<string, { chars: number }> }).summaries;
    const fields = { all: 'x'.repeat(4_000_000) };
    for (const n of [1, 2, 3]) {
      const page = { jobId: id, businessId: 'b1', url: `https://site.test/${n}`, markdown: 'text', data: { fields } };
      await ds.getRepository(ScrapePage).save(page);
    }
    expect((await svc.listPages('b1', id)).pages).toHaveLength(4);
    expect([...rows.values()].reduce((sum, r) => sum + r.chars, 0)).toBeLessThanOrEqual(10_000_000);
    expect(rows.size).toBeGreaterThan(0);
    await svc.remove('b1', id);
    expect(rows.size).toBe(0);
  });

  it('deletes scrapes of every business by age only when SCRAPER_RETENTION_DAYS is set', async () => {
    await job('crawl', daysAgo(40), 'deleted-business');
    const fresh = await job('crawl', daysAgo(10));
    await ds
      .getRepository(ScrapeFingerprint)
      .save({ businessId: 'b1', host: 'site.test', selector: 'h1', fingerprint: {} as never });
    await ds.query(`UPDATE scrape_fingerprints SET updatedAt = '2020-01-01 00:00:00'`);
    const removeOld = jest.spyOn(svc, 'removeOlderThan');
    await svc.onModuleInit();
    expect(removeOld).not.toHaveBeenCalled();
    process.env.SCRAPER_RETENTION_DAYS = '30';
    await svc.onModuleInit();
    await removeOld.mock.results[0].value;
    expect((await ds.getRepository(ScrapeJob).find()).map(j => j.id)).toEqual([fresh]);
    expect((await ds.getRepository(ScrapePage).find()).map(p => p.jobId)).toEqual([fresh]);
    expect(await ds.getRepository(ScrapeFingerprint).count()).toBe(0);
  });

  it('reads the text of a page once for the results list, however often it is asked for', async () => {
    const id = await job('crawl', new Date());
    const pages = ds.getRepository(ScrapePage);
    const contacts = { emails: ['a@site.test'], phones: [], socials: [] };
    const more = { jobId: id, businessId: 'b1', url: 'https://site.test/2', markdown: 'longer', data: { contacts } };
    await pages.save(more);
    // The same moment for both: only a second sort key keeps two reads from repeating one.
    await ds.query(`UPDATE scrape_pages SET createdAt = '2026-01-01 00:00:00'`);
    const first = await svc.listPages('b1', id);
    expect(first.total).toBe(2);
    expect(first.pages.map(p => p.chars).sort()).toEqual([4, 6]);
    expect(first.pages.find(p => p.chars === 6)?.contacts).toEqual(contacts);
    const full = jest.spyOn(pages, 'find');
    expect(await svc.listPages('b1', id)).toEqual(first);
    expect(full).not.toHaveBeenCalled();
    const halves = [await svc.listPages('b1', id, 0, 1), await svc.listPages('b1', id, 1, 1)];
    expect(halves.flatMap(h => h.pages)).toEqual(first.pages);
    expect((await svc.listPages('b2', id)).pages).toEqual([]);
  });

  it('keeps no more of the picked values of a page than of its text', () => {
    const html = `<main>${`<p>${'x'.repeat(50_000)}</p>`.repeat(6)}</main>`;
    const { fields } = parsePage(html, 'https://site.test/', { fields: [{ name: 'all', selector: 'p', all: true }] });
    expect((fields?.all as string[]).join('')).toHaveLength(200_000);
  });
});
