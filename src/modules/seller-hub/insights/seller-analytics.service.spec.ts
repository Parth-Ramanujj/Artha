import { DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerJob } from '../entities/seller-job.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerOrder, type OrderItem } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import { DEFAULT_PRICING, SellerSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SEED_PLATFORMS } from '../seller-platforms';
import { SellerProfileService } from '../seller-profile.service';
import { analyse, lastDays, type AnalysedOrder } from './analytics';
import { SellerAnalyticsService } from './seller-analytics.service';

const NOW = new Date('2026-12-30T08:00:00Z');
const FLIPKART = {
  id: 'flipkart',
  gstOnFeesPct: 18,
  feeRules: [
    { kind: 'referral' as const, value: 10 },
    { kind: 'shipping' as const, value: 6000 },
  ],
};
/** One piece of the worked example: ₹1,180 with 18% GST, cost ₹600, profit ₹222. */
const item = (over: Partial<OrderItem> = {}): OrderItem => ({
  sku: 'S1',
  skuId: 'sku-1',
  name: 'Shirt',
  qty: 1,
  pricePaise: 118_000,
  category: null,
  hsn: null,
  gstRate: 18,
  weightG: null,
  costPaise: 60_000,
  taken: [],
  ...over,
});
const order = (over: Partial<SellerOrder> = {}): AnalysedOrder => {
  const items = over.items ?? [item()];
  return {
    platformId: 'flipkart',
    status: 'new',
    items,
    totalPaise: items.reduce((sum, i) => sum + i.pricePaise * i.qty, 0),
    orderedAt: NOW,
    returnRecord: null,
    buyerState: null,
    buyerPincode: null,
    ...over,
  };
};
const run = (orders: AnalysedOrder[], days = 7) =>
  analyse({
    orders,
    days: lastDays(days, NOW).days,
    platforms: [FLIPKART],
    settings: DEFAULT_PRICING,
    later: new Map(),
  });

describe('analyse', () => {
  it('adds up the worked example, for every piece', () => {
    const got = run([order({ items: [item({ qty: 2 })] }), order()]);
    expect(got).toMatchObject({
      orders: 2,
      ordersToday: 2,
      revenuePaise: 354_000,
      feesPaise: 3 * 17_800,
      feeGstPaise: 3 * 3204,
      gstPaise: 3 * 18_000,
      costPaise: 3 * 60_000,
      profitPaise: 3 * 22_200,
      pieces: 3,
      piecesWithoutCost: 0,
      piecesWithoutFees: 0,
    });
    expect(got.marginPct).toBeCloseTo(22.2, 5);
    expect(got.topSkus).toEqual([
      { sku: 'S1', skuId: 'sku-1', name: 'Shirt', pieces: 3, revenuePaise: 354_000, profitPaise: 66_600 },
    ]);
  });

  it('leaves a cancelled order out everywhere, and earns nothing from a returned one', () => {
    const back = (condition: 'good' | 'damaged') =>
      ({ kind: 'return', reason: 'other', condition, note: null, at: '' }) as const;
    const got = run([
      order(),
      order({ status: 'cancelled' }),
      order({ status: 'returned', returnRecord: back('good') }),
      order({ status: 'rto', returnRecord: { ...back('damaged'), kind: 'rto' } }),
    ]);
    expect(got).toMatchObject({
      orders: 3,
      revenuePaise: 354_000,
      returns: 2,
      returnsPaise: 236_000,
      feesPaise: 17_800,
      // The damaged piece is lost: its cost is not coming back.
      costPaise: 120_000,
      profitPaise: 22_200 - 60_000,
      pieces: 1,
      piecesWithoutCost: 0,
    });
    const unknown = [item({ skuId: null, costPaise: null, qty: 2 })];
    expect(run([order({ status: 'returned', returnRecord: back('damaged'), items: unknown })])).toMatchObject({
      piecesWithoutCost: 2,
    });
  });

  it('takes the profit only from pieces with a cost price, and says how many have none', () => {
    const none = item({ sku: 'S2', skuId: 'sku-2', costPaise: null, qty: 4 });
    expect(run([order({ items: [none] })])).toMatchObject({ profitPaise: null, marginPct: null, piecesWithoutCost: 4 });
    const both = run([order({ items: [item(), none] })]);
    expect(both).toMatchObject({ profitPaise: 22_200, piecesWithoutCost: 4, revenuePaise: 590_000 });
    expect(both.marginPct).toBeCloseTo(22.2, 5); // not thinner because of the pieces nobody knows the cost of
  });

  it('marks a marketplace whose fees are not known, but not a sale without a marketplace', () => {
    const got = run([
      order({ platformId: 'nykaa' }),
      order({ platformId: 'direct' }),
      order({ platformId: 'shopify' }),
    ]);
    expect(got.marketplaces.map(m => [m.platformId, m.missing, m.feesPaise, m.profitPaise])).toEqual([
      ['nykaa', ['commission', 'shipping'], 0, 40_000],
      ['direct', [], 0, 40_000],
      ['shopify', [], 0, 40_000],
    ]);
    expect(got.piecesWithoutFees).toBe(1);
  });

  it('counts days in India and gives one point for each', () => {
    const { days, from, to } = lastDays(7, new Date('2026-12-30T19:00:00Z')); // already the 31st in India
    expect([days[0], days[6], from.toISOString(), to.toISOString()]).toEqual([
      '2026-12-25',
      '2026-12-31',
      '2026-12-24T18:30:00.000Z',
      '2026-12-31T18:29:59.999Z',
    ]);
    const got = run([
      order({ orderedAt: new Date('2026-12-28T18:29:00Z') }),
      order({ orderedAt: new Date('2026-12-28T18:31:00Z') }),
    ]);
    expect(got.daily).toHaveLength(7);
    expect(got.daily.filter(d => d.orders).map(d => [d.day, d.orders, d.revenuePaise, d.profitPaise])).toEqual([
      ['2026-12-28', 1, 118_000, 22_200],
      ['2026-12-29', 1, 118_000, 22_200],
    ]);
    expect(got.ordersToday).toBe(0);
  });

  it('gives the 10 SKUs that sold for the most', () => {
    const items = Array.from({ length: 12 }, (_, i) => item({ sku: `S${i}`, pricePaise: 10_000 * (i + 1) }));
    expect(run([order({ items })]).topSkus.map(s => s.sku)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map(i => `S${i}`));
  });

  it('needs little time for 10,000 orders of 10,000 SKUs (about 20 ms on a fast computer)', () => {
    const orders = Array.from({ length: 10_000 }, (_, i) => order({ items: [item({ sku: `S${i}` })] }));
    run(orders);
    const start = performance.now();
    expect(run(orders).profitPaise).toBe(222_000_000);
    const took = performance.now() - start;
    if (process.env.SHOW_TIMES) process.stdout.write(`profit of 10,000 orders: ${took.toFixed(1)} ms\n`);
    expect(took).toBeLessThan(300);
  });
});

