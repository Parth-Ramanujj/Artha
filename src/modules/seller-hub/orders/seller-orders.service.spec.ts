import { Subject } from 'rxjs';
import { DataSource, Repository } from 'typeorm';
import { parseOrder } from '../../commerce/shopify.api';
import type { ShopifyService } from '../../commerce/shopify.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerStockService } from '../catalog/seller-stock.service';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerInvoiceCounter, SellerOrder } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import { SellerSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SEED_PLATFORMS } from '../seller-platforms';
import type { SellerTickService } from '../seller-tick.service';
import type { IncomingOrder } from './incoming-order';
import { OrderDispatchService } from './order-dispatch.service';
import { SellerOrderDocumentsService } from './seller-order-documents.service';
import { SellerOrdersService } from './seller-orders.service';
import { SellerSettlementsService } from './seller-settlements.service';
import { ShopifyOrdersService } from './shopify-orders.service';

const A = 'biz-a';
const B = 'biz-b';
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const ADDRESS = { line1: '1 Ring Road', city: 'Ahmedabad', state: 'Gujarat', pincode: '380001' };
/** Every rule a payout needs: 10% and ₹60 for shipping, as in worked example 4. */
const FEES = [
  { kind: 'referral', value: 10 },
  { kind: 'shipping', value: 6000 },
] as SellerPlatform['feeRules'];

