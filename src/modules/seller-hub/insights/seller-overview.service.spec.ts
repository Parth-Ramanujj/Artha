import { DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerChannel } from '../entities/seller-channel.entity';
import { SellerConnection } from '../entities/seller-connection.entity';
import { SellerDocument } from '../entities/seller-document.entity';
import { SellerJob } from '../entities/seller-job.entity';
import { SellerListing, SellerMapping } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerDocumentsService } from '../seller-documents.service';
import { SellerHubService } from '../seller-hub.service';
import { SellerProfileService } from '../seller-profile.service';
import { SellerTickService } from '../seller-tick.service';
import type { SellerRole } from '../team/seller-roles';
import { SellerAlertsService } from './seller-alerts.service';
import { SellerOverviewService } from './seller-overview.service';
import { SellerStockOutService } from './seller-stock-out.service';

const NOW = new Date('2026-12-30T08:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

describe('SellerOverviewService (SQLite)', () => {
  let ds: DataSource;
  let service: SellerOverviewService;
  let alerts: SellerAlertsService;

  const overview = (role: SellerRole = 'owner', businessId = 'biz-a') => service.overview({ businessId, role }, NOW);
  const actions = async (role?: SellerRole) => (await overview(role)).actions.map(a => [a.level, a.link, a.text]);

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SellerAlert,
        SellerChannel,
        SellerConnection,
        SellerDocument,
        SellerJob,
        SellerListing,
        SellerMapping,
        SellerOrder,
        SellerPlatform,
        SellerProduct,
        SellerProfile,
        SellerSku,
      ],
      synchronize: true,
    }).initialize();
    const audit = { logInfo: jest.fn() } as unknown as AuditService;
    const hub = new SellerHubService(ds.getRepository(SellerPlatform), ds.getRepository(SellerChannel), audit);
    await hub.seedPlatforms();
    alerts = new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never);
    service = new SellerOverviewService(
      ds.getRepository(SellerSku),
      ds.getRepository(SellerListing),
      ds.getRepository(SellerMapping),
      ds.getRepository(SellerOrder),
      ds.getRepository(SellerJob),
      ds.getRepository(SellerConnection),
      hub,
      new SellerProfileService(ds.getRepository(SellerProfile), audit),
      new SellerDocumentsService(ds.getRepository(SellerDocument), { isS3Available: () => false } as never, audit),
      alerts,
      new SellerStockOutService(ds.getRepository(SellerSku), alerts, {} as never, new SellerTickService()),
    );
  });
  afterEach(() => ds.destroy());

  /** A business with one of every problem. */
  const fill = async (businessId = 'biz-a') => {
    const product = async (over: Partial<SellerProduct>) =>
      (await ds.getRepository(SellerProduct).insert({ businessId, name: 'P', images: [], ...over })).identifiers[0]
        .id as string;
    const bare = await product({});
    const full = await product({ hsn: '6109', gstRate: 5, weightG: 200, images: [{ id: '1' } as never] });
    const old = await product({ status: 'archived' });
    const sku = (productId: string, code: string, over: Partial<SellerSku> = {}) =>
      ds.getRepository(SellerSku).insert({ businessId, productId, sku: code, pricePaise: 100, stock: 5, ...over });
    await sku(bare, 'B1');
    await sku(bare, 'B2', { pricePaise: null });
    const out = (await sku(full, 'F1', { stock: 0 })).identifiers[0].id as string;
    await sku(old, 'O1', { pricePaise: null });

    const listing = (platformId: string, skuId: string, status: SellerListing['status']) =>
      ds.getRepository(SellerListing).insert({ businessId, platformId, skuId, status });
    await listing('flipkart', out, 'live');
    await listing('flipkart', 'x', 'rejected');
    await listing('meesho', 'x', 'draft');

    const order = (orderId: string, over: Partial<SellerOrder>) =>
      ds.getRepository(SellerOrder).insert({
        businessId,
        platformId: 'flipkart',
        orderId,
        items: [],
        totalPaise: 0,
        orderedAt: NOW,
        dispatchBy: hours(48),
        settlements: [],
        ...over,
      });
    await order('late', { dispatchBy: hours(-1) });
    await order('packed late', { status: 'packed', dispatchBy: hours(-1) });
    await order('at risk', { dispatchBy: hours(11) });
    await order('ok', { dispatchBy: hours(13) });
    await order('gone', { status: 'delivered', dispatchBy: hours(-1), settlementState: 'short' });

    await ds
      .getRepository(SellerJob)
      .insert({ businessId, connectionId: 'c', type: 'push_stock', payload: {}, status: 'dead', nextRunAt: NOW });
    await ds
      .getRepository(SellerConnection)
      .insert({ businessId, platformId: 'flipkart', adapter: 'sandbox', label: 'x', config: {}, status: 'error' });
    await ds.getRepository(SellerDocument).insert([
      { businessId, type: 'fssai', expiresOn: '2026-12-29' },
      { businessId, type: 'iec', expiresOn: '2027-01-29' },
      { businessId, type: 'tan', expiresOn: '2027-01-30' }, // 31 days
    ]);
    await ds
      .getRepository(SellerChannel)
      .insert({ businessId, platformId: 'flipkart', status: 'applied', doneSteps: [] });
  };

  it('lists every problem once, the urgent ones first, each with the tab that fixes it', async () => {
    await fill();
    await fill('biz-b');
    const got = await actions();
    expect(got.filter(a => a[0] === 'error')).toEqual([
      ['error', 'orders?sla=breached', '2 orders are late for dispatch'],
      ['error', 'connections', '1 connection does not work'],
      ['error', 'connections?jobs=dead', '1 update to a marketplace failed and stopped'],
      ['error', 'documents', '1 paper has expired'],
    ]);
    expect(got.slice(4)).toEqual(
      expect.arrayContaining([
        ['warning', 'orders?sla=at_risk', '1 order has to leave in the next 12 hours'],
        ['warning', 'payments?state=short', '1 order was paid less than expected'],
        ['warning', 'stock?issue=out', '1 SKU is out of stock but still listed on a marketplace'],
        ['warning', 'documents', '1 paper expires in the next 30 days'],
        ['warning', 'catalog?issue=hsn', '2 SKUs have no HSN code'],
        ['warning', 'catalog?issue=gst', '2 SKUs have no GST %'],
        ['warning', 'catalog?issue=weight', '2 SKUs have no weight'],
        ['warning', 'catalog?issue=price', '1 SKU has no price'],
        ['warning', 'catalog?issue=photo', '2 SKUs have no photo'],
        ['warning', 'listings?state=rejected', '1 listing was rejected'],
      ]),
    );
    expect(got.some(a => a[1] === 'profile')).toBe(true); // Flipkart asks for the GSTIN and the bank
    const { listings, readiness } = await overview();
    expect(listings).toEqual([
      { platformId: 'flipkart', name: 'Flipkart', draft: 0, submitted: 0, live: 1, rejected: 1 },
      { platformId: 'meesho', name: 'Meesho', draft: 1, submitted: 0, live: 0, rejected: 0 },
    ]);
    expect(readiness).toHaveLength(14);
    expect(readiness!.find(r => r.platformId === 'flipkart')).toMatchObject({ percent: 0 });
  });

  it('gives a warehouse person no paper, money or connection facts, and a catalog person no orders', async () => {
    await fill();
    await alerts.raise('biz-a', [
      { key: '1', level: 'error', text: 'Order late', link: 'orders?q=1' },
      { key: '2', level: 'error', text: 'Paid short', link: 'payments' },
      { key: '3', level: 'error', text: 'Paper expired', link: 'documents' },
    ]);
    const warehouse = await overview('warehouse');
    expect(warehouse.actions.map(a => a.link)).toEqual([
      'orders?sla=breached',
      'orders?sla=at_risk',
      'stock?issue=out',
    ]);
    expect([warehouse.readiness, warehouse.listings]).toEqual([null, null]);
    expect(warehouse.gettingStarted.map(s => s.key)).toEqual(['order']);
    expect([warehouse.alerts.map(a => a.text), warehouse.unread]).toEqual([['Order late'], 1]);

    const catalog = await overview('catalog');
    expect(new Set(catalog.actions.map(a => a.link.split('?')[0]))).toEqual(new Set(['stock', 'catalog', 'listings']));
    expect([catalog.readiness, catalog.unread]).toEqual([null, 0]);
    expect(new Set((await actions('accountant')).map(a => a[1].split('?')[0]))).toEqual(
      new Set(['orders', 'payments', 'documents', 'profile']),
    );
  });

  it('shows a new business where to start, and ticks off what is done', async () => {
    const steps = async () => (await overview()).gettingStarted.map(s => [s.key, s.done]);
    expect(await overview()).toMatchObject({ actions: [], listings: [], alerts: [], unread: 0 });
    expect(await steps()).toEqual([
      ['details', false],
      ['product', false],
      ['listing', false],
      ['order', false],
    ]);
    await fill();
    await ds.getRepository(SellerProfile).insert({
      businessId: 'biz-a',
      legalName: 'Asha Traders',
      gstin: '24AAACC1206D1ZM',
      addresses: [{ kind: 'pickup', line1: 'x', city: 'Surat', state: 'Gujarat', pincode: '395003' }],
    });
    expect((await steps()).every(([, done]) => done)).toBe(true);
  });
});
