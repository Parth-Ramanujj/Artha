import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Subscription } from 'rxjs';
import { In, Repository } from 'typeorm';
import { createLogger } from '../../../common/services/logger.service';
import { ConcurrencyLimiter } from '../../../common/utils/concurrency-limiter';
import { WorkforceLimitsService } from '../../ai-workforce/workforce-limits.service';
import { BusinessService } from '../../business/business.service';
import { localDay } from '../../growth/growth-rules';
import { SellerStockService } from '../catalog/seller-stock.service';
import { SellerConnection, SellerSyncState } from '../entities/seller-connection.entity';
import { SellerJob } from '../entities/seller-job.entity';
import { SellerListing } from '../entities/seller-listing.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import type { PricingSettings } from '../entities/seller-settings.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import type { IncomingOrder } from '../orders/incoming-order';
import { isOpen } from '../orders/order-rules';
import { SellerOrdersService } from '../orders/seller-orders.service';
import { channelPrice } from '../pricing/pricing';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SellerTickService } from '../seller-tick.service';
import { AdapterError, DAY_MS, type AdapterContext, type SellerAdapter } from './adapter';
import { adapterOf } from './adapters';
import { SellerConnectionsService } from './seller-connections.service';
import { SellerJobsService, waitingPrefix, type JobPayload, type NewJob } from './seller-jobs.service';
import { channelQty } from './sync-rules';

/** So that an import, which changes the stock in many steps, makes one list of jobs. */
const SETTLE_MS = 2000;
/** The time for one round. What is left waits for the next minute. */
const ROUND_MS = 40_000;
/** The same when a person waits for the answer. */
const BY_HAND_MS = 15_000;
/** After its time a round waits only so long for one that still works, such as one with hundreds of pages of orders. */
const GRACE_MS = 5_000;
const JOBS_A_ROUND = 1000;
const NEW_JOBS_A_ROUND = 2000;
const CONNECTIONS_AT_ONCE = 5;
const SKUS_AT_ONCE = 400;

const PULL_EVERY_MS = 15 * 60_000;
/** Read again, for orders that reached the marketplace's API late. */
const PULL_OVERLAP_MS = 60 * 60_000;
const FIRST_PULL_MS = 7 * DAY_MS;
const MAX_PULL_STEPS = 10;

type PushType = 'push_stock' | 'push_price';

/** What one connection should be told about one SKU. */
interface Wanted {
  skuId: string;
  sku: string;
  value: number;
  /** What it was told last. */
  sent: number | null;
  mrpPaise: number | null;
  channelListingId: string | null;
  paused: boolean;
}

export interface RunResult {
  done: number;
  failed: number;
  waiting: number;
}

