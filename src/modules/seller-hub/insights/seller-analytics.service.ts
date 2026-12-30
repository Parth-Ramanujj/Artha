import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerJob } from '../entities/seller-job.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { pickupAddress } from '../orders/order-documents';
import { DIRECT, SHOPIFY } from '../orders/order-rules';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SellerProfileService } from '../seller-profile.service';
import { analyse, lastDays } from './analytics';
import { SellerStockOutService } from './seller-stock-out.service';

/** What the business sold and what was left of it. */
@Injectable()
export class SellerAnalyticsService {
  constructor(
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerJob, 'data') private readonly jobs: Repository<SellerJob>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly catalog: SellerCatalogReader,
    private readonly settings: SellerSettingsService,
    private readonly profiles: SellerProfileService,
    private readonly stockOuts: SellerStockOutService,
  ) {}

  async analytics(businessId: string, days: number, now = new Date()) {
    const period = lastDays(days, now);
    // shortcut: the orders of the period are read into memory; sum them in SQL when a business has 50,000 in 90 days.
    const [orders, platforms, settings, profile, liveListings, stockOuts, failedSyncs] = await Promise.all([
      this.orders.find({
        where: { businessId, orderedAt: Between(period.from, period.to) },
        select: {
          id: true,
          platformId: true,
          status: true,
          items: true,
          totalPaise: true,
          orderedAt: true,
          returnRecord: true,
          buyerState: true,
          buyerPincode: true,
        },
      }),
      this.platforms.find({ select: { id: true, name: true, feeRules: true, gstOnFeesPct: true } }),
      this.settings.pricing(businessId),
      this.profiles.get(businessId),
      this.listings.countBy({ businessId, status: 'live' }),
      this.stockOuts.count(businessId),
      this.jobs.countBy({ businessId, status: 'dead' }),
    ]);

    // An order copies the cost and the GST of its day. Where they were not filled in yet, those of today count.
    const unknown = orders.flatMap(o =>
      o.items.filter(i => i.skuId && (i.costPaise === null || i.gstRate === null)).map(i => i.skuId!),
    );
    const later = new Map(
      [...(await this.catalog.byId(businessId, unknown))].map(([id, { sku, product }]) => [
        id,
        { costPaise: sku.costPaise, gstRate: product.gstRate },
      ]),
    );
    const result = analyse({
      orders,
      days: period.days,
      platforms,
      settings,
      pickup: pickupAddress(profile) ?? undefined,
      later,
    });
    const names = new Map([
      [DIRECT, 'Direct sales'],
      [SHOPIFY, 'Own store (Shopify)'],
      ...platforms.map(p => [p.id, p.name] as [string, string]),
    ]);
    return {
      days,
      from: period.days[0],
      to: period.days[days - 1],
      ...result,
      marketplaces: result.marketplaces.map(m => ({ ...m, name: names.get(m.platformId) ?? m.platformId })),
      liveListings,
      stockOuts,
      failedSyncs,
    };
  }
}
