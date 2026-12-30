import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, Repository } from 'typeorm';
import { WorkforceLimitsService } from '../../ai-workforce/workforce-limits.service';
import { BusinessService } from '../../business/business.service';
import { notSuspended } from '../../business/suspended';
import { SellerOrder } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import { SellerTickService } from '../seller-tick.service';
import { dispatchAlert, LATE_ALERT_MS, MOST_ALERTS, platformNames } from './order-alerts';
import { AT_RISK_MS, OPEN_STATUSES } from './order-rules';

/** Warns when an open order has less than 12 hours left, and again when it is late. */
@Injectable()
export class OrderDispatchService implements OnModuleInit {
  /** The moment of the last check. Not saved: after a restart one day is looked at again, and each alert has its key. */
  private last: Date | null = null;

  constructor(
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly alerts: SellerAlertsService,
    private readonly tick: SellerTickService,
    private readonly businesses: BusinessService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.tick.add('Dispatch times', now => this.check(now));
  }

  /**
   * Only the orders that passed a limit since the last check. Asking for all late ones every minute would raise them
   * again as soon as their alert is among those that are no longer kept.
   */
  async check(now: Date): Promise<void> {
    const from = this.last?.getTime() ?? now.getTime() - LATE_ALERT_MS;
    const passed = (ms: number) => Between(new Date(from + ms), new Date(now.getTime() + ms));
    const active = await notSuspended(this.businesses);
    const status = In([...OPEN_STATUSES]);
    const due = await this.orders.find({
      where: [
        { ...active, status, dispatchBy: passed(0) },
        { ...active, status, dispatchBy: passed(AT_RISK_MS) },
      ],
      select: { id: true, businessId: true, platformId: true, orderId: true, status: true, dispatchBy: true },
      order: { dispatchBy: 'ASC' },
    });
    const byBusiness = new Map<string, SellerOrder[]>();
    for (const order of due) {
      const mine = byBusiness.get(order.businessId);
      if (mine) mine.push(order);
      else byBusiness.set(order.businessId, [order]);
    }
    const names = due.length ? await platformNames(this.platforms) : new Map<string, string>();
    for (const [businessId, orders] of byBusiness) {
      if (await this.limits?.planEnded(businessId, 'seller')) continue;
      await this.alerts.raise(businessId, orders.flatMap(o => dispatchAlert(o, names, now) ?? []).slice(-MOST_ALERTS));
    }
    this.last = now;
  }
}
