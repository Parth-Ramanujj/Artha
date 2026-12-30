import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, LessThan, Repository } from 'typeorm';
import type { AlertLevel } from '../entities/seller-alert.entity';
import { SellerConnection } from '../entities/seller-connection.entity';
import { SellerJob } from '../entities/seller-job.entity';
import { LISTING_STATUSES, SellerListing, SellerMapping, type ListingStatus } from '../entities/seller-listing.entity';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import type { SellerProfile } from '../entities/seller-profile.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { AT_RISK_MS, indianDay, OPEN_STATUSES } from '../orders/order-rules';
import { readiness } from '../readiness';
import { SellerDocumentsService } from '../seller-documents.service';
import { SellerHubService } from '../seller-hub.service';
import type { RequirementKey } from '../seller-platforms';
import { SellerProfileService } from '../seller-profile.service';
import type { SellerContext } from '../team/seller-area.guard';
import { ROLE_AREAS, type SellerArea } from '../team/seller-roles';
import { SellerAlertsService } from './seller-alerts.service';
import { SellerStockOutService } from './seller-stock-out.service';

export interface OverviewAction {
  text: string;
  level: AlertLevel;
  /** The tab that fixes it, with what to open there: `catalog?issue=hsn`. */
  link: string;
}

export interface OverviewStep {
  key: 'details' | 'product' | 'listing' | 'order';
  done: boolean;
  link: string;
}

