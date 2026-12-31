import { mapsSearchUrl, parseMapsBatch } from './google-maps';
import { DISCOVER_CHOICES, DISCOVER_SOURCES } from './discovery.service';

/** Puts `value` at `path` inside nested arrays, creating them as needed (the shape Google sends). */
function put(root: unknown[], path: number[], value: unknown) {
  let node = root;
  path.slice(0, -1).forEach(i => {
    node[i] ??= [];
    node = node[i] as unknown[];
  });
  node[path[path.length - 1]] = value;
}

function entity(fields: Array<[number[], unknown]>): unknown[] {
  const e: unknown[] = [];
  for (const [path, value] of fields) put(e, path, value);
  return e;
}

function batch(entities: unknown[][], prefix = true): string {
  const data: unknown[] = [];
  data[64] = entities.map(e => [null, e]);
  return (prefix ? ")]}'\n" : '') + JSON.stringify(data);
}

describe('parseMapsBatch', () => {
  const clinic = entity([
    [[11], 'Smile Dental Clinic'],
    [[13, 0], 'Dental clinic'],
    [[18], 'CG Road, Ahmedabad'],
    [[7, 0], 'https://smile.example'],
    [[178, 0, 0], '098250 12345'],
    [[178, 0, 1, 1, 0], '+91 98250 12345'],
    [[4, 7], 4.8],
    [[4, 8], 312],
    [[9, 2], 23.03],
    [[9, 3], 72.56],
    [[78], 'ChIJabc'],
    [[10], '0x1:0x2'],
  ]);

  it('reads the fields of each place, preferring the international phone', () => {
    expect(parseMapsBatch(batch([clinic]))).toEqual([
      {
        placeId: 'ChIJabc',
        name: 'Smile Dental Clinic',
        category: 'Dental clinic',
        address: 'CG Road, Ahmedabad',
        phone: '+91 98250 12345',
        website: 'https://smile.example',
        lat: 23.03,
        lng: 72.56,
        rating: 4.8,
        reviews: 312,
      },
    ]);
  });

  it('falls back to the national phone and the data id, and skips nameless entries', () => {
    const bare = entity([
      [[11], 'No Site Clinic'],
      [[178, 0, 0], '079 2345 6789'],
      [[10], '0x3:0x4'],
    ]);
    const rows = parseMapsBatch(batch([bare, entity([[[13, 0], 'Dentist']])], false));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'No Site Clinic', phone: '079 2345 6789', placeId: '0x3:0x4', website: '' });
  });

  it('returns nothing for a body that is not a result batch', () => {
    expect(parseMapsBatch('<html>sorry</html>')).toEqual([]);
    expect(parseMapsBatch(")]}'\n[1,2,3]")).toEqual([]);
  });
});

describe('Google Maps source', () => {
  it('builds the Maps search URL for the place and country', () => {
    expect(mapsSearchUrl({ query: 'dentist & clinic', lat: 23.02, lng: 72.57, zoom: 14, country: 'IN' })).toBe(
      'https://www.google.com/maps/search/dentist%20%26%20clinic/@23.02,72.57,14z?hl=en&gl=in',
    );
  });

  it('can be chosen, but is never part of "all sources"', () => {
    expect(DISCOVER_CHOICES).toContain('gmaps');
    expect(DISCOVER_SOURCES as readonly string[]).not.toContain('gmaps');
  });
});
