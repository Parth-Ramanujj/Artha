import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SellerSyncState } from '../entities/seller-connection.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerProductVersion, type ProductSnapshot } from '../entities/seller-product-version.entity';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import type {
  BulkSaveDto,
  CreateProductDto,
  ListProductsDto,
  NewSkuDto,
  ProductIssue,
  SaveProductDto,
} from './catalog.dto';
import {
  CATALOG_FIELDS,
  parseField,
  parseFields,
  FIELD,
  priceProblem,
  PRODUCT_FIELDS,
  SKU_FIELDS,
} from './catalog-fields';
import { inChunks } from '../in-chunks';
import { EXAMPLE_PRODUCTS } from './example-products';
import { SellerCatalogReader } from './seller-catalog-reader.service';
import {
  MAX_SKUS_OF_PRODUCT,
  SellerCatalogWriter,
  snapshotOf,
  type ProductChange,
  type ProductDraft,
  type SaveError,
} from './seller-catalog-writer.service';
import { photoView, SellerPhotosService } from './seller-photos.service';
import { SellerStockService } from './seller-stock.service';
import { inMainWarehouse, SellerWarehousesService, type Elsewhere } from './seller-warehouses.service';

const MAX_ROWS = 5000;
const EXAMPLE_SKUS = EXAMPLE_PRODUCTS.flatMap(p => p.skus.map(s => s.sku));

const lacksSku = (condition: string) =>
  `EXISTS (SELECT 1 FROM "seller_skus" "x" WHERE "x"."productId" = "p"."id" AND ${condition})`;

const ISSUE_SQL: Record<ProductIssue, string> = {
  photo: `"p"."images" = '[]'`,
  price: lacksSku('"x"."pricePaise" IS NULL'),
  mrp: lacksSku('"x"."mrpPaise" IS NULL'),
  cost: lacksSku('"x"."costPaise" IS NULL'),
  hsn: '"p"."hsn" IS NULL',
  gst: '"p"."gstRate" IS NULL',
  weight: '"p"."weightG" IS NULL',
  ean: lacksSku('"x"."ean" IS NULL'),
  category: '"p"."category" IS NULL',
  fssai: '"p"."shelfLifeDays" IS NOT NULL AND "p"."fssaiNo" IS NULL',
  stock: lacksSku('"x"."stock" <= COALESCE("x"."lowStockAt", 0)'),
};

export interface VersionChange {
  /** `sku`: a SKU was added (nothing before) or deleted (nothing after). */
  field: string;
  label: string;
  /** Which SKU; null: the product. */
  sku: string | null;
  before: unknown;
  after: unknown;
}

