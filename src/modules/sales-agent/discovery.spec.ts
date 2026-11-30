import type { Repository } from 'typeorm';
import { SalesDiscoveryService } from './discovery.service';
import type { SalesActivity, SalesCompany, SalesProspect } from './entities/sales-agent.entity';

/** In-memory repo: enough of TypeORM for discover(). */
function repo<T extends object>(rows: T[] = []) {
  return {
    rows,
    find: () => Promise.resolve(rows),
    findOne: () => Promise.resolve(null),
    create: (x: T) => x,
    save: (x: T) => {
      rows.push({ id: String(rows.length + 1), ...x });
      return Promise.resolve(x);
    },
  };
}

const listing = (id: string, name: string, phone = '', website = '') => ({
  externalId: id,
  name,
  phone,
  website,
  street: '',
  city: '',
});

describe('sales discovery sources', () => {
  function setup(bySource: Record<string, unknown>) {
    const companies = repo<Partial<SalesCompany>>([
      { externalId: 'google:A', name: 'Old One', industry: 'insurance', domain: '', phone: '' },
    ]);
    const svc = new SalesDiscoveryService(
      companies as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    const s = svc as unknown as Record<string, unknown>;
    s.splitQuery = () =>
      Promise.resolve({ what: 'insurance agent', place: { lat: 23, lng: 72.5, label: 'Ahmedabad' } });
    s.fetchListings = (source: string) => {
      const r = bySource[source];
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? []);
    };
    return { svc, companies };
  }

  it("'all' skips a failing source and never stores the same business twice", async () => {
    const { svc, companies } = setup({
      osm: [listing('osm:node/1', 'Shree Insurance', '+91 98250 11111')],
      google: new Error('Google Maps: quota exceeded'),
      serpapi: [
        listing('google:A', 'Old One'), // already stored (same Google place)
        listing('google:B', 'Shree Insurance Agency', '9825011111'), // same phone as the OSM one
        listing('google:C', 'shree insurance.'), // same name as the OSM one
        listing('google:D', 'New Agent', '', 'https://new.example'),
        listing('google:D', 'New Agent'), // repeated in the same batch
      ],
      outscraper: [listing('google:E', 'Other', '', 'https://www.new.example/about')], // same website
      apify: new Error('Apify is not set up'),
    });
    const res = await svc.discover('biz', { query: 'insurance agent ahmedabad', source: 'all', countryCode: '91' });

    expect(res.added).toBe(2);
    expect(companies.rows.map(c => c.name)).toEqual(['Old One', 'Shree Insurance', 'New Agent']);
    expect(res.sources.map(r => [r.source, r.added, !!r.error])).toEqual([
      ['osm', 1, false],
      ['tomtom', 0, false],
      ['here', 0, false],
      ['google', 0, true],
      ['foursquare', 0, false],
      ['serpapi', 1, false],
      ['apify', 0, true],
      ['outscraper', 0, false],
    ]);
  });

  it('a single chosen source that fails reports its error', async () => {
    const { svc } = setup({ serpapi: new Error('SerpApi: out of searches') });
    await expect(svc.discover('biz', { query: 'insurance agent ahmedabad', source: 'serpapi' })).rejects.toThrow(
      'out of searches',
    );
  });
});
