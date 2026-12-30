import { DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { DEFAULT_PRICING, SellerSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SEED_PLATFORMS } from '../seller-platforms';
import type { FeeRule } from '../seller-rules';
import { SellerPricesService } from './seller-prices.service';
import { SellerSettingsService } from './seller-settings.service';

describe('Prices and their settings (SQLite)', () => {
  let ds: DataSource;
  let prices: SellerPricesService;
  let settings: SellerSettingsService;
  const logInfo = jest.fn();

  /** Commission 10% and shipping ₹60, as in the worked example. */
  const FEES: FeeRule[] = [
    { kind: 'referral', value: 10 },
    { kind: 'shipping', value: 6000 },
  ];

  const addSku = async (sku: string, over: Partial<SellerSku> & { product?: Partial<SellerProduct> } = {}) => {
    const { product, businessId = 'biz-a', ...rest } = over;
    const productId = (
      await ds
        .getRepository(SellerProduct)
        .insert({ businessId, name: `Shirt ${sku}`, gstRate: 18, images: [], ...product })
    ).identifiers[0].id as string;
    return (
      await ds
        .getRepository(SellerSku)
        .insert({ businessId, productId, sku, pricePaise: 118_000, mrpPaise: 150_000, costPaise: 60_000, ...rest })
    ).identifiers[0].id as string;
  };
  const listings = () => ds.getRepository(SellerListing);
  /** Many SKUs, each with a product of its own; SQLite inserts at most about 900 rows at once. */
  const addMany = async (count: number) => {
    const skuIds: string[] = [];
    for (let i = 0; i < count; i += 500) {
      const products = Array.from({ length: 500 }, (_, n) => ({
        name: `P${i + n}`,
        businessId: 'biz-a',
        gstRate: 5,
        images: [],
      }));
      const made = await ds.getRepository(SellerProduct).insert(products);
      const skus = made.identifiers.map((p, n) => ({
        businessId: 'biz-a',
        productId: p.id as string,
        sku: `S${i + n}`,
        mrpPaise: 100_000,
        pricePaise: 50_000,
        costPaise: 20_000,
      }));
      skuIds.push(...(await ds.getRepository(SellerSku).insert(skus)).identifiers.map(s => s.id as string));
    }
    return skuIds;
  };

  beforeEach(async () => {
    logInfo.mockReset();
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerListing, SellerPlatform, SellerProduct, SellerSettings, SellerSku],
      synchronize: true,
    }).initialize();
    await ds
      .getRepository(SellerPlatform)
      .insert(SEED_PLATFORMS.map((p, i) => ({ ...p, isActive: true, sortOrder: i })));
    await ds.getRepository(SellerPlatform).update({ id: 'flipkart' }, { feeRules: FEES });
    await ds.getRepository(SellerPlatform).update({ id: 'myntra' }, { feeRules: [{ kind: 'referral', value: 1 }] });
    await ds
      .getRepository(SellerPlatform)
      .update({ id: 'etsy' }, { feeRules: [{ kind: 'referral', value: 20 }, FEES[1]], gstOnFeesPct: 18 });
    settings = new SellerSettingsService(ds.getRepository(SellerSettings), ds.getRepository(SellerPlatform), {
      logInfo,
    } as unknown as AuditService);
    prices = new SellerPricesService(
      ds.getRepository(SellerSku),
      listings(),
      ds.getRepository(SellerPlatform),
      new SellerCatalogReader(ds.getRepository(SellerProduct), ds.getRepository(SellerSku)),
      settings,
    );
  });
  afterEach(() => ds.destroy());

  describe('settings', () => {
    it('starts with the usual values, and one save leaves the rest and other businesses alone', async () => {
      expect(await settings.pricing('biz-a')).toEqual(DEFAULT_PRICING);
      await settings.savePricing('biz-a', { targetMarginPct: 30 });
      await settings.savePricing('biz-a', { claimFeeGst: false, multipliers: { flipkart: 1.1, etsy: 1 } });
      expect(await settings.pricing('biz-a')).toEqual({
        ...DEFAULT_PRICING,
        targetMarginPct: 30,
        claimFeeGst: false,
        multipliers: { flipkart: 1.1 },
      });
      expect(await settings.pricing('biz-b')).toEqual(DEFAULT_PRICING);
      // Only what differs is stored, so a later change of a usual value reaches this business too.
      expect((await ds.getRepository(SellerSettings).findOneByOrFail({ businessId: 'biz-a' })).pricing).toEqual({
        targetMarginPct: 30,
        claimFeeGst: false,
        multipliers: { flipkart: 1.1 },
      });
    });

    it('refuses an unknown marketplace, a multiple outside 0.1 to 10, and a minimum above the target', async () => {
      const wrong: Record<string, number>[] = [
        { nowhere: 1.2 },
        { flipkart: 0.05 },
        { flipkart: 11 },
        { flipkart: '2' as never },
      ];
      for (const multipliers of wrong)
        await expect(settings.savePricing('biz-a', { multipliers })).rejects.toThrow(/marketplace|0.1 to 10/);
      await expect(settings.savePricing('biz-a', { minMarginPct: 25 })).rejects.toThrow('more than the target');
      expect(await ds.getRepository(SellerSettings).count()).toBe(0);
    });

    it('keeps both of two saves at the same moment', async () => {
      await Promise.all([
        settings.savePricing('biz-a', { targetMarginPct: 30 }),
        settings.savePricing('biz-a', { tcsPct: 1 }),
      ]);
      expect(await settings.pricing('biz-a')).toEqual({ ...DEFAULT_PRICING, targetMarginPct: 30, tcsPct: 1 });
    });

    it('logs the values before and after, and nothing when nothing changed', async () => {
      await settings.savePricing('biz-a', { tcsPct: 1 });
      await settings.savePricing('biz-a', { tcsPct: 1 });
      expect(logInfo).toHaveBeenCalledTimes(1);
      expect(logInfo.mock.calls[0]).toMatchObject([
        'seller_data_changed',
        {
          businessId: 'biz-a',
          metadata: { record: 'settings', before: { pricing: { tcsPct: 0.5 } }, after: { pricing: { tcsPct: 1 } } },
        },
      ]);
    });

    it('keeps one row when two saves come first at the same moment', async () => {
      await Promise.all([
        settings.write('biz-a', { telegramChatId: '1' }),
        settings.write('biz-a', { alertEmail: 'a@b.in' }),
      ]);
      expect(await ds.getRepository(SellerSettings).findBy({})).toMatchObject([
        { telegramChatId: '1', alertEmail: 'a@b.in' },
      ]);
    });
  });

  describe('table', () => {
    const cell = async (platformId: string, businessId = 'biz-a') =>
      (await prices.table(businessId, { platformIds: platformId })).items[0].cells[0];

    it('gives the worked example: payout 963.78, profit 222.00, margin 22.20%, or 189.96 without claiming the GST', async () => {
      await addSku('S1');
      const { payout } = await cell('flipkart');
      expect(payout).toMatchObject({
        priceWithoutGst: 100_000,
        feesTotal: 17_800,
        feeGst: 3204,
        tcs: 500,
        tds: 118,
        payout: 96_378,
        profit: 22_200,
        missing: [],
      });
      expect(payout!.fees.map(f => [f.kind, f.paise])).toEqual([
        ['referral', 11_800],
        ['shipping', 6000],
      ]);
      expect(payout!.marginPct).toBeCloseTo(22.2, 5);
      await settings.savePricing('biz-a', { claimFeeGst: false });
      expect((await cell('flipkart')).payout!.profit).toBe(18_996);
    });

    it('never calls a marketplace with an unknown fee the best, and shows no margin without a cost price', async () => {
      await addSku('S1');
      await addSku('S2', { costPaise: null });
      const { items } = await prices.table('biz-a', { platformIds: 'myntra,flipkart,etsy' });
      expect(items[0].best).toBe('flipkart');
      const myntra = items[0].cells.find(c => c.platformId === 'myntra')!;
      expect(myntra.payout!.marginPct).toBeGreaterThan(22.2); // it looks better, but its shipping is not known
      expect([myntra.payout!.missing, myntra.suggestion]).toEqual([['shipping'], null]);
      expect(items[1].best).toBeNull();
      expect(items[1].cells.map(c => [c.payout!.profit, c.payout!.marginPct, c.suggestion])).toEqual(
        Array(3).fill([null, null, null]),
      );
    });

    it("uses the marketplace's own price, else the catalog price times its multiple", async () => {
      const id = await addSku('S1');
      await settings.savePricing('biz-a', { multipliers: { flipkart: 1.1 } });
      expect(await cell('flipkart')).toMatchObject({ pricePaise: 129_900, ownPrice: false });
      await prices.apply('biz-a', [{ skuId: id, platformId: 'flipkart', pricePaise: 99_900 }]);
      expect(await cell('flipkart')).toMatchObject({ pricePaise: 99_900, ownPrice: true });
    });

    it('finds by SKU or name, 50 on a page, without archived products and other businesses', async () => {
      for (let i = 0; i < 53; i++) await addSku(`A-${String(i).padStart(2, '0')}`);
      await addSku('OLD', { product: { status: 'archived' } });
      await addSku('B_1', { product: { name: 'Mug 100%' } });
      await addSku('OTHER', { businessId: 'biz-b' });
      const table = (search?: string, page?: number) => prices.table('biz-a', { platformIds: 'etsy', search, page });
      expect(await table()).toMatchObject({ total: 54, page: 1 });
      expect((await table(undefined, 2)).items.map(i => i.sku)).toEqual(['A-49', 'A-50', 'A-51', 'A-52']);
      expect((await table('a-0')).total).toBe(10);
      expect((await table('MUG 100%')).items.map(i => i.sku)).toEqual(['B_1']);
      expect((await table('b_')).total).toBe(1); // "_" is not "any letter"
      await expect(prices.table('biz-a', { platformIds: 'etsy,nowhere' })).rejects.toThrow('Marketplace not found');
    });
  });

  describe('apply', () => {
    it('saves what can be used, and says why not for the others', async () => {
      const [a, b, noGst] = [await addSku('A'), await addSku('B'), await addSku('C', { product: { gstRate: null } })];
      const result = await prices.apply('biz-a', [
        { skuId: a, platformId: 'flipkart', pricePaise: 150_000 },
        { skuId: b, platformId: 'flipkart', pricePaise: 150_001 },
        { skuId: b, platformId: 'myntra', pricePaise: 100_000 },
        { skuId: noGst, platformId: 'flipkart', pricePaise: 100_000 },
      ]);
      expect(result).toEqual({
        saved: 1,
        refused: [
          { skuId: b, platformId: 'flipkart', reason: 'The price is above the MRP' },
          {
            skuId: b,
            platformId: 'myntra',
            reason: 'The fees of Myntra are not complete, so the profit is unknown',
          },
          { skuId: noGst, platformId: 'flipkart', reason: 'Fill in the GST % of the product first' },
        ],
      });
      expect(await listings().find()).toMatchObject([
        { skuId: a, platformId: 'flipkart', status: 'draft', pricePaise: 150_000 },
      ]);
    });

    it('changes only the price of a listing, and null goes back to the catalog price', async () => {
      const id = await addSku('A');
      await listings().insert({
        businessId: 'biz-a',
        platformId: 'flipkart',
        skuId: id,
        status: 'live',
        title: 'My title',
      });
      const before = await listings().findOneByOrFail({});
      const apply = (pricePaise: number | null) =>
        prices.apply('biz-a', [{ skuId: id, platformId: 'flipkart', pricePaise }]);
      await apply(99_900);
      const { updatedAt: _then, ...same } = before;
      expect(await listings().find()).toMatchObject([{ ...same, pricePaise: 99_900 }]);
      expect(await apply(null)).toEqual({ saved: 1, refused: [] });
      expect(await listings().find()).toMatchObject([{ ...same, pricePaise: null }]);
      // Going back where there is no listing yet makes none.
      await prices.apply('biz-a', [{ skuId: id, platformId: 'etsy', pricePaise: null }]);
      expect(await listings().count()).toBe(1);
    });

    it("answers 404 for another business's SKU and an unknown marketplace, and then saves nothing", async () => {
      const [mine, other] = [await addSku('A'), await addSku('A', { businessId: 'biz-b' })];
      const good = { skuId: mine, platformId: 'flipkart', pricePaise: 99_900 };
      await expect(prices.apply('biz-a', [good, { ...good, skuId: other }])).rejects.toThrow('SKU not found');
      await expect(prices.apply('biz-a', [good, { ...good, platformId: 'nowhere' }])).rejects.toThrow(
        'Marketplace not found',
      );
      expect(await listings().count()).toBe(0);
    });

    it('takes 5,000 at once, and the last one of a pair sent twice', async () => {
      const skuIds = await addMany(1000);
      const items = [1, 2, 3, 4, 5].flatMap(n =>
        skuIds.map(skuId => ({ skuId, platformId: n % 2 ? 'flipkart' : 'etsy', pricePaise: n * 10_000 })),
      );
      const start = performance.now();
      expect(await prices.apply('biz-a', items)).toEqual({ saved: 2000, refused: [] });
      expect(performance.now() - start).toBeLessThan(3000);
      expect(await listings().countBy({ platformId: 'flipkart', pricePaise: 50_000 })).toBe(1000);
      expect(await listings().countBy({ platformId: 'etsy', pricePaise: 40_000 })).toBe(1000);
    });

    it('shows a page of 10,000 SKUs on all 14 marketplaces in well under a second', async () => {
      await addMany(10_000);
      const start = performance.now();
      const { total, items } = await prices.table('biz-a', { page: 100 });
      expect(performance.now() - start).toBeLessThan(1500);
      expect([total, items.length, items[0].cells.length]).toEqual([10_000, 50, 14]);
    });
  });
});