describe('seller orders (SQLite)', () => {
  let ds: DataSource;
  let orders: Repository<SellerOrder>;
  let service: SellerOrdersService;
  let documents: SellerOrderDocumentsService;
  let settlements: SellerSettlementsService;
  let dispatch: OrderDispatchService;
  let stock: SellerStockService;
  let suspendedIds: jest.Mock;
  let planEnded: jest.Mock;

  const order = (orderId: string, over: Partial<IncomingOrder> = {}): IncomingOrder => ({
    orderId,
    status: 'new',
    orderedAt: ago(1),
    items: [{ sku: 'SHIRT', qty: 2, pricePaise: 118_000 }],
    ...over,
  });
  const find = (orderId: string, businessId = A) => orders.findOneByOrFail({ businessId, orderId });
  const stockOf = async (sku: string, businessId = A) =>
    (await ds.getRepository(SellerSku).findOneByOrFail({ businessId, sku })).stock;
  const alerts = async (businessId = A) =>
    (await ds.getRepository(SellerAlert).find({ where: { businessId }, order: { dedupeKey: 'ASC' } })).map(a => [
      a.dedupeKey.split(':')[0],
      a.level,
      a.link,
    ]);
  const ingest = (list: IncomingOrder[], from = {}) => service.ingest(A, 'flipkart', list, from);
  const csv = (...lines: string[]) => ({ name: 'file.csv', data: Buffer.from(lines.join('\n')) });

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SellerAlert,
        SellerInvoiceCounter,
        SellerOrder,
        SellerPlatform,
        SellerProduct,
        SellerProfile,
        SellerSettings,
        SellerSku,
        SellerWarehouse,
        SellerWarehouseStock,
      ],
      synchronize: true,
    }).initialize();
    orders = ds.getRepository(SellerOrder);
    const [skus, products, platforms, profiles] = [
      ds.getRepository(SellerSku),
      ds.getRepository(SellerProduct),
      ds.getRepository(SellerPlatform),
      ds.getRepository(SellerProfile),
    ];
    await platforms.insert(SEED_PLATFORMS.map(p => ({ ...p, isActive: true })));
    await platforms.update({ id: 'flipkart' }, { feeRules: FEES });
    for (const businessId of [A, B]) {
      const product = { businessId, images: [], category: 'Fashion', weightG: 300 };
      await products.insert([
        { ...product, id: `${businessId}-shirt`, name: 'Cotton shirt', hsn: '6205', gstRate: 18 },
        { ...product, id: `${businessId}-mug`, name: 'Mug' },
      ]);
      await skus.insert([
        {
          businessId,
          productId: `${businessId}-shirt`,
          sku: 'SHIRT',
          color: 'Blue',
          size: 'M',
          stock: 10,
          costPaise: 60_000,
          pricePaise: 118_000,
        },
        { businessId, productId: `${businessId}-mug`, sku: 'MUG', stock: 1 },
      ]);
    }
    await profiles.insert({ businessId: A, addresses: [{ kind: 'pickup', ...ADDRESS }] });

    const reader = new SellerCatalogReader(products, skus);
    stock = new SellerStockService(skus, ds.getRepository(SellerWarehouse), ds.getRepository(SellerWarehouseStock));
    const settings = new SellerSettingsService(ds.getRepository(SellerSettings), platforms, {} as never);
    const alertService = new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never);
    service = new SellerOrdersService(orders, platforms, profiles, reader, stock, settings, alertService);
    documents = new SellerOrderDocumentsService(
      orders,
      profiles,
      ds.getRepository(SellerInvoiceCounter),
      reader,
      service,
    );
    settlements = new SellerSettlementsService(orders, platforms, service, settings, alertService);
    suspendedIds = jest.fn().mockResolvedValue([]);
    planEnded = jest.fn().mockResolvedValue(false);
    dispatch = new OrderDispatchService(
      orders,
      platforms,
      alertService,
      { add: jest.fn() } as unknown as SellerTickService,
      { suspendedIds } as never,
      { planEnded } as never,
    );
  });
  afterEach(() => ds.destroy());

  describe('arrival', () => {
    it('takes stock, copies the catalog, freezes the payout and tells the seller once (check 2)', async () => {
      const incoming = order('OD1', { buyerState: 'IN-MH', buyerPincode: '400 001' });
      expect(await ingest([incoming])).toEqual({ created: 1, updated: 0, unknownSkus: [] });
      expect(await ingest([incoming])).toEqual({ created: 0, updated: 0, unknownSkus: [] });
      const saved = await find('OD1');
      expect(await stockOf('SHIRT')).toBe(8);
      expect(await stockOf('SHIRT', B)).toBe(10);
      expect(saved).toMatchObject({
        status: 'new',
        totalPaise: 236_000,
        expectedPayoutPaise: 192_756, // 2 × ₹963.78 of worked example 4
        buyerState: 'Maharashtra',
        buyerPincode: '400001',
        settlements: [],
        items: [
          {
            sku: 'SHIRT',
            name: 'Cotton shirt (Blue, M)',
            hsn: '6205',
            gstRate: 18,
            costPaise: 60_000,
            taken: [{ warehouseId: null, qty: 2 }],
          },
        ],
      });
      expect(saved.dispatchBy.getTime() - saved.orderedAt.getTime()).toBe(48 * HOUR);
      expect(await alerts()).toEqual([['new-order', 'info', 'orders?q=OD1']]);

      await ds.getRepository(SellerPlatform).update({ id: 'flipkart' }, { feeRules: [] });
      await ds.getRepository(SellerProduct).update({ id: 'biz-a-shirt' }, { hsn: '9999' });
      await ingest([order('OD1', { status: 'packed' })]);
      expect(await find('OD1')).toMatchObject({
        status: 'packed',
        expectedPayoutPaise: 192_756,
        items: [{ hsn: '6205' }],
      });
    });

    it('uses the fee of the zone, and expects nothing when a rule is missing for one item', async () => {
      const fees = [
        FEES[0],
        { kind: 'shipping', value: 3000, zone: 'local' },
        { kind: 'shipping', value: 6000, zone: 'national' },
      ] as SellerPlatform['feeRules'];
      await ds.getRepository(SellerPlatform).update({ id: 'flipkart' }, { feeRules: fees });
      const one = [{ sku: 'SHIRT', qty: 1, pricePaise: 118_000 }];
      await ingest([
        order('near', { items: one, buyerPincode: '380054' }),
        order('far', { items: one, buyerState: 'Goa' }),
        order('nowhere', { items: one }), // the usual zone: national
        order('same-state', { items: one, buyerState: 'Gujarat', buyerPincode: '395003' }), // no rule for regional
        order('no-gst', { items: [...one, { sku: 'MUG', qty: 1, pricePaise: 100 }] }),
      ]);
      const payout = async (id: string) => (await find(id)).expectedPayoutPaise;
      expect(await payout('near')).toBe(99_918); // ₹30 and its GST less in fees
      expect(await payout('far')).toBe(96_378);
      expect(await payout('nowhere')).toBe(96_378);
      expect(await payout('same-state')).toBeNull();
      expect(await payout('no-gst')).toBeNull();
    });

    it('creates an order once when two calls bring it at once, or one call twice', async () => {
      const results = await Promise.all([
        ingest([order('OD1'), order('OD1', { status: 'shipped', awb: 'AWB1' })]),
        ingest([order('OD1')]),
      ]);
      expect(results.map(r => r.created)).toEqual([1, 0]);
      expect(await orders.count()).toBe(1);
      expect(await find('OD1')).toMatchObject({ status: 'shipped', awb: 'AWB1' });
      expect(await stockOf('SHIRT')).toBe(8);
    });

    it('treats an order another server added in the same moment as known, and takes no stock for it', async () => {
      const find = orders.find.bind(orders);
      jest.spyOn(orders, 'find').mockImplementationOnce(async options => {
        const seen = await find(options);
        await orders.insert(rowLike('OD1'));
        return seen;
      });
      expect(await ingest([order('OD1', { awb: 'AWB1' }), order('OD2')])).toMatchObject({ created: 1, updated: 1 });
      expect(await stockOf('SHIRT')).toBe(8); // only OD2
    });

    const rowLike = (orderId: string) => ({
      businessId: A,
      platformId: 'flipkart',
      orderId,
      items: [],
      totalPaise: 0,
      orderedAt: ago(1),
      dispatchBy: ago(-47),
      settlements: [],
    });

    it('takes no stock for ended orders and old history, and keeps orders with an unknown SKU', async () => {
      expect(
        await ingest([
          order('C1', { status: 'cancelled' }),
          order('R1', { status: 'returned' }),
          order('X1', { items: [{ sku: 'NEW-SKU', name: 'Cap', qty: 1, pricePaise: 5000 }] }),
        ]),
      ).toEqual({ created: 3, updated: 0, unknownSkus: ['NEW-SKU'] });
      await ingest([order('OLD', { status: 'delivered', orderedAt: ago(24 * 60) })], { takeStock: false });
      expect(await stockOf('SHIRT')).toBe(10);
      await ingest([order('D1', { status: 'delivered' })]);
      expect(await stockOf('SHIRT')).toBe(8);
      expect((await find('X1')).items[0]).toMatchObject({ skuId: null, name: 'Cap', taken: [] });
      expect(await alerts()).toEqual([
        ['new-order', 'info', 'orders?q=D1'],
        ['new-order', 'info', 'orders?q=X1'],
      ]);
    });

    it('takes the orders out again when the stock cannot be taken, so the next import is whole', async () => {
      jest.spyOn(stock, 'take').mockRejectedValueOnce(new Error('disk full'));
      await expect(ingest([order('OD1')])).rejects.toThrow('disk full');
      expect(await orders.count()).toBe(0);
      expect(await ingest([order('OD1')])).toMatchObject({ created: 1 });
      expect(await stockOf('SHIRT')).toBe(8);
      // The same when the stock was taken but could not be noted on the orders.
      jest.spyOn(stock, 'take').mockImplementationOnce(async (businessId, wants) => {
        const taken = await stock.take(businessId, wants);
        jest.spyOn(orders, 'createQueryBuilder').mockImplementationOnce(() => {
          throw new Error('connection lost');
        });
        return taken;
      });
      await expect(ingest([order('OD2')])).rejects.toThrow('connection lost');
      expect(await orders.count()).toBe(1);
      expect(await stockOf('SHIRT')).toBe(8);
    });

    it('never moves back, never touches ended orders, and fills in what was empty', async () => {
      await ingest([order('OD1', { status: 'packed', buyerName: 'Asha' }), order('OD2'), order('OD3')]);
      const [one, two] = [await find('OD1'), await find('OD2')];
      await service.cancel(A, two.id, true);
      const news = { status: 'accepted', buyerName: 'Someone', buyerState: 'Goa', awb: 'AWB9' } as const;
      expect(await ingest([order('OD1', news), order('OD2', news), order('OD3', { status: null })])).toMatchObject({
        updated: 1,
      });
      expect(await find('OD1')).toMatchObject({
        id: one.id,
        status: 'packed',
        buyerName: 'Asha',
        buyerState: 'Goa',
        awb: 'AWB9',
      });
      expect(await find('OD2')).toMatchObject({ status: 'cancelled', awb: null });
    });

    it('gives stock back for a cancel of an open order, but not for a shipped one or a reported return', async () => {
      await ingest([order('OD1'), order('OD2', { status: 'shipped' }), order('OD3', { status: 'delivered' })]);
      expect(await stockOf('SHIRT')).toBe(4);
      const news = [
        order('OD1', { status: 'cancelled', rawStatus: 'Cancelled' }),
        order('OD2', { status: 'cancelled', rawStatus: 'Cancelled' }),
        order('OD3', { status: 'rto' }),
      ];
      await ingest(news);
      await ingest(news);
      expect(await stockOf('SHIRT')).toBe(6);
      expect(await find('OD1')).toMatchObject({ status: 'cancelled', items: [{ taken: [] }] });
      expect(await find('OD2')).toMatchObject({ status: 'shipped', rawStatus: 'Cancelled' });
      expect(await find('OD3')).toMatchObject({ status: 'rto', returnRecord: null });
      // The seller looks at the parcel and writes down that it is fine.
      const back = { kind: 'rto', reason: 'refused_at_door', condition: 'good' } as const;
      await service.recordReturn(A, (await find('OD3')).id, back, true);
      expect(await stockOf('SHIRT')).toBe(8);
    });

    it('takes 5,000 orders in about half a second (O3)', async () => {
      const many = Array.from({ length: 5000 }, (_, i) =>
        order(`OD${i}`, {
          orderedAt: ago(48),
          status: 'delivered',
          items: [{ sku: i % 2 ? 'SHIRT' : 'MUG', qty: 1, pricePaise: 9900 }],
        }),
      );
      const start = performance.now();
      expect((await ingest(many)).created).toBe(5000);
      const took = performance.now() - start;
      const again = performance.now();
      expect((await ingest(many.map(o => ({ ...o, awb: 'A' })))).updated).toBe(5000);
      const renewed = performance.now() - again;
      if (process.env.SHOW_TIMES)
        process.stdout.write(`5,000 orders: ${took.toFixed(0)} ms, again ${renewed.toFixed(0)} ms\n`);
      expect(took).toBeLessThan(2500);
      expect(renewed).toBeLessThan(2500);
    });
  });

  describe('files', () => {
    const columns = { orderId: 0, sku: 1, qty: 2, price: 3, status: 4 };

    it('imports a file, uses the catalog price where the file has none, and reports bad rows', async () => {
      const file = csv(
        'Order ID,SKU,Qty,Price,Status',
        'F1,SHIRT,1,999,APPROVED',
        'F2,SHIRT,1,,Unknown word',
        'F3,SHIRT,x,1,APPROVED',
      );
      expect(await service.importFile(A, 'meesho', file, columns)).toMatchObject({
        orders: 2,
        created: 2,
        linesWithCatalogPrice: 1,
        errorCount: 1,
        errors: ['Row 4 (order F3): "x" is not a number of pieces'],
      });
      expect(await find('F2')).toMatchObject({ status: 'new', rawStatus: 'Unknown word', totalPaise: 118_000 });
      expect(await service.importFile(A, 'meesho', file, columns)).toMatchObject({ created: 0, updated: 0 });
      await expect(service.importFile(A, 'nope', file, columns)).rejects.toThrow('Marketplace not found');
    });

    it('expects no payout and gives no invoice without a price, until a later file or the catalog has it', async () => {
      await ds.getRepository(SellerProduct).update({ id: 'biz-a-mug' }, { hsn: '6912', gstRate: 18 });
      const file = csv('Order ID,SKU,Qty', 'P1,MUG,1', 'P2,MUG,1');
      const upload = (data = file, more = {}) =>
        service.importFile(A, 'flipkart', data, { orderId: 0, sku: 1, qty: 2, ...more });
      expect(await upload()).toMatchObject({ created: 2, linesWithCatalogPrice: 0 });
      const { id } = await find('P1');
      expect(await find('P1')).toMatchObject({ totalPaise: 0, expectedPayoutPaise: null });
      await service.saveBuyer(A, id, { buyerState: 'Goa' }, true);
      const { invoices, blocked } = await documents.print(A, [id], 'invoice');
      expect([invoices, blocked[0].problems.filter(p => p.includes('price'))]).toEqual([
        [],
        ['The price of MUG is not known. Add it in the catalog, then import this order again.'],
      ]);
      expect((await find('P1')).invoiceNo).toBeNull();

      expect(await upload(csv('Order ID,SKU,Qty,Price', 'P1,MUG,1,1180'), { price: 3 })).toMatchObject({ updated: 1 });
      const full = { totalPaise: 118_000, expectedPayoutPaise: 96_378, items: [{ sku: 'MUG', pricePaise: 118_000 }] };
      expect(await find('P1')).toMatchObject(full);
      await ds.getRepository(SellerSku).update({ businessId: A, sku: 'MUG' }, { pricePaise: 118_000 });
      expect(await upload()).toMatchObject({ updated: 1 });
      expect(await find('P2')).toMatchObject(full);
      // A price that is known never changes.
      await upload(csv('Order ID,SKU,Qty,Price', 'P1,MUG,1,5'), { price: 3 });
      expect(await find('P1')).toMatchObject(full);
      expect(await stockOf('MUG')).toBe(0);
    });
  });

  describe('list', () => {
    beforeEach(async () => {
      await ingest([
        order('OD1', { orderedAt: ago(37), awb: 'AWB_1' }), // 11 hours left
        order('OD2', { orderedAt: ago(35) }), // 13 hours left
        order('OD3', { orderedAt: ago(49), items: [{ sku: 'MUG', qty: 1, pricePaise: 100 }] }), // 1 hour late
        order('OD4', { orderedAt: ago(500), status: 'delivered' }),
      ]);
      await service.ingest(B, 'flipkart', [order('OD1')]);
    });
    const ids = async (query: Parameters<SellerOrdersService['list']>[1]) =>
      (await service.list(A, query, true)).items.map(o => o.orderId);

    it('filters by time left, status, day, marketplace and search, only in the own business', async () => {
      const all = await service.list(A, {}, true);
      expect(all.items.map(o => [o.orderId, o.sla])).toEqual([
        ['OD2', 'ok'],
        ['OD1', 'at_risk'],
        ['OD3', 'breached'],
        ['OD4', null],
      ]);
      expect(all.counts).toMatchObject({
        status: { new: 3, delivered: 1, cancelled: 0 },
        sla: { ok: 1, at_risk: 1, breached: 1 },
      });
      expect(await ids({ sla: 'at_risk' })).toEqual(['OD1']);
      expect(await ids({ sla: 'breached' })).toEqual(['OD3']);
      expect(await ids({ status: 'delivered' })).toEqual(['OD4']);
      expect(await ids({ search: 'awb_1' })).toEqual(['OD1']); // _ is not "any letter"
      expect(await ids({ search: 'ug' })).toEqual(['OD3']); // a part of the SKU
      expect(await ids({ search: 'cotton' })).toEqual([]);
      expect(await ids({ search: 'od4' })).toEqual(['OD4']);
      expect(await ids({ search: 'null' })).toEqual([]);
      expect(await ids({ platformId: 'meesho' })).toEqual([]);
      const day = new Date(ago(500).getTime() + 5.5 * HOUR).toISOString().slice(0, 10);
      expect(await ids({ from: day, to: day })).toEqual(['OD4']);
      expect((await service.list(A, { page: 2, limit: 3 }, true)).items).toHaveLength(1);
    });

    it('shows no cost price and no payout to someone who may not open the payments', async () => {
      const text = JSON.stringify((await service.list(A, {}, false)).items);
      expect(text).not.toMatch(/60000|expectedPayout|settle|biz-a/);
      expect((await service.list(A, {}, true)).items[1]).toMatchObject({ expectedPayoutPaise: 192_756 });
    });

    it('answers 404 for an order of another business, on every route', async () => {
      const { id } = await find('OD1', B);
      const back = { kind: 'return', reason: 'other', condition: 'good' } as const;
      await expect(service.one(A, id, true)).rejects.toThrow('Order not found');
      await expect(service.cancel(A, id, true)).rejects.toThrow('Order not found');
      await expect(service.recordReturn(A, id, back, true)).rejects.toThrow('Order not found');
      await expect(service.saveBuyer(A, id, { buyerState: 'Goa' }, true)).rejects.toThrow('Order not found');
      await expect(documents.print(A, [id], 'label')).rejects.toThrow('Order not found');
      expect((await service.setStatus(A, { ids: [id], status: 'accepted' })).results[0]).toMatchObject({ ok: false });
      expect((await find('OD1', B)).status).toBe('new');
    });
  });

  describe('changes', () => {
    it('ships only with an AWB, and each order answers for itself (check 3)', async () => {
      await ingest([order('OD1'), order('OD2', { awb: 'AWB2' }), order('OD3', { status: 'delivered' })]);
      const [one, two, three] = await Promise.all(['OD1', 'OD2', 'OD3'].map(id => find(id)));
      const sent = await service.setStatus(A, {
        ids: [one.id, two.id, three.id],
        status: 'shipped',
        courier: 'Delhivery',
      });
      expect(sent.changed).toBe(1);
      expect(sent.results.map(r => [r.orderId, r.ok, r.status])).toEqual([
        ['OD1', false, 'new'],
        ['OD2', true, 'shipped'],
        ['OD3', false, 'delivered'],
      ]);
      expect(sent.results[0].error).toContain('AWB');
      expect(await find('OD2')).toMatchObject({ status: 'shipped', courier: 'Delhivery', awb: 'AWB2' });
      expect((await find('OD3')).courier).toBeNull();
      expect((await service.setStatus(A, { ids: [one.id], status: 'shipped', awb: ' AWB1 ' })).changed).toBe(1);
      expect(await find('OD1')).toMatchObject({ status: 'shipped', awb: 'AWB1' });
      expect((await service.setStatus(A, { ids: [one.id], status: 'shipped', awb: 'AWB1b' })).changed).toBe(1);
      expect((await find('OD1')).awb).toBe('AWB1b');
      await expect(service.setStatus(A, { ids: [one.id, two.id], status: 'shipped', awb: 'X' })).rejects.toThrow(
        'one by one',
      );
    });

    it('cancels an open order once and gives its pieces back, also when clicked twice', async () => {
      await ingest([order('OD1')]);
      const { id } = await find('OD1');
      const clicks = await Promise.allSettled([service.cancel(A, id, true), service.cancel(A, id, true)]);
      expect(clicks.map(c => c.status)).toEqual(['fulfilled', 'rejected']);
      expect(await stockOf('SHIRT')).toBe(10);
      await ingest([order('OD2', { status: 'shipped' })]);
      await expect(service.cancel(A, (await find('OD2')).id, true)).rejects.toThrow('Record a return or an RTO');
      expect(await stockOf('SHIRT')).toBe(8);
    });

    it('restocks a good return, not a damaged RTO, and records each once (check 4)', async () => {
      await ingest([order('OD1', { status: 'delivered' }), order('OD2', { status: 'shipped' }), order('OD3')]);
      const [one, two, three] = await Promise.all(['OD1', 'OD2', 'OD3'].map(id => find(id)));
      const good = { kind: 'return', reason: 'size_fit', condition: 'good', note: 'Too small' } as const;
      expect(await service.recordReturn(A, one.id, good, true)).toMatchObject({
        status: 'returned',
        returnRecord: { reason: 'size_fit', note: 'Too small' },
      });
      expect(await stockOf('SHIRT')).toBe(6);
      await expect(service.recordReturn(A, one.id, good, true)).rejects.toThrow('already recorded');
      const rto = { kind: 'rto', reason: 'address_issue', condition: 'damaged' } as const;
      await service.recordReturn(A, two.id, rto, true);
      expect(await stockOf('SHIRT')).toBe(6);
      await expect(service.recordReturn(A, three.id, good, true)).rejects.toThrow('Cancel it instead');
      expect((await find('OD3')).status).toBe('new');
    });

    it('counts returns among the orders that left', async () => {
      await ingest([
        order('OD1', { status: 'returned' }),
        order('OD2', { status: 'delivered' }),
        order('OD3', { status: 'shipped', items: [{ sku: 'MUG', qty: 1, pricePaise: 100 }] }),
        order('OD4', { status: 'delivered' }),
        order('OD5'),
        order('OD6', { status: 'cancelled' }),
        order('OLD', { status: 'returned', orderedAt: ago(24 * 40) }),
      ]);
      const rto = { kind: 'rto', reason: 'buyer_not_available', condition: 'damaged' } as const;
      await service.recordReturn(A, (await find('OD3')).id, rto, true);
      expect(await service.returns(A, 30)).toEqual({
        days: 30,
        shipped: 4,
        returned: 1,
        rto: 1,
        ratePct: 50,
        byReason: [
          { reason: null, orders: 1 },
          { reason: 'buyer_not_available', orders: 1 },
        ],
        bySku: [
          { sku: 'SHIRT', name: 'Cotton shirt (Blue, M)', sold: 6, returned: 2, ratePct: 33.3 },
          { sku: 'MUG', name: 'Mug', sold: 1, returned: 1, ratePct: 100 },
        ],
        byPlatform: [{ platformId: 'flipkart', sold: 4, returned: 2, ratePct: 50 }],
      });
    });

    it('saves a sale once when the form is sent again, and says so when it was changed meanwhile', async () => {
      const sale = { items: [{ sku: 'SHIRT', qty: 2 }], buyerName: 'Asha', requestId: 'a'.repeat(32) };
      const [first, again] = await Promise.all([service.sell(A, sale, true), service.sell(A, sale, true)]);
      expect([again.id, await orders.count(), await stockOf('SHIRT')]).toEqual([first.id, 1, 8]);
      expect(first).not.toHaveProperty('requestId');
      await expect(service.sell(A, { ...sale, items: [{ sku: 'SHIRT', qty: 3 }] }, true)).rejects.toThrow(
        'already saved as D-000001',
      );
      expect(await stockOf('SHIRT')).toBe(8);
      expect((await service.sell(B, sale, true)).id).not.toBe(first.id);
      expect((await service.sell(A, { ...sale, requestId: 'b'.repeat(32) }, true)).orderId).toBe('D-000002');
    });

    it('writes down own sales with their own numbers, the catalog price and the next free number', async () => {
      const items = [{ sku: 'SHIRT', qty: 3 }];
      const first = await service.sell(A, { items, buyerName: 'Asha', buyerState: 'gj' }, true);
      expect(first).toMatchObject({
        platformId: 'direct',
        orderId: 'D-000001',
        totalPaise: 354_000,
        buyerState: 'Gujarat',
        expectedPayoutPaise: null,
      });
      expect(await stockOf('SHIRT')).toBe(7);
      await service.sell(A, { items: [{ sku: 'SHIRT', qty: 1, pricePaise: 100 }], orderId: 'D-SHOP-1' }, true);
      expect((await service.sell(A, { items }, true)).orderId).toBe('D-000002');
      await expect(service.sell(A, { items, orderId: 'D-SHOP-1' }, true)).rejects.toThrow('already have a sale');
      await expect(service.sell(A, { items: [{ sku: 'CAP', qty: 1 }] }, true)).rejects.toThrow('not in your catalog');
      await expect(service.sell(A, { items: [{ sku: 'MUG', qty: 1 }] }, true)).rejects.toThrow('Enter the price');
      await expect(service.sell(A, { items, buyerState: 'Texas' }, true)).rejects.toThrow('not an Indian state');
    });
  });

  describe('invoices, labels and the courier list', () => {
    const profile = (over: Partial<SellerProfile> = {}) =>
      ds.getRepository(SellerProfile).update(
        { businessId: A },
        {
          legalName: 'Asha Textiles Private Limited',
          gstin: '24AAACC1206D1ZM',
          pan: 'AAACC1206D',
          bankLast4: '4321',
          addresses: [
            { kind: 'registered', ...ADDRESS },
            { kind: 'pickup', ...ADDRESS, line1: 'Godown 7' },
          ],
          ...over,
        },
      );
    const print = async (kind: 'invoice' | 'label' | 'manifest', ...orderIds: string[]) =>
      documents.print(A, await Promise.all(orderIds.map(async id => (await find(id)).id)), kind);

    it('says everything that is missing, and gives no number until it is there', async () => {
      await ds.getRepository(SellerProfile).update({ businessId: A }, { addresses: [] });
      await ingest([order('OD1', { items: [{ sku: 'MUG', qty: 1, pricePaise: 11_800 }] })]);
      expect(await print('invoice', 'OD1')).toMatchObject({
        invoices: [],
        blocked: [
          {
            orderId: 'OD1',
            problems: [
              'Add your GSTIN in the business details.',
              'Add the legal name of your business in the business details.',
              'Add your registered address in the business details.',
              "Add the buyer's state to the order.",
              'Add the HSN code of MUG in the catalog.',
              'Add the GST % of MUG in the catalog.',
            ],
          },
        ],
      });
      expect((await find('OD1')).invoiceNo).toBeNull();
      await profile();
      await ds.getRepository(SellerProduct).update({ id: 'biz-a-mug' }, { hsn: '6912', gstRate: 18 });
      await service.saveBuyer(A, (await find('OD1')).id, { buyerState: 'Goa' }, true);
      const { invoices, blocked } = await print('invoice', 'OD1');
      expect(blocked).toEqual([]);
      expect(invoices[0].lines[0]).toMatchObject({ hsn: '6912', igstPaise: 1800, taxablePaise: 10_000 });
      expect((await find('OD1')).items[0]).toMatchObject({ hsn: '6912', gstRate: 18 });
      await expect(service.saveBuyer(A, (await find('OD1')).id, { buyerState: 'Gujarat' }, true)).rejects.toThrow(
        'has an invoice',
      );
    });

    it('asks nothing about a line without pieces', async () => {
      await profile();
      const items = [
        { sku: 'SHIRT', qty: 1, pricePaise: 118_000 },
        { sku: 'CAP', qty: 0, pricePaise: 0 },
      ];
      await ingest([order('OD1', { items, buyerState: 'Goa' })]);
      expect((await print('invoice', 'OD1')).invoices[0].lines.map(l => l.sku)).toEqual(['SHIRT']);
      expect((await find('OD1')).expectedPayoutPaise).toBe(96_378);
    });

    it('does not change what an invoice says when a later file has a price for a gift', async () => {
      await profile();
      const gift = (pricePaise: number) => [
        order('G1', { items: [{ sku: 'SHIRT', qty: 1, pricePaise }], buyerState: 'Goa' }),
      ];
      await service.ingest(A, 'direct', gift(0));
      expect((await print('invoice', 'G1')).invoices[0].totals.totalPaise).toBe(0);
      await service.ingest(A, 'direct', gift(118_000));
      expect(await find('G1')).toMatchObject({ totalPaise: 0, items: [{ pricePaise: 0 }] });
    });

    it('prints an old invoice again as it was, after the business moved to another state', async () => {
      await profile();
      await ingest([order('OD1', { items: [{ sku: 'SHIRT', qty: 1, pricePaise: 118_000 }], buyerState: 'Gujarat' })]);
      const first = (await print('invoice', 'OD1')).invoices[0];
      expect(first).toMatchObject({ sameState: true, seller: { gstin: '24AAACC1206D1ZM', state: 'Gujarat' } });
      await profile({ legalName: 'New Name', gstin: null, addresses: [] });
      expect(await print('invoice', 'OD1')).toMatchObject({ invoices: [first], blocked: [] });
      expect(await service.one(A, first.id, true)).not.toHaveProperty('invoiceSeller');
    });

    it('splits the tax by state, and the lines add up to the total (worked example 8)', async () => {
      await profile();
      const items = [
        { sku: 'SHIRT', qty: 1, pricePaise: 118_000 },
        { sku: 'SHIRT', qty: 3, pricePaise: 33_333 },
      ];
      await ingest([
        order('OD1', { items, buyerState: 'Gujarat' }),
        order('OD2', { items, buyerState: 'Maharashtra' }),
      ]);
      const { invoices, seller } = await print('invoice', 'OD1', 'OD2');
      expect(invoices[0]).toMatchObject({
        sameState: true,
        buyer: { state: 'Gujarat', stateCode: '24' },
        lines: [{ taxablePaise: 100_000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 }, {}],
      });
      expect(invoices[1]).toMatchObject({ sameState: false, lines: [{ igstPaise: 18_000, cgstPaise: 0 }, {}] });
      for (const { totals: t } of invoices)
        expect(t.taxablePaise + t.cgstPaise + t.sgstPaise + t.igstPaise).toBe(t.totalPaise);
      expect(invoices[0].totals.totalPaise).toBe(217_999);
      expect(invoices[0].amountInWords).toBe('Two Thousand One Hundred Seventy Nine Rupees and Ninety Nine Paise Only');
      expect(seller).toMatchObject({
        name: 'Asha Textiles Private Limited',
        gstin: '24AAACC1206D1ZM',
        state: 'Gujarat',
      });
      expect(JSON.stringify(seller)).not.toMatch(/4321|AAACC1206D"/); // no bank and no PAN of its own
    });

    it('gives each order one number, in turn, without gaps, also when two people click at once', async () => {
      jest.useFakeTimers({ now: new Date('2026-04-01T09:00:00+05:30'), doNotFake: ['nextTick', 'setImmediate'] });
      try {
        await profile();
        const list = ['OD1', 'OD2', 'OD3', 'OD4'].map((id, i) =>
          order(id, { orderedAt: ago(10 - i), buyerState: 'Goa', items: [{ sku: 'SHIRT', qty: 1, pricePaise: 100 }] }),
        );
        await ingest(list);
        const [first, second] = await Promise.all([print('invoice', 'OD2', 'OD1'), print('invoice', 'OD1', 'OD2')]);
        expect(first.invoices.map(i => [i.orderId, i.invoiceNo])).toEqual([
          ['OD2', 'INV/26-27/00002'],
          ['OD1', 'INV/26-27/00001'],
        ]);
        expect(second.invoices.map(i => i.invoiceNo).sort()).toEqual(['INV/26-27/00001', 'INV/26-27/00002']);

        await service.cancel(A, (await find('OD1')).id, true);
        expect((await print('invoice', 'OD1')).blocked[0].problems).toEqual(['A cancelled order gets no invoice.']);
        expect((await find('OD1')).invoiceNo).toBe('INV/26-27/00001');
        expect((await print('invoice', 'OD3')).invoices[0].invoiceNo).toBe('INV/26-27/00003');
        // A new financial year starts again, and another business has its own numbers.
        jest.setSystemTime(new Date('2027-04-01T00:05:00+05:30'));
        expect((await print('invoice', 'OD4')).invoices[0].invoiceNo).toBe('INV/27-28/00001');
        expect(await ds.getRepository(SellerInvoiceCounter).countBy({ businessId: B })).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('prints labels from the pickup address, and packed and shipped orders by courier', async () => {
      await profile({ brandName: 'Asha' });
      await ingest([
        order('OD1', { status: 'packed', courier: 'Delhivery', awb: 'A1', buyerName: 'Ravi' }),
        order('OD2', { status: 'shipped', courier: 'delhivery', awb: 'A2' }),
        order('OD3', { status: 'packed' }),
        order('OD4'),
      ]);
      const labels = await print('label', 'OD1');
      expect(labels.seller).toMatchObject({ name: 'Asha', gstin: null, address: { line1: 'Godown 7' } });
      expect(labels.labels[0]).toMatchObject({
        orderId: 'OD1',
        awb: 'A1',
        buyer: { name: 'Ravi' },
        items: [{ qty: 2 }],
      });
      const list = await print('manifest', 'OD1', 'OD2', 'OD3', 'OD4');
      expect(list.manifests.map(m => [m.courier, m.orders.map(o => o.orderId)])).toEqual([
        ['Delhivery', ['OD1', 'OD2']],
        [null, ['OD3']],
      ]);
      expect(list.blocked.map(b => b.orderId)).toEqual(['OD4']);
      expect((await find('OD1')).invoiceNo).toBeNull();
    });
  });

  describe('payments', () => {
    const columns = { orderId: 0, amount: 1, ref: 2, on: 3 };
    // The expected payout of these orders is ₹963.78.
    const one = [{ sku: 'SHIRT', qty: 1, pricePaise: 118_000 }];
    const head = 'Order ID,Amount,UTR,Date';
    const pay = (...rows: string[]) => settlements.import(A, 'flipkart', csv(head, ...rows), columns);

    beforeEach(() =>
      ingest(
        ['S1', 'S2', 'S3', 'S4', 'S5'].map(id => order(id, { items: one, status: 'delivered', orderedAt: ago(48) })),
      ),
    );

    it('compares with the frozen payout, and warns once about a short payment (check 5)', async () => {
      const file = [
        'S1,1000,U1,30-12-2026',
        'S1,-40,U1,30-12-2026', // together ₹960: within ₹5
        'S2,900,U1,30-12-2026',
        'S3,1000,U1,30-12-2026',
        'GONE,10,U1,30-12-2026',
      ];
      expect(await pay(...file)).toMatchObject({
        updated: 3,
        unchanged: 0,
        states: { matched: 1, short: 1, over: 1, unchecked: 0 },
        unknownOrders: ['GONE'],
        unknownCount: 1,
      });
      expect(await pay(...file)).toMatchObject({ updated: 0, unchanged: 3 }); // the same file again
      expect(await find('S1')).toMatchObject({ settledPaise: 96_000, settlementState: 'matched' });
      expect(await alerts()).toEqual([['short-payment', 'error', 'orders?q=S2']]);

      const list = await settlements.list(A, {});
      expect(list.counts).toEqual({ matched: 1, short: 1, over: 1, unpaid: 2, unchecked: 0 });
      expect(list.totals).toEqual({
        expectedPaise: 5 * 96_378,
        paidPaise: 286_000,
        differencePaise: 286_000 - 3 * 96_378,
      });
      expect((await settlements.list(A, { state: 'short' })).items).toMatchObject([
        { orderId: 'S2', expectedPaise: 96_378, paidPaise: 90_000, differencePaise: -6378, state: 'short' },
      ]);
      expect((await settlements.list(A, { state: 'unpaid' })).total).toBe(2);
      expect((await settlements.list(B, {})).total).toBe(0);

      expect(await pay('S2,63.78,U2,31-12-2026')).toMatchObject({ states: { matched: 1 } }); // the rest comes later
      expect((await find('S2')).settlements).toHaveLength(2);
    });

    it('does not call the money of a returned order short', async () => {
      const back = { kind: 'return', reason: 'quality', condition: 'damaged' } as const;
      await service.recordReturn(A, (await find('S1')).id, back, true);
      expect(await pay('S1,-60,U1,30-12-2026')).toMatchObject({ states: { short: 0, unchecked: 1 } });
      expect(await find('S1')).toMatchObject({ settledPaise: -6000, settlementState: null });
      expect(await alerts()).toEqual([]);
      const { items, totals } = await settlements.list(A, { search: 'S1' });
      expect(items).toMatchObject([{ expectedPaise: null, paidPaise: -6000, differencePaise: null, state: null }]);
      expect(totals).toEqual({ expectedPaise: 0, paidPaise: -6000, differencePaise: 0 });
    });

    it('stops calling an order short once it comes back, also when the marketplace reports it', async () => {
      await pay('S1,500,U1,30-12-2026', 'S2,500,U1,30-12-2026', 'S3,500,U1,30-12-2026');
      const back = { kind: 'rto', reason: 'other', condition: 'good' } as const;
      await service.recordReturn(A, (await find('S1')).id, back, true);
      await ingest([order('S2', { status: 'returned' })]);
      expect((await settlements.list(A, { state: 'short' })).items.map(o => o.orderId)).toEqual(['S3']);
      await orders.update({ orderId: 'S4' }, { status: 'new', settlementState: 'short' });
      await service.cancel(A, (await find('S4')).id, true);
      expect((await find('S4')).settlementState).toBeNull();
    });

    it('takes an empty amount as not paid yet, and keeps two payments apart when Excel shortened their ids', async () => {
      expect(await pay('S1,,,')).toMatchObject({ updated: 0, states: { short: 0 }, unknownCount: 0 });
      expect((await find('S1')).settledPaise).toBeNull();
      await pay('S1,1000,1.23457E+15,29-12-2026');
      await pay('S1,-36.22,1.23457E+15,30-12-2026');
      await pay('S1,-36.22,1.23457E+15,30-12-2026');
      expect(await find('S1')).toMatchObject({ settledPaise: 96_378, settlementState: 'matched' });
    });

    it('checks a payment that came before the price was known', async () => {
      const lines = (pricePaise: number) => ({
        status: 'delivered' as const,
        items: [{ sku: 'SHIRT', qty: 1, pricePaise }],
      });
      await ingest([order('S9', lines(0))]);
      await pay('S9,500,U1,30-12-2026');
      expect((await find('S9')).settlementState).toBeNull();
      await ingest([order('S9', lines(118_000))]);
      expect(await find('S9')).toMatchObject({ expectedPayoutPaise: 96_378, settlementState: 'short' });
    });

    it('does not wait for a marketplace to pay the own sales', async () => {
      const { id } = await service.sell(A, { items: [{ sku: 'SHIRT', qty: 1 }], awb: 'X' }, true);
      await service.setStatus(A, { ids: [id], status: 'shipped' });
      expect((await settlements.list(A, {})).items.map(o => o.platformId)).toEqual(Array(5).fill('flipkart'));
    });
  });

  describe('orders of the own Shopify store', () => {
    const payload = (over: Record<string, unknown> = {}) => ({
      id: 5001,
      name: '#1001',
      processed_at: ago(1).toISOString(),
      currency: 'INR',
      taxes_included: true,
      email: 'asha@example.com',
      phone: '+919800000000',
      shipping_address: { name: 'Asha', address1: '9 Hill Road', province: 'Gujarat', zip: '380001', phone: '98' },
      line_items: [
        { sku: 'SHIRT', product_id: 7, name: 'Shirt', quantity: 2, price: '1180.00' },
        { sku: '', product_id: 8, name: 'Lamp', quantity: 1, price: '50.00' },
      ],
      ...over,
    });
    const ordered: ShopifyService['ordered'] = new Subject();
    const own = () => orders.findOneByOrFail({ platformId: 'shopify' });
    let reader: SellerCatalogReader;
    let shop: ShopifyOrdersService;
    const add = (over = {}, businessId = A) => shop.add(businessId, parseOrder(payload(over))!);

    beforeEach(async () => {
      const skus = ds.getRepository(SellerSku);
      await skus.insert({ businessId: A, productId: 'biz-a-mug', sku: 'shopify-8', stock: 5 });
      reader = new SellerCatalogReader(ds.getRepository(SellerProduct), skus);
      shop = new ShopifyOrdersService({ ordered } as ShopifyService, reader, service);
      shop.onModuleInit();
    });
    afterEach(() => shop.onModuleDestroy());

    it('takes the stock once and announces it, by the own SKU and then by the copied one', async () => {
      const announced: string[][] = [];
      stock.changed.subscribe(c => announced.push(c.skuIds));
      await Promise.all([add(), add()]);
      await add();
      expect(await orders.countBy({ platformId: 'shopify' })).toBe(1);
      expect([await stockOf('SHIRT'), await stockOf('shopify-8'), await stockOf('SHIRT', B)]).toEqual([8, 4, 10]);
      expect(announced.flat()).toHaveLength(2);
      const saved = await own();
      expect(saved).toMatchObject({ orderId: '#1001 (5001)', totalPaise: 241_000, buyerName: 'Asha' });
      expect(JSON.stringify(saved)).not.toMatch(/example\.com|98000|Hill Road/);
      expect(await alerts()).toEqual([]); // nothing here has to be handed over
      expect((await service.list(A, {}, true)).counts.sla).toEqual({ ok: 0, at_risk: 0, breached: 0 });
      expect((await service.returns(A, 30)).shipped).toBe(0);
      expect((await settlements.list(A, {})).total).toBe(0);
    });

    it('cannot be changed or printed here', async () => {
      await add();
      const { id } = await own();
      const before = await own();
      const refused = 'Manage it in Shopify';
      await expect(service.cancel(A, id, true)).rejects.toThrow(refused);
      await expect(service.saveBuyer(A, id, { buyerName: 'X' }, true)).rejects.toThrow(refused);
      const back = { kind: 'return', reason: 'other', condition: 'good' } as const;
      await expect(service.recordReturn(A, id, back, true)).rejects.toThrow(refused);
      const { changed, results } = await service.setStatus(A, { ids: [id], status: 'delivered', awb: 'X1' });
      expect([changed, results[0].error]).toEqual([0, expect.stringContaining(refused)]);
      for (const kind of ['invoice', 'label', 'manifest'] as const)
        expect((await documents.print(A, [id], kind)).blocked[0].problems).toEqual([expect.stringContaining(refused)]);
      expect(await own()).toEqual(before);
    });

    it('is left out without a catalog, and a failure stays inside', async () => {
      await add({}, 'biz-without-catalog');
      expect(await orders.count()).toBe(0);
      jest.spyOn(reader, 'hasAny').mockRejectedValue(new Error('database is locked'));
      expect(() => ordered.next({ businessId: A, order: parseOrder(payload())! })).not.toThrow();
      await new Promise(done => setImmediate(done));
      expect(await orders.count()).toBe(0);
    });

    it('keeps an order in another currency without a price', async () => {
      await add({ currency: 'USD' });
      expect(await own()).toMatchObject({ totalPaise: 0 });
      expect(await stockOf('SHIRT')).toBe(8);
    });
  });

  describe('dispatch warnings', () => {
    it('warns once at 12 hours and once when late, skips done orders, and nothing repeats', async () => {
      const start = Date.now();
      await ingest([order('OD1', { orderedAt: ago(30) }), order('OD2', { orderedAt: ago(30) })]);
      expect(await alerts()).toEqual([]);
      const at = (hours: number) => dispatch.check(new Date(start + hours * HOUR));
      await at(0);
      expect(await alerts()).toEqual([]);
      await at(7); // 11 hours left
      await at(8);
      const keys = async () => (await alerts()).map(a => a.join(' ')).sort();
      expect(await keys()).toEqual(['dispatch-risk warning orders?q=OD1', 'dispatch-risk warning orders?q=OD2']);
      await service.setStatus(A, { ids: [(await find('OD2')).id], status: 'shipped', awb: 'A' });
      await at(18.5);
      await at(20);
      expect((await keys()).filter(k => k.startsWith('dispatch-late'))).toEqual(['dispatch-late error orders?q=OD1']);
      // Alerts that were cleaned up do not come back while the order stays late.
      await ds.getRepository(SellerAlert).clear();
      await at(21);
      expect(await alerts()).toEqual([]);
    });

    it('warns at once about an order that arrives late, but not about old history', async () => {
      await ingest([
        order('LATE', { orderedAt: ago(50) }),
        order('SOON', { orderedAt: ago(40) }),
        order('OLD', { orderedAt: ago(24 * 90) }),
      ]);
      expect(await alerts()).toEqual([
        ['dispatch-late', 'error', 'orders?q=LATE'],
        ['dispatch-risk', 'warning', 'orders?q=SOON'],
      ]);
    });

    it('leaves suspended businesses and ended plans alone', async () => {
      await orders.insert(
        [A, B].map(businessId => ({
          businessId,
          platformId: 'flipkart',
          orderId: 'OD1',
          items: [],
          totalPaise: 0,
          orderedAt: ago(49),
          dispatchBy: ago(1),
          settlements: [],
        })),
      );
      suspendedIds.mockResolvedValue([A]);
      planEnded.mockResolvedValue(true);
      await dispatch.check(new Date());
      expect([await alerts(A), await alerts(B)]).toEqual([[], []]);
      expect(planEnded.mock.calls).toEqual([[B, 'seller']]);
    });
  });
});
