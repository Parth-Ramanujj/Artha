import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SellerCatalogReader, type CatalogItem } from '../catalog/seller-catalog-reader.service';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import type { PricingSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { channelPrice, payoutOf, suggestPrice, type Payout, type PricedItem, type Suggestion } from './pricing';
import { SellerSettingsService } from './seller-settings.service';

export const PAGE_SIZE = 50;
const CHUNK = 400;

export interface PriceCell {
  platformId: string;
  /** null: no price in the catalog yet, and none for this marketplace. */
  pricePaise: number | null;
  /** The price is for this marketplace only, not from the catalog. */
  ownPrice: boolean;
  payout: Payout | null;
  /** null: no cost price, or a fee or the GST is unknown. */
  suggestion: Suggestion | null;
}

export interface PriceRow {
  skuId: string;
  productId: string;
  sku: string;
  name: string;
  color: string | null;
  size: string | null;
  mrpPaise: number | null;
  pricePaise: number | null;
  costPaise: number | null;
  gstRate: number | null;
  /** The marketplace with the highest margin, among those where nothing is missing. */
  best: string | null;
  cells: PriceCell[];
}

export interface ApplyPrice {
  skuId: string;
  platformId: string;
  pricePaise: number | null;
}

const pricedItem = ({ sku, product }: CatalogItem): PricedItem => ({
  gstRate: product.gstRate,
  costPaise: sku.costPaise,
  weightG: product.weightG,
  category: product.category,
});

/** What each SKU brings in on each marketplace, and the prices that differ from the catalog. */
@Injectable()
export class SellerPricesService {
  constructor(
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly catalog: SellerCatalogReader,
    private readonly settings: SellerSettingsService,
  ) {}

  async table(businessId: string, query: { platformIds?: string; search?: string; page?: number }) {
    const wanted = query.platformIds?.split(',');
    const platforms = await this.platforms.find({
      where: wanted ? { id: In(wanted) } : { isActive: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    if (wanted && platforms.length !== new Set(wanted).size) throw new NotFoundException('Marketplace not found');

    const page = query.page ?? 1;
    const [ids, total] = await this.pageOf(businessId, query.search?.trim(), page);
    const [items, own, settings] = await Promise.all([
      this.catalog.byId(businessId, ids),
      this.listings.findBy({ businessId, skuId: In(ids), platformId: In(platforms.map(p => p.id)) }),
      this.settings.pricing(businessId),
    ]);
    const listing = new Map(own.map(l => [`${l.platformId}:${l.skuId}`, l]));
    return {
      platforms: platforms.map(p => ({ id: p.id, name: p.name })),
      items: ids.flatMap(id => {
        const item = items.get(id);
        return item ? [this.row(item, platforms, settings, listing)] : [];
      }),
      total,
      page,
      pageSize: PAGE_SIZE,
    };
  }

  /**
   * Writes prices for single marketplaces; null goes back to the catalog price. A price that cannot be used is
   * reported and the others are saved.
   */
  async apply(businessId: string, sent: ApplyPrice[]) {
    const wanted = [...new Map(sent.map(i => [`${i.platformId}:${i.skuId}`, i])).values()]; // the last one counts
    const platforms = new Map(
      (await this.platforms.findBy({ id: In([...new Set(wanted.map(i => i.platformId))]) })).map(p => [p.id, p]),
    );
    const [items, settings] = await Promise.all([
      this.catalog.byId(
        businessId,
        wanted.map(i => i.skuId),
      ),
      this.settings.pricing(businessId),
    ]);
    if (wanted.some(i => !platforms.has(i.platformId))) throw new NotFoundException('Marketplace not found');
    if (wanted.some(i => !items.has(i.skuId))) throw new NotFoundException('SKU not found');

    const refused: { skuId: string; platformId: string; reason: string }[] = [];
    const set: ApplyPrice[] = [];
    const clear = new Map<string, string[]>();
    for (const item of wanted) {
      const { skuId, platformId, pricePaise } = item;
      if (pricePaise === null) {
        if (!clear.has(platformId)) clear.set(platformId, []);
        clear.get(platformId)!.push(skuId);
        continue;
      }
      const reason = this.whyNot(items.get(skuId)!, pricePaise, platforms.get(platformId)!, settings);
      if (reason) refused.push({ skuId, platformId, reason });
      else set.push(item);
    }

    for (let i = 0; i < set.length; i += CHUNK) {
      const rows = set.slice(i, i + CHUNK).map(row => ({ ...row, businessId, updatedAt: new Date() }));
      await this.listings.upsert(rows, ['businessId', 'platformId', 'skuId']);
    }
    for (const [platformId, skuIds] of clear)
      for (let i = 0; i < skuIds.length; i += CHUNK)
        await this.listings.update(
          { businessId, platformId, skuId: In(skuIds.slice(i, i + CHUNK)) },
          { pricePaise: null },
        );
    return { saved: wanted.length - refused.length, refused };
  }

  private whyNot(item: CatalogItem, pricePaise: number, platform: SellerPlatform, settings: PricingSettings) {
    if (item.sku.mrpPaise !== null && pricePaise > item.sku.mrpPaise) return 'The price is above the MRP';
    const { missing } = payoutOf(pricedItem(item), pricePaise, platform, settings);
    if (missing.includes('gst')) return 'Fill in the GST % of the product first';
    return missing.length ? `The fees of ${platform.name} are not complete, so the profit is unknown` : null;
  }

  private row(
    item: CatalogItem,
    platforms: SellerPlatform[],
    settings: PricingSettings,
    listing: Map<string, SellerListing>,
  ): PriceRow {
    const { sku, product } = item;
    const priced = { ...pricedItem(item), mrpPaise: sku.mrpPaise };
    const cells = platforms.map((platform): PriceCell => {
      const own = listing.get(`${platform.id}:${sku.id}`);
      const pricePaise = channelPrice(sku, platform.id, settings, own);
      return {
        platformId: platform.id,
        pricePaise,
        ownPrice: own?.pricePaise != null,
        payout: pricePaise === null ? null : payoutOf(priced, pricePaise, platform, settings),
        suggestion: suggestPrice(priced, platform, settings),
      };
    });
    let best: PriceCell | null = null;
    for (const cell of cells) {
      if (!cell.payout || cell.payout.missing.length || cell.payout.marginPct === null) continue;
      if (!best || cell.payout.marginPct > best.payout!.marginPct!) best = cell;
    }
    return {
      skuId: sku.id,
      productId: product.id,
      sku: sku.sku,
      name: product.name,
      color: sku.color,
      size: sku.size,
      mrpPaise: sku.mrpPaise,
      pricePaise: sku.pricePaise,
      costPaise: sku.costPaise,
      gstRate: product.gstRate,
      best: best?.platformId ?? null,
      cells,
    };
  }

  private async pageOf(businessId: string, search: string | undefined, page: number): Promise<[string[], number]> {
    const qb = this.skus
      .createQueryBuilder('s')
      .innerJoin(SellerProduct, 'p', 'p.id = s.productId AND p.businessId = s.businessId')
      .where("s.businessId = :businessId AND p.status = 'active'", { businessId });
    if (search)
      qb.andWhere("(LOWER(s.sku) LIKE :like ESCAPE '!' OR LOWER(p.name) LIKE :like ESCAPE '!')", {
        like: `%${search.toLowerCase().replace(/[!%_]/g, '!$&')}%`,
      });
    const total = await qb.getCount();
    const rows = await qb
      .select('s.id', 'id')
      .orderBy('p.name')
      .addOrderBy('p.id')
      .addOrderBy('s.sortOrder')
      .addOrderBy('s.sku')
      .offset((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .getRawMany<{ id: string }>();
    return [rows.map(r => r.id), total];
  }
}
