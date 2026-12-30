// Jest maps archiver to a stub; the .xlsx writer of exceljs needs its own real one.
jest.mock('archiver', () => jest.requireActual<object>('../../../../node_modules/exceljs/node_modules/archiver'));
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityTarget, type ObjectLiteral } from 'typeorm';
import { writeCsv, writeWorkbook, type Cell } from '../../../common/utils/workbook';
import { StudioProduct } from '../../message-studio/entities/studio-product.entity';
import { SellerSyncState } from '../entities/seller-connection.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerProductVersion } from '../entities/seller-product-version.entity';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import type { ListProductsDto } from './catalog.dto';
import { SellerCatalogReader } from './seller-catalog-reader.service';
import { SellerCatalogWriter } from './seller-catalog-writer.service';
import { SellerCopyService } from './seller-copy.service';
import { SellerPhotosService } from './seller-photos.service';
import { SellerProductFilesService } from './seller-product-files.service';
import { SellerProductsService } from './seller-products.service';
import { SellerStockService } from './seller-stock.service';
import { SellerWarehousesService } from './seller-warehouses.service';

const A = 'biz-a';
const B = 'biz-b';
const ENTITIES = [
  SellerProduct,
  SellerSku,
  SellerProductVersion,
  SellerListing,
  SellerSyncState,
  SellerWarehouse,
  SellerWarehouseStock,
  SellerOrder,
  StudioProduct,
];

