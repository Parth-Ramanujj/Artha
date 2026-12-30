// Jest maps archiver to a stub; the .xlsx writer of exceljs needs its own real one.
jest.mock('archiver', () => jest.requireActual<object>('../../../../node_modules/exceljs/node_modules/archiver'));
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import ExcelJS from 'exceljs';
import { DataSource } from 'typeorm';
import { readTableFile } from '../../../common/utils/workbook';
import type { AuditService } from '../../audit/audit.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerListing, SellerMapping } from '../entities/seller-listing.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import { SellerSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SEED_PLATFORMS } from '../seller-platforms';
import { SaveListingDto, SaveMappingDto } from './listings.dto';
import { SellerListingsService } from './seller-listings.service';
import { SellerMappingsService } from './seller-mappings.service';

const BASE = 'https://artha.test';
const BIZ = 'biz-a';
const PHOTO: ProductImage = {
  id: 'i',
  key: 'seller-media/biz-a/biz-a_abc.jpg',
  url: null,
  width: 2000,
  height: 2000,
  bytes: 200_000,
  format: 'jpeg',
  whitePct: 100,
  alt: null,
};

describe('Seller Hub listings', () => {
  let ds: DataSource;
  let service: SellerListingsService;
  let mappings: SellerMappingsService;
  let logged: { businessId?: string; metadata: Record<string, unknown> }[];

  /** A product that every marketplace with at most one photo takes. */
  const add = async (
    sku: string,
    product: Partial<SellerProduct> = {},
    more: Partial<SellerSku> = {},
    businessId = BIZ,
  ): Promise<string> => {
    const values = { businessId, name: `Shirt ${sku}`, category: 'Shirts', hsn: '6205', gstRate: 5, weightG: 250 };
    const productId = (await ds.getRepository(SellerProduct).insert({ ...values, images: [PHOTO], ...product }))
      .identifiers[0].id as string;
    const price = { mrpPaise: 99_900, pricePaise: 49_900, stock: 7 };
    return (await ds.getRepository(SellerSku).insert({ businessId, productId, sku, ...price, ...more })).identifiers[0]
      .id as string;
  };
  const row = (skuId: string, platformId = 'meesho') =>
    ds.getRepository(SellerListing).findOneBy({ businessId: BIZ, skuId, platformId });
  const rowsOf = async (file: { buffer: Buffer; name: string }) =>
    (await readTableFile(file.name, file.buffer, 50)).rows;
  const preview = (platformId = 'meesho', query = {}) => service.preview(BIZ, { platformId, ...query }, BASE);
  const states = async (platformId = 'meesho') =>
    Object.fromEntries((await preview(platformId)).rows.map(r => [r.sku, r.state]));

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerListing, SellerMapping, SellerPlatform, SellerProduct, SellerSku, SellerSettings],
      synchronize: true,
    }).initialize();
    logged = [];
    const audit = {
      logInfo: (_action: string, entry: (typeof logged)[number]) => Promise.resolve(logged.push(entry)),
    } as unknown as AuditService;
    const of = <T extends object>(entity: new () => T) => ds.getRepository(entity);
    await of(SellerPlatform).insert(SEED_PLATFORMS.map((p, i) => ({ ...p, isActive: true, sortOrder: i })));
    // Without its category no SKU goes in a file.
    await of(SellerMapping).insert(
      SEED_PLATFORMS.map(p => ({
        businessId: BIZ,
        platformId: p.id,
        categories: { Shirts: 'Men > Shirts' },
        columns: [],
      })),
    );
    mappings = new SellerMappingsService(
      of(SellerMapping),
      of(SellerPlatform),
      of(SellerListing),
      of(SellerProduct),
      audit,
    );
    service = new SellerListingsService(
      of(SellerListing),
      of(SellerMapping),
      of(SellerPlatform),
      new SellerCatalogReader(of(SellerProduct), of(SellerSku)),
      new SellerSettingsService(of(SellerSettings), of(SellerPlatform), audit),
      mappings,
    );
  });
  afterEach(() => ds.destroy());

  describe('the preview', () => {
    it('shows each SKU with its state, and counts what the search found', async () => {
      await add('A-1');
      await add('A-2', { hsn: null });
      await add('B-1', { brand: 'Acme' });
      await add('OTHER', {}, {}, 'biz-b');
      expect(await states()).toEqual({ 'A-1': 'ready', 'A-2': 'problems', 'B-1': 'ready' });
      const answer = await preview('meesho', { search: 'a-', state: 'problems' });
      expect(answer).toMatchObject({ counts: { ready: 1, problems: 1 }, inFile: 2, total: 1, byHand: false });
      expect(answer.rows[0]).toMatchObject({
        sku: 'A-2',
        photo: `${BASE}/api/seller-media/biz-a_abc.jpg`,
        problems: [{ fixIn: 'catalog' }],
      });
      expect(answer.rows[0].cells[answer.columns.indexOf('Selling price')]).toBe(499);
      expect((await preview('meesho', { search: 'ACME' })).rows.map(r => r.sku)).toEqual(['B-1']);
    });

    it('follows a changed rule of the marketplace at once', async () => {
      await add('A-1', { title: 'A cotton shirt' });
      await ds.getRepository(SellerPlatform).update('meesho', { listingRules: { titleMax: 10 } });
      expect((await preview()).rows[0].problems.map(p => p.message)).toEqual([
        'The title has 14 characters, Meesho takes 10',
      ]);
    });

    it('hides an inactive marketplace, except from a business that has listings there', async () => {
      const id = await add('A-1');
      await service.save(BIZ, 'meesho', id, { status: 'live' }, BASE);
      await ds.getRepository(SellerPlatform).update('meesho', { isActive: false });
      expect(await states()).toEqual({ 'A-1': 'live' });
      expect((await service.summary(BIZ)).platforms).toHaveLength(14);
      await expect(service.preview('biz-b', { platformId: 'meesho' }, BASE)).rejects.toThrow(NotFoundException);
      expect((await service.summary('biz-b')).platforms).toHaveLength(13);
    });
  });

  it('keeps a SKU out of the file, the preview and the counts until its category is mapped', async () => {
    await add('A-1');
    await add('MUG', { category: 'Mugs' });
    const meesho = async () => (await service.summary(BIZ)).platforms.find(p => p.platformId === 'meesho');
    expect(await meesho()).toMatchObject({ ready: 1, problems: 1, inFile: 1 });
    await mappings.save(BIZ, 'meesho', { categories: {}, columns: [] });
    expect(await meesho()).toMatchObject({ ready: 0, problems: 2, inFile: 0 });
    expect((await preview()).rows[1].problems).toMatchObject([{ code: 'category_unmapped', fixIn: 'mapping' }]);
    await expect(service.file(BIZ, 'meesho', 'csv', false, BASE)).rejects.toThrow('No product is ready for Meesho');
    await mappings.save(BIZ, 'meesho', { categories: { Shirts: 'Men', Mugs: 'Kitchen' }, columns: [] });
    const [headings, ...rows] = await rowsOf(await service.file(BIZ, 'meesho', 'csv', false, BASE));
    expect(rows.map(r => r[headings.indexOf('Category (of the marketplace)')])).toEqual(['Men', 'Kitchen']);
  });

  it('sums up every marketplace with its own rules', async () => {
    await add('A-1');
    const live = await add('A-2', { hsn: null });
    await add('A-3', { title: 'a'.repeat(130) });
    await service.saveStatus(BIZ, { platformId: 'meesho', skuIds: [live], status: 'live' });
    const { skus, platforms } = await service.summary(BIZ);
    const of = (id: string) => platforms.find(p => p.platformId === id);
    expect(skus).toBe(3);
    expect(of('meesho')).toEqual({
      platformId: 'meesho',
      name: 'Meesho',
      byHand: false,
      inFile: 1,
      ready: 1,
      problems: 1,
      submitted: 0,
      live: 1,
      rejected: 0,
    });
    expect(of('etsy')).toMatchObject({ byHand: true, ready: 3 }); // no HSN needed, titles up to 140
    expect(of('myntra')).toMatchObject({ problems: 3 }); // at least 4 photos
  });

  it('shows a page of SKUs on every marketplace, as the preview of each says', async () => {
    await add('A-1');
    const live = await add('A-2', { hsn: null });
    await service.saveStatus(BIZ, { platformId: 'meesho', skuIds: [live], status: 'live' });
    const { platforms, rows, total } = await service.matrix(BIZ, {});
    const at = (row: number, id: string) => rows[row].cells[platforms.findIndex(p => p.platformId === id)];
    expect([total, rows.map(r => r.sku)]).toEqual([2, ['A-1', 'A-2']]);
    expect(at(0, 'meesho')).toEqual({ state: 'ready', problems: 0 });
    const { problems } = (await preview()).rows[1];
    expect(at(1, 'meesho')).toEqual({ state: 'live', problems: problems.length });
    expect(at(1, 'myntra').state).toBe('problems');
    expect((await service.matrix(BIZ, { search: ' a-2 ' })).rows.map(r => r.sku)).toEqual(['A-2']);
    expect(await service.matrix(BIZ, { page: 2 })).toMatchObject({ total: 2, rows: [] });
    expect(await service.matrix('biz-b', {})).toMatchObject({ total: 0, rows: [] });
  });

  describe('one listing', () => {
    it('has its own title and price, never above the MRP, and goes back to the catalog when cleared', async () => {
      const id = await add('A-1');
      const save = (dto: SaveListingDto) => service.save(BIZ, 'meesho', id, dto, BASE);
      expect(await save({ title: 'For Meesho', pricePaise: 45_900 })).toMatchObject({
        title: 'For Meesho',
        pricePaise: 45_900,
        ownPricePaise: 45_900,
        state: 'ready',
      });
      await expect(save({ pricePaise: 99_901, title: 'Other' })).rejects.toThrow('more than the MRP, ₹999');
      expect(await save({ title: null })).toMatchObject({ title: 'Shirt A-1', pricePaise: 45_900 });
      expect((await preview('flipkart')).rows[0]).toMatchObject({ pricePaise: 49_900, ownPricePaise: null });
    });

    it('takes every status by hand, and keeps a reason only for a rejected one', async () => {
      const id = await add('A-1');
      const save = (dto: SaveListingDto) => service.save(BIZ, 'meesho', id, dto, BASE);
      expect(await save({ status: 'rejected', reason: 'Blurred photo', channelListingId: 'M1' })).toMatchObject({
        state: 'rejected',
        reason: 'Blurred photo',
      });
      expect(await save({ status: 'submitted' })).toMatchObject({
        state: 'submitted',
        submittedAt: expect.any(Date) as Date,
      });
      expect(await row(id)).toMatchObject({ reason: null, channelListingId: 'M1' });
      expect(await save({ status: 'draft' })).toMatchObject({ state: 'ready' });
    });

    it('does not exist for another business, and one unknown SKU stops a change of many', async () => {
      const mine = await add('A-1');
      const theirs = await add('A-1', {}, {}, 'biz-b');
      await expect(service.save(BIZ, 'meesho', theirs, { title: 'x' }, BASE)).rejects.toThrow('SKU not found');
      await expect(
        service.saveStatus(BIZ, { platformId: 'meesho', skuIds: [mine, theirs], status: 'live' }),
      ).rejects.toThrow('SKU not found');
      expect(await ds.getRepository(SellerListing).count()).toBe(0);
    });
  });

  describe('the upload file', () => {
    it('has only the SKUs without problems; they become submitted, the others stay draft with the reason', async () => {
      const good = await add('GOOD', { bullets: 'Soft|Light' });
      const bad = await add('BAD', { hsn: null, weightG: null });
      const rejected = await add('REJECTED');
      const live = await add('LIVE');
      await service.save(BIZ, 'meesho', rejected, { status: 'rejected', reason: 'Blurred photo' }, BASE);
      await service.save(BIZ, 'meesho', live, { status: 'live' }, BASE);
      await service.save(BIZ, 'meesho', good, { title: 'Own title' }, BASE);

      const file = await service.file(BIZ, 'meesho', 'xlsx', false, BASE);
      expect(file.name).toMatch(/^meesho-listings-\d{4}-\d\d-\d\d\.xlsx$/);
      const [headings, ...rows] = await rowsOf(file);
      expect(rows.map(r => r[0])).toEqual(['GOOD', 'REJECTED']);
      const cell = (name: string) => rows[0][headings.indexOf(name)];
      expect([cell('Title'), cell('Bullet point 2'), cell('HSN code'), cell('Photo 1 link')]).toEqual([
        'Own title',
        'Light',
        '6205',
        `${BASE}/api/seller-media/biz-a_abc.jpg`,
      ]);
      expect(headings.filter(h => h.startsWith('Photo'))).toHaveLength(6); // Meesho takes no more
      expect(await states()).toEqual({ GOOD: 'submitted', BAD: 'problems', REJECTED: 'submitted', LIVE: 'live' });
      expect(await row(good)).toMatchObject({ title: 'Own title', submittedAt: expect.any(Date) as Date });
      expect(await row(rejected)).toMatchObject({ reason: null });
      expect(await row(bad)).toMatchObject({
        status: 'draft',
        reason: 'The HSN code is missing; The weight is missing',
        submittedAt: null,
      });
      expect(await row(good, 'flipkart')).toBeNull();
    });

    it('has the live ones too when asked, and they stay live', async () => {
      const live = await add('LIVE');
      await service.save(BIZ, 'meesho', live, { status: 'live' }, BASE);
      await expect(service.file(BIZ, 'meesho', 'csv', false, BASE)).rejects.toThrow('Every product is live on Meesho');
      expect((await rowsOf(await service.file(BIZ, 'meesho', 'csv', true, BASE))).slice(1)).toHaveLength(1);
      expect(await row(live)).toMatchObject({ status: 'live', submittedAt: null });
    });

    it('does not say a problem over what the marketplace answered', async () => {
      const rejected = await add('R', { hsn: null });
      await add('GOOD');
      await service.save(BIZ, 'meesho', rejected, { status: 'rejected', reason: 'Wrong HSN' }, BASE);
      await service.file(BIZ, 'meesho', 'csv', false, BASE);
      expect(await row(rejected)).toMatchObject({ status: 'rejected', reason: 'Wrong HSN' });
    });

    it('keeps a result that is imported while the file is being made', async () => {
      const [live, sent] = [await add('LIVE'), await add('SENT')];
      const stop = jest.spyOn(service as unknown as { toFile: () => Promise<unknown> }, 'toFile');
      stop.mockImplementationOnce(() =>
        service.importResult(BIZ, 'meesho', 'r.csv', Buffer.from('SKU,Status\nLIVE,Live\n')),
      );
      await service.file(BIZ, 'meesho', 'xlsx', false, BASE);
      expect([(await row(live))!.status, (await row(sent))!.status]).toEqual(['live', 'submitted']);
    });

    it('changes nothing when no SKU is ready', async () => {
      await add('BAD', { hsn: null });
      await expect(service.file(BIZ, 'meesho', 'xlsx', false, BASE)).rejects.toThrow(
        new BadRequestException('No product is ready for Meesho. SKUs with problems to fix first: 1'),
      );
      expect(await ds.getRepository(SellerListing).count()).toBe(0);
    });

    it('is a listing sheet for a marketplace without upload files, and then no status changes', async () => {
      await add('A-1');
      expect(await preview('zepto')).toMatchObject({ byHand: true });
      const file = await service.file(BIZ, 'zepto', 'csv', false, BASE);
      expect(file.name).toMatch(/^zepto-listing-sheet-/);
      expect((await rowsOf(file))[1][0]).toBe('A-1');
      expect(await states('zepto')).toEqual({ 'A-1': 'ready' });
    });

    it('writes a formula as text and a number as a number', async () => {
      await add('A-1', { name: '=HYPERLINK("x")' });
      const csv = (await service.file(BIZ, 'meesho', 'csv', false, BASE)).buffer.toString('utf-8');
      expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
      expect(csv).toMatch(/,499,7,/);
    });
  });

  describe('the mapping', () => {
    const column = (name: string, field: string | null, more = {}) => ({
      name,
      field,
      required: false,
      values: {},
      ...more,
    });

    it('makes the file with the headings and words of the marketplace, and is written in the change log', async () => {
      await add('A-1');
      await mappings.save(BIZ, 'meesho', {
        categories: { Shirts: ' Men > Shirts ', Mugs: '' },
        columns: [
          column('SKU ID', 'sku'),
          column('Category', 'category'),
          column('GST', 'gstRate', { values: { 5: 'GST_5' } }),
        ],
        sheetName: 'Fill this',
        headerRow: 2,
      });
      expect(await rowsOf(await service.file(BIZ, 'meesho', 'csv', false, BASE))).toEqual([
        ['SKU ID', 'Category', 'GST'],
        ['A-1', 'Men > Shirts', 'GST_5'],
      ]);
      expect(await mappings.get(BIZ, 'meesho')).toMatchObject({
        categories: { Shirts: 'Men > Shirts' },
        sheetName: 'Fill this',
        headerRow: 2,
        ownCategories: ['Shirts'],
      });
      expect(logged.map(l => [l.businessId, l.metadata.record, l.metadata.id])).toEqual([[BIZ, 'mapping', 'meesho']]);
      expect(await mappings.get('biz-b', 'meesho')).toMatchObject({ categories: {}, columns: [], ownCategories: [] });

      const reset = await mappings.save(BIZ, 'meesho', { categories: {}, columns: [], sheetName: 'Old', headerRow: 2 });
      expect(reset).toMatchObject({ columns: [], sheetName: null, headerRow: null });
      expect(await ds.getRepository(SellerMapping).countBy({ platformId: 'meesho' })).toBe(1);
    });

    it("reads the marketplace's file, keeps earlier choices, and then fills it in", async () => {
      const id = await add('A-1');
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet('Upload');
      sheet.addRows([['Meesho 2026'], ['SKU*', 'Product Name*', 'Occasion*', 'Neck type', 'MRP']]);
      const file = Buffer.from(await book.xlsx.writeBuffer());
      await expect(service.fill(BIZ, 'meesho', 'm.xlsx', file, false, BASE)).rejects.toThrow(
        'let the mapping of Meesho',
      );

      const read = await mappings.template(BIZ, 'meesho', 'm.xlsx', file);
      expect(read).toMatchObject({ sheetName: 'Upload', headerRow: 2, leftOut: 0 });
      expect(read.columns.map(c => [c.name, c.field, c.required])).toEqual([
        ['SKU*', 'sku', true],
        ['Product Name*', 'title', true],
        ['Occasion*', null, true],
        ['Neck type', null, false],
        ['MRP', 'mrp', false],
      ]);
      await mappings.save(BIZ, 'meesho', { categories: {}, ...read });
      expect((await preview()).rows[0].problems).toMatchObject([{ code: 'column_empty', fixIn: 'mapping' }]);

      read.columns[2].fixed = 'Casual';
      await mappings.save(BIZ, 'meesho', { categories: {}, ...read });
      expect((await mappings.template(BIZ, 'meesho', 'm.xlsx', file)).columns[2].fixed).toBe('Casual');
      const filled = await service.fill(BIZ, 'meesho', 'm.xlsx', file, false, BASE);
      expect(filled.name).toMatch(/^meesho-filled-.*\.xlsx$/);
      expect((await rowsOf(filled))[2]).toEqual(['A-1', 'Shirt A-1', 'Casual', '', '999']);
      expect(await row(id)).toMatchObject({ status: 'submitted' });
    });

    it('keeps at most 300 columns: the ones it can fill or must', async () => {
      const csv = ['Seller SKU', ...Array.from({ length: 310 }, (_, i) => `Extra ${i}`), 'Colour', 'Neck*'].join();
      const read = await mappings.template(BIZ, 'meesho', 'm.csv', Buffer.from(csv));
      expect([read.columns.map(c => c.name), read.leftOut]).toEqual([['Seller SKU', 'Colour', 'Neck*'], 310]);
    });

    it('refuses what is not a mapping', async () => {
      const errors = async (dto: object) =>
        (await validate(plainToInstance(SaveMappingDto, dto, { enableImplicitConversion: true }))).map(e => e.property);
      const good = { categories: { a: 'b' }, columns: [column('SKU', 'sku'), column('New', null, { fixed: 'x' })] };
      expect(await errors(good)).toEqual([]);
      expect(await errors({ ...good, columns: [column('Cost', 'costPaise')] })).toEqual(['columns']);
      expect(await errors({ ...good, columns: [column('X', 'sku', { values: { a: 1 } })] })).toEqual(['columns']);
      expect(await errors({ ...good, columns: Array.from({ length: 301 }, () => column('X', 'sku')) })).toEqual([
        'columns',
      ]);
      expect(await errors({ ...good, categories: ['a'] })).toEqual(['categories']);
    });
  });

  it('gives a file with the stock and the prices of this marketplace', async () => {
    const id = await add('A-1');
    await add('A-2', { hsn: null }, { stock: 0, pricePaise: null });
    await service.save(BIZ, 'meesho', id, { pricePaise: 45_950 }, BASE);
    const file = await service.stockFile(BIZ, 'meesho', 'csv');
    expect(await rowsOf(file)).toEqual([
      ['SKU', 'Stock', 'Price', 'MRP'],
      ['A-1', '7', '459.5', '999'],
      ['A-2', '0', '', '999'],
    ]);
  });

  describe("the marketplace's answer", () => {
    const answer = (text: string, platformId = 'amazon-in', businessId = BIZ) =>
      service.importResult(businessId, platformId, 'result.csv', Buffer.from(text));

    it('makes each SKU live or rejected, with the reason and the id, and reports what it does not know', async () => {
      const [a, b, c, d, e] = [await add('A'), await add('B'), await add('C'), await add('D'), await add('E')];
      await add('A', {}, {}, 'biz-b');
      await service.save(BIZ, 'amazon-in', a, { status: 'rejected', reason: 'Old', channelListingId: 'B0OLD' }, BASE);
      await service.save(BIZ, 'amazon-in', d, { status: 'live' }, BASE);
      const result = await answer(
        [
          'Processing report',
          'Seller SKU,ASIN,Listing Status,Error message',
          'A,,Active,',
          'B,B0NEW,SUCCESS,',
          'C,,QC Failed,Photo is blurred',
          'C,,Error,No size chart',
          'D,,In progress,',
          'E,,Snoozed,',
          'NOPE,B0X,Live,',
        ].join('\n'),
      );
      expect(result).toEqual({
        live: 2,
        rejected: 1,
        waiting: 1,
        columns: { sku: 'Seller SKU', status: 'Listing Status', reason: 'Error message', channelListingId: 'ASIN' },
        unknownWords: [{ word: 'Snoozed', rows: 1 }],
        unknownSkus: ['NOPE'],
        unknownSkuCount: 1,
        notRead: 0,
      });
      expect(await row(a, 'amazon-in')).toMatchObject({ status: 'live', reason: null, channelListingId: 'B0OLD' });
      expect(await row(b, 'amazon-in')).toMatchObject({ status: 'live', channelListingId: 'B0NEW' });
      expect(await row(c, 'amazon-in')).toMatchObject({
        status: 'rejected',
        reason: 'Photo is blurred; No size chart',
      });
      expect(await row(d, 'amazon-in')).toMatchObject({ status: 'live' });
      expect(await row(e, 'amazon-in')).toBeNull();
      expect(await ds.getRepository(SellerListing).countBy({ businessId: 'biz-b' })).toBe(0);
    });

    it('refuses a file without a SKU and a status', async () => {
      await expect(answer('SKU,Price\nA,1')).rejects.toThrow('a heading "SKU" and a heading "Status"');
    });
  });

  it('stays fast with 10,000 SKUs on 14 marketplaces', async () => {
    const many = Array.from({ length: 10_000 }, (_, i) => i);
    const description =
      'Soft cotton shirt for daily office and party wear, with a regular fit and long sleeves. '.repeat(12);
    for (let at = 0; at < many.length; at += 500) {
      const part = many.slice(at, at + 500);
      const values = { businessId: BIZ, category: 'Shirts', hsn: '6205', gstRate: 5, weightG: 250, images: [PHOTO] };
      await ds.getRepository(SellerProduct).insert(
        part.map(i => ({
          ...values,
          id: `p${i}`,
          name: `Shirt ${i}`,
          description: `${i} ${description}`,
          bullets: 'Soft|Light',
        })),
      );
      await ds
        .getRepository(SellerSku)
        .insert(
          part.map(i => ({ businessId: BIZ, productId: `p${i}`, sku: `S-${i}`, mrpPaise: 99_900, pricePaise: 49_900 })),
        );
    }
    const timed = async (name: string, most: number, run: () => Promise<unknown>) => {
      const start = performance.now();
      await run();
      const ms = Math.round(performance.now() - start);
      expect([name, ms < most]).toEqual([name, true]);
    };
    await timed('summary', 4000, () => service.summary(BIZ));
    await timed('matrix', 2500, () => service.matrix(BIZ, {}));
    await timed('preview', 2500, () => preview());
    await timed('csv file', 6000, () => service.file(BIZ, 'meesho', 'csv', false, BASE));
    await timed('xlsx file', 20_000, () => service.file(BIZ, 'flipkart', 'xlsx', false, BASE));
    expect(await ds.getRepository(SellerListing).countBy({ status: 'submitted' })).toBe(20_000);
  }, 60_000);
});
