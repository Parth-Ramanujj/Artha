import { DataSource, In } from 'typeorm';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerTickService } from '../seller-tick.service';
import { SellerAlertsService } from './seller-alerts.service';
import { SellerStockOutService } from './seller-stock-out.service';

const MORNING = new Date('2026-12-30T05:00:00Z');
const EVENING = new Date('2026-12-30T18:29:00Z');
/** Half past midnight in India, still the 30th in UTC. */
const NEXT_DAY = new Date('2026-12-30T19:00:00Z');

describe('SellerStockOutService (SQLite)', () => {
  let ds: DataSource;
  let service: SellerStockOutService;
  let suspended: string[];
  let ended: string[];
  let products: Record<string, string>;

  /** `count` SKUs, listed on two marketplaces unless `status` says otherwise. */
  const add = async (
    prefix: string,
    count: number,
    over: { businessId?: string; stock?: number; status?: SellerListing['status']; product?: string } = {},
  ) => {
    const { businessId = 'biz-a', stock = 0, status = 'live', product = businessId } = over;
    const ids: string[] = [];
    for (let i = 0; i < count; i += 400) {
      const n = Math.min(400, count - i);
      const skus = Array.from({ length: n }, (_, k) => ({
        businessId,
        productId: products[product],
        sku: `${prefix}${i + k}`,
        stock,
      }));
      const made = (await ds.getRepository(SellerSku).insert(skus)).identifiers.map(s => s.id as string);
      for (const platformId of ['flipkart', 'meesho'])
        await ds.getRepository(SellerListing).insert(made.map(skuId => ({ businessId, platformId, skuId, status })));
      ids.push(...made);
    }
    return ids;
  };
  const texts = async (businessId = 'biz-a') =>
    (await ds.getRepository(SellerAlert).findBy({ businessId })).map(a => a.text).sort();
  const make = () =>
    new SellerStockOutService(
      ds.getRepository(SellerSku),
      new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never),
      { suspendedIds: () => Promise.resolve(suspended) } as never,
      new SellerTickService(),
      { planEnded: (id: string) => Promise.resolve(ended.includes(id)) } as never,
    );
  const OUT = 'is out of stock but still listed on a marketplace';

  beforeEach(async () => {
    [suspended, ended] = [[], []];
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerAlert, SellerListing, SellerProduct, SellerSku],
      synchronize: true,
    }).initialize();
    products = {};
    for (const name of ['biz-a', 'biz-b', 'archived'])
      products[name] = (
        await ds.getRepository(SellerProduct).insert({
          businessId: name === 'archived' ? 'biz-a' : name,
          name,
          images: [],
          status: name === 'archived' ? 'archived' : 'active',
        })
      ).identifiers[0].id as string;
    service = make();
  });
  afterEach(() => ds.destroy());

  it('says it once a day for a listed SKU, also when it is on two marketplaces; the day is the Indian one', async () => {
    const [id] = await add('S', 1);
    await add('SENT', 1, { status: 'submitted' });
    await add('DRAFT', 1, { status: 'draft' });
    await add('FULL', 1, { stock: 1 });
    await add('OLD', 1, { product: 'archived' });
    await service.check(MORNING);
    expect(await texts()).toEqual([`S0 ${OUT}`, `SENT0 ${OUT}`]);
    expect(await ds.getRepository(SellerAlert).findOneByOrFail({ text: `S0 ${OUT}` })).toMatchObject({
      dedupeKey: `stock-out:${id}:2026-12-30`,
      link: 'stock?q=S0',
    });
    await make().check(EVENING);
    expect(await texts()).toHaveLength(2);
    await service.check(NEXT_DAY);
    expect(await texts()).toHaveLength(4);
    expect([await service.count('biz-a'), await service.count('biz-b')]).toEqual([2, 0]);
  });

  it('gives a link that fits its column, also for a long SKU in Gujarati', async () => {
    await add('ક'.repeat(40), 1);
    await service.check(MORNING);
    expect(await ds.getRepository(SellerAlert).find()).toMatchObject([{ link: 'stock?issue=out' }]);
  });

  it('puts more than 20 at once in one alert, and does not repeat them when some are filled up', async () => {
    const ids = await add('S', 21);
    await service.check(MORNING);
    expect(await texts()).toEqual(['21 SKUs are out of stock but still listed on a marketplace']);
    await make().check(MORNING); // the server started again
    expect(await texts()).toHaveLength(1);

    await ds.getRepository(SellerSku).update({ id: In(ids.slice(0, 10)) }, { stock: 5 });
    await add('NEW', 1);
    await service.check(MORNING);
    expect(await texts()).toEqual(['21 SKUs are out of stock but still listed on a marketplace', `NEW0 ${OUT}`]);
  });

  it('leaves out suspended businesses and ended plans', async () => {
    await add('A', 1);
    await add('B', 1, { businessId: 'biz-b' });
    suspended = ['biz-a'];
    ended = ['biz-b'];
    await service.check(MORNING);
    expect([await texts(), await texts('biz-b')]).toEqual([[], []]);
    [suspended, ended] = [[], []];
    await service.check(MORNING);
    expect([await texts(), await texts('biz-b')]).toEqual([[`A0 ${OUT}`], [`B0 ${OUT}`]]);
  });

  it('checks 10,000 SKUs on two marketplaces in well under a second', async () => {
    await add('FULL', 9000, { stock: 3 });
    await add('OUT', 1000);
    await service.check(MORNING);
    const start = performance.now();
    await service.check(MORNING);
    expect(performance.now() - start).toBeLessThan(500);
    expect(await texts()).toEqual(['1000 SKUs are out of stock but still listed on a marketplace']);
  });
});
