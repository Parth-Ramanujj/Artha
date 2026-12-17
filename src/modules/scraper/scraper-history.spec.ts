import { DataSource } from 'typeorm';
import { ScrapeFingerprint, ScrapeJob, ScrapeKind, ScrapePage } from './entities/scraper.entity';
import { parsePage } from './scraper-html';
import { ScraperService } from './scraper.service';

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
