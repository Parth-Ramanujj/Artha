import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Like, Not, Repository, type FindOptionsWhere } from 'typeorm';
import { createLogger } from '../../../common/services/logger.service';
import { isUniqueConstraintError } from '../../../common/utils/unique-constraint.util';
import { NotificationType } from '../../conversation/entities/notification.entity';
import { NotificationService } from '../../conversation/notification.service';
import { SellerAlert, type AlertLevel } from '../entities/seller-alert.entity';
import { inChunks } from '../in-chunks';
import { ROLE_AREAS, SELLER_AREAS, type SellerArea, type SellerRole } from '../team/seller-roles';

const KEPT = 1000;
const PAGE_SIZE = 50;

/** Which area a tab belongs to: an alert is shown only to a role that opens the tab it links to. */
const TAB_AREA: Record<string, SellerArea> = {
  overview: 'overview',
  catalog: 'catalog',
  listings: 'listings',
  stock: 'stock',
  pricing: 'pricing',
  orders: 'orders',
  payments: 'payments',
  analytics: 'payments',
  connections: 'connections',
  onboarding: 'onboarding',
  profile: 'papers',
  documents: 'papers',
};

/** `orders?q=OD123` as an address in the dashboard. */
export const dashboardPath = (link: string | null | undefined) =>
  `/seller-hub?tab=${(link ?? 'overview').replace('?', '&')}`;

export interface NewAlert {
  /** The same key is raised once: `new-order:<order id>`, `stock-out:<sku id>:<day>`. */
  key: string;
  level: AlertLevel;
  /** English, at most 300 characters. No bank, tax or paper numbers, and no buyer's name. */
  text: string;
  /** The tab that fixes it, without a slash at the start: `orders?q=OD123`. */
  link?: string;
}

/** It says what was paid: only for roles that open the payments. */
const SHORT_PAYMENT = 'short-payment:';
/** Everyone with Notifications reads the bell, whatever the role in the Seller Hub. */
const bellText = (a: NewAlert) =>
  a.key.startsWith(SHORT_PAYMENT) ? 'A marketplace paid less than expected for an order' : a.text;

/** Tells the business once about each thing it should look at. */
@Injectable()
export class SellerAlertsService {
  private readonly logger = createLogger('SellerAlertsService');

  constructor(
    @InjectRepository(SellerAlert, 'data') private readonly alerts: Repository<SellerAlert>,
    private readonly notifications: NotificationService,
  ) {}

  /** Returns those that are new. Never throws: the work that raised it is already done. */
  async raise(businessId: string, wanted: NewAlert[]): Promise<NewAlert[]> {
    const raised: NewAlert[] = [];
    if (!wanted.length) return raised;
    try {
      const known = new Set(
        (
          await inChunks(
            wanted.map(a => a.key),
            dedupeKey => this.alerts.find({ where: { businessId, dedupeKey }, select: { id: true, dedupeKey: true } }),
          )
        ).map(a => a.dedupeKey),
      );
      for (const alert of wanted) {
        if (known.has(alert.key)) continue;
        known.add(alert.key);
        try {
          await this.alerts.insert({
            businessId,
            dedupeKey: alert.key,
            level: alert.level,
            text: alert.text.slice(0, 300),
            link: alert.link ?? null,
          });
          raised.push(alert);
        } catch (err) {
          if (!isUniqueConstraintError(err)) throw err;
        }
      }
      await this.notify(businessId, raised);
      if (raised.length) await this.forgetOld(businessId);
    } catch (err) {
      this.logger.error(`Could not raise an alert: ${err instanceof Error ? err.message : String(err)}`);
    }
    return raised;
  }

  has(businessId: string, dedupeKey: string): Promise<boolean> {
    return this.alerts.existsBy({ businessId, dedupeKey });
  }

  /** Newest first, only what the role may see. */
  async list(businessId: string, role: SellerRole, { unread = false, page = 1 } = {}) {
    const all = this.visible(businessId, role);
    const [items, total] = await this.alerts.findAndCount({
      where: unread ? all.map(w => ({ ...w, readAt: IsNull() })) : all,
      select: { id: true, level: true, text: true, link: true, readAt: true, createdAt: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    return { items, total, unread: unread ? total : await this.unread(businessId, role), page, pageSize: PAGE_SIZE };
  }

  unread(businessId: string, role: SellerRole): Promise<number> {
    return this.alerts.count({ where: this.visible(businessId, role).map(w => ({ ...w, readAt: IsNull() })) });
  }

  /** These alerts, or all of them; never one the role does not see. */
  async markRead(businessId: string, role: SellerRole, ids?: string[]): Promise<{ unread: number }> {
    const open = await this.alerts.find({
      where: this.visible(businessId, role).map(w => ({ ...w, readAt: IsNull() })),
      select: { id: true },
    });
    const wanted = ids && new Set(ids);
    const mark = open.map(a => a.id).filter(id => !wanted || wanted.has(id));
    for (let i = 0; i < mark.length; i += 400)
      await this.alerts.update({ businessId, id: In(mark.slice(i, i + 400)) }, { readAt: new Date() });
    return { unread: open.length - mark.length };
  }

  private visible(businessId: string, role: SellerRole): FindOptionsWhere<SellerAlert>[] {
    const areas = ROLE_AREAS[role];
    if (SELLER_AREAS.every(a => a === 'team' || areas.includes(a))) return [{ businessId }]; // the team raises none
    return Object.keys(TAB_AREA)
      .filter(tab => areas.includes(TAB_AREA[tab]))
      .map(tab => ({
        businessId,
        link: Like(`${tab}%`),
        ...(areas.includes('payments') ? {} : { dedupeKey: Not(Like(`${SHORT_PAYMENT}%`)) }),
      }));
  }

  private async forgetOld(businessId: string): Promise<void> {
    const old = await this.alerts.find({
      where: { businessId },
      select: { id: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: KEPT,
      take: 10_000,
    });
    for (let i = 0; i < old.length; i += 400)
      await this.alerts.delete({ businessId, id: In(old.slice(i, i + 400).map(a => a.id)) });
  }

  /** The bell of the dashboard: one line for each, or one for all when many come together. */
  private async notify(businessId: string, raised: NewAlert[]): Promise<void> {
    const data = (a: NewAlert) => ({
      level: a.level,
      link: dashboardPath(a.link),
    });
    if (raised.length > 5) {
      const worst = raised.find(a => a.level === 'error') ?? raised[0];
      await this.notifications.notify(
        businessId,
        NotificationType.SELLER_ALERT,
        `Seller Hub: ${raised.length} new alerts`,
        bellText(worst),
        { level: worst.level, link: dashboardPath(null) },
      );
      return;
    }
    for (const a of raised)
      await this.notifications.notify(
        businessId,
        NotificationType.SELLER_ALERT,
        bellText(a).slice(0, 200),
        'Seller Hub',
        data(a),
      );
  }
}
