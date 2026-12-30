import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { isUniqueConstraintError } from '../../../common/utils/unique-constraint.util';
import {
  SellerProductVersion,
  type ProductSnapshot,
  type VersionReason,
} from '../entities/seller-product-version.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { inChunks } from '../in-chunks';
import { OneAtATime } from '../one-at-a-time';
import { priceProblem, PRODUCT_FIELDS, SKU_FIELDS, type FieldValues } from './catalog-fields';
import { SellerStockService } from './seller-stock.service';
import { inMainWarehouse, SellerWarehousesService, type Elsewhere } from './seller-warehouses.service';

export const MAX_SKUS = 20_000;
export const MAX_SKUS_OF_PRODUCT = 100;
/** Counted apart for photos: adding 20 of them must not push out what was written. */
const VERSIONS_OF_PRODUCT = 20;
const VERSIONS_OF_BUSINESS = 5000;
/** Rows in one statement; with every column changed it stays below the 32,766 values SQLite takes. */
const ROWS = 200;

/** Values already checked by parseField. */
export interface ProductChange {
  productId: string;
  values: FieldValues;
  skus: { id: string; values: FieldValues }[];
}

export interface SaveError {
  productId: string;
  skuId: string | null;
  field: string | null;
  message: string;
}

export interface ProductDraft {
  values: FieldValues;
  skus: { sku: string; values: FieldValues }[];
}

/** The one way into the catalog: for the grid, the form, a file, a copy from elsewhere and going back to a version. */
@Injectable()
export class SellerCatalogWriter {
  /** Two at once could each be right and together put a price above the MRP. */
  private readonly queue = new OneAtATime();