describe('SellerAnalyticsService (SQLite)', () => {
  let ds: DataSource;
  let service: SellerAnalyticsService;
  let count = 0;

  const save = (over: Partial<SellerOrder>) =>
    ds.getRepository(SellerOrder).insert({
      ...order(over),
      businessId: 'biz-a',
      orderId: `OD${count++}`,
      dispatchBy: NOW,
      settlements: [],
      ...over,
    });

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SellerJob,
        SellerListing,
        SellerOrder,
        SellerPlatform,
        SellerProduct,
        SellerProfile,
        SellerSettings,
        SellerSku,
      ],
      synchronize: true,
    }).initialize();
    await ds.getRepository(SellerPlatform).insert(SEED_PLATFORMS);
    await ds.getRepository(SellerPlatform).update({ id: 'flipkart' }, { feeRules: FLIPKART.feeRules });
    const audit = { logInfo: jest.fn() } as unknown as AuditService;
    service = new SellerAnalyticsService(
      ds.getRepository(SellerOrder),
      ds.getRepository(SellerListing),
      ds.getRepository(SellerJob),
      ds.getRepository(SellerPlatform),
      new SellerCatalogReader(ds.getRepository(SellerProduct), ds.getRepository(SellerSku)),
      new SellerSettingsService(ds.getRepository(SellerSettings), ds.getRepository(SellerPlatform), audit),
      new SellerProfileService(ds.getRepository(SellerProfile), audit),
      { count: () => Promise.resolve(3) } as never,
    );
  });
  afterEach(() => ds.destroy());

  it('reads only the days asked for and only this business', async () => {
    await save({});
    await save({ orderedAt: new Date('2026-12-24T18:00:00Z') }); // the 24th in India: yesterday is day 6 of 7
    await save({ orderedAt: new Date('2026-12-23T18:29:00Z') }); // the 23rd: outside
    await save({ businessId: 'biz-b' });
    await ds.getRepository(SellerListing).insert([
      { businessId: 'biz-a', platformId: 'flipkart', skuId: 'x', status: 'live' },
      { businessId: 'biz-a', platformId: 'meesho', skuId: 'x', status: 'draft' },
      { businessId: 'biz-b', platformId: 'flipkart', skuId: 'y', status: 'live' },
    ]);
    await ds.getRepository(SellerJob).insert([
      { businessId: 'biz-a', connectionId: 'c', type: 'push_stock', payload: {}, status: 'dead', nextRunAt: NOW },
      { businessId: 'biz-a', connectionId: 'c', type: 'push_stock', payload: {}, status: 'done', nextRunAt: NOW },
    ]);
    const got = await service.analytics('biz-a', 7, NOW);
    expect(got).toMatchObject({
      days: 7,
      from: '2026-12-24',
      to: '2026-12-30',
      orders: 2,
      liveListings: 1,
      stockOuts: 3,
      failedSyncs: 1,
      marketplaces: [{ platformId: 'flipkart', name: 'Flipkart', orders: 2, profitPaise: 44_400 }],
    });
    expect((await service.analytics('biz-a', 30, NOW)).orders).toBe(3);
    expect((await service.analytics('biz-c', 90, NOW)).profitPaise).toBeNull();
  });

  it('uses the cost price filled in after the order came, but never changes one that was known', async () => {
    const productId = (
      await ds.getRepository(SellerProduct).insert({ businessId: 'biz-a', name: 'Shirt', gstRate: 18, images: [] })
    ).identifiers[0].id as string;
    const skuId = (
      await ds.getRepository(SellerSku).insert({ businessId: 'biz-a', productId, sku: 'S1', costPaise: 50_000 })
    ).identifiers[0].id as string;
    await save({ items: [item({ skuId, costPaise: null, gstRate: null })] });
    await save({ items: [item({ skuId })] });
    expect((await service.analytics('biz-a', 7, NOW)).profitPaise).toBe(32_200 + 22_200);
  });
});
