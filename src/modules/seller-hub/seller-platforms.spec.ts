import { CHANNEL_STATUSES, REQUIREMENT_KEYS, SEED_PLATFORMS } from './seller-platforms';

describe('SEED_PLATFORMS', () => {
  it('has the 14 marketplaces, each with its own id', () => {
    expect(SEED_PLATFORMS.map(p => p.id)).toEqual([
      'amazon-in',
      'flipkart',
      'meesho',
      'jiomart',
      'snapdeal',
      'myntra',
      'ajio',
      'nykaa',
      'blinkit',
      'zepto',
      'instamart',
      'indiamart',
      'etsy',
      'ondc',
    ]);
    expect(new Set(SEED_PLATFORMS.map(p => p.id)).size).toBe(14);
  });

  it.each(SEED_PLATFORMS.map(p => [p.id, p] as const))('%s is a complete entry', (_id, p) => {
    expect(p.id).toMatch(/^[a-z0-9-]{2,40}$/);
    // Named here, not imported: a word dropped from the lists would pass a check against the lists themselves.
    expect(['all', 'fashion', 'quick', 'b2b', 'network']).toContain(p.category);
    expect(p.modes.length).toBeGreaterThan(0);
    for (const mode of p.modes) expect(['api', 'file', 'ondc', 'manual']).toContain(mode);
    expect(p.dispatchSlaHours).toBe(48);
    for (const c of p.capabilities) {
      expect(['createListing', 'updatePrice', 'updateStock', 'pullOrders', 'updateOrderStatus']).toContain(c);
    }

    const keys = p.requirements.map(r => r.key);
    expect(keys.filter(k => !REQUIREMENT_KEYS.includes(k))).toEqual([]);
    expect(keys.length).toBe(new Set(keys).size);
    expect(p.requirements.some(r => r.need === 'must')).toBe(true);

    for (const url of [p.signupUrl, p.panelUrl, p.feeSourceUrl, p.docsSourceUrl]) {
      expect(url ?? 'https://').toMatch(/^https:\/\//);
    }
    expect(p.lastVerifiedAt).toBe('2026-12-29');
  });

  it('asks for the trademark and the brand authorisation as two papers, and always for one of them at most', () => {
    const brands = SEED_PLATFORMS.filter(p => p.requirements.some(r => r.key === 'trademark'));
    expect(brands).toHaveLength(8);
    for (const { requirements } of brands)
      expect(requirements.find(r => r.key === 'brand_authorisation')).toMatchObject({ need: 'if' });
    expect(SEED_PLATFORMS.flatMap(p => p.requirements).filter(r => r.key === 'brand_proof')).toEqual([]);
  });

  it('asks for no Aadhaar paper', () => {
    expect(REQUIREMENT_KEYS.filter(k => k.includes('aadhaar'))).toEqual([]);
  });

  it('starts a tracker at not_started and ends it at suspended', () => {
    expect(CHANNEL_STATUSES).toEqual([
      'not_started',
      'documents_ready',
      'applied',
      'under_review',
      'approved',
      'live',
      'suspended',
    ]);
  });
});
