import { DEFAULT_PRICING, type PricingSettings } from '../entities/seller-settings.entity';
import { SEED_PLATFORMS } from '../seller-platforms';
import { channelPrice, matchFees, payoutOf, roundUpTo9, suggestPrice, type PricedPlatform } from './pricing';

const item = { gstRate: 18, costPaise: 60_000, weightG: 400, category: 'Kurtis', mrpPaise: 200_000 };
const shop: PricedPlatform = {
  id: 'shop',
  gstOnFeesPct: 18,
  feeRules: [
    { kind: 'referral', value: 10 },
    { kind: 'shipping', value: 6000 },
  ],
};

describe('payoutOf', () => {
  it('gives the worked example of the reference, to the paisa', () => {
    expect(payoutOf(item, 118_000, shop, DEFAULT_PRICING)).toMatchObject({
      priceWithoutGst: 100_000,
      feesTotal: 17_800,
      feeGst: 3204,
      tcs: 500,
      tds: 118,
      payout: 96_378,
      profit: 22_200,
      marginPct: 22.2,
      missing: [],
    });
    expect(payoutOf(item, 118_000, shop, { ...DEFAULT_PRICING, claimFeeGst: false }).profit).toBe(18_996);
  });

  it('has no profit without a cost price, and says which rules are missing', () => {
    const got = payoutOf(
      { ...item, costPaise: null, gstRate: null },
      118_000,
      { ...shop, feeRules: [] },
      DEFAULT_PRICING,
    );
    expect(got).toMatchObject({ profit: null, marginPct: null, missing: ['commission', 'shipping', 'gst'] });
  });

  it('does not count what is paid once or for a listing', () => {
    const feeRules = [
      ...shop.feeRules,
      { kind: 'setup' as const, value: 5000 },
      { kind: 'listing' as const, value: 200 },
    ];
    expect(payoutOf(item, 118_000, { ...shop, feeRules }, DEFAULT_PRICING).feesTotal).toBe(17_800);
  });
});

describe('matchFees', () => {
  const pick = (rules: Parameters<typeof matchFees>[0], price: number, more = {}) =>
    matchFees(rules, { ...item, ...more }, price, 'national').map(r => r.value);

  it('takes a price from the lower limit and below the upper one', () => {
    const rules = [
      { kind: 'referral' as const, value: 0, maxPaise: 100_000 },
      { kind: 'referral' as const, value: 12, minPaise: 100_000 },
    ];
    expect([pick(rules, 99_999), pick(rules, 100_000)]).toEqual([[0], [12]]);
  });

  it('prefers the rule with the category, then the one with more limits', () => {
    const rules = [
      { kind: 'referral' as const, value: 5 },
      { kind: 'referral' as const, value: 7, maxPaise: 1_000_000, zone: 'national' as const },
      { kind: 'referral' as const, value: 9, category: ' kurtis ' },
    ];
    expect(pick(rules, 1000)).toEqual([9]);
    expect(pick(rules, 1000, { category: 'Mugs' })).toEqual([7]);
  });

  it('keeps to weight and zone, and an unknown weight matches no weight limit', () => {
    const rules = [
      { kind: 'shipping' as const, value: 50, maxGrams: 500 },
      { kind: 'shipping' as const, value: 90, minGrams: 500 },
      { kind: 'closing' as const, value: 1, zone: 'local' as const },
    ];
    expect([pick(rules, 1), pick(rules, 1, { weightG: 500 }), pick(rules, 1, { weightG: null })]).toEqual([
      [50],
      [90],
      [],
    ]);
  });
});

