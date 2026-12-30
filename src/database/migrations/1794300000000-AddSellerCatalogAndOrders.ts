import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions, TableIndex } from 'typeorm';
import { portableColumn, portableTable } from '../portable-table';

interface TableSpec {
  name: string;
  columns: TableColumnOptions[];
  indexes?: [name: string, columns: string[], unique?: 'unique'][];
}

/** Seller Hub: the catalog with its stock, listings, prices, connections, jobs, alerts, orders and team. */
function tables(isPostgres: boolean): TableSpec[] {
  const id = { name: 'id', type: 'varchar', length: '36', isPrimary: true, generationStrategy: 'uuid' } as const;
  const text = (name: string, length: number, more: Partial<TableColumnOptions> = {}): TableColumnOptions => ({
    name,
    type: 'varchar',
    length: String(length),
    ...more,
  });
  const maybe = { isNullable: true };
  const ref = (name: string) => text(name, 36);
  const int = (name: string, more: Partial<TableColumnOptions> = {}) => ({ name, type: 'integer', ...more });
  const float = (name: string) => ({ name, type: 'float', ...maybe });
  const long = (name: string, more: Partial<TableColumnOptions> = {}) => ({ name, type: 'text', ...more });
  const flag = (name: string) => ({ name, type: 'boolean', default: false });
  /** The type of dateColumnType(). */
  const date = (name: string, more: Partial<TableColumnOptions> = {}) => ({
    name,
    type: isPostgres ? 'timestamp' : 'text',
    ...more,
  });
  const now = (name: string) => ({ name, type: 'datetime', default: 'CURRENT_TIMESTAMP' });
  const created = now('createdAt');
  const updated = now('updatedAt');
  const business = ref('businessId');

  return [
    {
      name: 'seller_products',
      columns: [
        id,
        business,
        text('name', 120),
        text('category', 80, maybe),
        text('brand', 60, maybe),
        text('title', 200, maybe),
        text('description', 2000, maybe),
        text('bullets', 1500, maybe),
        text('keywords', 500, maybe),
        text('hsn', 8, maybe),
        float('gstRate'),
        int('weightG', maybe),
        float('lengthCm'),
        float('widthCm'),
        float('heightCm'),
        text('countryOfOrigin', 60, maybe),
        text('material', 200, maybe),
        text('care', 300, maybe),
        text('manufacturer', 300, maybe),
        text('packer', 300, maybe),
        text('importer', 300, maybe),
        text('fssaiNo', 14, maybe),
        int('shelfLifeDays', maybe),
        text('sizeChart', 2000, maybe),
        text('videoUrl', 500, maybe),
        long('images'),
        text('status', 10, { default: "'active'" }),
        created,
        updated,
      ],
      indexes: [['IDX_seller_products_business', ['businessId', 'status']]],
    },
    {
      name: 'seller_skus',
      columns: [
        id,
        business,
        ref('productId'),
        text('sku', 80),
        text('color', 60, maybe),
        text('size', 60, maybe),
        text('packSize', 60, maybe),
        text('ean', 14, maybe),
        int('mrpPaise', maybe),
        int('pricePaise', maybe),
        int('costPaise', maybe),
        int('stock', { default: 0 }),
        int('lowStockAt', maybe),
        int('sortOrder', { default: 0 }),
        created,
        updated,
      ],
      indexes: [
        ['UQ_seller_skus_business_sku', ['businessId', 'sku'], 'unique'],
        ['IDX_seller_skus_product', ['productId']],
      ],
    },
    {
      name: 'seller_product_versions',
      columns: [
        id,
        business,
        ref('productId'),
        text('reason', 10),
        text('changedBy', 100, maybe),
        long('snapshot'),
        created,
      ],
      indexes: [
        ['IDX_seller_product_versions_product', ['productId', 'createdAt']],
        ['IDX_seller_product_versions_business', ['businessId', 'createdAt']],
      ],
    },
    {
      name: 'seller_warehouses',
      columns: [id, business, text('name', 80), text('pincode', 10, maybe), created],
      indexes: [['IDX_seller_warehouses_business', ['businessId']]],
    },
    {
      name: 'seller_warehouse_stock',
      columns: [id, business, ref('warehouseId'), ref('skuId'), int('qty', { default: 0 }), updated],
      indexes: [
        ['UQ_seller_warehouse_stock_warehouse_sku', ['warehouseId', 'skuId'], 'unique'],
        ['IDX_seller_warehouse_stock_sku', ['skuId']],
      ],
    },
    {
      name: 'seller_mappings',
      columns: [
        id,
        business,
        text('platformId', 40),
        long('categories'),
        long('columns'),
        text('sheetName', 100, maybe),
        int('headerRow', maybe),
        updated,
      ],
      indexes: [['UQ_seller_mappings_business_platform', ['businessId', 'platformId'], 'unique']],
    },
    {
      name: 'seller_listings',
      columns: [
        id,
        business,
        text('platformId', 40),
        ref('skuId'),
        text('status', 10, { default: "'draft'" }),
        text('reason', 500, maybe),
        text('title', 250, maybe),
        int('pricePaise', maybe),
        text('channelListingId', 80, maybe),
        flag('paused'),
        date('submittedAt', maybe),
        created,
        updated,
      ],
      indexes: [
        ['UQ_seller_listings_business_platform_sku', ['businessId', 'platformId', 'skuId'], 'unique'],
        ['IDX_seller_listings_sku', ['skuId']],
      ],
    },
    {
      name: 'seller_settings',
      columns: [
        text('businessId', 36, { isPrimary: true }),
        long('pricing'),
        long('telegramToken', maybe),
        text('telegramChatId', 60, maybe),
        long('webhookUrl', maybe),
        long('webhookSecret', maybe),
        text('alertEmail', 200, maybe),
        flag('telegramStarted'),
        updated,
      ],
    },
    {
      name: 'seller_connections',
      columns: [
        id,
        business,
        text('platformId', 40),
        text('adapter', 20),
        text('label', 80),
        long('config'),
        long('secrets', maybe),
        int('buffer', { default: 0 }),
        text('status', 10, { default: "'new'" }),
        text('lastError', 300, maybe),
        date('lastCheckAt', maybe),
        date('lastSyncAt', maybe),
        date('ordersReadUntil', maybe),
        created,
        updated,
      ],
      indexes: [['IDX_seller_connections_business_platform', ['businessId', 'platformId']]],
    },
    {
      name: 'seller_sync_states',
      columns: [id, business, ref('connectionId'), ref('skuId'), int('qty', maybe), int('pricePaise', maybe), updated],
      indexes: [['UQ_seller_sync_states_connection_sku', ['connectionId', 'skuId'], 'unique']],
    },
    {
      name: 'seller_jobs',
      columns: [
        id,
        business,
        ref('connectionId'),
        text('type', 20),
        text('queuedKey', 160, maybe),
        long('payload'),
        text('status', 10, { default: "'queued'" }),
        int('attempts', { default: 0 }),
        int('maxAttempts', { default: 6 }),
        date('nextRunAt'),
        text('lastError', 300, maybe),
        date('finishedAt', maybe),
        created,
        updated,
      ],
      indexes: [
        ['UQ_seller_jobs_queued_key', ['queuedKey'], 'unique'],
        ['IDX_seller_jobs_status_next', ['status', 'nextRunAt']],
        ['IDX_seller_jobs_business_created', ['businessId', 'createdAt']],
      ],
    },
    {
      name: 'seller_calls',
      columns: [
        id,
        business,
        ref('connectionId'),
        text('method', 10),
        text('url', 300),
        int('status', maybe),
        int('durationMs'),
        text('requestId', 100, maybe),
        created,
      ],
      indexes: [['IDX_seller_calls_business_created', ['businessId', 'createdAt']]],
    },
    {
      name: 'seller_alerts',
      columns: [
        id,
        business,
        text('dedupeKey', 160),
        text('level', 10),
        text('text', 300),
        text('link', 200, maybe),
        date('sentAt', maybe),
        date('readAt', maybe),
        created,
      ],
      indexes: [
        ['UQ_seller_alerts_business_key', ['businessId', 'dedupeKey'], 'unique'],
        ['IDX_seller_alerts_business_created', ['businessId', 'createdAt']],
        ['IDX_seller_alerts_sent', ['sentAt']],
      ],
    },
    {
      name: 'seller_orders',
      columns: [
        id,
        business,
        text('platformId', 40),
        text('connectionId', 36, maybe),
        text('requestId', 36, maybe),
        text('orderId', 80),
        text('status', 10, { default: "'new'" }),
        text('rawStatus', 60, maybe),
        long('items'),
        int('totalPaise'),
        date('orderedAt'),
        date('dispatchBy'),
        text('buyerName', 100, maybe),
        text('buyerState', 60, maybe),
        text('buyerPincode', 10, maybe),
        text('awb', 60, maybe),
        text('courier', 60, maybe),
        text('invoiceNo', 16, maybe),
        date('invoicedAt', maybe),
        long('invoiceSeller', maybe),
        long('returnRecord', maybe),
        int('expectedPayoutPaise', maybe),
        long('settlements'),
        int('settledPaise', maybe),
        text('settlementState', 10, maybe),
        created,
        updated,
      ],
      indexes: [
        ['UQ_seller_orders_business_platform_order', ['businessId', 'platformId', 'orderId'], 'unique'],
        ['UQ_seller_orders_business_request', ['businessId', 'requestId'], 'unique'],
        ['IDX_seller_orders_business_ordered', ['businessId', 'orderedAt']],
        ['IDX_seller_orders_status_dispatch', ['status', 'dispatchBy']],
      ],
    },
    {
      name: 'seller_invoice_counters',
      columns: [
        text('businessId', 36, { isPrimary: true }),
        text('financialYear', 5, { isPrimary: true }),
        int('last', { default: 0 }),
      ],
    },
    {
      name: 'seller_members',
      columns: [id, business, ref('memberId'), text('role', 12), created, updated],
      indexes: [['UQ_seller_members_business_member', ['businessId', 'memberId'], 'unique']],
    },
  ];
}

/** The seller panel of one business at one marketplace. */
const PANEL_URL: TableColumnOptions = { name: 'panelUrl', type: 'varchar', length: '500', isNullable: true };

export class AddSellerCatalogAndOrders1794300000000 implements MigrationInterface {
  name = 'AddSellerCatalogAndOrders1794300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('seller_channels', PANEL_URL.name)))
      await queryRunner.addColumn('seller_channels', new TableColumn(portableColumn(queryRunner, PANEL_URL)));
    for (const { name, columns, indexes } of tables(queryRunner.connection.options.type === 'postgres')) {
      if (await queryRunner.hasTable(name)) continue;
      await queryRunner.createTable(portableTable(queryRunner, { name, columns }), true);
      for (const [index, columnNames, unique] of indexes ?? [])
        await queryRunner.createIndex(name, new TableIndex({ name: index, columnNames, isUnique: !!unique }));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('seller_channels', PANEL_URL.name))
      await queryRunner.dropColumn('seller_channels', PANEL_URL.name);
    for (const { name } of tables(false).reverse()) await queryRunner.dropTable(name, true);
  }
}
