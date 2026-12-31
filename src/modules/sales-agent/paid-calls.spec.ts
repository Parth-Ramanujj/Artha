import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { SEARCH_USAGE } from './deleted-leads';
import { SalesDiscoveryService, type DiscoverInput } from './discovery.service';
import { SalesActivity, SalesCompany, SalesProspect } from './entities/sales-agent.entity';
import { MAX_PAID_CALLS_PER_DAY, MAX_PAID_CALLS_PER_SEARCH } from './paid-calls';
import { defaultConfig, SalesAgentService } from './sales-agent.service';
import { Business } from '../business/entities/business.entity';

/** Real database and real sources; only the network is faked. */
describe('what searches and lookups count for', () => {
  let ds: DataSource;
  let discovery: SalesDiscoveryService;
  let limits: WorkforceLimitsService;
  let sales: SalesAgentService;
  let requests: string[];
  let googleAnswers: () => unknown;
  const env = { ...process.env };
  const day = 86_400_000;

  const shop = (id: number) => ({
    id: `p${id}`,
    displayName: { text: `Dentist ${id}` },
    internationalPhoneNumber: `+91 98250 ${10_000 + id}`,
  });
  const restart = () => {
    const companies = ds.getRepository(SalesCompany);
    const prospects = ds.getRepository(SalesProspect);
    const activity = ds.getRepository(SalesActivity);
    discovery = new SalesDiscoveryService(companies, prospects, activity);
    const place = { lat: 23, lng: 72.5, label: '380015', country: 'IN', radiusKm: 3 };
    Object.assign(discovery, {
      geocode: () => Promise.resolve(place),
      splitQuery: (query: string) => Promise.resolve({ what: query, place }),
      overpass: () => Promise.resolve([]),
    });
    const args: unknown[] = [[], null, discovery, null, null, null, null];
    args.push(companies, prospects, null, null, activity, limits);
    sales = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    jest.spyOn(sales, 'getConfig').mockResolvedValue(defaultConfig('biz') as never);
  };
  const hire = (dailyLeads: number) =>
    ds.getRepository(WorkforceHire).save({
      id: randomUUID(),
      customerBusinessId: 'biz',
      agentId: 'sales',
      keyPrefix: 'owa_x',
      days: 30,
      startsAt: new Date(Date.now() - day),
      endsAt: new Date(Date.now() + day),
      source: 'purchase',
      adminLimits: { dailyLeads },
    } as unknown as WorkforceHire);
  const usedToday = async () => {
    const [h] = await ds.getRepository(WorkforceHire).find();
    return (await limits.usageOf(h)).used.dailyLeads;
  };
  const search = (input: Partial<DiscoverInput> = {}) =>
    discovery.discoverWithFallback('biz', { query: 'dentist', source: 'google', ...input });
  const lookup = (source: 'google' | 'osm' | 'all' = 'google') =>
    sales.lookup('biz', { query: 'dentist', pincode: '380015', source });

  beforeEach(async () => {
    for (const key of ['TOMTOM', 'HERE', 'FOURSQUARE', 'SERPAPI', 'OUTSCRAPER']) delete process.env[`${key}_API_KEY`];
    delete process.env.APIFY_TOKEN;
    process.env.GOOGLE_PLACES_API_KEY = 'test';
    requests = [];
    googleAnswers = () => ({ places: [shop(1), shop(2)] });
    jest.spyOn(global, 'fetch').mockImplementation(url => {
      requests.push(url as string);
      return Promise.resolve(new Response(JSON.stringify(googleAnswers())));
    });
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, SalesCompany, SalesProspect, SalesActivity, WorkforceHire],
      synchronize: true,
    });
    await ds.initialize();
    const partners = { findOne: () => Promise.resolve(null) };
    const workforce = { catalog: () => Promise.resolve({ agents: [] }) };
    limits = new WorkforceLimitsService(ds.getRepository(WorkforceHire), partners as never, ds, workforce as never);
    restart();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    process.env = { ...env };
    await ds.destroy();
  });

  it('a paid search counts what it found, or one lead when nothing is new, also after it is deleted', async () => {
    await hire(10);
    expect((await search()).added).toBe(2);
    expect(await usedToday()).toBe(2);
    // Only repeats, and two more kinds of business tried: still one search.
    expect((await search({ fallbackQueries: ['lawyer', 'gym'] })).added).toBe(0);
    expect(requests).toHaveLength(4);
    expect(await usedToday()).toBe(3);
    // A free map, or a provider that is down, costs nothing.
    await search({ source: 'osm' });
    googleAnswers = () => ({ error: { message: 'down' } });
    await expect(search()).rejects.toThrow('down');
    expect(await usedToday()).toBe(3);

    await sales.deleteSearches('biz');
    expect(await ds.getRepository(SalesCompany).count()).toBe(0);
    expect(await usedToday()).toBe(3);
    expect((await limits.allowance('biz', 'sales')).remaining).toEqual({ dailyLeads: 7 });
    expect(await sales.listActivity('biz')).toEqual([]);
    expect(await sales.listSearches('biz')).toEqual([]);
  });

  it('a lookup counts as one lead, and many at once cannot pass on the last one', async () => {
    await hire(2);
    await expect(lookup()).resolves.toMatchObject({ businesses: [{ name: 'Dentist 1' }, { name: 'Dentist 2' }] });
    expect(await usedToday()).toBe(1);
    await expect(lookup('osm')).resolves.toEqual({ businesses: [] });
    googleAnswers = () => ({ error: { message: 'down' } });
    await expect(lookup()).rejects.toThrow('down');
    expect(await usedToday()).toBe(1);

    googleAnswers = () => ({ places: [shop(1)] });
    const many = await Promise.allSettled([lookup(), lookup(), lookup()]);
    expect(many.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect((many[1] as PromiseRejectedResult).reason).toMatchObject({ status: 403 });
    expect(await usedToday()).toBe(2);
    expect(await sales.listActivity('biz')).toEqual([]);
  });

  it('a search stops at the ceiling of paid requests, keeps what it found and says so, without a plan too', async () => {
    let n = 0;
    googleAnswers = () => ({ places: [shop(++n)], nextPageToken: 'more' });
    const result = await search({ limit: 100_000, fallbackQueries: ['lawyer'] });
    expect(requests).toHaveLength(MAX_PAID_CALLS_PER_SEARCH);
    expect(result).toMatchObject({ added: MAX_PAID_CALLS_PER_SEARCH });
    expect(result.notice).toContain(`one search may make ${MAX_PAID_CALLS_PER_SEARCH} paid map requests`);
    expect(await ds.getRepository(SalesCompany).count()).toBe(MAX_PAID_CALLS_PER_SEARCH);
  });

  it('a business stops at its ceiling for the day, also after a restart; free maps and other businesses go on', async () => {
    await ds
      .getRepository(SalesActivity)
      .save({ businessId: 'biz', type: SEARCH_USAGE, details: { leads: 0, calls: MAX_PAID_CALLS_PER_DAY - 1 } });
    restart();
    expect((await lookup()).businesses).toHaveLength(2);
    await expect(lookup()).rejects.toThrow("today's 1500 paid map requests");
    await expect(search()).rejects.toThrow("today's 1500 paid map requests");
    expect(requests).toHaveLength(1);
    expect((await search({ source: 'all' })).notice).toContain("today's 1500");
    expect((await search({ source: 'osm' })).notice).toBeUndefined();
    Object.assign(discovery, { overpass: () => Promise.reject(new Error('timeout')) });
    await expect(search({ source: 'all' })).rejects.toThrow(/Every source failed.*timeout.*today's 1500 paid/);
    restart();
    await expect(
      discovery.discoverWithFallback('other', { query: 'dentist', source: 'google' }),
    ).resolves.toMatchObject({ added: 2 });
  });

  it('counts Apify and Outscraper by the results they bill', async () => {
    process.env.APIFY_TOKEN = 'test';
    googleAnswers = () => [];
    await search({ source: 'apify', limit: 300 });
    const usage = () => ds.getRepository(SalesActivity).findBy({ type: SEARCH_USAGE });
    expect((await usage()).map(u => u.details)).toEqual([{ leads: 1, calls: 15 }]);
    await search({ source: 'apify', limit: 100_000 });
    const body = jest.mocked(global.fetch).mock.calls[1][1] as { body: string };
    expect(JSON.parse(body.body)).toMatchObject({ maxCrawledPlacesPerSearch: MAX_PAID_CALLS_PER_SEARCH * 20 });
  });
});
