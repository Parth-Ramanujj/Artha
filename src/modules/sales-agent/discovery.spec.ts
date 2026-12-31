import type { Repository } from 'typeorm';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DiscoverDto } from './dto/sales-agent.dto';
import { SalesDiscoveryService, expandQueries, gridCells } from './discovery.service';
import type { SalesActivity, SalesCompany, SalesProspect } from './entities/sales-agent.entity';

/** In-memory repo: enough of TypeORM for discover(). */
function repo<T extends object>(rows: T[] = []) {
  return {
    rows,
    find: () => Promise.resolve(rows),
    findOne: () => Promise.resolve(null),
    create: (x: T) => x,
    save: (x: T) => {
      const row = { id: String(rows.length + 1), ...x };
      rows.push(row);
      return Promise.resolve(row);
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
    const activity = repo<Partial<SalesActivity>>();
    const prospects = repo<Partial<SalesProspect>>();
    const svc = new SalesDiscoveryService(
      companies as unknown as Repository<SalesCompany>,
      prospects as unknown as Repository<SalesProspect>,
      activity as unknown as Repository<SalesActivity>,
    );
    const s = svc as unknown as Record<string, unknown>;
    s.splitQuery = () =>
      Promise.resolve({ what: 'insurance agent', place: { lat: 23, lng: 72.5, label: 'Ahmedabad' } });
    s.geocode = (area: string) =>
      area === 'nowhere'
        ? Promise.reject(new Error('not found'))
        : Promise.resolve({ lat: 23, lng: 72.5, label: area });
    const calls: string[] = [];
    s.fetchListings = (source: string, word: string, _b: unknown, at: { label: string; lat: number; lng: number }) => {
      calls.push(`${source}|${word}|${at.label}|${at.lat.toFixed(3)},${at.lng.toFixed(3)}`);
      const r = bySource[source];
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? []);
    };
    return { svc, companies, calls, activity, prospects };
  }

  it('Stop ends a search at once, even while one fetch is still running', async () => {
    const { svc, companies, activity } = setup({});
    (svc as unknown as Record<string, unknown>).fetchListings = () => new Promise(() => undefined); // never answers
    const tick = () => new Promise(resolve => setTimeout(resolve, 20));

    svc.startDiscover('biz', { query: 'insurance agent ahmedabad', source: 'gmaps' });
    await tick(); // now waiting on the fetch
    expect(svc.stopDiscover('biz')?.progress).toBe('Stopping…');
    await tick();

    expect(svc.jobStatus('biz')).toMatchObject({ running: false, progress: 'Stopped' });
    expect(activity.rows[0].details).toMatchObject({ running: false });
    expect(companies.rows).toHaveLength(1); // nothing new stored
  });

  it("'all' skips a failing source and never stores the same business twice", async () => {
    const { svc, companies, activity } = setup({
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
    // The search is one activity row, finished with its totals, and both new businesses point at it.
    const search = activity.rows[0];
    expect(search).toMatchObject({ type: 'discover', details: { added: 2, running: false } });
    expect(companies.rows.slice(1).map(c => c.searchId)).toEqual([search.id, search.id]);
    expect(res.sources.map(r => [r.source, r.added, !!r.error])).toEqual([
      ['osm', 1, false],
      ['tomtom', 0, false],
      ['here', 0, false],
      ['google', 0, true],
      ['foursquare', 0, false],
      ['serpapi', 1, false],
      ['apify', 0, true],
      ['web', 0, false],
      ['outscraper', 0, false],
    ]);
  });

  it('drops fuzzy map hits that are another kind of business, and stops at the limit inside one batch', async () => {
    const hit = (id: string, name: string, kind: string) => ({
      ...listing(id, name, `98250${id.padStart(5, '0')}`),
      kind,
    });
    const { svc, companies } = setup({
      tomtom: [
        hit('1', 'Argent Tailor', 'tailor'),
        hit('2', 'Biba', 'clothing store'),
        hit('3', 'Varsha Agent', 'insurance company'),
        hit('4', 'The New India Assurance Co Ltd', 'company'),
        hit('5', 'LIC Branch', ''),
        hit('6', 'United India Insurance', ''),
      ],
    });
    const res = await svc.discover('biz', { query: 'insurance agent ahmedabad', source: 'tomtom', limit: 2 });

    expect(res.added).toBe(2);
    expect(companies.rows.slice(1).map(c => c.name)).toEqual(['Varsha Agent', 'The New India Assurance Co Ltd']);
  });

  it('with phoneOnly, keeps only businesses with a phone and makes each one a lead', async () => {
    const { svc, companies, prospects } = setup({
      serpapi: [
        listing('google:P', 'Cafe One', '9825022222', 'https://cafe.example'),
        listing('google:Q', 'Cafe Two', '', 'https://two.example'),
        listing('google:R', 'Cafe Three'),
      ],
    });
    const res = await svc.discover('biz', { query: 'cafe ahmedabad', source: 'serpapi', phoneOnly: true });

    expect([res.found, res.added]).toEqual([1, 1]);
    expect(companies.rows.slice(1).map(c => c.name)).toEqual(['Cafe One']);
    expect(prospects.rows).toHaveLength(1);
  });

  it('lookup returns businesses with a phone in a pincode and stores nothing', async () => {
    const { svc, companies, prospects, activity, calls } = setup({
      osm: [
        listing('osm:1', 'Grocery One', '9825011111'),
        listing('osm:2', 'Grocery Two'),
        listing('osm:3', 'Grocery One Copy', '+91 98250 11111'),
        listing('osm:4', 'Grocery Four', '9825044444'),
        listing('osm:5', 'Grocery Five', '9825055555'),
      ],
    });
    const { businesses: found } = await svc.lookup('biz', { query: 'grocery', pincode: '380015', limit: 2 });

    expect(found.map(b => [b.name, b.phone])).toEqual([
      ['Grocery One', '919825011111'],
      ['Grocery Four', '919825044444'],
    ]);
    expect(calls).toEqual(['osm|grocery|380015|23.000,72.500']);
    expect([companies.rows.length, prospects.rows.length, activity.rows.length]).toEqual([1, 0, 0]);
    await expect(svc.lookup('biz', { query: 'grocery', pincode: 'nowhere' })).rejects.toThrow('not found');
  });

  it('a single chosen source that fails reports its error', async () => {
    const { svc } = setup({ serpapi: new Error('SerpApi: out of searches') });
    await expect(svc.discover('biz', { query: 'insurance agent ahmedabad', source: 'serpapi' })).rejects.toThrow(
      'out of searches',
    );
  });

  it('sweeps every area, every similar word and every grid cell', async () => {
    const { svc, calls } = setup({});
    const res = await svc.discover('biz', {
      query: 'insurance agent',
      source: 'tomtom',
      areas: ['Bopal', 'nowhere', '380015'],
      expand: true,
      grid: true,
      radiusKm: 10,
      cellKm: 5,
    });
    const cells = [...gridCells(23, 72.5, 10, 5)].length;
    const words = expandQueries('insurance agent', ['insurance', 'bima', 'lic', 'policy']).length;
    expect(res.skippedAreas).toEqual(['nowhere']);
    expect(calls).toHaveLength(2 * words * cells);
    expect(new Set(calls).size).toBe(calls.length);
  });
});

describe('place lookup', () => {
  afterEach(() => jest.restoreAllMocks());

  it('never takes an office for a place, even from the backup lookup', async () => {
    const svc = new SalesDiscoveryService(
      repo() as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    const answer = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);
    jest.spyOn(global, 'fetch').mockImplementation(url =>
      (url as string).includes('photon')
        ? answer({ features: [] })
        : answer([
            { lat: '23.0', lon: '72.5', class: 'office', display_name: 'Aussizz Group Imigration Agent, Ahmedabad' },
            { lat: '23.1', lon: '72.6', class: 'place', display_name: 'Agent Nagar, Gujarat' },
          ]),
    );
    const findPlace = (svc as unknown as { findPlace: (t: string, c: string) => Promise<{ label: string } | null> })
      .findPlace;
    expect(await findPlace.call(svc, 'agent', 'IN')).toMatchObject({ label: 'Agent Nagar, Gujarat' });
  });

  it('finds a town through Open-Meteo when Photon and Nominatim refuse the server', async () => {
    const svc = new SalesDiscoveryService(
      repo() as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    jest.spyOn(global, 'fetch').mockImplementation(url =>
      Promise.resolve(
        (url as string).includes('open-meteo')
          ? ({
              ok: true,
              json: () =>
                Promise.resolve({
                  results: [{ name: 'Ahmedabad', latitude: 23.03, longitude: 72.59, admin1: 'Gujarat' }],
                }),
            } as Response)
          : ({ ok: false, status: 429 } as Response),
      ),
    );
    const findPlace = (svc as unknown as { findPlace: (t: string, c: string) => Promise<{ label: string } | null> })
      .findPlace;
    expect(await findPlace.call(svc, 'Ahmedabad', 'IN')).toMatchObject({ label: 'Ahmedabad, Gujarat', lat: 23.03 });
  });

  it('finds a pincode only by exact match, sized by its boundary', async () => {
    const svc = new SalesDiscoveryService(
      repo() as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    const pin = (name: string, countrycode: string) => ({
      geometry: { coordinates: [72.528, 23.022] },
      properties: {
        name,
        countrycode,
        osm_key: 'place',
        osm_value: 'postcode',
        county: 'Vejalpur Taluka',
        state: 'Gujarat',
        extent: [72.479, 23.067, 72.577, 22.977],
      },
    });
    const answer = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(url =>
        (url as string).includes('photon')
          ? answer({ features: [pin('380015', 'SG'), pin('380016', 'IN'), pin('380015', 'IN')] })
          : answer([]),
      );
    const findPlace = (
      svc as unknown as { findPlace: (t: string, c: string) => Promise<{ label: string; radiusKm?: number } | null> }
    ).findPlace;
    const place = await findPlace.call(svc, '380015', 'IN');
    expect(place).toMatchObject({ label: '380015, Vejalpur Taluka, Gujarat', lat: 23.022 });
    expect(place?.radiusKm).toBeCloseTo(5.1, 0);
    expect(await findPlace.call(svc, '380099', 'IN')).toBeNull();
  });
});

describe('search helpers', () => {
  it('grid cells cover the whole circle', () => {
    expect([...gridCells(23, 72.5, 3, 5)]).toEqual([{ lat: 23, lng: 72.5, radiusKm: 3 }]);
    const cells = [...gridCells(23, 72.5, 50, 5)];
    expect(cells.length).toBeGreaterThan(50);
    // A point on the edge of the 50 km circle is inside some 5 km cell.
    const edge = { lat: 23 + 50 / 111, lng: 72.5 };
    const km = (c: { lat: number; lng: number }) =>
      Math.hypot((c.lat - edge.lat) * 111, (c.lng - edge.lng) * 111 * Math.cos((23 * Math.PI) / 180));
    expect(Math.min(...cells.map(km))).toBeLessThanOrEqual(5);
  });

  it('starts a huge grid without building all of it first', () => {
    const started = Date.now();
    // About 40 million cells: as one list they took all the memory of the process.
    expect(gridCells(23, 72.5, 5000, 1).next().value).toMatchObject({ radiusKm: 1 });
    expect(Date.now() - started).toBeLessThan(200);
    const errors = validateSync(plainToInstance(DiscoverDto, { query: 'dentist', radiusKm: 100_000 }));
    expect(errors.map(e => e.property)).toEqual(['radiusKm']);
  });

  it('expands a query with the other words of its category', () => {
    expect(expandQueries('insurance agent', ['insurance', 'bima', 'lic'])).toEqual([
      'insurance agent',
      'bima agent',
      'lic agent',
    ]);
  });
});

describe('region lists', () => {
  it('asks Overpass once per list, even when two people open it together', async () => {
    const svc = new SalesDiscoveryService(
      repo() as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    const s = svc as unknown as Record<string, unknown>;
    let calls = 0;
    s.saveRegionTree = () => undefined; // keep the test off the disk
    s.fetchRegions = () => {
      calls++;
      return Promise.resolve([{ id: 'r2', name: 'B', level: 4, lat: 0, lng: 0, radiusKm: 1 }]);
    };
    const [a, b] = await Promise.all([svc.regions('zz', 'r1'), svc.regions('ZZ', 'r1')]);
    const again = await svc.regions('ZZ', 'r1');
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(again).toBe(a);
  });
});

describe('fallback to other kinds of business', () => {
  it('moves on to the next kind, same place, until one adds something new', async () => {
    const svc = new SalesDiscoveryService(
      repo() as unknown as Repository<SalesCompany>,
      repo() as unknown as Repository<SalesProspect>,
      repo() as unknown as Repository<SalesActivity>,
    );
    const result = (added: number) => ({
      found: added,
      added,
      understood: { business: '', nameWords: [], place: 'Bopal', radiusKm: 10, source: 'osm' as const },
      sources: [],
      skippedAreas: [],
    });
    const discover = jest
      .spyOn(svc, 'discover')
      .mockResolvedValueOnce(result(0))
      .mockRejectedValueOnce(new Error('quota'))
      .mockResolvedValueOnce(result(4));
    const out = await svc.discoverWithFallback('b1', {
      query: 'doctors in Bopal',
      fallbackQueries: ['Doctors in Bopal', 'gym', 'dentist', 'cafe'],
    });
    expect(out.added).toBe(4);
    expect(discover.mock.calls.map(c => [c[1].query, c[1].location])).toEqual([
      ['doctors in Bopal', undefined],
      ['gym', 'Bopal'],
      ['dentist', 'Bopal'],
    ]);
  });
});