/** Keeps stock and prices the same on every connected marketplace, and reads the orders. */
@Injectable()
export class SellerSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('SellerSyncService');
  private readonly changed = new Map<string, Set<string>>();
  private readonly busy = new Set<string>();
  private settle?: NodeJS.Timeout;
  private subscription?: Subscription;

  constructor(
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerSyncState, 'data') private readonly states: Repository<SellerSyncState>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    private readonly connections: SellerConnectionsService,
    private readonly jobs: SellerJobsService,
    private readonly stock: SellerStockService,
    private readonly settings: SellerSettingsService,
    private readonly orders: SellerOrdersService,
    private readonly alerts: SellerAlertsService,
    private readonly timer: SellerTickService,
    private readonly businesses: BusinessService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.timer.add('Stock and order sync', now => this.tick(now));
    this.subscription = this.stock.changed.subscribe(({ businessId, skuIds }) => {
      const waiting = this.changed.get(businessId) ?? new Set<string>();
      for (const id of skuIds) waiting.add(id);
      this.changed.set(businessId, waiting);
      this.settle ??= setTimeout(() => void this.queueChanged(), SETTLE_MS).unref();
    });
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
    clearTimeout(this.settle);
  }

  /** Once a minute: queue what differs, then work through the queue. */
  async tick(now = new Date()): Promise<void> {
    const connections = await this.allowed(await this.connections.working());
    await this.jobs.recover(now, [...this.busy]);
    await this.queueChanged(now);
    for (const connection of connections) await this.fillQueue(connection, now);
    await this.run(connections, now, ROUND_MS);
  }

  /** Queues the SKUs whose stock changed. Never throws: the scan of the next minute finds what is missed here. */
  async queueChanged(now = new Date()): Promise<void> {
    clearTimeout(this.settle);
    this.settle = undefined;
    const changed = [...this.changed];
    this.changed.clear();
    try {
      for (const [businessId, ids] of changed) {
        const skuIds = [...ids];
        for (const connection of await this.allowed(await this.connections.working({ businessId }))) {
          if (!adapterOf(connection.adapter)?.capabilities.includes('updateStock')) continue;
          for (let i = 0; i < skuIds.length; i += SKUS_AT_ONCE) {
            const rows = await this.wanted(connection, 'push_stock', { skuIds: skuIds.slice(i, i + SKUS_AT_ONCE) });
            await this.jobs.add(
              rows.filter(w => w.value !== w.sent).map(w => this.pushJob(connection, 'push_stock', w)),
              now,
            );
          }
        }
      }
    } catch (err) {
      this.logger.warn(`Could not queue changed stock: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** "Sync now": also what had stopped, and the orders. */
  async syncNow(businessId: string, id: string, now = new Date()): Promise<RunResult> {
    const connection = await this.connections.oneToSync(businessId, id);
    await this.jobs.forgetStopped(id);
    await this.fillQueue(connection, now, true);
    const result = await this.run([connection], now, BY_HAND_MS, true);
    return { ...result, waiting: await this.jobs.count({ businessId, connectionId: id, status: 'queued' }) };
  }

  /** "Run now": everything that waits, also after a failure. */
  async runNow(businessId: string, now = new Date()): Promise<RunResult> {
    const working = await this.connections.working({ businessId });
    const result = await this.run(working, now, BY_HAND_MS, true);
    // Not those of a connection whose marketplace is switched off on this server: they never run.
    const connectionId = In(working.map(c => c.id));
    const waiting = await this.jobs.count({ businessId, connectionId, status: 'queued' });
    return { ...result, waiting };
  }

  /** Leaves out deactivated businesses and ended plans: no API key is checked in the background. */
  private async allowed(connections: SellerConnection[]): Promise<SellerConnection[]> {
    if (!connections.length) return [];
    const stopped = new Set(await this.businesses.suspendedIds());
    for (const businessId of new Set(connections.map(c => c.businessId)))
      if (!stopped.has(businessId) && (await this.limits?.planEnded(businessId, 'seller'))) stopped.add(businessId);
    return connections.filter(c => !stopped.has(c.businessId));
  }

  private async fillQueue(connection: SellerConnection, now: Date, byHand = false): Promise<void> {
    const can = adapterOf(connection.adapter)!.capabilities;
    const add = async (type: PushType, settings?: PricingSettings) => {
      let rows = (await this.wanted(connection, type, { settings })).filter(w => w.value !== w.sent);
      if (!rows.length) return;
      const stopped = await this.jobs.stoppedValues(connection.id, type);
      rows = rows.filter(w => stopped.get(w.skuId) !== w.value).slice(0, NEW_JOBS_A_ROUND);
      await this.jobs.add(
        rows.map(w => this.pushJob(connection, type, w)),
        now,
      );
    };
    if (can.includes('updateStock')) await add('push_stock');
    if (can.includes('updatePrice')) await add('push_price', await this.settings.pricing(connection.businessId));
    if (can.includes('pullOrders') && (byHand || (await this.pullIsDue(connection, now)))) {
      const { businessId, id: connectionId } = connection;
      await this.jobs.add([{ businessId, connectionId, type: 'pull_orders', payload: {} }], now);
    }
  }

  private async pullIsDue({ id, ordersReadUntil }: SellerConnection, now: Date): Promise<boolean> {
    const before = now.getTime() - PULL_EVERY_MS;
    if (ordersReadUntil && ordersReadUntil.getTime() > before) return false;
    const stoppedAt = await this.jobs.pullStoppedAt(id);
    return !stoppedAt || stoppedAt.getTime() <= before;
  }

  private pushJob({ businessId, id }: SellerConnection, type: PushType, w: Wanted): NewJob {
    return { businessId, connectionId: id, type, payload: this.payload(type, w) };
  }

  private payload(type: PushType, { skuId, sku, value }: Wanted): JobPayload {
    return { skuId, sku, ...(type === 'push_stock' ? { qty: value } : { pricePaise: value }) };
  }

  /**
   * One statement for all SKUs of a connection. With `skuIds` these, whether they differ or not; without, those that
   * differ from what was sent and do not wait in the queue yet (with a price multiple also some that do not differ).
   */
  private async wanted(
    connection: SellerConnection,
    type: PushType,
    { skuIds, settings }: { skuIds?: string[]; settings?: PricingSettings } = {},
  ): Promise<Wanted[]> {
    const { id, businessId, platformId, buffer } = connection;
    const isStock = type === 'push_stock';
    const sent = isStock ? 'st.qty' : 'st.pricePaise';
    const query = this.skus
      .createQueryBuilder('s')
      .select('s.id', 'skuId')
      .addSelect('s.sku', 'sku')
      .addSelect('s.stock', 'stock')
      .addSelect('s.pricePaise', 'pricePaise')
      .addSelect('s.mrpPaise', 'mrpPaise')
      .addSelect('l.pricePaise', 'ownPrice')
      .addSelect('l.channelListingId', 'channelListingId')
      .addSelect('l.paused', 'paused')
      .addSelect(sent, 'sent')
      .leftJoin(SellerSyncState, 'st', 'st.connectionId = :id AND st.skuId = s.id', { id })
      .where('s.businessId = :businessId', { businessId });
    const listing = 'l.businessId = s.businessId AND l.platformId = :platformId AND l.skuId = s.id';
    // Not a join: this way the product is only looked up for a SKU that differs.
    const product = query.subQuery().select('1').from(SellerProduct, 'p');
    const active = `EXISTS ${product.where("p.id = s.productId AND p.status = 'active'").getQuery()}`;
    query.addSelect(`CASE WHEN ${active} THEN 1 ELSE 0 END`, 'active');
    const isPractice = connection.adapter === 'sandbox';
    if (isPractice) query.leftJoin(SellerListing, 'l', listing, { platformId });
    else query.innerJoin(SellerListing, 'l', `${listing} AND l.status = 'live'`, { platformId });
    // An archived product is not for sale: its stock there becomes 0, and its price stays.
    if (!isStock) query.andWhere(active);
    else if (isPractice) query.andWhere(`(${sent} > 0 OR ${active})`);

    if (skuIds) query.andWhere('s.id IN (:...skuIds)', { skuIds });
    else {
      const multiple = settings?.multipliers[platformId];
      // With a multiple the rounding is worked out below, by the same function as everywhere.
      if (isStock || !multiple || multiple === 1) {
        const value = isStock
          ? `CASE WHEN s.stock > :buffer AND ${active} THEN s.stock - :buffer ELSE 0 END`
          : 'COALESCE(l.pricePaise, s.pricePaise)';
        // A SKU without a price is left out: nothing differs from null.
        query.andWhere(`COALESCE(${sent}, -1) <> ${value}`, isStock ? { buffer } : {});
      }
      const waiting = query
        .subQuery()
        .select('1')
        .from(SellerJob, 'j')
        .where('j.queuedKey = CAST(:prefix AS text) || s.id');
      query.andWhere(`NOT EXISTS ${waiting.getQuery()}`, { prefix: waitingPrefix(type, id) });
    }

    const rows = await query.getRawMany<{
      skuId: string;
      sku: string;
      stock: number;
      pricePaise: number | null;
      mrpPaise: number | null;
      ownPrice: number | null;
      channelListingId: string | null;
      paused: boolean | number | null;
      active: number;
      sent: number | null;
    }>();
    return rows.flatMap(({ stock, pricePaise, ownPrice, paused, active, ...row }) => {
      const value = isStock
        ? channelQty(active ? stock : 0, buffer)
        : settings
          ? channelPrice({ pricePaise, mrpPaise: row.mrpPaise }, platformId, settings, { pricePaise: ownPrice })
          : null;
      return value === null ? [] : [{ ...row, value, paused: !!paused }];
    });
  }

  /** Several connections at once, and for each one job after the other. */
  private async run(
    connections: SellerConnection[],
    now: Date,
    roundMs: number,
    early = false,
  ): Promise<Omit<RunResult, 'waiting'>> {
    const started = Date.now();
    const clock = () => new Date(now.getTime() + Date.now() - started);
    const total = { done: 0, failed: 0 };
    const gate = new ConcurrencyLimiter(CONNECTIONS_AT_ONCE);
    const all = Promise.all(
      connections.map(connection =>
        gate.run(async () => {
          if (this.busy.has(connection.id)) return;
          this.busy.add(connection.id);
          try {
            const { done, failed } = await this.work(connection, clock, started + roundMs, early);
            total.done += done;
            total.failed += failed;
          } catch (err) {
            this.logger.error(`Sync of a connection failed: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            this.busy.delete(connection.id);
          }
        }),
      ),
    );
    // It goes on alone, kept in `busy`: one slow marketplace must not hold up everybody's next round.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>(resolve => (timer = setTimeout(resolve, roundMs + GRACE_MS).unref()));
    await Promise.race([all, late]);
    clearTimeout(timer);
    return { ...total };
  }

  private async work(connection: SellerConnection, clock: () => Date, stopAt: number, early: boolean) {
    const result = { done: 0, failed: 0 };
    const due = await this.jobs.due(connection.id, clock(), JOBS_A_ROUND, early);
    if (!due.length) return result;
    const adapter = adapterOf(connection.adapter)!;
    const context = this.connections.context(connection);
    const settings = await this.settings.pricing(connection.businessId);
    let stopped = 0;
    let works = false;
    for (const job of due) {
      if (Date.now() > stopAt) break;
      if (!(await this.jobs.claim(job, clock()))) continue;
      try {
        if (await this.perform(connection, adapter, context, settings, job, clock)) works = true;
        result.done++;
      } catch (err) {
        const error = this.asAdapterError(err);
        result.failed++;
        if ((await this.jobs.fail(job, error, clock())) === 'dead') stopped++;
        if (error.kind === 'invalid') continue;
        // The next call would fail the same way; the rest keeps its place.
        works = false;
        if (error.kind === 'access') await this.connections.broke(connection, error.message, clock());
        else await this.connections.note(connection, error.message);
        break;
      }
    }
    if (works) await this.connections.worked(connection, clock());
    if (stopped) await this.tellStopped(connection, clock());
    await this.jobs.trim(connection.businessId);
    return result;
  }

  /** False: there was nothing to tell the marketplace. */
  private async perform(
    connection: SellerConnection,
    adapter: SellerAdapter,
    context: AdapterContext,
    settings: PricingSettings,
    job: SellerJob,
    clock: () => Date,
  ): Promise<boolean> {
    if (job.type === 'pull_orders') {
      const count = await this.pull(connection, adapter, context, clock());
      await this.jobs.done(job, { orders: count }, clock());
      return true;
    }
    const { type, payload } = job as { type: PushType; payload: JobPayload };
    // The value of now, not the one of when it was queued.
    const [row] = await this.wanted(connection, type, { skuIds: [payload.skuId ?? ''], settings });
    if (!row) {
      await this.jobs.drop(job, 'This SKU is not sold there any more.', clock());
      return false;
    }
    const { businessId, id: connectionId, platformId } = connection;
    const { skuId, sku, value, mrpPaise } = row;
    const isStock = type === 'push_stock';
    if (isStock) await adapter.updateStock(context, sku, value, row);
    else await adapter.updatePrice(context, sku, value, mrpPaise, row);
    const column = isStock ? 'qty' : 'pricePaise';
    await this.states
      .createQueryBuilder()
      .insert()
      .values({ businessId, connectionId, skuId, [column]: value })
      .orUpdate([column], ['connectionId', 'skuId'])
      .updateEntity(false)
      .execute();
    if (isStock && row.paused !== (value === 0))
      await this.listings.update({ businessId, platformId, skuId }, { paused: value === 0 });
    await this.jobs.done(job, this.payload(type, row), clock());
    return true;
  }

  /** Day by day when it is behind; after each part it is written down how far we are. Returns how many orders came. */
  private async pull(
    connection: SellerConnection,
    adapter: SellerAdapter,
    context: AdapterContext,
    now: Date,
  ): Promise<number> {
    const { id, businessId, platformId, ordersReadUntil, createdAt } = connection;
    // Those pieces had left before: the stock that was counted here is already without them.
    const isGone = (o: IncomingOrder) => o.orderedAt < createdAt && !isOpen(o.status ?? 'new');
    let count = 0;
    let since = new Date(ordersReadUntil ? ordersReadUntil.getTime() - PULL_OVERLAP_MS : now.getTime() - FIRST_PULL_MS);
    for (let step = 0; step < MAX_PULL_STEPS; step++) {
      const { orders, until } = await adapter.pullOrders(context, since);
      const gone = orders.filter(isGone);
      const others = orders.filter(o => !isGone(o));
      if (gone.length) await this.orders.ingest(businessId, platformId, gone, { connectionId: id, takeStock: false });
      if (others.length) await this.orders.ingest(businessId, platformId, others, { connectionId: id });
      count += orders.length;
      await this.connections.ordersRead(id, until);
      if (until <= since || until.getTime() > now.getTime() - PULL_EVERY_MS) break;
      since = until;
    }
    return count;
  }

  private async tellStopped({ id, businessId, label }: SellerConnection, now: Date): Promise<void> {
    const count = await this.jobs.count({ businessId, connectionId: id, status: 'dead' });
    await this.alerts.raise(businessId, [
      {
        key: `jobs-stopped:${id}:${localDay('Asia/Kolkata', now).date}`,
        level: 'error',
        text: `${label}: ${count} ${count === 1 ? 'job' : 'jobs'} failed and stopped. See why in Connections, and try again.`,
        link: 'connections?jobs=dead',
      },
    ]);
  }

  /** Our own mistakes are tried again too, and say nothing about the marketplace; the details are for the log. */
  private asAdapterError(err: unknown): AdapterError {
    if (err instanceof AdapterError) return err;
    this.logger.error(`A sync job failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    return new AdapterError('Something went wrong in Artha. It tries again by itself.', 'temporary');
  }
}
