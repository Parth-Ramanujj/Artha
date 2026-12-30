import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type SelectQueryBuilder } from 'typeorm';
import { SellerOrder, type SettlementLine, type SettlementState } from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { inChunks } from '../in-chunks';
import { SellerAlertsService, type NewAlert } from '../insights/seller-alerts.service';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { rupees } from '../../wa-business/invoice-pdf';
import { MOST_ALERTS, orderLink, orderName } from './order-alerts';
import {
  guessSettlementColumns,
  MAX_PAISE,
  readSellerFile,
  settlementsFromRows,
  type Columns,
  type RowErrors,
  type SettlementField,
} from './order-file';
import { OWN_SALES, isEnded, reconcile } from './order-rules';
import type { ListSettlementsDto } from './seller-orders.dto';
import { SellerOrdersService } from './seller-orders.service';
import { setMany, type OrderChange } from './set-many';

const PAGE = 50;
const SHOWN_UNKNOWN = 100;
/** For an order that ended the marketplace owes nothing. */
const EXPECTED = "CASE WHEN o.status IN ('cancelled', 'returned', 'rto') THEN NULL ELSE o.expectedPayoutPaise END";

export interface SettlementImport extends RowErrors {
  /** Orders with a new or corrected payment. */
  updated: number;
  /** Orders whose payments were already here. */
  unchanged: number;
  /** Of the orders in the file, as they are now. `unchecked`: no expected payout, or the order came back. */
  states: Record<SettlementState | 'unchecked', number>;
  /** Order numbers Artha does not have, the first 100. */
  unknownOrders: string[];
  unknownCount: number;
  /** Fees of the account and the like. */
  rowsWithoutOrder: number;
}

/** What the marketplaces paid, compared with what they should have paid. */
@Injectable()
export class SellerSettlementsService {
  constructor(
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly ordersService: SellerOrdersService,
    private readonly settings: SellerSettingsService,
    private readonly alerts: SellerAlertsService,
  ) {}

  async import(
    businessId: string,
    platformId: string,
    file: { name: string; data: Buffer },
    columns: Columns<SettlementField>,
  ): Promise<SettlementImport> {
    const platform = await this.platforms.findOneBy({ id: platformId });
    if (!platform) throw new NotFoundException('Marketplace not found');
    const rows = await readSellerFile(file.name, file.data, guessSettlementColumns);
    const { orders: paid, ...report } = settlementsFromRows(rows, columns);
    return this.ordersService.inTurn(businessId, async () => {
      const { tolerancePaise } = await this.settings.pricing(businessId);
      const known = await inChunks([...paid.keys()], orderId =>
        this.orders.findBy({ businessId, platformId, orderId }),
      );
      const states = { matched: 0, short: 0, over: 0, unchecked: 0 };
      const changes: OrderChange[] = [];
      const alerts: NewAlert[] = [];
      for (const order of known) {
        const settlements = merge(order.settlements, paid.get(order.orderId)!);
        const settledPaise = settlements.reduce((sum, l) => sum + l.paise, 0);
        if (Math.abs(settledPaise) > MAX_PAISE) {
          report.errorCount++;
          report.errors.push(`Order ${order.orderId}: the amount is too large`);
          continue;
        }
        const expected = order.expectedPayoutPaise;
        // An order that came back is paid back: less money is then right.
        const state =
          expected === null || isEnded(order.status) ? null : reconcile(expected, settledPaise, tolerancePaise);
        states[state ?? 'unchecked']++;
        if (state === 'short')
          alerts.push({
            key: `short-payment:${order.id}`,
            level: 'error',
            text: `${orderName(order, new Map([[platform.id, platform.name]]))} was paid ${rupees(settledPaise)}: ${rupees(expected! - settledPaise)} less than expected.`,
            link: orderLink(order.orderId),
          });
        if (state === order.settlementState && !isNew(order.settlements, settlements)) continue;
        changes.push({ id: order.id, set: { settlements, settledPaise, settlementState: state } });
      }
      await setMany(this.orders, changes);
      await this.alerts.raise(businessId, alerts.slice(0, MOST_ALERTS));
      const here = new Set(known.map(o => o.orderId));
      const unknown = [...paid.keys()].filter(id => !here.has(id));
      return {
        ...report,
        updated: changes.length,
        unchanged: known.length - changes.length,
        states,
        unknownOrders: unknown.slice(0, SHOWN_UNKNOWN),
        unknownCount: unknown.length,
      };
    });
  }