describe('suggestPrice', () => {
  const exact: PricingSettings = { ...DEFAULT_PRICING, roundTo9: false };

  it.each([
    [101, 109],
    [109, 109],
    [110, 119],
    [5, 5],
    [109.2, 119],
  ])('rounds ₹%s up to ₹%s', (from, to) => expect(roundUpTo9(from)).toBe(to));

  it('finds the lowest whole rupee that reaches the target, then the price that ends in 9', () => {
    const lowest = suggestPrice(item, shop, exact)!.pricePaise;
    const margin = (price: number) => payoutOf(item, price, shop, exact).marginPct!;
    expect(margin(lowest)).toBeGreaterThanOrEqual(20);
    expect(margin(lowest - 100)).toBeLessThan(20);
    expect(suggestPrice(item, shop, DEFAULT_PRICING)!.pricePaise).toBe(roundUpTo9(lowest / 100) * 100);
  });

  it('keeps the exact price when the rounded one would pass the MRP', () => {
    const lowest = suggestPrice(item, shop, exact)!.pricePaise;
    expect(suggestPrice({ ...item, mrpPaise: lowest + 100 }, shop, DEFAULT_PRICING)).toMatchObject({
      pricePaise: lowest,
      capped: false,
    });
  });

  it('gives the MRP when even that misses the target, and says when it is under the minimum', () => {
    expect(suggestPrice({ ...item, mrpPaise: 110_000 }, shop, DEFAULT_PRICING)).toMatchObject({
      pricePaise: 110_000,
      capped: true,
      belowMin: false,
    });
    expect(suggestPrice({ ...item, mrpPaise: 80_000 }, shop, DEFAULT_PRICING)).toMatchObject({
      capped: true,
      belowMin: true,
    });
  });

  it('uses the cheaper fee below a price limit, and does not round up across it', () => {
    const free: PricedPlatform = {
      ...shop,
      feeRules: [
        { kind: 'referral', value: 0, maxPaise: 100_000 },
        { kind: 'referral', value: 15, minPaise: 100_000 },
        { kind: 'shipping', value: 6000 },
      ],
    };
    expect(suggestPrice(item, free, DEFAULT_PRICING)!.pricePaise).toBeLessThan(100_000);
    // Reached only just under the limit: ₹1,009 would pay 15%.
    const costPaise = Math.round((99_700 / 1.18) * 0.8) - 6000;
    const got = suggestPrice({ ...item, costPaise }, free, DEFAULT_PRICING)!;
    expect(got.pricePaise).toBeLessThan(100_000);
    expect(got.marginPct).toBeGreaterThanOrEqual(20);
  });

  it('suggests nothing without a cost price, a GST rate, or a fee rule', () => {
    expect(suggestPrice({ ...item, costPaise: null }, shop, DEFAULT_PRICING)).toBeNull();
    expect(suggestPrice({ ...item, gstRate: null }, shop, DEFAULT_PRICING)).toBeNull();
    expect(suggestPrice(item, { ...shop, feeRules: [shop.feeRules[0]] }, DEFAULT_PRICING)).toBeNull();
  });
});

describe('channelPrice', () => {
  const sku = { pricePaise: 50_000, mrpPaise: 60_000 };
  const settings = { ...DEFAULT_PRICING, multipliers: { meesho: 1.1, etsy: 3 } };

  it('is the own price, else the multiple ending in 9, never above the MRP', () => {
    expect(channelPrice(sku, 'amazon-in', settings)).toBe(50_000);
    expect(channelPrice(sku, 'meesho', settings)).toBe(55_900);
    expect(channelPrice(sku, 'etsy', settings)).toBe(60_000);
    expect(channelPrice(sku, 'etsy', settings, { pricePaise: 45_000 })).toBe(45_000);
    expect(channelPrice({ pricePaise: null, mrpPaise: null }, 'etsy', settings)).toBeNull();
  });
});

it('prices 10,000 SKUs on 14 marketplaces in well under a second', () => {
  const start = performance.now();
  for (let i = 0; i < 10_000; i++) for (const p of SEED_PLATFORMS) payoutOf(item, 50_000 + i, p, DEFAULT_PRICING);
  expect(performance.now() - start).toBeLessThan(1000);
});
