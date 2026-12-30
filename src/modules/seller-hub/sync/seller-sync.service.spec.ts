import { DataSource, Repository } from 'typeorm';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerStockService } from '../catalog/seller-stock.service';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerConnection, SellerSyncState } from '../entities/seller-connection.entity';
import { SellerCall, SellerJob } from '../entities/seller-job.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import { DEFAULT_PRICING, type PricingSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import type { IncomingOrder } from '../orders/incoming-order';
import { SellerOrdersService } from '../orders/seller-orders.service';
import { SEED_PLATFORMS } from '../seller-platforms';
import { SellerTickService } from '../seller-tick.service';
import { AdapterError } from './adapter';
import { amazon } from './adapters/amazon';
import { sandbox } from './adapters/sandbox';
import { SellerConnectionsService } from './seller-connections.service';
import { SellerHttpService } from './seller-http.service';
import { KEEP_JOBS, SellerJobsService } from './seller-jobs.service';
import { SellerSyncService } from './seller-sync.service';

const MINUTE = 60_000;
const START = Date.parse('2026-12-30T06:00:00.000Z');
const at = (minutes: number) => new Date(START + minutes * MINUTE);

describe('SellerSyncService', () => {
  let ds: DataSource;
  let jobRows: Repository<SellerJob>;
  let stock: SellerStockService;
  let jobs: SellerJobsService;
  let connections: SellerConnectionsService;
  let sync: SellerSyncService;
  let pricing: PricingSettings;
  let ingest: jest.Mock;
  let suspendedIds: jest.Mock;
  let planEnded: jest.Mock;

  const makeSync = () =>
    new SellerSyncService(
      ds.getRepository(SellerSku),
      ds.getRepository(SellerSyncState),
      ds.getRepository(SellerListing),
      connections,
      jobs,
      stock,
      { pricing: () => Promise.resolve(pricing) } as never,
      { ingest } as never,
      new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never),
      new SellerTickService(),
      { suspendedIds } as never,
      { planEnded } as never,
    );
  const addSku = async (sku: string, more: Partial<SellerSku> = {}, product: Partial<SellerProduct> = {}) => {
    const businessId = more.businessId ?? 'biz-a';
    const productId = (await ds.getRepository(SellerProduct).insert({ businessId, name: sku, images: [], ...product }))
      .identifiers[0].id as string;
    return (await ds.getRepository(SellerSku).insert({ businessId, productId, sku, stock: 5, ...more })).identifiers[0]
      .id as string;
  };
  const connect = async (more: Partial<SellerConnection> = {}) =>
    (
      await ds.getRepository(SellerConnection).insert({
        businessId: 'biz-a',
        platformId: 'flipkart',
        adapter: 'sandbox',
        label: 'Practice shop',
        config: {},
        status: 'ok',
        ordersReadUntil: at(100_000), // no orders to read, unless a test is about them
        ...more,
      })
    ).identifiers[0].id as string;
  const connection = (id: string) => ds.getRepository(SellerConnection).findOneByOrFail({ id });
  const allJobs = () => jobRows.find({ order: { createdAt: 'ASC', id: 'ASC' } });
  const sent = (connectionId: string, skuId: string) =>
    ds.getRepository(SellerSyncState).findOneBy({ connectionId, skuId });
  const alertsOf = (key: string) =>
    ds
      .getRepository(SellerAlert)
      .find()
      .then(rows => rows.filter(a => a.dedupeKey.startsWith(key)));

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SellerAlert,
        SellerCall,
        SellerConnection,
        SellerJob,
        SellerListing,
        SellerOrder,
        SellerPlatform,
        SellerProduct,
        SellerProfile,
        SellerSku,
        SellerSyncState,
        SellerWarehouse,
        SellerWarehouseStock,
      ],
      synchronize: true,
    }).initialize();
    jobRows = ds.getRepository(SellerJob);
    pricing = { ...DEFAULT_PRICING };
    ingest = jest.fn().mockResolvedValue({ created: 0, updated: 0, unknownSkus: [] });
    suspendedIds = jest.fn().mockResolvedValue([]);
    planEnded = jest.fn().mockResolvedValue(false);
    stock = new SellerStockService(
      ds.getRepository(SellerSku),
      ds.getRepository(SellerWarehouse),
      ds.getRepository(SellerWarehouseStock),
    );
    jobs = new SellerJobsService(jobRows);
    connections = new SellerConnectionsService(
      ds.getRepository(SellerConnection),
      ds.getRepository(SellerSyncState),
      ds.getRepository(SellerCall),
      ds.getRepository(SellerPlatform),
      ds.getRepository(SellerSku),
      new SellerHttpService(ds.getRepository(SellerCall)),
      jobs,
      new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never),
      { logInfo: jest.fn() } as never,
    );
    sync = makeSync();
    sync.onModuleInit();
  });
  afterEach(async () => {
    sync.onModuleDestroy();
    jest.restoreAllMocks();
    delete process.env.SELLER_HUB_ADAPTERS;
    await ds.destroy();
  });

  it('sends stock less the buffer, pauses the listing at 0 and brings it back', async () => {
    const shirt = await addSku('SHIRT', { stock: 0 });
    const id = await connect({ buffer: 2 });
    await ds
      .getRepository(SellerListing)
      .insert({ businessId: 'biz-a', platformId: 'flipkart', skuId: shirt, status: 'live' });
    const paused = async () => (await ds.getRepository(SellerListing).findOneByOrFail({ skuId: shirt })).paused;

    await stock.set('biz-a', [{ skuId: shirt, qty: 5 }]);
    await sync.queueChanged(at(0));
    expect(await allJobs()).toMatchObject([{ status: 'queued', payload: { sku: 'SHIRT', qty: 3 } }]);
    await sync.tick(at(1));
    expect([(await sent(id, shirt))?.qty, await paused()]).toEqual([3, false]);

    await stock.set('biz-a', [{ skuId: shirt, qty: 0 }]);
    await sync.tick(at(2));
    expect([(await sent(id, shirt))?.qty, await paused()]).toEqual([0, true]);

    await stock.set('biz-a', [{ skuId: shirt, qty: 9 }]);
    await sync.tick(at(3));
    expect([(await sent(id, shirt))?.qty, await paused()]).toEqual([7, false]);
    expect((await allJobs()).map(j => j.status)).toEqual(['done', 'done', 'done']);
  });

  it('keeps one waiting job for a SKU, with the newest stock, and sends it once', async () => {
    const push = jest.spyOn(sandbox, 'updateStock');
    const shirt = await addSku('SHIRT', { stock: 9 });
    await connect();
    for (const qty of [8, 6]) {
      await stock.set('biz-a', [{ skuId: shirt, qty }]);
      await sync.queueChanged(at(0));
    }
    expect(await allJobs()).toMatchObject([{ status: 'queued', payload: { qty: 6 } }]);
    await sync.tick(at(1));
    expect(push.mock.calls.map(c => c[2])).toEqual([6]);
  });

  it('sends a change that comes while the job for the same SKU runs, after it', async () => {
    const shirt = await addSku('SHIRT', { stock: 5 });
    const id = await connect();
    const push = jest.spyOn(sandbox, 'updateStock').mockImplementationOnce(async () => {
      await stock.set('biz-a', [{ skuId: shirt, qty: 2 }]);
      await sync.queueChanged(at(1));
    });
    await sync.tick(at(1));
    await sync.tick(at(2));
    expect(push.mock.calls.map(c => c[2])).toEqual([5, 2]);
    expect((await sent(id, shirt))?.qty).toBe(2);
  });

  it('tries a failed job again 6 times with growing pauses, then stops, tells once, and leaves the value alone', async () => {
    const shirt = await addSku('SHIRT', { stock: 5 });
    const id = await connect({ config: { fail: 'temporary' } });
    const waits: number[] = [];
    for (let now = 0; now < 60; now++) {
      await sync.tick(at(now));
      const [job] = await allJobs();
      if (job.status === 'dead') break;
      waits[job.attempts - 1] ??= (job.nextRunAt.getTime() - at(now).getTime()) / 1000;
    }
    [30, 60, 120, 240, 480].forEach((seconds, i) => {
      expect(waits[i]).toBeGreaterThan(seconds * 0.79);
      expect(waits[i]).toBeLessThan(seconds * 1.25);
    });
    expect(await allJobs()).toMatchObject([{ status: 'dead', attempts: 6 }]);
    expect((await connection(id)).lastError).toContain('busy');

    await sync.tick(at(100));
    expect(await allJobs()).toHaveLength(1);
    const alerts = await alertsOf('jobs-stopped');
    expect(alerts.map(a => a.text)).toEqual([
      'Practice shop: 1 job failed and stopped. See why in Connections, and try again.',
    ]);

    // A new stock is a new try, and when it works the old job needs nobody any more.
    await ds.getRepository(SellerConnection).update({ id }, { config: {} });
    await stock.set('biz-a', [{ skuId: shirt, qty: 4 }]);
    await sync.tick(at(101));
    expect((await allJobs()).map(j => j.status).sort()).toEqual(['cancelled', 'done']);
    expect([(await sent(id, shirt))?.qty, (await connection(id)).lastError]).toEqual([4, null]);
  });

  it('gives a new stock all its 6 tries at once, also when the old value was at its last one', async () => {
    const shirt = await addSku('SHIRT', { stock: 5 });
    const id = await connect({ config: { fail: 'temporary' } });
    for (let now = 0; (await allJobs())[0]?.attempts !== 5; now++) await sync.tick(at(now));
    await stock.set('biz-a', [{ skuId: shirt, qty: 0 }]); // sold out: this one must not be lost
    await sync.queueChanged(at(10));
    expect(await allJobs()).toMatchObject([
      { status: 'queued', attempts: 0, lastError: null, payload: { qty: 0 }, nextRunAt: at(10) },
    ]);
    await sync.tick(at(10));
    expect(await allJobs()).toMatchObject([{ status: 'queued', attempts: 1 }]);
    await ds.getRepository(SellerConnection).update({ id }, { config: {} });
    await sync.tick(at(12));
    expect((await sent(id, shirt))?.qty).toBe(0);
  });

  it('reads the orders and sends the stock before the prices that wait longer', async () => {
    const calls: string[] = [];
    for (const what of ['pullOrders', 'updateStock', 'updatePrice'] as const)
      jest.spyOn(sandbox, what).mockImplementation(() => {
        calls.push(what);
        return Promise.resolve({ orders: [], until: at(5) });
      });
    const skuIds = [await addSku('A', { pricePaise: 100 }), await addSku('B', { pricePaise: 100 })];
    const id = await connect({ ordersReadUntil: null });
    await jobs.add(
      skuIds.map(skuId => ({ businessId: 'biz-a', connectionId: id, type: 'push_price', payload: { skuId } })),
      at(0),
    );
    await sync.tick(at(5));
    expect(calls).toEqual(['pullOrders', 'updateStock', 'updateStock', 'updatePrice', 'updatePrice']);
  });

  it('tells once a day about a connection that breaks and works by turns, as when only the orders are refused', async () => {
    const shirt = await addSku('SHIRT');
    await connect({ ordersReadUntil: null });
    jest.spyOn(sandbox, 'pullOrders').mockRejectedValue(new AdapterError('The app has no access to orders.', 'access'));
    let qty = 100;
    for (let now = 0; now < 60; now++) {
      await stock.set('biz-a', [{ skuId: shirt, qty: qty++ }]);
      await sync.tick(at(now));
    }
    expect(await alertsOf('connection-error')).toHaveLength(1);
    for (let now = 24 * 60; now < 24 * 60 + 30; now++) {
      await stock.set('biz-a', [{ skuId: shirt, qty: qty++ }]);
      await sync.tick(at(now));
    }
    expect(await alertsOf('connection-error')).toHaveLength(2);
  });

  it('does not let one slow marketplace hold up the others', async () => {
    const shirt = await addSku('SHIRT', { businessId: 'biz-b' });
    await connect({ ordersReadUntil: null });
    const other = await connect({ businessId: 'biz-b' });
    const pull = jest.spyOn(sandbox, 'pullOrders').mockReturnValue(new Promise(() => undefined));
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
    try {
      for (const [minute, qty] of [
        [0, 5],
        [1, 3],
      ]) {
        await ds.getRepository(SellerSku).update({ id: shirt }, { stock: qty });
        const round = sync.tick(at(minute));
        await jest.advanceTimersByTimeAsync(50_000);
        await round;
        expect((await sent(other, shirt))?.qty).toBe(qty);
      }
    } finally {
      jest.useRealTimers();
    }
    expect(pull).toHaveBeenCalledTimes(1); // the slow one goes on, alone
  }, 10_000);

  it('stops at once when the marketplace calls the value invalid, goes on with the others, and can be retried', async () => {
    const bad = await addSku('BAD');
    const good = await addSku('GOOD');
    const id = await connect();
    const push = jest
      .spyOn(sandbox, 'updateStock')
      .mockImplementation((_ctx, sku) =>
        sku === 'BAD' ? Promise.reject(new AdapterError('No such SKU', 'invalid')) : Promise.resolve(),
      );
    await sync.tick(at(0));
    expect([await sent(id, bad), (await sent(id, good))?.qty]).toEqual([null, 5]);
    const dead = (await jobs.list('biz-a', { status: 'dead' })).items[0];
    expect(dead).toMatchObject({ attempts: 1, lastError: 'No such SKU', payload: { sku: 'BAD' } });

    await expect(jobs.retry('biz-b', dead.id)).rejects.toThrow('Job not found');
    push.mockResolvedValue(undefined);
    await ds.getRepository(SellerSku).update({ id: bad }, { stock: 1 });
    expect(await jobs.retry('biz-a', dead.id, at(1))).toMatchObject({ status: 'queued', attempts: 0 });
    await expect(jobs.retry('biz-a', dead.id)).rejects.toThrow('Only a job that stopped');
    await sync.tick(at(1));
    expect((await sent(id, bad))?.qty).toBe(1); // the stock of now, not the one that failed
  });

  it('does not queue a cancelled value again by itself, but does so on "sync now"', async () => {
    const shirt = await addSku('SHIRT', { stock: 5 });
    const id = await connect();
    await stock.set('biz-a', [{ skuId: shirt, qty: 4 }]);
    await sync.queueChanged(at(0));
    const [{ id: jobId }] = await allJobs();
    await expect(jobs.cancel('biz-b', jobId)).rejects.toThrow('Job not found');
    expect((await jobs.cancel('biz-a', jobId)).status).toBe('cancelled');
    await sync.tick(at(1));
    expect(await sent(id, shirt)).toBeNull();
    expect(await sync.syncNow('biz-a', id, at(2))).toEqual({ done: 2, failed: 0, waiting: 0 }); // and the orders
    expect((await sent(id, shirt))?.qty).toBe(4);
    await expect(jobs.cancel('biz-a', (await jobs.list('biz-a', { status: 'done' })).items[0].id)).rejects.toThrow(
      'Only a waiting job',
    );
  });

  it('never runs a job twice when two servers work at the same moment', async () => {
    for (let i = 0; i < 30; i++) await addSku(`SKU-${i}`);
    await connect();
    const push = jest
      .spyOn(sandbox, 'updateStock')
      .mockImplementation(() => new Promise(resolve => setImmediate(resolve)));
    await Promise.all([sync.tick(at(0)), makeSync().tick(at(0))]);
    expect(push.mock.calls.map(c => c[1]).sort()).toEqual([...new Set(push.mock.calls.map(c => c[1]))].sort());
    expect(push).toHaveBeenCalledTimes(30);
  });

  it('runs a job again that a crash left running, after 10 minutes', async () => {
    await addSku('SHIRT');
    const id = await connect();
    jest.spyOn(sandbox, 'updateStock').mockImplementationOnce(() => new Promise(() => undefined));
    void sync.tick(at(0));
    await new Promise(resolve => setTimeout(resolve, 100));
    const restarted = makeSync();
    expect((await allJobs())[0].status).toBe('running');
    await jobs.recover(at(9), []);
    expect((await allJobs())[0].status).toBe('running');
    await jobs.recover(at(11), [id]); // still working on it in this process
    expect((await allJobs())[0].status).toBe('running');
    await restarted.tick(at(11));
    await restarted.tick(at(12));
    expect((await allJobs()).some(j => j.status === 'done' && j.attempts > 0)).toBe(true);
    expect((await allJobs()).filter(j => j.status === 'running')).toEqual([]);
  });

  it('a real marketplace gets only what is live there, with its own price or the multiple', async () => {
    process.env.SELLER_HUB_ADAPTERS = 'amazon';
    const push = jest.spyOn(amazon, 'updateStock').mockResolvedValue(undefined);
    const price = jest.spyOn(amazon, 'updatePrice').mockResolvedValue(undefined);
    jest.spyOn(amazon, 'pullOrders').mockResolvedValue({ orders: [], until: at(0) });
    pricing.multipliers = { 'amazon-in': 1.1 };
    const money = { pricePaise: 100_000, mrpPaise: 150_000 };
    const own = await addSku('OWN', money);
    const times = await addSku('TIMES', money);
    const none = await addSku('NO-PRICE');
    const draft = await addSku('DRAFT', money);
    await addSku('NOT-LISTED', money);
    const list = (skuId: string, more: Partial<SellerListing>) =>
      ds
        .getRepository(SellerListing)
        .insert({ businessId: 'biz-a', platformId: 'amazon-in', skuId, status: 'live', ...more });
    await list(own, { pricePaise: 99_900 });
    await list(times, {});
    await list(none, {});
    await list(draft, { status: 'submitted' });
    await connect({ adapter: 'amazon', platformId: 'amazon-in', buffer: 1 });

    await sync.tick(at(0));
    expect(push.mock.calls.map(c => [c[1], c[2]]).sort()).toEqual([
      ['NO-PRICE', 4],
      ['OWN', 4],
      ['TIMES', 4],
    ]);
    expect(price.mock.calls.map(c => [c[1], c[2], c[3]]).sort()).toEqual([
      ['OWN', 99_900, 150_000],
      ['TIMES', 110_900, 150_000], // ₹1,100 up to the next 9
    ]);
    await sync.tick(at(1));
    expect([push, price].map(m => m.mock.calls.length)).toEqual([3, 2]);

    delete process.env.SELLER_HUB_ADAPTERS; // switched off on the server
    await stock.set('biz-a', [{ skuId: own, qty: 1 }]);
    await sync.tick(at(2));
    expect(push).toHaveBeenCalledTimes(3);
  });

  it('takes an archived product off sale on every marketplace, and puts it back when it returns', async () => {
    process.env.SELLER_HUB_ADAPTERS = 'amazon';
    const push = jest.spyOn(amazon, 'updateStock').mockResolvedValue(undefined);
    jest.spyOn(amazon, 'pullOrders').mockResolvedValue({ orders: [], until: at(0) });
    const practice = jest.spyOn(sandbox, 'updateStock');
    const shirt = await addSku('SHIRT', { stock: 5 });
    await addSku('OLD', { stock: 5 }, { status: 'archived' }); // never sent there: nothing to take back
    await ds
      .getRepository(SellerListing)
      .insert({ businessId: 'biz-a', platformId: 'amazon-in', skuId: shirt, status: 'live' });
    await connect({ adapter: 'amazon', platformId: 'amazon-in' });
    await connect();
    const quantities = () => [push, practice].map(m => m.mock.calls.map(c => c[2]));
    const setStatus = async (status: 'active' | 'archived', minute: number) => {
      const { productId } = await ds.getRepository(SellerSku).findOneByOrFail({ id: shirt });
      await ds.getRepository(SellerProduct).update({ id: productId }, { status });
      stock.changed.next({ businessId: 'biz-a', skuIds: [shirt] });
      await sync.tick(at(minute));
      await sync.tick(at(minute + 1));
    };

    await sync.tick(at(0));
    await setStatus('archived', 1);
    await setStatus('active', 3);
    expect(quantities()).toEqual([
      [5, 0, 5],
      [5, 0, 5],
    ]);
  });

  it('takes no stock for orders that had left before the marketplace was connected', async () => {
    const id = await connect({ ordersReadUntil: null, createdAt: at(0) });
    const order = (orderId: string, status: IncomingOrder['status'], minute: number): IncomingOrder => ({
      orderId,
      status,
      orderedAt: at(minute),
      items: [],
    });
    const left = order('LEFT', 'shipped', -60);
    const open = order('OPEN', 'packed', -60); // still on the shelf
    const later = order('LATER', 'shipped', 1);
    jest.spyOn(sandbox, 'pullOrders').mockResolvedValue({ orders: [left, open, later], until: at(5) });
    await sync.tick(at(5));
    expect(ingest.mock.calls).toEqual([
      ['biz-a', 'flipkart', [left], { connectionId: id, takeStock: false }],
      ['biz-a', 'flipkart', [open, later], { connectionId: id }],
    ]);
  });

  it('does nothing for a suspended business, an ended plan, and a connection that is off or was never checked', async () => {
    const push = jest.spyOn(sandbox, 'updateStock');
    for (const businessId of ['biz-a', 'biz-b', 'biz-c', 'biz-d']) await addSku('SHIRT', { businessId });
    await connect({ businessId: 'biz-a' });
    await connect({ businessId: 'biz-b' });
    await connect({ businessId: 'biz-c', status: 'off' });
    await connect({ businessId: 'biz-d', status: 'new' });
    suspendedIds.mockResolvedValue(['biz-a']);
    planEnded.mockImplementation((id: string) => Promise.resolve(id === 'biz-b'));
    await sync.tick(at(0));
    expect([push.mock.calls.length, await allJobs()]).toEqual([0, []]);
  });

  it('says once that a connection broke, sends nothing more in that round, and forgets it when it works', async () => {
    const push = jest.spyOn(sandbox, 'updateStock');
    for (const sku of ['A', 'B', 'C']) await addSku(sku);
    const id = await connect({ config: { fail: 'access' } });
    await sync.tick(at(0));
    await sync.tick(at(1));
    expect(push).toHaveBeenCalledTimes(2); // one in each round
    const broken = await connection(id);
    expect([broken.status, broken.lastError]).toEqual(['error', 'Practice: the marketplace does not accept the keys.']);
    expect(await alertsOf('connection-error')).toMatchObject([
      { level: 'error', text: 'Practice shop does not work: Practice: the marketplace does not accept the keys.' },
    ]);

    await ds.getRepository(SellerConnection).update({ id }, { config: {} });
    await sync.tick(at(10));
    expect(await connection(id)).toMatchObject({ status: 'ok', lastError: null });
    await ds.getRepository(SellerConnection).update({ id }, { config: { fail: 'access' } });
    await ds.getRepository(SellerSku).update({ sku: 'A' }, { stock: 1 });
    await sync.tick(at(11));
    expect(await alertsOf('connection-error')).toHaveLength(1); // the same day
    await connections.check('biz-a', id);
    await ds.getRepository(SellerConnection).update({ id }, { config: {} });
    await connections.check('biz-a', id);
    await ds.getRepository(SellerConnection).update({ id }, { config: { fail: 'access' } });
    await ds.getRepository(SellerSku).update({ sku: 'A' }, { stock: 2 });
    await sync.tick(at(12));
    expect(await alertsOf('connection-error')).toHaveLength(2); // the seller had repaired it: a new failure
  });

  it('reads the orders of the last 7 days first, then every 15 minutes from an hour before the last time', async () => {
    const id = await connect({ ordersReadUntil: null });
    const order = { orderId: 'OD1', status: 'new' as const, orderedAt: at(0), items: [] };
    const pull = jest
      .spyOn(sandbox, 'pullOrders')
      .mockResolvedValueOnce({ orders: [order], until: at(-2 * 24 * 60) }) // a part
      .mockResolvedValueOnce({ orders: [], until: at(0) });
    await sync.tick(at(0));
    expect(pull.mock.calls.map(c => c[1].getTime())).toEqual([
      expect.closeTo(at(-7 * 24 * 60).getTime(), -4),
      at(-2 * 24 * 60).getTime(),
    ]);
    expect(ingest.mock.calls).toEqual([['biz-a', 'flipkart', [order], { connectionId: id }]]);
    expect((await connection(id)).ordersReadUntil).toEqual(at(0));

    await sync.tick(at(14));
    expect(pull).toHaveBeenCalledTimes(2);
    pull.mockResolvedValue({ orders: [], until: at(15) });
    await sync.tick(at(15));
    expect(pull.mock.calls[2][1]).toEqual(at(-60));
  });

  it('does not move on when the orders could not be saved, and when reading stopped it waits 15 minutes', async () => {
    const id = await connect({ ordersReadUntil: at(-30) });
    const order = { orderId: 'OD1', status: 'new' as const, orderedAt: at(0), items: [] };
    const pull = jest.spyOn(sandbox, 'pullOrders').mockResolvedValue({ orders: [order], until: at(0) });
    ingest.mockRejectedValueOnce(new Error('SQLITE_BUSY: buyer Asha'));
    await sync.tick(at(0));
    expect((await connection(id)).ordersReadUntil).toEqual(at(-30));
    expect((await allJobs())[0]).toMatchObject({
      status: 'queued',
      lastError: 'Something went wrong in Artha. It tries again by itself.',
    });
    pull.mockRejectedValue(new AdapterError('Too many orders', 'invalid'));
    await sync.tick(at(1));
    await sync.tick(at(2));
    await sync.tick(at(10));
    expect(pull).toHaveBeenCalledTimes(2);
    await sync.tick(at(17));
    expect(pull).toHaveBeenCalledTimes(3);
  });

  it('makes practice orders from the own products, with the same numbers each time', async () => {
    await addSku('SHIRT', { pricePaise: 49_900 });
    await addSku('OTHER', { pricePaise: 100, businessId: 'biz-b' });
    const id = await connect({ config: { orders: '3' }, ordersReadUntil: null });
    await sync.syncNow('biz-a', id);
    await sync.syncNow('biz-a', id);
    const orders = (ingest.mock.calls as [string, string, IncomingOrder[]][]).map(c => c[2]);
    const numbers = orders.map(o => o.map(({ orderId }) => orderId));
    expect(numbers).toEqual([numbers[0], numbers[0]]);
    expect(numbers[0]).toEqual([1, 2, 3].map(n => `TEST-${id.slice(0, 8)}-${n}`));
    expect(orders[0][0].items).toEqual([{ sku: 'SHIRT', name: 'SHIRT', qty: 1, pricePaise: 49_900 }]);
  });

  it('with the real order intake: practice orders take stock once, and the other marketplaces hear of it', async () => {
    const reader = new SellerCatalogReader(ds.getRepository(SellerProduct), ds.getRepository(SellerSku));
    const orders = new SellerOrdersService(
      ds.getRepository(SellerOrder),
      ds.getRepository(SellerPlatform),
      ds.getRepository(SellerProfile),
      reader,
      stock,
      { pricing: () => Promise.resolve(pricing) } as never,
      new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never),
    );
    ingest.mockImplementation(orders.ingest.bind(orders));
    await ds.getRepository(SellerPlatform).insert(SEED_PLATFORMS);
    const shirt = await addSku('SHIRT', { stock: 5, pricePaise: 49_900 });
    const other = await connect({ platformId: 'meesho' });
    const id = await connect({ config: { orders: '3' }, ordersReadUntil: null });
    const left = async () => (await ds.getRepository(SellerSku).findOneByOrFail({ id: shirt })).stock;

    await sync.tick(at(0));
    expect(await left()).toBe(2);
    await sync.tick(at(1));
    expect([(await sent(id, shirt))?.qty, (await sent(other, shirt))?.qty]).toEqual([2, 2]);

    await sync.syncNow('biz-a', id); // reads the same orders again
    const { items } = await orders.list('biz-a', {}, true);
    expect([await left(), items.length]).toEqual([2, 3]);
    expect(items.every(o => o.platformId === 'flipkart' && o.status === 'new')).toBe(true);
    for (const { id: orderId } of items) await orders.cancel('biz-a', orderId, true);
    await sync.syncNow('biz-a', id);
    expect([await left(), (await sent(id, shirt))?.qty]).toEqual([5, 5]);
  });

  it('answers another business with 404 and shows it nothing', async () => {
    await addSku('SHIRT');
    const id = await connect();
    await sync.tick(at(0));
    await expect(sync.syncNow('biz-b', id)).rejects.toThrow('Connection not found');
    expect((await jobs.list('biz-b', {})).total).toBe(0);
    expect((await jobs.list('biz-b', { connectionId: id })).total).toBe(0);
    expect(await sync.runNow('biz-b')).toEqual({ done: 0, failed: 0, waiting: 0 });
  });

  it('keeps the newest 3,000 finished jobs of a business, and all that wait or stopped', async () => {
    const insert = (count: number, more: (i: number) => Partial<SellerJob>) =>
      ds.transaction(async tx => {
        for (let i = 0; i < count; i += 100)
          await tx.getRepository(SellerJob).insert(
            Array.from({ length: 100 }, (_, n) => ({
              businessId: 'biz-a',
              connectionId: 'c',
              type: 'push_stock' as const,
              nextRunAt: at(0),
              ...more(i + n),
              payload: {} as never,
            })),
          );
      });
    await insert(KEEP_JOBS + 200, i => ({ status: 'done', finishedAt: at(i) }));
    await insert(100, i => ({ status: 'dead', queuedKey: `stopped:${i}`, finishedAt: at(0) }));
    await insert(100, i => ({ status: 'done', finishedAt: at(i), businessId: 'biz-b' }));
    await jobs.trim('biz-a');
    expect(await jobRows.countBy({ businessId: 'biz-a', status: 'done' })).toBe(KEEP_JOBS);
    expect(await jobRows.countBy({ status: 'dead' })).toBe(100);
    expect(await jobRows.countBy({ businessId: 'biz-b' })).toBe(100);
    expect(await jobRows.findOneBy({ businessId: 'biz-a', status: 'done', finishedAt: at(199) })).toBeNull();
  });

  describe('with 10,000 SKUs', () => {
    const COUNT = 10_000;
    beforeEach(async () => {
      await ds.transaction(async tx => {
        for (let i = 0; i < COUNT; i += 500) {
          const part = Array.from({ length: 500 }, (_, n) => i + n);
          await tx
            .getRepository(SellerProduct)
            .insert(part.map(n => ({ id: `p-${n}`, businessId: 'biz-a', name: `Product ${n}`, images: [] })));
          await tx.getRepository(SellerSku).insert(
            part.map(n => ({
              id: `s-${n}`,
              businessId: 'biz-a',
              productId: `p-${n}`,
              sku: `SKU-${n}`,
              stock: 5,
              pricePaise: 100,
            })),
          );
        }
      });
    });

    it('a round with nothing to do takes a few milliseconds, and a changed import few writes', async () => {
      const id = await connect();
      await ds.transaction(async tx => {
        for (let i = 0; i < COUNT; i += 500)
          await tx.getRepository(SellerSyncState).insert(
            Array.from({ length: 500 }, (_, n) => ({
              businessId: 'biz-a',
              connectionId: id,
              skuId: `s-${i + n}`,
              qty: 5,
              pricePaise: 100,
            })),
          );
      });
      await sync.tick(at(0)); // warm
      const times: number[] = [];
      for (let i = 1; i <= 5; i++) {
        const started = performance.now();
        await sync.tick(at(i));
        times.push(performance.now() - started);
      }
      if (process.env.SHOW_TIMES)
        process.stdout.write(`a round (two scans) of 10,000 SKUs: ${Math.min(...times).toFixed(1)} ms\n`);
      expect(await allJobs()).toEqual([]);
      expect(Math.min(...times)).toBeLessThan(60); // two scans of about 10 ms on a slow PC with 8 GB; the rest is margin

      const write = jest.spyOn(jobRows, 'createQueryBuilder');
      await stock.set(
        'biz-a',
        Array.from({ length: 5000 }, (_, n) => ({ skuId: `s-${n}`, qty: 7 })),
      );
      const started = performance.now();
      await sync.queueChanged(at(10));
      expect(await jobRows.countBy({ status: 'queued' })).toBe(5000);
      expect(write.mock.calls.length).toBeLessThanOrEqual(13);
      expect(performance.now() - started).toBeLessThan(5000);
    }, 60_000);
  });
});