@Injectable()
export class SellerProductsService {
  constructor(
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerProductVersion, 'data') private readonly versionRows: Repository<SellerProductVersion>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerSyncState, 'data') private readonly syncStates: Repository<SellerSyncState>,
    @InjectRepository(SellerWarehouseStock, 'data') private readonly placed: Repository<SellerWarehouseStock>,
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    private readonly catalog: SellerCatalogReader,
    private readonly writer: SellerCatalogWriter,
    private readonly warehouses: SellerWarehousesService,
    private readonly stock: SellerStockService,
    private readonly photos: SellerPhotosService,
  ) {}

  async list(businessId: string, query: ListProductsDto) {
    const { search, category, issue, status = 'active', page = 1, limit = 50 } = query;
    const qb = this.products
      .createQueryBuilder('p')
      .where('"p"."businessId" = :businessId AND "p"."status" = :status', { businessId, status });
    if (search?.trim()) {
      const has = (column: string) => `LOWER(${column}) LIKE :search ESCAPE '!'`;
      qb.andWhere(
        `(${[has('"p"."name"'), has('"p"."brand"'), has('"p"."category"')].join(' OR ')} OR ${lacksSku(
          `(${has('"x"."sku"')} OR ${has('"x"."ean"')})`,
        )})`,
        { search: `%${search.trim().toLowerCase().replace(/[!%_]/g, '!$&')}%` },
      );
    }
    if (category) qb.andWhere('"p"."category" = :category', { category });
    if (issue) qb.andWhere(`(${ISSUE_SQL[issue]})`);
    const [products, total] = await qb
      .orderBy('p.name', 'ASC')
      .addOrderBy('p.id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const [skus, categories] = await Promise.all([
      this.writer.skusOf(
        businessId,
        products.map(p => p.id),
      ),
      this.products
        .createQueryBuilder('p')
        .select('DISTINCT "p"."category"', 'category')
        .where('"p"."businessId" = :businessId AND "p"."category" IS NOT NULL', { businessId })
        .getRawMany<{ category: string }>(),
    ]);
    const elsewhere = await this.warehouses.elsewhere(businessId, idsOf([...skus.values()].flat()));
    return {
      items: products.map(p => view(p, skus.get(p.id) ?? [], elsewhere)),
      total,
      page,
      limit,
      categories: categories.map(c => c.category).sort((a, b) => a.localeCompare(b)),
      /** Why no photo can be uploaded; null: it can. */
      uploadBlockedReason: this.photos.uploadBlockedReason(),
    };
  }

  /** One flat row for each SKU, with only what the grid can change. */
  async rows(businessId: string) {
    const [items, elsewhere] = await Promise.all([this.catalog.all(businessId), this.warehouses.elsewhere(businessId)]);
    return items.map(({ sku, product }) => {
      const row: Record<string, unknown> = { id: sku.id, productId: product.id, photos: product.images.length };
      for (const { key, level } of CATALOG_FIELDS)
        row[key] = ((level === 'product' ? product : sku) as unknown as Record<string, unknown>)[key];
      row.stock = inMainWarehouse(sku, elsewhere);
      row.stockTotal = sku.stock;
      return row;
    });
  }

  async get(businessId: string, id: string) {
    const product = await this.findOwn(businessId, id);
    const skus = await this.skusOf(businessId, id);
    return view(product, skus, await this.warehouses.elsewhere(businessId, idsOf(skus)));
  }

  async create(businessId: string, dto: CreateProductDto) {
    const { values, errors } = parseFields('product', dto.fields);
    const problems: Problem[] = errors.map(e => ({ ...e, sku: null }));
    if (!values.name && !errors.some(e => e.field === 'name'))
      problems.push({ sku: null, field: 'name', message: 'Product name cannot be empty' });
    const skus = this.newSkus(dto.skus, problems);
    refuse(problems);
    const [id] = await this.writer.create(businessId, [{ values, skus }]);
    return this.get(businessId, id);
  }

  /** The form: everything is saved, or nothing. */
  async update(businessId: string, id: string, dto: SaveProductDto, by: string) {
    const product = await this.findOwn(businessId, id);
    const now = await this.skusOf(businessId, id);
    const { change, problems } = this.parse({ productId: id, fields: dto.fields, skus: dto.skus }, now);
    const added = this.newSkus(dto.addSkus ?? [], problems);
    refuse(problems);

    const removed = new Set(dto.removeSkuIds);
    if ([...removed].some(skuId => !now.some(s => s.id === skuId))) throw new NotFoundException('SKU not found');
    if (dto.skus?.some(s => removed.has(s.id)))
      throw new BadRequestException('A SKU cannot be changed and deleted together');
    const left = now.length - removed.size + added.length;
    if (!left)
      throw new BadRequestException('A product needs at least one SKU. Archive or delete the product instead.');
    if (left > MAX_SKUS_OF_PRODUCT)
      throw new BadRequestException(`A product can have ${MAX_SKUS_OF_PRODUCT} SKUs. Make a second product.`);
    if (added.length)
      await this.writer.assertFree(
        businessId,
        added.map(s => s.sku),
      );
    await this.assertNotSold(businessId, [...removed]);

    const { errors, versioned } = await this.writer.save(businessId, [change], 'edit', by);
    refuse(errors.map(e => ({ ...e, sku: now.find(s => s.id === e.skuId)?.sku ?? null })));
    if (!versioned.has(id) && (added.length || removed.size))
      await this.writer.remember(businessId, [{ product, skus: now }], 'edit', by);
    if (removed.size) await this.deleteSkus(businessId, [...removed]);
    if (added.length) {
      const last = Math.max(-1, ...now.map(s => s.sortOrder));
      await this.writer.addSkus(
        businessId,
        added.map((s, i) => ({ ...s, productId: id, sortOrder: last + 1 + i })),
      );
    }
    return this.get(businessId, id);
  }

  /** The grid: each product is saved as a whole or left as it was, with the reason. */
  async bulk(businessId: string, dto: BulkSaveDto, by: string) {
    if (dto.products.reduce((n, p) => n + Math.max(1, p.skus?.length ?? 0), 0) > MAX_ROWS)
      throw new BadRequestException('Save at most 5,000 rows at a time');
    const wrong: SaveError[] = [];
    const changes: ProductChange[] = [];
    for (const product of dto.products) {
      const { change, problems } = this.parse(product);
      if (problems.length)
        wrong.push(
          ...problems.map(({ skuId = null, field, message }) => ({
            productId: product.productId,
            skuId,
            field,
            message,
          })),
        );
      else changes.push(change);
    }
    const { saved, unchanged, errors } = await this.writer.save(businessId, changes, dto.reason, by);
    return { saved, unchanged, errors: [...wrong, ...errors] };
  }

  async setStatus(businessId: string, id: string, status: SellerProduct['status'], by: string) {
    const product = await this.findOwn(businessId, id);
    const skus = await this.skusOf(businessId, id);
    if (product.status !== status) await this.writer.remember(businessId, [{ product, skus }], 'status', by);
    await this.putStatus(businessId, id, status, idsOf(skus));
    return this.get(businessId, id);
  }

  private async putStatus(businessId: string, id: string, status: SellerProduct['status'], skuIds: string[]) {
    const { affected } = await this.products.update({ id, businessId }, { status });
    if (!affected) throw new NotFoundException('Product not found'); // deleted meanwhile
    if (skuIds.length) this.stock.changed.next({ businessId, skuIds }); // what is archived is not for sale
  }

  async remove(businessId: string, id: string): Promise<void> {
    const product = await this.findOwn(businessId, id);
    const skuIds = (await this.skusOf(businessId, id)).map(s => s.id);
    await this.assertNotSold(businessId, skuIds);
    await this.photos.deleteFiles(await this.imagesOf(businessId, [product]));
    await this.deleteProducts(businessId, [id], skuIds);
  }

  // ── versions ──

  /** What changed each time, the newest first: from the state that was kept to the one after it. */
  async versions(businessId: string, id: string) {
    const product = await this.findOwn(businessId, id);
    const [rows, skus] = await Promise.all([
      this.versionRows.find({ where: { businessId, productId: id }, order: { createdAt: 'DESC', id: 'ASC' } }),
      this.writer.skusOf(businessId, [id]),
    ]);
    let after = snapshotOf({ product, skus: skus.get(id) ?? [] });
    return rows.map(({ snapshot, ...row }) => {
      const changes = changesBetween(snapshot, after);
      after = snapshot;
      return { id: row.id, reason: row.reason, changedBy: row.changedBy, createdAt: row.createdAt, changes };
    });
  }

  /**
   * The fields, the status and the photos of that moment, and the SKUs the product still has. Not the stock, which was
   * sold from since, and no photo whose file was deleted.
   */
  async restore(businessId: string, id: string, versionId: string, by: string) {
    await this.findOwn(businessId, id);
    const version = await this.versionRows.findOneBy({ id: versionId, productId: id, businessId });
    if (!version) throw new NotFoundException('Version not found');
    const was = version.snapshot;
    const pick = (from: object, keys: string[]) =>
      Object.fromEntries(Object.entries(from).filter(([key]) => keys.includes(key)));
    await this.photos.restore(businessId, id, was.product.images, async photosDiffer => {
      const product = await this.findOwn(businessId, id);
      const skus = await this.skusOf(businessId, id);
      const now = new Set(idsOf(skus));
      const { errors, versioned } = await this.writer.save(
        businessId,
        [
          {
            productId: id,
            values: pick(was.product, PRODUCT_KEYS),
            skus: was.skus.filter(s => now.has(s.id)).map(s => ({ id: s.id, values: pick(s, SKU_KEYS) })),
          },
        ],
        'restore',
        by,
      );
      refuse(errors.map(e => ({ ...e, sku: null })));
      const { status } = was.product;
      if (!versioned.has(id) && (photosDiffer || product.status !== status))
        await this.writer.remember(businessId, [{ product, skus }], 'restore', by);
      if (product.status !== status) await this.putStatus(businessId, id, status, idsOf(skus));
    });
    return this.get(businessId, id);
  }

  // ── examples ──

  /** Only for an empty catalog, so they never stand between the seller's own products. */
  async addExamples(businessId: string): Promise<{ added: number }> {
    if (await this.products.existsBy({ businessId }))
      throw new ConflictException('Your catalog already has products. Examples are only for an empty one.');
    const added = await this.writer.create(businessId, EXAMPLE_PRODUCTS);
    return { added: added.length };
  }

  /** One that is in an order stays. */
  async removeExamples(businessId: string): Promise<{ removed: number; kept: number }> {
    const items = [...(await this.catalog.bySku(businessId, EXAMPLE_SKUS)).values()];
    const products = new Map(items.map(i => [i.product.id, i.product]));
    const skus = await this.writer.skusOf(businessId, [...products.keys()]); // also a size the seller added
    const sold = await this.sold(
      businessId,
      [...skus.values()].flat().map(s => s.id),
    );
    const gone = [...products.values()].filter(p => !skus.get(p.id)?.some(s => sold.has(s.id)));
    await this.photos.deleteFiles(await this.imagesOf(businessId, gone));
    await this.deleteProducts(
      businessId,
      gone.map(p => p.id),
      gone.flatMap(p => (skus.get(p.id) ?? []).map(s => s.id)),
    );
    return { removed: gone.length, kept: products.size - gone.length };
  }

  // ── helpers ──

  private async findOwn(businessId: string, id: string): Promise<SellerProduct> {
    const product = await this.products.findOneBy({ id, businessId });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  /**
   * With those that going back took off the product: their files are still there.
   * shortcut: once the last version with such a photo is forgotten, its file stays until the business is deleted; look
   * for files without a product if storage fills up.
   */
  private async imagesOf(businessId: string, products: SellerProduct[]): Promise<ProductImage[]> {
    const versions = await inChunks(
      products.map(p => p.id),
      productId => this.versionRows.findBy({ businessId, productId }),
    );
    return [...products.flatMap(p => p.images), ...versions.flatMap(v => v.snapshot.product.images)];
  }

  private async skusOf(businessId: string, id: string): Promise<SellerSku[]> {
    return (await this.writer.skusOf(businessId, [id])).get(id) ?? [];
  }

  private parse(
    dto: {
      productId: string;
      fields?: Record<string, unknown>;
      skus?: { id: string; fields: Record<string, unknown> }[];
    },
    now: SellerSku[] = [],
  ): { change: ProductChange; problems: Problem[] } {
    const product = parseFields('product', dto.fields);
    const problems: Problem[] = product.errors.map(e => ({ ...e, sku: null }));
    const skus = (dto.skus ?? []).map(({ id, fields }) => {
      const { values, errors } = parseFields('sku', fields);
      const sku = now.find(s => s.id === id)?.sku ?? null;
      problems.push(...errors.map(e => ({ ...e, sku, skuId: id })));
      return { id, values };
    });
    return { change: { productId: dto.productId, values: product.values, skus }, problems };
  }

  private newSkus(dtos: NewSkuDto[], problems: Problem[]): ProductDraft['skus'] {
    return dtos.map(dto => {
      const code = parseField(FIELD.get('sku')!, dto.sku, 'request');
      const { values, errors } = parseFields('sku', dto.fields);
      const sku = code.error === undefined ? String(code.value) : dto.sku;
      if (code.error !== undefined) problems.push({ sku, field: 'sku', message: code.error });
      problems.push(...errors.map(e => ({ ...e, sku })));
      const problem = priceProblem(values);
      if (problem) problems.push({ sku, field: 'pricePaise', message: problem });
      return { sku, values };
    });
  }

  private async assertNotSold(businessId: string, skuIds: string[]): Promise<void> {
    const live = await inChunks(skuIds, skuId =>
      this.listings.find({ where: { businessId, skuId, status: 'live' }, take: 1 }),
    );
    if (live.length)
      throw new ConflictException(
        'This is live on a marketplace, so it cannot be deleted: nothing would tell that marketplace. Archive the product instead, or first remove it there and set it to Draft in Listings.',
      );
    if ((await this.sold(businessId, skuIds)).size)
      throw new ConflictException(
        'There are orders with this SKU, so it cannot be deleted. Archive the product instead.',
      );
  }

  /** Which of these SKUs are in an order. The items of an order are one text, so they are searched for the id. */
  private async sold(businessId: string, skuIds: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (let i = 0; i < skuIds.length; i += MAX_SKUS_OF_PRODUCT) {
      const part = skuIds.slice(i, i + MAX_SKUS_OF_PRODUCT);
      const qb = this.orders.createQueryBuilder('o').select('COUNT(*)', 'orders').where({ businessId });
      part.forEach((id, n) =>
        qb
          .addSelect(`MAX(CASE WHEN "o"."items" LIKE :id${n} THEN 1 ELSE 0 END)`, `s${n}`)
          .setParameter(`id${n}`, `%${id}%`),
      );
      const row = await qb.getRawOne<Record<string, number | string | null>>();
      part.forEach((id, n) => Number(row?.[`s${n}`]) && found.add(id));
    }
    return found;
  }

  private async deleteSkus(businessId: string, skuIds: string[]): Promise<void> {
    for (let i = 0; i < skuIds.length; i += 400) {
      const skuId = In(skuIds.slice(i, i + 400));
      await this.listings.delete({ businessId, skuId });
      await this.syncStates.delete({ businessId, skuId });
      await this.placed.delete({ businessId, skuId });
      await this.skus.delete({ businessId, id: skuId });
    }
  }

  private async deleteProducts(businessId: string, ids: string[], skuIds: string[]): Promise<void> {
    if (!ids.length) return;
    await this.deleteSkus(businessId, skuIds);
    await this.versionRows.delete({ businessId, productId: In(ids) });
    await this.products.delete({ businessId, id: In(ids) });
  }
}