describe('The product catalog', () => {
  let ds: DataSource;
  let stock: SellerStockService;
  let warehouses: SellerWarehousesService;
  let products: SellerProductsService;
  let files: SellerProductFilesService;
  let copies: SellerCopyService;
  let changed: string[][];
  const photos = {
    deleteFiles: jest.fn(),
    uploadBlockedReason: (): string | null => null,
    addLink: jest.fn(),
    addCopy: jest.fn(),
    restore: jest.fn(),
  };
  /** The real one, for the versions. */
  let realPhotos: SellerPhotosService;
  /** The files that are in the storage. */
  const stored = new Set<string>();
  const businesses = { mayUseSession: jest.fn() };
  const whatsapp = { getProducts: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    photos.addLink.mockResolvedValue([]);
    photos.addCopy.mockResolvedValue([]);
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: ENTITIES,
      synchronize: true,
    }).initialize();
    const repo = <T extends ObjectLiteral>(entity: EntityTarget<T>) => ds.getRepository(entity);
    stock = new SellerStockService(repo(SellerSku), repo(SellerWarehouse), repo(SellerWarehouseStock));
    changed = [];
    stock.changed.subscribe(e => changed.push(e.skuIds));
    const reader = new SellerCatalogReader(repo(SellerProduct), repo(SellerSku));
    warehouses = new SellerWarehousesService(repo(SellerWarehouse), repo(SellerWarehouseStock), reader);
    const writer = new SellerCatalogWriter(
      repo(SellerProduct),
      repo(SellerSku),
      repo(SellerProductVersion),
      stock,
      warehouses,
    );
    stored.clear();
    const storage = {
      isRemote: false,
      getFile: (key: string) =>
        stored.has(key)
          ? Promise.resolve(Buffer.of(1))
          : Promise.reject(Object.assign(new Error(), { code: 'ENOENT' })),
      deleteFile: (key: string) => Promise.resolve(stored.delete(key)),
    };
    realPhotos = new SellerPhotosService(repo(SellerProduct), storage as never, writer);
    photos.restore.mockImplementation(realPhotos.restore.bind(realPhotos));
    products = new SellerProductsService(
      repo(SellerProduct),
      repo(SellerSku),
      repo(SellerProductVersion),
      repo(SellerListing),
      repo(SellerSyncState),
      repo(SellerWarehouseStock),
      repo(SellerOrder),
      reader,
      writer,
      warehouses,
      stock,
      photos as never,
    );
    files = new SellerProductFilesService(reader, writer, warehouses);
    copies = new SellerCopyService(ds, businesses as never, whatsapp as never, reader, writer, photos as never);
  });
  afterEach(() => ds.destroy());

  const shirt = (businessId = A) =>
    products.create(businessId, {
      fields: { name: 'Shirt', brand: 'Kala', category: 'Men', hsn: '6109', gstRate: 5, weightG: 200 },
      skus: [
        { sku: 'SHIRT-S', fields: { size: 'S', mrpPaise: 99900, pricePaise: 49900, stock: 10 } },
        { sku: 'SHIRT-M', fields: { size: 'M', mrpPaise: 99900, pricePaise: 49900, stock: 5 } },
      ],
    });
  const mug = (businessId = A) =>
    products.create(businessId, {
      fields: { name: 'Mug', hsn: '6912' },
      skus: [{ sku: 'MUG', fields: { mrpPaise: 30000, pricePaise: 20000, stock: 7 } }],
    });
  const order = (skuId: string, businessId = A) =>
    ds.getRepository(SellerOrder).insert({
      businessId,
      platformId: 'direct',
      orderId: randomUUID(),
      items: [{ sku: 'X', skuId, name: 'X', qty: 1, pricePaise: 1, taken: [] }] as never,
      totalPaise: 1,
      orderedAt: new Date(),
      dispatchBy: new Date(),
      settlements: [],
    });
  const errorsOf = (err: { getResponse(): unknown }) => (err.getResponse() as { errors: unknown[] }).errors;
  const failure = (job: Promise<unknown>) =>
    job.then(
      () => fail('it was not refused'),
      err => err as never,
    );

  describe('making and changing a product', () => {
    it('keeps a product with its SKUs, and shows it only to its business', async () => {
      const made = await shirt();
      expect(made).toMatchObject({ name: 'Shirt', gstRate: 5, status: 'active', images: [] });
      expect(made.skus.map(s => [s.sku, s.size, s.stock, s.stockTotal])).toEqual([
        ['SHIRT-S', 'S', 10, 10],
        ['SHIRT-M', 'M', 5, 5],
      ]);
      expect((await products.list(B, {})).items).toEqual([]);
      for (const job of [
        products.get(B, made.id),
        products.update(B, made.id, { fields: { name: 'Mine' } }, 'x'),
        products.remove(B, made.id),
        products.setStatus(B, made.id, 'archived', 'x'),
        products.versions(B, made.id),
      ])
        await expect(job).rejects.toThrow('Product not found');
      expect(
        (await products.bulk(B, { reason: 'grid', products: [{ productId: made.id, fields: { name: 'Mine' } }] }, 'x'))
          .errors,
      ).toEqual([{ productId: made.id, skuId: null, field: null, message: 'Product not found' }]);
      expect((await products.get(A, made.id)).name).toBe('Shirt');
    });

    it('refuses a SKU that is in use, twice in one product, and makes nothing', async () => {
      await shirt();
      const wrong = { fields: { name: 'Other' }, skus: [{ sku: 'NEW' }, { sku: ' SHIRT-M ' }] };
      await expect(products.create(A, wrong)).rejects.toMatchObject({
        message: 'The SKU SHIRT-M is already used by "Shirt". Use another one.',
        response: { errors: [{ sku: 'SHIRT-M', field: 'sku' }] },
      });
      await expect(products.create(A, { fields: { name: 'T' }, skus: [{ sku: 'Z' }, { sku: 'Z' }] })).rejects.toThrow(
        'twice',
      );
      expect(await ds.getRepository(SellerProduct).count()).toBe(1);
      await shirt(B); // another business can use the same code
    });

    it('names every wrong value at once', async () => {
      const err = await failure(
        products.create(A, {
          fields: { hsn: '1' },
          skus: [{ sku: 'A', fields: { mrpPaise: 100, pricePaise: 200, ean: '1' } }],
        }),
      );
      expect(errorsOf(err)).toEqual([
        { sku: null, field: 'hsn', message: 'HSN has 4 to 8 digits' },
        { sku: null, field: 'name', message: 'Product name cannot be empty' },
        { sku: 'A', field: 'ean', message: expect.stringMatching('not valid') as string },
        { sku: 'A', field: 'pricePaise', message: 'The selling price ₹2 is above the MRP ₹1' },
      ]);
    });

    it('refuses more than 20,000 SKUs', async () => {
      const rows = Array.from({ length: 19_999 }, (_, i) => ({
        id: randomUUID(),
        businessId: A,
        productId: 'p',
        sku: `S${i}`,
      }));
      for (let i = 0; i < rows.length; i += 500) await ds.getRepository(SellerSku).insert(rows.slice(i, i + 500));
      await expect(shirt()).rejects.toThrow('You can keep 20,000 SKUs');
      await mug();
    });

    it('saves the form as a whole: values, a new SKU and a deleted one, in one version', async () => {
      const { id, skus } = await shirt();
      const [small, medium] = skus;
      await ds.getRepository(SellerListing).insert({ businessId: A, platformId: 'flipkart', skuId: small.id });
      const after = await products.update(
        A,
        id,
        {
          fields: { name: 'Shirt 2' },
          skus: [{ id: medium.id, fields: { pricePaise: 45000 } }],
          addSkus: [{ sku: 'SHIRT-L', fields: { size: 'L', stock: 2 } }],
          removeSkuIds: [small.id],
        },
        'Asha',
      );
      expect(after.name).toBe('Shirt 2');
      expect(after.skus.map(s => [s.sku, s.pricePaise, s.stock])).toEqual([
        ['SHIRT-M', 45000, 5],
        ['SHIRT-L', null, 2],
      ]);
      expect(await ds.getRepository(SellerListing).count()).toBe(0);
      const [version, ...others] = await products.versions(A, id);
      expect(others).toEqual([]);
      expect(version).toMatchObject({ reason: 'edit', changedBy: 'Asha' });
      expect(version.changes.map(c => [c.sku, c.field, c.before, c.after])).toEqual([
        [null, 'name', 'Shirt', 'Shirt 2'],
        ['SHIRT-S', 'sku', 'SHIRT-S', null],
        ['SHIRT-M', 'pricePaise', 49900, 45000],
        ['SHIRT-L', 'sku', null, 'SHIRT-L'],
      ]);
    });

    it('saves nothing of the form when one part is refused', async () => {
      const { id, skus } = await shirt();
      await mug();
      const [small, medium] = skus;
      await order(small.id);
      for (const dto of [
        { fields: { name: 'New' }, skus: [{ id: medium.id, fields: { pricePaise: 100000 } }] },
        { fields: { name: 'New' }, addSkus: [{ sku: 'MUG' }] },
        { fields: { name: 'New' }, removeSkuIds: [small.id] },
        { fields: { name: 'New' }, removeSkuIds: [small.id, medium.id] },
        { fields: { name: 'New' }, removeSkuIds: [randomUUID()] },
        { fields: { name: 'New' }, skus: [{ id: medium.id, fields: { sku: 'OTHER' } }] },
      ])
        await expect(products.update(A, id, dto, 'x')).rejects.toThrow();
      expect(await products.get(A, id)).toMatchObject({
        name: 'Shirt',
        skus: [{ sku: 'SHIRT-S' }, { sku: 'SHIRT-M' }],
      });
      expect(await products.versions(A, id)).toEqual([]);
    });
  });

  describe('the grid', () => {
    it('leaves a product priced above its MRP as it was, and saves the others (worked example 11)', async () => {
      const s = await shirt();
      const m = await mug();
      const result = await products.bulk(
        A,
        {
          reason: 'grid',
          products: [
            {
              productId: s.id,
              fields: { name: 'Shirt 2' },
              skus: [
                { id: s.skus[0].id, fields: { pricePaise: 40000 } },
                { id: s.skus[1].id, fields: { pricePaise: 99901 } },
              ],
            },
            { productId: m.id, fields: { name: 'Big mug' }, skus: [{ id: m.skus[0].id, fields: { stock: 9 } }] },
          ],
        },
        'Asha',
      );
      expect(result).toEqual({
        saved: 1,
        unchanged: 0,
        errors: [
          {
            productId: s.id,
            skuId: s.skus[1].id,
            field: 'pricePaise',
            message: 'The selling price ₹999.01 is above the MRP ₹999',
          },
        ],
      });
      expect(await products.get(A, s.id)).toMatchObject({
        name: 'Shirt',
        skus: [{ pricePaise: 49900 }, { pricePaise: 49900 }],
      });
      expect(await products.get(A, m.id)).toMatchObject({ name: 'Big mug', skus: [{ stock: 9 }] });
    });

    it('compares the price with the MRP as both are after the change', async () => {
      const m = await mug(); // MRP 300, price 200
      const save = (fields: Record<string, unknown>) =>
        products.bulk(
          A,
          { reason: 'grid', products: [{ productId: m.id, skus: [{ id: m.skus[0].id, fields }] }] },
          'x',
        );
      expect((await save({ mrpPaise: 50000, pricePaise: 40000 })).saved).toBe(1);
      expect((await save({ mrpPaise: 30000 })).errors[0]).toMatchObject({ field: 'mrpPaise' });
      expect((await save({ mrpPaise: null })).saved).toBe(1);
      expect((await save({ pricePaise: 900000 })).saved).toBe(1);
    });

    it('never ends above the MRP when two people save at once', async () => {
      const m = await mug(); // MRP 300, price 200
      const save = (fields: Record<string, unknown>) =>
        products.bulk(
          A,
          { reason: 'grid', products: [{ productId: m.id, skus: [{ id: m.skus[0].id, fields }] }] },
          'x',
        );
      const [first, second] = await Promise.all([save({ pricePaise: 29000 }), save({ mrpPaise: 25000 })]);
      expect([first.errors, second.errors]).toEqual([[], [expect.objectContaining({ field: 'mrpPaise' })]]);
      expect((await products.get(A, m.id)).skus[0]).toMatchObject({ pricePaise: 29000, mrpPaise: 30000 });
    });

    it('makes no version when nothing changes, and none for a count of the stock', async () => {
      const m = await mug();
      const save = (fields: Record<string, unknown>) =>
        products.bulk(
          A,
          {
            reason: 'grid',
            products: [{ productId: m.id, fields: { name: 'Mug' }, skus: [{ id: m.skus[0].id, fields }] }],
          },
          'x',
        );
      expect(await save({ pricePaise: 20000, stock: 7 })).toEqual({ saved: 0, unchanged: 1, errors: [] });
      changed = [];
      expect((await save({ stock: 3 })).saved).toBe(1);
      expect(changed).toEqual([[m.skus[0].id]]);
      expect(await products.versions(A, m.id)).toEqual([]);
    });

    it('does not take the SKU of another product', async () => {
      const s = await shirt();
      const m = await mug();
      const { errors } = await products.bulk(
        A,
        { reason: 'grid', products: [{ productId: m.id, skus: [{ id: s.skus[0].id, fields: { pricePaise: 1 } }] }] },
        'x',
      );
      expect(errors[0].message).toMatch('no longer in the product');
      expect((await products.get(A, s.id)).skus[0].pricePaise).toBe(49900);
    });

    it('shows and counts the main warehouse, so a value that comes back unchanged moves nothing', async () => {
      const m = await mug();
      const [{ id: skuId }] = m.skus;
      const depot = await warehouses.create(A, { name: 'Depot' });
      await stock.set(A, [{ skuId, qty: 4 }], depot.id);
      const [row] = await products.rows(A);
      expect(row).toMatchObject({ id: skuId, sku: 'MUG', name: 'Mug', stock: 7, stockTotal: 11 });
      await products.bulk(
        A,
        { reason: 'grid', products: [{ productId: m.id, skus: [{ id: skuId, fields: { stock: 7, color: 'Red' } }] }] },
        'x',
      );
      expect((await products.rows(A))[0]).toMatchObject({ color: 'Red', stock: 7, stockTotal: 11 });
      await files.import(A, csv(['SKU', 'Stock'], ['MUG', 6]), '["sku","stock"]', false, 'x');
      expect((await products.rows(A))[0]).toMatchObject({ stock: 6, stockTotal: 10 });
    });

    it('tells the stock sync about new prices and archived products', async () => {
      const m = await mug();
      changed = [];
      await products.update(A, m.id, { skus: [{ id: m.skus[0].id, fields: { pricePaise: 15000 } }] }, 'x');
      await products.setStatus(A, m.id, 'archived', 'x');
      expect(changed).toEqual([[m.skus[0].id], [m.skus[0].id]]);
      expect(await products.rows(A)).toEqual([]);
    });
  });

  describe('finding products', () => {
    it('searches the name, brand, SKU and EAN, and takes % and _ as they are', async () => {
      await shirt();
      await products.create(A, {
        fields: { name: '100% cotton towel' },
        skus: [{ sku: 'TWL_1', fields: { ean: '8901030865275' } }],
      });
      const names = async (query: ListProductsDto) => (await products.list(A, query)).items.map(p => p.name);
      expect(await names({ search: 'kala' })).toEqual(['Shirt']);
      expect(await names({ search: 'shirt-m' })).toEqual(['Shirt']);
      expect(await names({ search: '8901030865275' })).toEqual(['100% cotton towel']);
      expect(await names({ search: '100%' })).toEqual(['100% cotton towel']);
      expect(await names({ search: 'T_M' })).toEqual([]); // not any letter: SHIRT-M does not match
      expect(await names({ category: 'Men' })).toEqual(['Shirt']);
    });

    it('finds what is missing, and pages', async () => {
      await shirt();
      await mug();
      await products.create(A, {
        fields: { name: 'Tea', shelfLifeDays: 90 },
        skus: [{ sku: 'TEA', fields: { stock: 3, lowStockAt: 3 } }],
      });
      const names = async (query: ListProductsDto) => (await products.list(A, query)).items.map(p => p.name);
      expect(await names({ issue: 'photo' })).toEqual(['Mug', 'Shirt', 'Tea']);
      expect(await names({ issue: 'hsn' })).toEqual(['Tea']);
      expect(await names({ issue: 'gst' })).toEqual(['Mug', 'Tea']);
      expect(await names({ issue: 'price' })).toEqual(['Tea']);
      expect(await names({ issue: 'fssai' })).toEqual(['Tea']);
      expect(await names({ issue: 'stock' })).toEqual(['Tea']);
      expect(await names({ issue: 'category', search: 'mug' })).toEqual(['Mug']);
      const page = await products.list(A, { page: 2, limit: 2 });
      expect([page.items.map(p => p.name), page.total, page.categories]).toEqual([['Tea'], 3, ['Men']]);
    });
  });

  describe('versions', () => {
    it('goes back to the fields of that moment, not the stock, and can be undone', async () => {
      const { id, skus } = await shirt();
      const [small, medium] = skus;
      await products.update(
        A,
        id,
        { fields: { name: 'New', material: 'Linen' }, skus: [{ id: small.id, fields: { pricePaise: 30000 } }] },
        'x',
      );
      await ds.getRepository(SellerProduct).update(id, { images: [{ id: 'photo' }] });
      await stock.take(A, [{ skuId: small.id, qty: 4 }]);
      await products.update(A, id, { addSkus: [{ sku: 'SHIRT-L' }], removeSkuIds: [medium.id] }, 'x');

      const versions = await products.versions(A, id);
      expect(versions.map(v => v.changes.map(c => c.field))).toEqual([
        ['sku', 'sku'],
        ['name', 'material', 'photosAdded', 'pricePaise'],
      ]);
      const back = await products.restore(A, id, versions[1].id, 'x');
      expect(back).toMatchObject({ name: 'Shirt', material: null, images: [] });
      // SHIRT-M was deleted since and stays deleted; SHIRT-L was added since and stays.
      expect(back.skus.map(s => [s.sku, s.pricePaise, s.stock])).toEqual([
        ['SHIRT-S', 49900, 6],
        ['SHIRT-L', null, 0],
      ]);

      const [undo] = await products.versions(A, id);
      expect(undo.reason).toBe('restore');
      expect((await products.restore(A, id, undo.id, 'x')).name).toBe('New');
    });

    it('keeps and undoes changes of the photos and the status, but brings no deleted file back', async () => {
      const { id, skus } = await shirt();
      const MEDIA = randomUUID();
      const images = ['a', 'b', 'c'].map((letter): ProductImage => {
        const key = `seller-media/${MEDIA}/${MEDIA}_${letter.repeat(32)}.jpg`;
        stored.add(key);
        return { id: letter, key, url: null, alt: null, width: 1, height: 1, bytes: 1, format: 'jpeg', whitePct: 1 };
      });
      await ds.getRepository(SellerProduct).update(id, { images });
      const arrange = (...wanted: { id: string; alt?: string }[]) => realPhotos.arrange(A, id, wanted, 'Asha');
      await arrange({ id: 'c' }, { id: 'a' }, { id: 'b' });
      await arrange({ id: 'c', alt: 'Front' }, { id: 'a' }, { id: 'b' });
      await realPhotos.remove(A, id, 'a', 'Asha');
      await products.setStatus(A, id, 'archived', 'Ravi');
      await products.setStatus(A, id, 'archived', 'Ravi'); // no change, no version
      const versions = await products.versions(A, id);
      expect(
        versions.map(v => [v.reason, v.changedBy, ...v.changes.flatMap(c => [c.label, c.before, c.after])]),
      ).toEqual([
        ['status', 'Ravi', 'Status', 'active', 'archived'],
        ['photos', 'Asha', 'Photos taken away', 1, null],
        ['photos', 'Asha', 'What the photos show', '-', 'Front'],
        ['photos', 'Asha', 'Order of the photos', '1, 2, 3', '3, 1, 2'],
      ]);

      await stock.take(A, [{ skuId: skus[0].id, qty: 4 }]);
      changed = [];
      const back = await products.restore(A, id, versions[3].id, 'x');
      expect([back.status, back.images.map(i => [i.id, i.alt]), back.skus[0].stock]).toEqual([
        'active',
        [
          ['b', null],
          ['c', null],
        ],
        6,
      ]);
      expect(changed).toEqual([skus.map(s => s.id)]); // for sale again
      const [undo, ...older] = await products.versions(A, id);
      expect([undo.reason, older.length]).toEqual(['restore', 4]);
      expect(await products.restore(A, id, undo.id, 'x')).toMatchObject({
        status: 'archived',
        images: [{ id: 'c', alt: 'Front' }, { id: 'b' }],
      });
    });

    it('deletes with the product also the photos that going back took off it', async () => {
      const { id } = await shirt();
      await products.update(A, id, { fields: { name: 'New' } }, 'x');
      const [first] = await products.versions(A, id);
      const image = { id: 'a', key: 'seller-media/a.jpg' } as ProductImage;
      await ds.getRepository(SellerProduct).update(id, { images: [image] });
      expect((await products.restore(A, id, first.id, 'x')).images).toEqual([]);
      await products.remove(A, id);
      expect(photos.deleteFiles).toHaveBeenCalledWith([image]);
    });

    it('does not lose what was written when many photos are added', async () => {
      const { id } = await shirt();
      await products.update(A, id, { fields: { name: 'New' } }, 'x');
      const image = (n: number) => ({ id: 'a', key: null, url: 'https://x.in/1.jpg', alt: `${n}` }) as ProductImage;
      await ds.getRepository(SellerProduct).update(id, { images: [image(0)] });
      for (let n = 1; n <= 21; n++) await realPhotos.arrange(A, id, [{ id: 'a', alt: `${n}` }], 'x');
      const reasons = (await products.versions(A, id)).map(v => v.reason);
      expect(reasons).toEqual([...Array<string>(20).fill('photos'), 'edit']);
    });

    it('opens no version of another product or business', async () => {
      const s = await shirt();
      const m = await mug();
      await products.update(A, s.id, { fields: { name: 'New' } }, 'x');
      const [version] = await products.versions(A, s.id);
      await expect(products.restore(A, m.id, version.id, 'x')).rejects.toThrow('Version not found');
      await expect(products.restore(B, s.id, version.id, 'x')).rejects.toThrow('Product not found');
    });

    it('keeps 20 of a product and 5,000 of a business, the newest ones, and none of another business less', async () => {
      const m = await mug();
      const other = await mug(B);
      await products.update(B, other.id, { fields: { name: 'B' } }, 'x');
      for (let i = 1; i <= 22; i++) await products.update(A, m.id, { fields: { name: `Mug ${i}` } }, 'x');
      const kept = (await products.versions(A, m.id)).map(v => v.changes[0].after);
      expect(kept).toEqual(Array.from({ length: 20 }, (_, i) => `Mug ${22 - i}`));

      const rows = Array.from({ length: 4990 }, (_, i) => ({
        businessId: A,
        productId: `p${i}`,
        reason: 'grid' as const,
        snapshot: {} as never,
        createdAt: new Date(2020, 0, 1),
      }));
      for (let i = 0; i < rows.length; i += 500)
        await ds.getRepository(SellerProductVersion).insert(rows.slice(i, i + 500));
      const last = await shirt();
      await products.update(A, last.id, { fields: { name: 'Last' } }, 'x');
      expect(await products.versions(A, last.id)).toHaveLength(1);
      expect(await ds.getRepository(SellerProductVersion).countBy({ businessId: A })).toBe(5000);
      expect(await products.versions(A, m.id)).toHaveLength(20);
      expect(await products.versions(B, other.id)).toHaveLength(1);
    });
  });

  describe('deleting', () => {
    it('refuses a product that was ordered; an order of another business does not count', async () => {
      const m = await mug();
      await order(m.skus[0].id, B);
      await order(randomUUID());
      await order(m.skus[0].id);
      await expect(products.remove(A, m.id)).rejects.toThrow('Archive the product instead');
      await ds.getRepository(SellerOrder).delete({ businessId: A });
      const listing = { businessId: A, platformId: 'flipkart', skuId: m.skus[0].id };
      await ds.getRepository(SellerListing).insert({ ...listing, status: 'live' });
      await expect(products.remove(A, m.id)).rejects.toThrow('live on a marketplace');
      expect(photos.deleteFiles).not.toHaveBeenCalled();
      await ds.getRepository(SellerListing).update(listing, { status: 'draft' });
      await products.remove(A, m.id);
      expect(await ds.getRepository(SellerProduct).count()).toBe(0);
    });

    it('takes everything of the product with it, and nothing of another', async () => {
      const s = await shirt();
      const m = await mug();
      const depot = await warehouses.create(A, { name: 'Depot' });
      for (const p of [s, m]) {
        const skuId = p.skus[0].id;
        await ds.getRepository(SellerListing).insert({ businessId: A, platformId: 'flipkart', skuId });
        await ds.getRepository(SellerSyncState).insert({ businessId: A, connectionId: 'c', skuId });
        await stock.set(A, [{ skuId, qty: 1 }], depot.id);
        await products.update(A, p.id, { fields: { brand: 'X' } }, 'x');
      }
      await products.remove(A, s.id);
      const left = [
        SellerProduct,
        SellerSku,
        SellerProductVersion,
        SellerListing,
        SellerSyncState,
        SellerWarehouseStock,
      ];
      expect(await Promise.all(left.map(e => ds.getRepository(e as EntityTarget<ObjectLiteral>).count()))).toEqual([
        1, 1, 1, 1, 1, 1,
      ]);
      expect((await products.get(A, m.id)).name).toBe('Mug');
    });
  });

  // ── files ──

  const csv = (...rows: Cell[][]) => ({ originalname: 'x.csv', buffer: writeCsv(rows) });

  describe('a file', () => {
    it('changes only what it says: an empty HSN stays, an unknown SKU is reported (worked example 12)', async () => {
      await mug();
      const file = csv(
        ['Seller SKU', 'HSN Code', 'GST Rate', 'Qty', 'Selling Price'],
        ['MUG', '', 12, 3, 250],
        ['NOPE', '6109', 5, 1, 1],
      );
      const { headings, columns, rows, total } = await files.preview(file);
      expect([headings.length, columns, rows.length, total]).toEqual([
        5,
        ['sku', 'hsn', 'gstRate', 'stock', 'pricePaise'],
        2,
        2,
      ]);
      expect(await files.import(A, file, JSON.stringify(columns), false, 'Asha')).toEqual({
        rows: 2,
        updated: 1,
        unchanged: 0,
        created: 0,
        unknown: [{ row: 3, sku: 'NOPE' }],
        errors: [],
      });
      const { items } = await products.list(A, {});
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ hsn: '6912', gstRate: 12, skus: [{ stock: 3, pricePaise: 25000 }] });
      expect((await products.versions(A, items[0].id))[0]).toMatchObject({ reason: 'import', changedBy: 'Asha' });
    });

    it('names the row and the column of each problem, and saves the products without one', async () => {
      await shirt();
      await mug();
      const file = csv(
        ['SKU', 'Product name', 'Selling price', 'Weight (g)'],
        ['SHIRT-S', 'New shirt', 450, ''],
        ['', '', '', ''],
        ['SHIRT-M', '', 'a lot', ''],
        ['MUG', 'New mug', '', 300],
        ['', 'No SKU', '', ''],
        ['MUG', '', 100, ''],
      );
      const columns = '["sku","name","pricePaise","weightG"]';
      expect(await files.import(A, file, columns, false, 'x')).toMatchObject({
        updated: 0,
        errors: [
          { row: 4, column: 'Selling price', message: 'Selling price must be a number' },
          { row: 6, column: 'SKU', message: 'This row has no SKU' },
          { row: 7, column: 'SKU', message: 'This SKU is also in row 5' },
        ],
      });
      const high = csv(['SKU', 'Price'], ['SHIRT-S', 450], ['SHIRT-M', 1000], ['MUG', 250]);
      expect(await files.import(A, high, '["sku","pricePaise"]', false, 'x')).toMatchObject({
        updated: 1,
        errors: [{ row: 3, column: 'Price', message: 'The selling price ₹1000 is above the MRP ₹999' }],
      });
      expect((await products.list(A, {})).items.map(p => [p.name, p.skus[0].pricePaise])).toEqual([
        ['Mug', 25000],
        ['Shirt', 49900],
      ]);
    });

    it('finds a SKU typed with two spaces, which the catalog keeps with one', async () => {
      await products.create(A, { fields: { name: 'Mug' }, skus: [{ sku: 'MUG  RED' }] });
      const file = csv(['SKU', 'Stock'], [' MUG  RED ', 3]);
      expect(await files.import(A, file, '["sku","stock"]', true, 'x')).toMatchObject({ updated: 1, unknown: [] });
    });

    it('takes a value changed in one row of a product, and refuses two different ones', async () => {
      await shirt();
      const names = (...values: string[]) =>
        csv(['SKU', 'Name'], ...values.map((v, i) => [['SHIRT-S', 'SHIRT-M'][i], v]));
      expect(await files.import(A, names('Linen shirt', 'Shirt'), '["sku","name"]', false, 'x')).toMatchObject({
        updated: 1,
      });
      expect((await products.list(A, {})).items[0].name).toBe('Linen shirt');
      expect(await files.import(A, names('One', 'Two'), '["sku","name"]', false, 'x')).toMatchObject({
        updated: 0,
        errors: [{ row: 3, column: 'Name', message: expect.stringMatching('row 2') as string }],
      });
    });

    it('makes new products when asked: rows with one name are one product', async () => {
      await mug();
      const file = csv(
        ['SKU', 'Name', 'Size', 'MRP', 'Price', 'Stock', 'HSN'],
        ['T-S', 'T-shirt', 'S', 999, 499, 5, '6109'],
        ['T-M', 'T-shirt', 'M', 999, 499, 6, ''],
        ['CAP', 'Cap', '', 100, 200, '', ''],
        ['BAG', '', '', '', '', '', ''],
        ['MUG', 'Mug', '', '', 190, '', ''],
      );
      const columns = '["sku","name","size","mrpPaise","pricePaise","stock","hsn"]';
      expect(await files.import(A, file, columns, true, 'x')).toEqual({
        rows: 5,
        updated: 1,
        unchanged: 0,
        created: 1,
        unknown: [],
        errors: [
          { row: 4, column: 'Price', message: 'The selling price ₹200 is above the MRP ₹100' },
          { row: 5, column: 'Name', message: 'A new product needs a name' },
        ],
      });
      const made = (await products.list(A, { search: 't-shirt' })).items;
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({
        hsn: '6109',
        skus: [
          { sku: 'T-S', stock: 5 },
          { sku: 'T-M', stock: 6 },
        ],
      });
    });

    it('refuses columns that do not fit, and a file with too many rows, before anything changes', async () => {
      await mug();
      const file = csv(['SKU', 'Name'], ['MUG', 'New']);
      for (const columns of ['', '{}', '["sku"]', '["sku","nothing"]', '["name",null]', '["sku","sku"]', '["sku",{}]'])
        await expect(files.import(A, file, columns, false, 'x')).rejects.toThrow();
      await expect(files.preview(csv(['SKU']))).rejects.toThrow('no rows below');
      await expect(files.preview(csv(['SKU'], ...Array.from({ length: 20_001 }, (_, i) => [i])))).rejects.toThrow(
        'more than 20,000 rows',
      );
      expect((await products.list(A, {})).items[0].name).toBe('Mug');
    });

    it('writes a file that changes nothing when it is read again, and that no spreadsheet runs (example 13)', async () => {
      const formula = '=HYPERLINK("x")';
      await products.create(A, {
        fields: {
          name: formula,
          hsn: '09024020',
          gstRate: 0.25,
          bullets: '- soft|- light',
          description: 'One\nTwo, "three"',
        },
        skus: [{ sku: '00123', fields: { pricePaise: 49900, mrpPaise: 59950, ean: '8901030865275', stock: 4 } }],
      });
      await warehouses.create(A, { name: 'Depot' }).then(async depot => {
        const [{ id }] = await products.rows(A);
        await stock.set(A, [{ skuId: id as string, qty: 5 }], depot.id);
      });
      const buffer = await files.export(A);
      const text = buffer.toString();
      expect(text).toContain(`"'=HYPERLINK(""x"")"`);
      expect(text).toContain(',599.5,499,'); // numbers stay numbers

      const file = { originalname: 'products.csv', buffer };
      const { columns } = await files.preview(file);
      expect(columns).not.toContain(null);
      expect(await files.import(A, file, JSON.stringify(columns), false, 'x')).toMatchObject({
        updated: 0,
        unchanged: 1,
        errors: [],
      });
      expect((await products.list(B, {})).items).toEqual([]);
      expect((await files.export(B)).toString().trim().split('\n')).toHaveLength(1);
    });

    it('reads an .xlsx file with real numbers', async () => {
      await mug();
      const rows: Cell[][] = [
        ['SKU', 'HSN', 'EAN', 'GST %', 'Price'],
        ['MUG', 902, 8901030865275, 0.18, 199.99],
      ];
      const file = { originalname: 'x.xlsx', buffer: await writeWorkbook([{ name: 'x', rows }]) };
      const result = await files.import(A, file, '["sku","hsn","ean","gstRate","pricePaise"]', false, 'x');
      expect(result).toMatchObject({ updated: 1, errors: [] });
      expect((await products.list(A, {})).items[0]).toMatchObject({
        hsn: '0902',
        gstRate: 18,
        skus: [{ ean: '8901030865275', pricePaise: 19999 }],
      });
    });
  });

  // ── warehouses, examples, copies ──

  describe('warehouses', () => {
    it('says what is where and what runs low; deleting one moves its pieces to the main one', async () => {
      const s = await shirt();
      const [small, medium] = s.skus;
      const depot = await warehouses.create(A, { name: ' Depot ', pincode: '380001' });
      await stock.set(A, [{ skuId: small.id, qty: 4 }], depot.id);
      await stock.set(A, [{ skuId: medium.id, qty: 0 }]);
      const answer = await warehouses.stock(A);
      expect(answer.warehouses).toEqual([{ id: depot.id, name: 'Depot', pincode: '380001' }]);
      expect(answer.items.map(i => [i.sku, i.total, i.main, i.byWarehouse, i.low])).toEqual([
        ['SHIRT-S', 14, 10, { [depot.id]: 4 }, false],
        ['SHIRT-M', 0, 0, {}, true],
      ]);
      expect(await stock.removeWarehouse(A, depot.id)).toEqual({ movedToMain: 4 });
      expect((await warehouses.stock(A)).items[0]).toMatchObject({ total: 14, main: 14, byWarehouse: {} });
    });

    it('does not touch the warehouse of another business, and stops at 20', async () => {
      const { id } = await warehouses.create(A, { name: 'Depot' });
      await expect(warehouses.update(B, id, { name: 'Mine' })).rejects.toThrow('Warehouse not found');
      for (let i = 0; i < 19; i++) await warehouses.create(A, { name: `W${i}` });
      await expect(warehouses.create(A, { name: 'One more' })).rejects.toThrow('20 warehouses');
      expect(await warehouses.update(A, id, { name: 'Shop' })).toEqual({ id, name: 'Shop', pincode: null });
    });
  });

  describe('examples', () => {
    it('puts 20 in an empty catalog only, and takes them away again without the own products', async () => {
      expect(await products.addExamples(A)).toEqual({ added: 20 });
      const { items } = await products.list(A, { limit: 100 });
      expect(items.every(p => p.skus.every(s => s.sku.startsWith('DEMO-') && s.pricePaise! <= s.mrpPaise!))).toBe(true);
      await expect(products.addExamples(A)).rejects.toThrow('only for an empty one');
      await mug();
      await products.create(A, { fields: { name: 'My demo' }, skus: [{ sku: 'DEMO-MINE' }] });
      await order(items[0].skus[0].id);
      expect(await products.removeExamples(A)).toEqual({ removed: 19, kept: 1 });
      expect((await products.list(A, {})).items.map(p => p.name).sort()).toEqual(
        [items[0].name, 'Mug', 'My demo'].sort(),
      );
    });

    it('follows the rules of every other product', async () => {
      await products.addExamples(A);
      const buffer = await files.export(A);
      const file = { originalname: 'x.csv', buffer };
      const columns = JSON.stringify((await files.preview(file)).columns);
      expect(await files.import(B, file, columns, true, 'x')).toMatchObject({ created: 20, errors: [] });
    });
  });

  describe('copying products Artha already has', () => {
    it('copies from Shopify without changing a SKU that is there, and measures the photos later', async () => {
      const row = (sku: string, over: Partial<StudioProduct> = {}) =>
        ds.getRepository(StudioProduct).insert({
          businessId: A,
          sku,
          name: sku,
          price: 499.5,
          category: 'Shopify',
          imageUrl: 'https://cdn.shopify.com/1.jpg',
          ...over,
        });
      await row('shopify-1', { name: 'Lamp' });
      await row('shopify-2');
      await row('shopify-3', { currency: 'USD', imageUrl: 'http://x.in/1.jpg' });
      await row('shopify-4', { archived: true });
      await row('shopify-5', { businessId: B });
      await row('hand-made');
      await products.create(A, { fields: { name: 'Mine' }, skus: [{ sku: 'shopify-2', fields: { pricePaise: 100 } }] });

      expect(await copies.copy(A, { from: 'shopify' }, 'Asha')).toEqual({
        copied: 2,
        updated: 0,
        photosComing: 1,
        skipped: [{ sku: 'shopify-2', name: 'shopify-2', reason: 'Already in your catalog' }],
      });
      const { items } = await products.list(A, {});
      expect(items.map(p => [p.name, p.category, p.skus[0].sku, p.skus[0].pricePaise])).toEqual([
        ['Lamp', null, 'shopify-1', 49950],
        ['Mine', null, 'shopify-2', 100],
        ['shopify-3', null, 'shopify-3', null], // dollars are not rupees
      ]);
      expect(photos.addLink.mock.calls).toEqual([[A, items[0].id, 'https://cdn.shopify.com/1.jpg']]);
      await expect(copies.copy('biz-c', { from: 'shopify' }, 'Asha')).rejects.toThrow('no Shopify products yet');
    });

    it('gives products copied before the name and price of Shopify only when asked, and keeps the old ones', async () => {
      const studio = ds.getRepository(StudioProduct);
      const rows = ['1', '2', '3', '4'].map(n => ({ businessId: A, sku: `shopify-${n}`, name: `P${n}`, price: 100 }));
      await studio.insert([...rows, { businessId: B, sku: 'shopify-1', name: 'Of B', price: 5 }]);
      await copies.copy(A, { from: 'shopify' }, 'Asha');
      await copies.copy(B, { from: 'shopify' }, 'Asha');
      await studio.update({ businessId: A, sku: 'shopify-1' }, { name: 'New name', price: 120.5, description: 'New' });
      await studio.update({ businessId: A, sku: 'shopify-2' }, { price: 0 });
      await studio.update({ businessId: A, sku: 'shopify-3' }, { price: 900 });
      await ds.getRepository(SellerSku).update({ businessId: A, sku: 'shopify-3' }, { mrpPaise: 50_000 });
      const now = async (businessId = A) =>
        (await products.rows(businessId)).map(r => [r.sku, r.name, r.description, r.pricePaise]);

      expect(await copies.copy(A, { from: 'shopify' }, 'Asha')).toMatchObject({ copied: 0, updated: 0 });
      expect((await now()).every(([, , , price]) => price === 10_000)).toBe(true);

      expect(await copies.copy(A, { from: 'shopify', updateExisting: true }, 'Asha')).toEqual({
        copied: 0,
        updated: 1,
        photosComing: 0,
        skipped: [{ sku: 'shopify-3', name: 'P3', reason: expect.stringContaining('MRP') as string }],
      });
      expect((await now()).sort()).toEqual([
        ['shopify-1', 'New name', 'New', 12_050],
        ['shopify-2', 'P2', null, 10_000], // a price of 0 takes nothing away
        ['shopify-3', 'P3', null, 10_000],
        ['shopify-4', 'P4', null, 10_000],
      ]);
      expect(await now(B)).toEqual([['shopify-1', 'Of B', null, 500]]);
      const [old, ...more] = await ds.getRepository(SellerProductVersion).find();
      expect([old.snapshot.product.name, old.changedBy, more.length]).toEqual(['P1', 'Asha', 0]);
    });

    it('copies the catalog of a WhatsApp number of the business only, all its pages', async () => {
      const product = (id: string, retailerId?: string) => ({
        id,
        name: `P${id}`,
        price: 10,
        currency: 'INR',
        retailerId,
        imageUrl: id === '1' ? 'https://media.whatsapp.net/1.jpg' : undefined,
      });
      whatsapp.getProducts.mockImplementation((_id: string, page: number) =>
        Promise.resolve({
          products: [[product('1', 'R1')], [product('2'), product('3', 'R1')]][page - 1],
          pagination: { totalPages: 2 },
        }),
      );
      await expect(copies.copy(A, { from: 'whatsapp' }, 'Asha')).rejects.toThrow('Choose the WhatsApp number');
      businesses.mayUseSession.mockResolvedValue(false);
      await expect(copies.copy(A, { from: 'whatsapp', sessionId: 's' }, 'Asha')).rejects.toThrow('not found');
      expect(whatsapp.getProducts).not.toHaveBeenCalled();
      businesses.mayUseSession.mockResolvedValue(true);
      expect(await copies.copy(A, { from: 'whatsapp', sessionId: 's' }, 'Asha')).toMatchObject({
        copied: 2,
        skipped: [{ sku: 'R1', reason: 'Another product there has the same SKU' }],
      });
      // WhatsApp's links stop working after some days, so the photo itself is kept.
      expect([photos.addCopy.mock.calls.length, photos.addLink.mock.calls.length]).toEqual([1, 0]);
      expect((await products.rows(A)).map(r => [r.sku, r.pricePaise])).toEqual([
        ['R1', 1000],
        ['whatsapp-2', 1000],
      ]);
    });
  });

  it('stays fast with 10,000 SKUs', async () => {
    const headings = ['SKU', 'Name', 'MRP', 'Price', 'Stock', 'HSN', 'GST %', 'Description'];
    const columns = '["sku","name","mrpPaise","pricePaise","stock","hsn","gstRate","description"]';
    const table = (price: number) =>
      csv(
        headings,
        ...Array.from({ length: 10_000 }, (_, i) => [
          `S${i}`,
          `Product ${i >> 1}`,
          999,
          price,
          5,
          '6109',
          5,
          'x'.repeat(300),
        ]),
      );
    const timed = async <T>(job: () => Promise<T>): Promise<[T, number]> => {
      const start = performance.now();
      return [await job(), Math.round(performance.now() - start)];
    };
    const [made, createMs] = await timed(() => files.import(A, table(499), columns, true, 'x'));
    expect(made).toMatchObject({ created: 5000, errors: [] });
    const [rows, rowsMs] = await timed(() => products.rows(A));
    expect(rows).toHaveLength(10_000);
    const [, listMs] = await timed(() => products.list(A, { search: 'product 49', issue: 'photo', limit: 50 }));
    const [, stockMs] = await timed(() => warehouses.stock(A));
    const [, exportMs] = await timed(() => files.export(A));
    const [updated, importMs] = await timed(() => files.import(A, table(450), columns, false, 'x'));
    expect(updated).toMatchObject({ updated: 5000, errors: [] });
    const grid = rows.slice(0, 5000).map(r => ({
      productId: r.productId as string,
      id: r.id as string,
    }));
    const byProduct = new Map<string, string[]>();
    for (const { productId, id } of grid) byProduct.set(productId, [...(byProduct.get(productId) ?? []), id]);
    const dto = {
      reason: 'grid' as const,
      products: [...byProduct].map(([productId, ids]) => ({
        productId,
        fields: { brand: 'New' },
        skus: ids.map(id => ({ id, fields: { pricePaise: 40000 } })),
      })),
    };
    const [saved, bulkMs] = await timed(() => products.bulk(A, dto, 'x'));
    expect(saved).toMatchObject({ saved: 2500, errors: [] });
    const times = { createMs, rowsMs, listMs, stockMs, exportMs, importMs, bulkMs };
    if (process.env.SHOW_TIMES) process.stdout.write(`${JSON.stringify(times)}\n`);
    // The budget of the grid is 1 second; the others are what a person waits for. Three times that, for a busy PC.
    expect(rowsMs).toBeLessThan(3000);
    expect(listMs).toBeLessThan(1500);
    expect(stockMs).toBeLessThan(3000);
    expect(exportMs).toBeLessThan(4500);
    expect(bulkMs).toBeLessThan(9000);
    expect(importMs).toBeLessThan(20_000);
    expect(createMs).toBeLessThan(20_000);
  }, 90_000);
});
