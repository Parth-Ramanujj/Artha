import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { Subject } from 'rxjs';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../../config/app-validation';
import { AuditService } from '../../audit/audit.service';
import { BusinessService } from '../../business/business.service';
import { ShopifyService } from '../../commerce/shopify.service';
import { NotificationService } from '../../conversation/notification.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerStockService } from '../catalog/seller-stock.service';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerMember } from '../entities/seller-member.entity';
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
import { SellerTickService } from '../seller-tick.service';
import { controllers, providers } from './index';

const ENTITIES = [
  SellerAlert,
  SellerInvoiceCounter,
  SellerMember,
  SellerOrder,
  SellerPlatform,
  SellerProduct,
  SellerProfile,
  SellerSettings,
  SellerSku,
  SellerWarehouse,
  SellerWarehouseStock,
];

describe('the order routes', () => {
  let ds: DataSource;
  let app: INestApplication;
  let keyId: string;
  const http = () => request(app.getHttpServer() as never);
  const file = Buffer.from('Order ID,SKU,Qty,Price\nOD1,SHIRT,2,100\nOD2,SHIRT,x,100');

  beforeEach(async () => {
    keyId = 'owner';
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: ENTITIES,
      synchronize: true,
    }).initialize();
    await ds.getRepository(SellerPlatform).insert(SEED_PLATFORMS.map(p => ({ ...p, isActive: true })));
    const product = { id: 'p', businessId: 'biz-a', name: 'Shirt', images: [] };
    await ds.getRepository(SellerProduct).insert(product);
    await ds
      .getRepository(SellerSku)
      .insert({ businessId: 'biz-a', productId: 'p', sku: 'SHIRT', stock: 9, costPaise: 77 });
    await ds.getRepository(SellerMember).insert({ businessId: 'biz-a', memberId: 'packer', role: 'warehouse' });
    const moduleRef = await Test.createTestingModule({
      controllers,
      providers: [
        ...providers,
        SellerAlertsService,
        SellerCatalogReader,
        SellerSettingsService,
        SellerStockService,
        SellerTickService,
        ...ENTITIES.map(e => ({ provide: getRepositoryToken(e, 'data'), useValue: ds.getRepository(e as never) })),
        { provide: ShopifyService, useValue: { ordered: new Subject() } },
        { provide: AuditService, useValue: { logInfo: jest.fn() } },
        { provide: BusinessService, useValue: { suspendedIds: () => Promise.resolve([]) } },
        { provide: NotificationService, useValue: { notify: jest.fn() } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use((req: { apiKey?: unknown }, _res: unknown, next: () => void) => {
      req.apiKey = { id: keyId, businessId: 'biz-a', role: 'operator', name: 'Asha' };
      next();
    });
    applyGlobalValidation(app);
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    await ds.destroy();
  });

  it('takes a file from the preview to the list', async () => {
    const seen = await http()
      .post('/api/seller-hub/orders/import/preview')
      .attach('file', file, 'orders.csv')
      .expect(200);
    expect(seen.body).toEqual({
      headings: ['Order ID', 'SKU', 'Qty', 'Price'],
      columns: { orderId: 0, sku: 1, qty: 2, price: 3 },
      rows: [
        ['OD1', 'SHIRT', '2', '100'],
        ['OD2', 'SHIRT', 'x', '100'],
      ],
      rowCount: 2,
    });
    const send = (columns: unknown) =>
      http()
        .post('/api/seller-hub/orders/import')
        .field('platformId', 'flipkart')
        .field('columns', JSON.stringify(columns))
        .attach('file', file, 'orders.csv');
    await send({ orderId: 0 }).expect(400);
    const sent = await send((seen.body as { columns: object }).columns).expect(200);
    expect(sent.body).toMatchObject({ created: 1, errorCount: 1 });
    await http().post('/api/seller-hub/orders/import').field('platformId', 'flipkart').expect(400);

    const list = await http().get('/api/seller-hub/orders?status=new&page=1').expect(200);
    expect(list.body).toMatchObject({
      total: 1,
      items: [{ orderId: 'OD1', items: [{ costPaise: 77 }], settledPaise: null }],
    });
  });

  it('opens orders and returns to warehouse staff, without costs, and no payments (worked example 14)', async () => {
    const sale = await http()
      .post('/api/seller-hub/orders')
      .send({ items: [{ sku: 'SHIRT', qty: 1, pricePaise: 5000 }] })
      .expect(201);
    keyId = 'packer';
    const list = await http().get('/api/seller-hub/orders').expect(200);
    expect(list.body).toMatchObject({ items: [{ orderId: 'D-000001', items: [{ costPaise: null }] }] });
    expect(JSON.stringify(list.body)).not.toMatch(/settle|expected/);
    await http().get('/api/seller-hub/orders/returns?days=7').expect(200);
    await http().get('/api/seller-hub/orders/settlements').expect(403);
    await http().post('/api/seller-hub/orders/settlements/import/preview').attach('file', file, 'a.csv').expect(403);
    const { id } = sale.body as { id: string };
    await http().get(`/api/seller-hub/orders/${id}`).expect(200);
    await http().get('/api/seller-hub/orders/00000000-0000-4000-8000-000000000000').expect(404);
    await http()
      .post('/api/seller-hub/orders/status')
      .send({ ids: [id], status: 'new', extra: 1 })
      .expect(400);
    const labels = await http()
      .post('/api/seller-hub/orders/documents')
      .send({ ids: [id], kind: 'label' })
      .expect(200);
    expect((labels.body as { blocked: unknown[] }).blocked).toHaveLength(1);
  });

  it('answers a payment file and its list to the owner', async () => {
    const paid = Buffer.from('Order ID,Settlement Amount,UTR\nOD9,100,U1');
    const seen = await http()
      .post('/api/seller-hub/orders/settlements/import/preview')
      .attach('file', paid, 'paid.csv')
      .expect(200);
    expect((seen.body as { columns: object }).columns).toEqual({ orderId: 0, amount: 1, ref: 2 });
    const done = await http()
      .post('/api/seller-hub/orders/settlements/import')
      .field('platformId', 'flipkart')
      .field('columns', '{"orderId":0,"amount":1,"ref":2}')
      .attach('file', paid, 'paid.csv')
      .expect(200);
    expect(done.body).toMatchObject({ updated: 0, unknownOrders: ['OD9'], errorCount: 0 });
    await http().get('/api/seller-hub/orders/settlements?state=unpaid').expect(200);
  });
});