  /** Orders a marketplace paid, or should pay: shipped and delivered ones without a payment too. */
  async list(businessId: string, query: ListSettlementsDto) {
    const all = this.ordersService
      .filtered(businessId, query)
      .andWhere('o.platformId NOT IN (:...own)', { own: OWN_SALES })
      .andWhere("(o.settledPaise IS NOT NULL OR o.status IN ('shipped', 'delivered'))");
    const page = query.page ?? 1;
    const limit = query.limit ?? PAGE;
    const narrow = (qb: SelectQueryBuilder<SellerOrder>) => {
      if (query.state === 'unpaid') qb.andWhere('o.settledPaise IS NULL');
      else if (query.state) qb.andWhere('o.settlementState = :state', { state: query.state });
      return qb;
    };
    const [[rows, total], sums, groups] = await Promise.all([
      narrow(all.clone())
        .orderBy('o.orderedAt', 'DESC')
        .addOrderBy('o.id', 'ASC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      narrow(all.clone())
        .select(`SUM(${EXPECTED})`, 'expected')
        .addSelect('SUM(o.settledPaise)', 'paid')
        .addSelect(`SUM(o.settledPaise - ${EXPECTED})`, 'difference')
        .getRawOne<Record<'expected' | 'paid' | 'difference', string | null>>(),
      all
        .clone()
        .select('o.settlementState', 'state')
        .addSelect('COUNT(*)', 'n')
        .addSelect('SUM(CASE WHEN o.settledPaise IS NULL THEN 1 ELSE 0 END)', 'unpaid')
        .groupBy('o.settlementState')
        .getRawMany<{ state: SettlementState | null; n: string; unpaid: string }>(),
    ]);
    const counts = { matched: 0, short: 0, over: 0, unpaid: 0, unchecked: 0 };
    for (const g of groups) {
      if (g.state) counts[g.state] = Number(g.n);
      else {
        counts.unpaid = Number(g.unpaid);
        counts.unchecked = Number(g.n) - Number(g.unpaid);
      }
    }
    return {
      items: rows.map(o => {
        const expectedPaise = isEnded(o.status) ? null : o.expectedPayoutPaise;
        return {
          id: o.id,
          platformId: o.platformId,
          orderId: o.orderId,
          status: o.status,
          orderedAt: o.orderedAt,
          expectedPaise,
          paidPaise: o.settledPaise,
          differencePaise: o.settledPaise === null || expectedPaise === null ? null : o.settledPaise - expectedPaise,
          state: o.settlementState,
          payments: o.settlements,
        };
      }),
      total,
      page,
      limit,
      counts,
      /** `differencePaise`: only of orders where both amounts are known. */
      totals: {
        expectedPaise: Number(sums?.expected ?? 0),
        paidPaise: Number(sums?.paid ?? 0),
        differencePaise: Number(sums?.difference ?? 0),
      },
    };
  }
}

/** A payment that is already there is replaced, so a corrected file corrects it and the same file changes nothing. */
function merge(old: SettlementLine[], added: SettlementLine[]): SettlementLine[] {
  const lines = new Map([...old, ...added].map(l => [l.ref, l]));
  return [...lines.values()];
}
const isNew = (before: SettlementLine[], after: SettlementLine[]) =>
  JSON.stringify(before.map(l => [l.ref, l.paise, l.on])) !== JSON.stringify(after.map(l => [l.ref, l.paise, l.on]));