const DAY_MS = 24 * 60 * 60_000;
const NEWEST = 10;
/** These are filled in under Business details; the others are papers. */
const DETAILS: readonly RequirementKey[] = ['gstin', 'gstin_or_enrolment', 'pan', 'bank', 'pickup_address'];

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The first page of the Seller Hub: what needs attention, only from the parts the caller's role opens. */
@Injectable()
export class SellerOverviewService {
  constructor(
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerMapping, 'data') private readonly mappings: Repository<SellerMapping>,
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerJob, 'data') private readonly jobs: Repository<SellerJob>,
    @InjectRepository(SellerConnection, 'data') private readonly connections: Repository<SellerConnection>,
    private readonly hub: SellerHubService,
    private readonly profiles: SellerProfileService,
    private readonly documents: SellerDocumentsService,
    private readonly alerts: SellerAlertsService,
    private readonly stockOuts: SellerStockOutService,
  ) {}

  async overview({ businessId, role }: Pick<SellerContext, 'businessId' | 'role'>, now = new Date()) {
    const opens = (area: SellerArea) => ROLE_AREAS[role].includes(area);
    const only = <T>(area: SellerArea, part: () => Promise<T>) => (opens(area) ? part() : null);
    const [papers, catalog, listed, stock, orders, unpaid, connections, alerts] = await Promise.all([
      only('papers', () => this.papers(businessId, now)),
      only('catalog', () => this.catalog(businessId)),
      only('listings', () => this.listed(businessId)),
      only('stock', () => this.stock(businessId)),
      only('orders', () => this.dispatch(businessId, now)),
      only('payments', () => this.shortPayments(businessId)),
      only('connections', () => this.sync(businessId)),
      this.alerts.list(businessId, role),
    ]);
    const parts = [orders, connections, unpaid, stock, papers, catalog, listed];
    const rank = { error: 0, warning: 1, info: 2 };
    return {
      role,
      /** null: not for this role. */
      readiness: papers?.readiness ?? null,
      listings: listed?.listings ?? null,
      actions: parts.flatMap(p => p?.actions ?? []).sort((a, b) => rank[a.level] - rank[b.level]),
      gettingStarted: [papers, catalog, listed, orders].flatMap((p): OverviewStep[] => (p ? [p.step] : [])),
      alerts: alerts.items.slice(0, NEWEST),
      unread: alerts.unread,
    };
  }

  private async papers(businessId: string, now: Date) {
    const [platforms, profile, { items: papers }, channels] = await Promise.all([
      this.hub.listPlatforms(false),
      this.profiles.get(businessId),
      this.documents.list(businessId),
      this.hub.listChannels(businessId),
    ]);
    const today = indianDay(now);
    const day = (offset: number) => new Date(Date.parse(today) + offset * DAY_MS).toISOString().slice(0, 10);
    const all = platforms.map(p => ({
      platformId: p.id,
      name: p.name,
      ...readiness(p.requirements, profile, papers, today),
    }));

    // Only for the marketplaces the business works on: all of them together want nearly every paper there is.
    const wanted = new Set(channels.filter(c => !['live', 'suspended'].includes(c.status)).map(c => c.platformId));
    const missing = new Set<RequirementKey>();
    for (const p of all.filter(a => wanted.has(a.platformId)))
      for (const i of p.items) if (i.need === 'must' && !['ready', 'check'].includes(i.state)) missing.add(i.key);
    const details = [...missing].filter(k => DETAILS.includes(k)).length;
    const expired = papers.filter(p => p.expiresOn && p.expiresOn < today).length;
    const ending = papers.filter(p => p.expiresOn && p.expiresOn >= today && p.expiresOn <= day(30));

    const actions: OverviewAction[] = [];
    if (expired)
      actions.push({ text: `${many(expired, 'paper has', 'papers have')} expired`, level: 'error', link: 'documents' });
    if (ending.length)
      actions.push({
        text: `${many(ending.length, 'paper expires', 'papers expire')} in the next 30 days`,
        level: ending.some(p => p.expiresOn! <= day(7)) ? 'error' : 'warning',
        link: 'documents',
      });
    if (details)
      actions.push({
        text: `${many(details, 'business detail is', 'business details are')} missing for the marketplaces you are applying to`,
        level: 'warning',
        link: 'profile',
      });
    if (missing.size > details)
      actions.push({
        text: `${many(missing.size - details, 'paper is', 'papers are')} missing for the marketplaces you are applying to`,
        level: 'warning',
        link: 'documents',
      });
    return {
      actions,
      readiness: all.map(({ platformId, name, percent, items }) => ({
        platformId,
        name,
        percent,
        missing: items.filter(i => i.need === 'must' && !['ready', 'check'].includes(i.state)).length,
      })),
      step: { key: 'details' as const, done: this.hasDetails(profile), link: 'profile' },
    };
  }

  private hasDetails(p: SellerProfile): boolean {
    return !!p.legalName && !!(p.gstin || p.enrolmentId) && p.addresses.some(a => a.kind === 'pickup');
  }

  private async catalog(businessId: string) {
    const count = (when: string) => `SUM(CASE WHEN ${when} THEN 1 ELSE 0 END)`;
    const row = await this.skus
      .createQueryBuilder('s')
      .innerJoin(SellerProduct, 'p', "p.id = s.productId AND p.status = 'active'")
      .where('s.businessId = :businessId', { businessId })
      .select('COUNT(*)', 'total')
      .addSelect(count('p.hsn IS NULL'), 'hsn')
      .addSelect(count('p.gstRate IS NULL'), 'gst')
      .addSelect(count('p.weightG IS NULL'), 'weight')
      .addSelect(count('s.pricePaise IS NULL'), 'price')
      .addSelect(count("p.images = '[]'"), 'photo')
      .getRawOne<Record<string, string | number | null>>();
    const actions = (
      [
        ['hsn', 'HSN code'],
        ['gst', 'GST %'],
        ['weight', 'weight'],
        ['price', 'price'],
        ['photo', 'photo'],
      ] as const
    ).flatMap(([key, name]): OverviewAction[] => {
      const n = Number(row?.[key] ?? 0);
      return n
        ? [{ text: `${many(n, 'SKU has', 'SKUs have')} no ${name}`, level: 'warning', link: `catalog?issue=${key}` }]
        : [];
    });
    return { actions, step: { key: 'product' as const, done: Number(row?.total ?? 0) > 0, link: 'catalog' } };
  }

  private async listed(businessId: string) {
    const [rows, hasMapping, platforms] = await Promise.all([
      this.listings
        .createQueryBuilder('l')
        .select('l.platformId', 'platformId')
        .addSelect('l.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .where('l.businessId = :businessId', { businessId })
        .groupBy('l.platformId')
        .addGroupBy('l.status')
        .getRawMany<{ platformId: string; status: ListingStatus; count: string | number }>(),
      this.mappings.existsBy({ businessId }),
      this.hub.listPlatforms(true),
    ]);
    const none = Object.fromEntries(LISTING_STATUSES.map(s => [s, 0])) as Record<ListingStatus, number>;
    const listings = platforms.flatMap(({ id, name }) => {
      const own = rows.filter(r => r.platformId === id);
      const counts = Object.fromEntries(own.map(r => [r.status, Number(r.count)]));
      return own.length ? [{ platformId: id, name, ...none, ...counts }] : [];
    });
    const rejected = listings.reduce((sum, l) => sum + l.rejected, 0);
    const actions: OverviewAction[] = rejected
      ? [
          {
            text: `${many(rejected, 'listing was', 'listings were')} rejected`,
            level: 'warning',
            link: 'listings?state=rejected',
          },
        ]
      : [];
    const done = hasMapping || rows.some(r => r.status !== 'draft');
    return { actions, listings, step: { key: 'listing' as const, done, link: 'listings' } };
  }

  private async stock(businessId: string) {
    const n = await this.stockOuts.count(businessId);
    const text = `${many(n, 'SKU is', 'SKUs are')} out of stock but still listed on a marketplace`;
    return { actions: n ? [{ text, level: 'warning' as const, link: 'stock?issue=out' }] : [] };
  }

  private async dispatch(businessId: string, now: Date) {
    const open = { businessId, status: In([...OPEN_STATUSES]) };
    const [late, atRisk, done] = await Promise.all([
      this.orders.countBy({ ...open, dispatchBy: LessThan(now) }),
      this.orders.countBy({ ...open, dispatchBy: Between(now, new Date(now.getTime() + AT_RISK_MS - 1)) }),
      this.orders.existsBy({ businessId }),
    ]);
    const actions: OverviewAction[] = [];
    if (late)
      actions.push({
        text: `${many(late, 'order is', 'orders are')} late for dispatch`,
        level: 'error',
        link: 'orders?sla=breached',
      });
    if (atRisk)
      actions.push({
        text: `${many(atRisk, 'order has', 'orders have')} to leave in the next 12 hours`,
        level: 'warning',
        link: 'orders?sla=at_risk',
      });
    return { actions, step: { key: 'order' as const, done, link: 'orders' } };
  }

  private async shortPayments(businessId: string) {
    const n = await this.orders.countBy({ businessId, settlementState: 'short' });
    const text = `${many(n, 'order was', 'orders were')} paid less than expected`;
    return { actions: n ? [{ text, level: 'warning' as const, link: 'payments?state=short' }] : [] };
  }

  private async sync(businessId: string) {
    const [dead, broken] = await Promise.all([
      this.jobs.countBy({ businessId, status: 'dead' }),
      this.connections.countBy({ businessId, status: 'error' }),
    ]);
    const actions: OverviewAction[] = [];
    if (broken)
      actions.push({
        text: `${many(broken, 'connection does', 'connections do')} not work`,
        level: 'error',
        link: 'connections',
      });
    if (dead)
      actions.push({
        text: `${many(dead, 'update')} to a marketplace failed and stopped`,
        level: 'error',
        link: 'connections?jobs=dead',
      });
    return { actions };
  }
}