const PRODUCT_KEYS: string[] = PRODUCT_FIELDS.map(f => f.key);
const SKU_KEYS: string[] = SKU_FIELDS.map(f => f.key);

const idsOf = (skus: SellerSku[]) => skus.map(s => s.id);

interface Problem {
  sku: string | null;
  skuId?: string | null;
  field: string | null;
  message: string;
}

function refuse(problems: Problem[]): void {
  if (!problems.length) return;
  const errors = problems.map(({ sku, field, message }) => ({ sku, field, message }));
  const message = errors.map(e => (e.sku ? `${e.sku}: ${e.message}` : e.message)).join('. ');
  throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message, errors });
}

function changesBetween(before: ProductSnapshot, after: ProductSnapshot): VersionChange[] {
  const compare = (a: object, b: object, keys: string[], sku: string | null): VersionChange[] =>
    keys.flatMap(field => {
      const [was, is] = [a, b].map(row => (row as Record<string, unknown>)[field] ?? null);
      return was === is ? [] : [{ field, label: FIELD.get(field)!.label, sku, before: was, after: is }];
    });
  const now = new Map(after.skus.map(s => [s.id, s]));
  const were = new Set(before.skus.map(s => s.id));
  return [
    ...compare(before.product, after.product, PRODUCT_KEYS, null),
    ...(before.product.status === after.product.status
      ? []
      : [productChange('status', 'Status', before.product.status, after.product.status)]),
    ...photoChanges(before.product.images, after.product.images),
    ...before.skus.flatMap(s => {
      const is = now.get(s.id);
      return is
        ? compare(s, is, SKU_KEYS, s.sku)
        : [{ field: 'sku', label: 'SKU', sku: s.sku, before: s.sku, after: null }];
    }),
    ...after.skus
      .filter(s => !were.has(s.id))
      .map(s => ({ field: 'sku', label: 'SKU', sku: s.sku, before: null, after: s.sku })),
  ];
}

