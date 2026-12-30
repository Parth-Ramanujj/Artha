import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, Like } from 'typeorm';
import { EngineNotSupportedError } from '../../../common/errors/engine-not-supported.error';
import { createLogger } from '../../../common/services/logger.service';
import { BusinessService } from '../../business/business.service';
import { CatalogService } from '../../catalog/catalog.service';
import { StudioProduct } from '../../message-studio/entities/studio-product.entity';
import { FIELD, isHttpsLink, parseField, type FieldValue } from './catalog-fields';
import type { CopyProductsDto } from './catalog.dto';
import { SellerCatalogReader } from './seller-catalog-reader.service';
import { SellerCatalogWriter, type ProductChange, type ProductDraft } from './seller-catalog-writer.service';
import { SellerPhotosService } from './seller-photos.service';

/** The same for both: one price, one photo, and no number of pieces. */
interface Found {
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  price: number;
  currency: string;
  imageUrl: string | null;
}

/** Copies products Artha already has. What is in the catalog changes only when the person asks for it. */
@Injectable()
export class SellerCopyService {
  private readonly logger = createLogger('SellerCopyService');

  constructor(
    @InjectDataSource('data') private readonly db: DataSource,
    private readonly businesses: BusinessService,
    private readonly whatsapp: CatalogService,
    private readonly catalog: SellerCatalogReader,
    private readonly writer: SellerCatalogWriter,
    private readonly photos: SellerPhotosService,
  ) {}

  async copy(businessId: string, dto: CopyProductsDto, by: string) {
    const found =
      dto.from === 'shopify' ? await this.fromShopify(businessId) : await this.fromWhatsapp(businessId, dto);
    const known = await this.catalog.bySku(
      businessId,
      found.map(f => f.sku),
    );
    const skipped: { sku: string; name: string; reason: string }[] = [];
    const drafts: ProductDraft[] = [];
    const changes: ProductChange[] = [];
    const update = dto.from === 'shopify' && dto.updateExisting;
    const links: string[] = [];
    const seen = new Set<string>();
    for (const product of found) {
      const skip = (reason: string) => skipped.push({ sku: product.sku, name: product.name, reason });
      const value = (key: string, raw: unknown): FieldValue => {
        const parsed = parseField(FIELD.get(key)!, raw, 'request');
        return parsed.error === undefined ? parsed.value : null;
      };
      const price = Math.round(product.price * 100);
      const name = value('name', product.name?.slice(0, FIELD.get('name')!.max));
      const sku = value('sku', product.sku);
      const description = value('description', product.description?.slice(0, FIELD.get('description')!.max));
      // A price in another currency is not a price in rupees.
      const pricePaise = product.currency === 'INR' ? value('pricePaise', price) : null;
      const old = typeof sku === 'string' && known.get(sku);
      if (!name || typeof sku !== 'string') skip('It has no name, or its SKU is too long');
      else if (old && !update) skip('Already in your catalog');
      else if (seen.has(sku)) skip('Another product there has the same SKU');
      else {
        seen.add(sku);
        if (old) {
          // What Shopify does not say, or a price of 0, takes nothing away here.
          changes.push({
            productId: old.product.id,
            values: { name, ...(description && { description }) },
            skus: [{ id: old.sku.id, values: pricePaise ? { pricePaise } : {} }],
          });
          continue;
        }
        drafts.push({
          values: {
            name,
            description,
            category: value('category', product.category),
          },
          skus: [{ sku, values: { pricePaise } }],
        });
        links.push(product.imageUrl && isHttpsLink(product.imageUrl) ? product.imageUrl : '');
      }
    }
    const ids = drafts.length ? await this.writer.create(businessId, drafts) : [];
    // The old state is kept in the history of each product.
    const { saved: updated, errors } = await this.writer.save(businessId, changes, 'import', by);
    for (const { skuId, message } of errors) {
      const item = [...known.values()].find(k => k.sku.id === skuId);
      skipped.push({ sku: item?.sku.sku ?? '', name: item?.product.name ?? '', reason: message });
    }
    const photos = ids.flatMap((id, i) => (links[i] ? [{ productId: id, url: links[i] }] : []));
    // Each photo is opened once to measure it; that takes too long for one request.
    void this.addPhotos(businessId, photos, dto.from === 'whatsapp' && !this.photos.uploadBlockedReason());
    return { copied: ids.length, updated, photosComing: photos.length, skipped };
  }

  // shortcut: a restart stops this and those products have no photo; keep a job for each if sellers copy big catalogs.
  private async addPhotos(businessId: string, photos: { productId: string; url: string }[], copies: boolean) {
    let failed = 0;
    for (const { productId, url } of photos) {
      const job = copies
        ? this.photos.addCopy(businessId, productId, url)
        : this.photos.addLink(businessId, productId, url);
      await job.catch(() => failed++);
    }
    if (failed) this.logger.warn('Some photos of copied products could not be opened', { businessId, failed });
  }

  /** From the copy the Shopify sync keeps (ShopifyService.syncCatalog), which has the lowest price of each product. */
  private async fromShopify(businessId: string): Promise<Found[]> {
    const rows = await this.db
      .getRepository(StudioProduct)
      .find({ where: { businessId, sku: Like('shopify-%'), archived: false }, order: { name: 'ASC' } });
    if (!rows.length)
      throw new BadRequestException('There are no Shopify products yet. Connect your store and sync it first.');
    return rows.map(r => ({ ...r, sku: r.sku!, category: r.category === 'Shopify' ? null : r.category }));
  }

  private async fromWhatsapp(businessId: string, { sessionId }: CopyProductsDto): Promise<Found[]> {
    if (!sessionId) throw new BadRequestException('Choose the WhatsApp number that has the catalog');
    if (!(await this.businesses.mayUseSession(businessId, sessionId)))
      throw new NotFoundException('WhatsApp number not found');
    const all: Found[] = [];
    try {
      for (let page = 1; ; page++) {
        const { products, pagination } = await this.whatsapp.getProducts(sessionId, page, 100);
        all.push(
          ...products.map(p => ({
            sku: p.retailerId?.trim() || `whatsapp-${p.id}`,
            name: p.name,
            description: p.description ?? null,
            category: null,
            price: p.price,
            currency: p.currency,
            imageUrl: p.imageUrl ?? null,
          })),
        );
        if (page >= pagination.totalPages) break;
      }
    } catch (err) {
      if (err instanceof EngineNotSupportedError)
        throw new BadRequestException('This number is connected in a way that cannot read its catalog.');
      this.logger.warn('Could not read a WhatsApp catalog', { businessId, error: String(err) });
      throw new BadRequestException(
        'The catalog of this number could not be read. Check that the number is connected.',
      );
    }
    if (!all.length) throw new BadRequestException('This WhatsApp number has no products in its catalog.');
    return all;
  }
}
