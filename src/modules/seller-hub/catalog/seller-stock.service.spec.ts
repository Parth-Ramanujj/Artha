import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import { SellerStockService } from './seller-stock.service';

describe('SellerStockService', () => {
  let ds: DataSource;
  let service: SellerStockService;
  let changed: string[][];
  let depot: string;
  let shirt: string;
  let mug: string;

  const addSku = async (sku: string, stock: number, businessId = 'biz-a') =>
    (await ds.getRepository(SellerSku).insert({ businessId, productId: 'p', sku, stock })).identifiers[0].id as string;
  const stockOf = async (id: string) => (await ds.getRepository(SellerSku).findOneByOrFail({ id })).stock;
  const inDepot = async (skuId: string) =>
    (await ds.getRepository(SellerWarehouseStock).findOneBy({ warehouseId: depot, skuId }))?.qty ?? 0;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerSku, SellerWarehouse, SellerWarehouseStock],
      synchronize: true,
    }).initialize();
    service = new SellerStockService(
      ds.getRepository(SellerSku),
      ds.getRepository(SellerWarehouse),
      ds.getRepository(SellerWarehouseStock),
    );
    changed = [];
    service.changed.subscribe(({ skuIds }) => changed.push(skuIds));
    depot = (await ds.getRepository(SellerWarehouse).insert({ businessId: 'biz-a', name: 'Depot' })).identifiers[0]
      .id as string;
    shirt = await addSku('SHIRT', 10);
    mug = await addSku('MUG', 1);
  });
  afterEach(() => ds.destroy());

  it('counts one warehouse without touching the others, and says what changed', async () => {
    await service.set('biz-a', [{ skuId: shirt, qty: 4 }], depot);
    expect([await stockOf(shirt), await inDepot(shirt)]).toEqual([14, 4]);
    await service.set('biz-a', [{ skuId: shirt, qty: 3 }]); // the main one
    expect([await stockOf(shirt), await inDepot(shirt)]).toEqual([7, 4]);
    await service.set('biz-a', [{ skuId: shirt, qty: 3 }]); // the same again
    expect(changed).toEqual([[shirt], [shirt]]);
  });

  it('refuses a SKU or warehouse of another business, and half pieces, and then changes nothing', async () => {
    const other = await addSku('SHIRT', 5, 'biz-b');
    await expect(
      service.set('biz-a', [
        { skuId: shirt, qty: 1 },
        { skuId: other, qty: 1 },
      ]),
    ).rejects.toThrow('SKU not found');
    await expect(service.set('biz-b', [{ skuId: other, qty: 1 }], depot)).rejects.toThrow('Warehouse not found');
    await expect(service.set('biz-a', [{ skuId: shirt, qty: 1.5 }])).rejects.toThrow('whole number');
    expect([await stockOf(shirt), await stockOf(other), changed]).toEqual([10, 5, []]);
  });

  it('takes from one place that has all, else from several, and never more than there is', async () => {
    await service.set('biz-a', [{ skuId: shirt, qty: 5 }], depot); // 10 here, 5 there
    expect(await service.take('biz-a', [{ skuId: shirt, qty: 2 }])).toEqual([[{ warehouseId: null, qty: 2 }]]);
    await service.set('biz-a', [{ skuId: shirt, qty: 1 }]); // 1 here, 5 there
    expect(
      await service.take('biz-a', [
        { skuId: shirt, qty: 3 },
        { skuId: shirt, qty: 9 },
        { skuId: 'unknown', qty: 1 },
      ]),
    ).toEqual([
      [{ warehouseId: depot, qty: 3 }],
      [
        { warehouseId: null, qty: 1 },
        { warehouseId: depot, qty: 2 },
      ],
      [],
    ]);
    expect([await stockOf(shirt), await inDepot(shirt)]).toEqual([0, 0]);
  });

  it('does not sell the last piece twice when two orders come at once', async () => {
    const both = await Promise.all([1, 2].map(() => service.take('biz-a', [{ skuId: mug, qty: 1 }])));
    expect(both.flat(2)).toEqual([{ warehouseId: null, qty: 1 }]);
    expect(await stockOf(mug)).toBe(0);
  });

  it('gives back to where it came from, or to the main warehouse when that one is gone', async () => {
    await service.set('biz-a', [{ skuId: mug, qty: 6 }], depot);
    const [taken] = await service.take('biz-a', [{ skuId: mug, qty: 5 }]);
    await service.giveBack('biz-a', [{ skuId: mug, taken }]);
    expect([await stockOf(mug), await inDepot(mug)]).toEqual([7, 6]);
    await service.giveBack('biz-a', [{ skuId: mug, taken: [{ warehouseId: 'deleted', qty: 2 }] }]);
    expect([await stockOf(mug), await inDepot(mug)]).toEqual([9, 6]);
  });

  it('moves the pieces of a deleted warehouse to the main one, and leaves none behind when they are being counted', async () => {
    await service.set('biz-a', [{ skuId: shirt, qty: 4 }], depot);
    await expect(service.removeWarehouse('biz-b', depot)).rejects.toThrow('Warehouse not found');
    expect(await inDepot(shirt)).toBe(4);

    const count = (qty: number) => service.set('biz-a', [{ skuId: mug, qty }], depot);
    const [, removed, late] = await Promise.allSettled([count(6), service.removeWarehouse('biz-a', depot), count(3)]);
    expect(removed).toMatchObject({ value: { movedToMain: 10 } });
    expect(late).toMatchObject({ reason: { message: 'Warehouse not found' } });
    expect(await ds.getRepository(SellerWarehouseStock).count()).toBe(0);
    expect([await stockOf(shirt), await stockOf(mug)]).toEqual([14, 7]);
  });

  it('counts and takes 5,000 SKUs that are in several warehouses in a few seconds', async () => {
    const skus = Array.from({ length: 5000 }, (_, i) => ({
      id: randomUUID(),
      businessId: 'biz-a',
      productId: 'p',
      sku: `S${i}`,
    }));
    for (let i = 0; i < skus.length; i += 500) await ds.getRepository(SellerSku).insert(skus.slice(i, i + 500));
    const each = (qty: number) => skus.map(s => ({ skuId: s.id, qty }));
    const places = [depot];
    for (const name of ['B', 'C', 'D'])
      places.push(
        (await ds.getRepository(SellerWarehouse).insert({ businessId: 'biz-a', name })).identifiers[0].id as string,
      );
    const insert = jest.spyOn(ds.getRepository(SellerWarehouseStock), 'insert');
    for (const place of places) await service.set('biz-a', each(2), place);
    expect(insert.mock.calls.length).toBeLessThan(100); // not one statement for each SKU
    const start = performance.now();
    await service.take('biz-a', each(1));
    expect(performance.now() - start).toBeLessThan(1500);
    expect(await stockOf(skus[4999].id)).toBe(7);
  }, 30_000);

  it('takes 5,000 lines in well under a second', async () => {
    const start = performance.now();
    await service.take(
      'biz-a',
      Array.from({ length: 5000 }, (_, i) => ({ skuId: i % 2 ? shirt : mug, qty: 1 })),
    );
    expect(performance.now() - start).toBeLessThan(500);
  });
});
