import { createHash } from 'node:crypto';
import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { WorkforceLimitsService } from '../../ai-workforce/workforce-limits.service';
import { BusinessService } from '../../business/business.service';
import { notSuspended } from '../../business/suspended';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { indianDay } from '../orders/order-rules';
import { SellerTickService } from '../seller-tick.service';
import { SellerAlertsService } from './seller-alerts.service';

/** More than this many at once become one alert. */
const ONE_BY_ONE = 20;
/** shortcut: in one minute, for the whole server; read business by business when so many are really out of stock. */
const LIMIT = 20_000;

/** The column holds 200 characters, and a letter that is not Latin takes 9 in an address. */
function stockLink(sku: string): string {
  const link = `stock?q=${encodeURIComponent(sku)}`;
  return link.length <= 200 ? link : 'stock?issue=out';
}

/** Says once a day which SKUs a marketplace shows although there is no stock. */
@Injectable()
export class SellerStockOutService implements OnModuleInit {
  /** What was said today in one alert for many: such an alert does not name its SKUs. */
  private readonly said = new Set<string>();
  private day = '';

  constructor(
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    private readonly alerts: SellerAlertsService,
    private readonly businesses: BusinessService,
    private readonly ticks: SellerTickService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.ticks.add('Stock-out alerts', now => this.check(now));
  }

  count(businessId: string): Promise<number> {
    return this.outOfStock().andWhere({ businessId }).getCount();
  }

  async check(now = new Date()): Promise<void> {
    const day = indianDay(now);
    if (day !== this.day) this.said.clear();
    this.day = day;
    const rows = await this.outOfStock()
      .andWhere(await notSuspended(this.businesses))
      .andWhere(
        qb =>
          `NOT EXISTS ${qb
            .subQuery()
            .select('1')
            .from(SellerAlert, 'a')
            .where("a.businessId = s.businessId AND a.dedupeKey = 'stock-out:' || s.id || :day")
            .getQuery()}`,
        { day: `:${day}` },
      )
      .select(['s.id', 's.businessId', 's.sku'])
      .orderBy('s.id')
      .limit(LIMIT)
      .getMany();

    const byBusiness = new Map<string, SellerSku[]>();
    for (const row of rows) {
      if (this.said.has(row.id)) continue;
      if (!byBusiness.has(row.businessId)) byBusiness.set(row.businessId, []);
      byBusiness.get(row.businessId)!.push(row);
    }
    for (const [businessId, out] of byBusiness) {
      if (await this.limits?.planEnded(businessId, 'seller', now)) continue;
      if (out.length <= ONE_BY_ONE) {
        await this.alerts.raise(
          businessId,
          out.map(({ id, sku }) => ({
            key: `stock-out:${id}:${day}`,
            level: 'warning',
            text: `${sku} is out of stock but still listed on a marketplace`,
            link: stockLink(sku),
          })),
        );
        continue;
      }
      for (const { id } of out) this.said.add(id);
      // The same SKUs give the same key, so a restart of the server does not say it again.
      const same = createHash('sha1')
        .update(out.map(s => s.id).join())
        .digest('hex');
      await this.alerts.raise(businessId, [
        {
          key: `stock-out:${same}:${day}`,
          level: 'warning',
          text: `${out.length} SKUs are out of stock but still listed on a marketplace`,
          link: 'stock?issue=out',
        },
      ]);
    }
  }

  /** Submitted or live on a marketplace, and nothing left. */
  private outOfStock() {
    return this.skus
      .createQueryBuilder('s')
      .innerJoin(SellerProduct, 'p', "p.id = s.productId AND p.status = 'active'")
      .where('s.stock <= 0')
      .andWhere(
        qb =>
          `EXISTS ${qb
            .subQuery()
            .select('1')
            .from(SellerListing, 'l')
            .where("l.skuId = s.id AND l.businessId = s.businessId AND l.status IN ('live', 'submitted')")
            .getQuery()}`,
      );
  }
}