const productChange = (field: string, label: string, before: unknown, after: unknown): VersionChange => ({
  field,
  label,
  sku: null,
  before,
  after,
});

/** In numbers and words: how many, which place each had, and what they show. */
function photoChanges(before: ProductImage[], after: ProductImage[]): VersionChange[] {
  const place = new Map(before.map((image, i) => [image.id, i]));
  const kept = after.filter(image => place.has(image.id));
  const added = after.length - kept.length;
  const deleted = before.length - kept.length;
  const places = kept.map(image => place.get(image.id)! + 1);
  const inOrder = [...places].sort((a, b) => a - b);
  const renamed = kept.filter(image => image.alt !== before[place.get(image.id)!].alt);
  const texts = (images: ProductImage[]) => images.map(image => image.alt ?? '-').join(' | ');
  return [
    ...(added ? [productChange('photosAdded', 'Photos added', null, added)] : []),
    ...(deleted ? [productChange('photosDeleted', 'Photos taken away', deleted, null)] : []),
    ...(places.join() === inOrder.join()
      ? []
      : [productChange('photosOrder', 'Order of the photos', inOrder.join(', '), places.join(', '))]),
    ...(renamed.length
      ? [
          productChange(
            'photosAlt',
            'What the photos show',
            texts(renamed.map(image => before[place.get(image.id)!])),
            texts(renamed),
          ),
        ]
      : []),
  ];
}

/** As the dashboard gets it. `stock` is what is in the main warehouse, the number a seller can change here. */
function view({ businessId: _, images, ...product }: SellerProduct, skus: SellerSku[], elsewhere: Elsewhere) {
  return {
    ...product,
    images: images.map(photoView),
    skus: skus.map(({ businessId: _business, productId: _product, ...sku }) => ({
      ...sku,
      stock: inMainWarehouse({ id: sku.id, stock: sku.stock }, elsewhere),
      stockTotal: sku.stock,
    })),
  };
}
