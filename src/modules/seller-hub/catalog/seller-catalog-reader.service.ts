import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { inChunks } from '../in-chunks';

/** One thing that can be sold, with the product it belongs to. */
export interface CatalogItem {
  sku: SellerSku;
  product: SellerProduct;
}

/** How the other parts of the Seller Hub read the catalog: always one business, never row by row. */
@Injectable()
export class SellerCatalogReader {
  constructor(
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
  ) {}

  /** Everything that is not archived, by product name and then the order of the sizes and colours. */
  async all(businessId: string): Promise<CatalogItem[]> {
    const [products, skus] = await Promise.all([
      this.products.find({ where: { businessId, status: 'active' }, order: { name: 'ASC', id: 'ASC' } }),
      this.skus.find({ where: { businessId }, order: { sortOrder: 'ASC', sku: 'ASC' } }),
    ]);
    const byProduct = new Map<string, SellerSku[]>();
    for (const sku of skus) byProduct.set(sku.productId, [...(byProduct.get(sku.productId) ?? []), sku]);
    return products.flatMap(product => (byProduct.get(product.id) ?? []).map(sku => ({ sku, product })));
  }

  async hasAny(businessId: string): Promise<boolean> {
    return this.skus.existsBy({ businessId });
  }

  /** By SKU code, archived ones too; a code that is not in the catalog is left out. */
  async bySku(businessId: string, codes: string[]): Promise<Map<string, CatalogItem>> {
    return new Map((await this.pick(businessId, 'sku', codes)).map(i => [i.sku.sku, i]));
  }

  /** By SellerSku.id. */
  async byId(businessId: string, ids: string[]): Promise<Map<string, CatalogItem>> {
    return new Map((await this.pick(businessId, 'id', ids)).map(i => [i.sku.id, i]));
  }

  private async pick(businessId: string, field: 'sku' | 'id', values: string[]): Promise<CatalogItem[]> {
    const skus = await inChunks(values, part => this.skus.findBy({ businessId, [field]: part }));
    const found = await inChunks(
      skus.map(s => s.productId),
      id => this.products.findBy({ businessId, id }),
    );
    const products = new Map(found.map(p => [p.id, p]));
    return skus.flatMap(sku => {
      const product = products.get(sku.productId);
      return product ? [{ sku, product }] : [];
    });
  }
}