  constructor(
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerProductVersion, 'data') private readonly versions: Repository<SellerProductVersion>,
    private readonly stock: SellerStockService,
    private readonly warehouses: SellerWarehousesService,
  ) {}

  /**
   * Each product is all or nothing: one wrong value leaves it as it was, and the others are saved. The stock is
   * counted in the main warehouse. `versioned`: the products whose old state was kept.
   */
  save(businessId: string, changes: ProductChange[], reason: VersionReason, by: string) {
    return this.queue.run(businessId, () => this.saveNow(businessId, changes, reason, by));
  }

  private async saveNow(businessId: string, changes: ProductChange[], reason: VersionReason, by: string) {
    const products = new Map(
      (
        await inChunks(
          changes.map(c => c.productId),
          id => this.products.findBy({ businessId, id }),
        )
      ).map(p => [p.id, p]),
    );
    const skus = await this.skusOf(businessId, [...products.keys()]);
    const counted = changes.some(c => c.skus.some(s => 'stock' in s.values));
    const elsewhere: Elsewhere = counted ? await this.warehouses.elsewhere(businessId) : new Map<string, never>();

    const errors: SaveError[] = [];
    const before: ProductSnapshotSource[] = [];
    const productRows: RowChange[] = [];
    const skuRows: RowChange[] = [];
    const counts: { skuId: string; qty: number }[] = [];
    let saved = 0;
    for (const { productId, values, skus: skuChanges } of changes) {
      const fail = (message: string, skuId: string | null = null, field: string | null = null) =>
        wrong.push({ productId, skuId, field, message });
      const wrong: SaveError[] = [];
      const product = products.get(productId);
      if (!product) {
        errors.push({ productId, skuId: null, field: null, message: 'Product not found' });
        continue;
      }
      const own = skus.get(productId) ?? [];
      const productRow = { id: productId, values: different(product, values) };
      const rows: RowChange[] = [];
      const pieces: { skuId: string; qty: number }[] = [];
      for (const change of skuChanges) {
        const sku = own.find(s => s.id === change.id);
        if (!sku) {
          fail('This SKU is no longer in the product. Reload the page', change.id);
          continue;
        }
        const { stock, ...fields } = change.values;
        const row = { id: sku.id, values: different(sku, fields) };
        const problem =
          'pricePaise' in row.values || 'mrpPaise' in row.values ? priceProblem({ ...sku, ...row.values }) : null;
        if (problem) fail(problem, sku.id, 'pricePaise' in row.values ? 'pricePaise' : 'mrpPaise');
        if (Object.keys(row.values).length) rows.push(row);
        if (typeof stock === 'number' && stock !== inMainWarehouse(sku, elsewhere))
          pieces.push({ skuId: sku.id, qty: stock });
      }
      if (wrong.length) {
        errors.push(...wrong);
        continue;
      }
      const productChanged = Object.keys(productRow.values).length > 0;
      if (!productChanged && !rows.length && !pieces.length) continue;
      saved++;
      if (productChanged || rows.length) before.push({ product, skus: own });
      if (productChanged) productRows.push(productRow);
      skuRows.push(...rows);
      counts.push(...pieces);
    }

    // The old state first: if the server stops halfway, the seller can still go back.
    await this.remember(businessId, before, reason, by);
    await this.write(this.products, businessId, productRows);
    await this.write(this.skus, businessId, skuRows);
    const priced = skuRows.filter(r => 'pricePaise' in r.values || 'mrpPaise' in r.values).map(r => r.id);
    if (priced.length) this.stock.changed.next({ businessId, skuIds: priced });
    if (counts.length) await this.stock.set(businessId, counts);
    return {
      saved,
      unchanged: changes.length - saved - new Set(errors.map(e => e.productId)).size,
      errors,
      versioned: new Set(before.map(b => b.product.id)),
    };
  }

  /** New products with their SKUs; nothing is made when one SKU is already in use. */
  async create(businessId: string, drafts: ProductDraft[]): Promise<string[]> {
    const codes = drafts.flatMap(d => d.skus.map(s => s.sku));
    await this.assertFree(businessId, codes);
    const rows = drafts.map(({ values }) => ({ id: randomUUID(), businessId, images: [], ...values }));
    const ids = rows.map(r => r.id);
    for (let i = 0; i < rows.length; i += ROWS) await this.products.insert(rows.slice(i, i + ROWS));
    try {
      await this.addSkus(
        businessId,
        drafts.flatMap((d, at) => d.skus.map((s, sortOrder) => ({ ...s, productId: ids[at], sortOrder }))),
      );
    } catch (err) {
      for (let i = 0; i < ids.length; i += ROWS) {
        const productId = In(ids.slice(i, i + ROWS));
        await this.skus.delete({ businessId, productId });
        await this.products.delete({ businessId, id: productId });
      }
      throw err;
    }
    return ids;
  }

  /** Call assertFree first; another request can still take a SKU in between. */
  async addSkus(
    businessId: string,
    skus: { productId: string; sku: string; sortOrder: number; values: FieldValues }[],
  ): Promise<void> {
    const counts: { skuId: string; qty: number }[] = [];
    const rows = skus.map(({ values: { stock, ...values }, ...sku }) => {
      const id = randomUUID();
      if (typeof stock === 'number' && stock) counts.push({ skuId: id, qty: stock });
      return { id, businessId, ...sku, ...values };
    });
    try {
      for (let i = 0; i < rows.length; i += ROWS) await this.skus.insert(rows.slice(i, i + ROWS));
    } catch (err) {
      if (isUniqueConstraintError(err))
        throw new ConflictException('One of these SKUs was added in the meantime. Reload the page and try again.');
      throw err;
    }
    if (counts.length) await this.stock.set(businessId, counts);
  }

  /** Refuses SKU codes that are in use, and more than the business may have. */
  async assertFree(businessId: string, codes: string[]): Promise<void> {
    const seen = new Set<string>();
    for (const code of codes) {
      if (seen.has(code)) throw new ConflictException(`The SKU ${code} is there twice. Each SKU must be different.`);
      seen.add(code);
    }
    const [used] = await inChunks(codes, sku => this.skus.find({ where: { businessId, sku }, take: 1 }));
    if (used) {
      const product = await this.products.findOneBy({ id: used.productId, businessId });
      const message = `The SKU ${used.sku} is already used by "${product?.name ?? ''}". Use another one.`;
      const errors = [{ sku: used.sku, field: 'sku', message }];
      throw new ConflictException({ statusCode: 409, error: 'Conflict', message, errors });
    }
    if ((await this.skus.countBy({ businessId })) + codes.length > MAX_SKUS)
      throw new BadRequestException(`You can keep ${MAX_SKUS.toLocaleString('en-IN')} SKUs. Delete some first.`);
  }

  async skusOf(businessId: string, productIds: string[]): Promise<Map<string, SellerSku[]>> {
    const byProduct = new Map<string, SellerSku[]>();
    const rows = await inChunks(productIds, productId =>
      this.skus.find({ where: { businessId, productId }, order: { sortOrder: 'ASC', sku: 'ASC' } }),
    );
    for (const sku of rows) {
      const own = byProduct.get(sku.productId);
      if (own) own.push(sku);
      else byProduct.set(sku.productId, [sku]);
    }
    return byProduct;
  }

  /** Keeps how these products are now, and forgets the oldest versions. */
  async remember(businessId: string, now: ProductSnapshotSource[], reason: VersionReason, by: string): Promise<void> {
    if (!now.length) return;
    const createdAt = new Date(); // SQLite's own clock has whole seconds, too few to keep two quick changes apart
    const rows = now.slice(-VERSIONS_OF_BUSINESS).map(source => ({
      businessId,
      productId: source.product.id,
      reason,
      changedBy: by.slice(0, 100),
      snapshot: snapshotOf(source),
      createdAt,
    }));
    for (let i = 0; i < rows.length; i += ROWS) await this.versions.insert(rows.slice(i, i + ROWS));
    await this.versions
      .createQueryBuilder()
      .delete()
      .where(
        `"id" IN (SELECT "id" FROM (
          SELECT "id",
            ROW_NUMBER() OVER (PARTITION BY "productId", "reason" = 'photos' ORDER BY "createdAt" DESC, "id") AS "ofProduct",
            ROW_NUMBER() OVER (ORDER BY "createdAt" DESC, "id") AS "ofBusiness"
          FROM "seller_product_versions" WHERE "businessId" = :businessId
        ) AS "kept" WHERE "ofProduct" > :ofProduct OR "ofBusiness" > :ofBusiness)`,
        { businessId, ofProduct: VERSIONS_OF_PRODUCT, ofBusiness: VERSIONS_OF_BUSINESS },
      )
      .execute();
  }

  /** Other values in every row, in few statements: thousands of rows are changed together. */
  private async write<T extends SellerProduct | SellerSku>(
    repo: Repository<T>,
    businessId: string,
    rows: RowChange[],
  ): Promise<void> {
    for (let i = 0; i < rows.length; i += ROWS) {
      const part = rows.slice(i, i + ROWS);
      const params: Record<string, string | number | null> = {};
      part.forEach((row, r) => (params[`id${r}`] = row.id));
      const set: Record<string, () => string> = {};
      [...new Set(part.flatMap(row => Object.keys(row.values)))].forEach((key, c) => {
        const { type } = repo.metadata.findColumnWithPropertyName(key)!; // PostgreSQL must be told
        const cases = part.flatMap(({ values }, r) => {
          if (!(key in values)) return [];
          params[`v${r}x${c}`] = values[key];
          return [`WHEN :id${r} THEN CAST(:v${r}x${c} AS ${String(type)})`];
        });
        set[key] = () => `CASE "id" ${cases.join(' ')} ELSE "${key}" END`;
      });
      await repo
        .createQueryBuilder()
        .update()
        .set(set)
        .where('"businessId" = :businessId AND "id" IN (:...ids)', { businessId, ids: part.map(row => row.id) })
        .setParameters(params)
        .execute();
    }
  }
}

export interface ProductSnapshotSource {
  product: SellerProduct;
  skus: SellerSku[];
}

interface RowChange {
  id: string;
  values: FieldValues;
}

/** Only what really changes. */
const different = (row: object, values: FieldValues): FieldValues =>
  Object.fromEntries(
    Object.entries(values).filter(([key, value]) => value !== ((row as Record<string, unknown>)[key] ?? null)),
  );

const pick = (row: object, keys: string[]) =>
  Object.fromEntries(keys.map(key => [key, (row as Record<string, unknown>)[key] ?? null]));

export const snapshotOf = ({ product, skus }: ProductSnapshotSource): ProductSnapshot =>
  ({
    product: pick(product, [...PRODUCT_FIELDS.map(f => f.key), 'images', 'status']),
    skus: skus.map(sku => pick(sku, ['id', 'sku', 'sortOrder', ...SKU_FIELDS.map(f => f.key)])),
  }) as unknown as ProductSnapshot;
