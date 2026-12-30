import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, IsNull, Like, MoreThan, Not, Repository, type SelectQueryBuilder } from 'typeorm';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { KeyedMutationQueue } from '../../../common/utils/keyed-mutation-queue';
import { SellerCatalogReader, type CatalogItem } from '../catalog/seller-catalog-reader.service';
import { SellerStockService } from '../catalog/seller-stock.service';
import {
  ORDER_STATUSES,
  SellerOrder,
  type OrderItem,
  type OrderStatus,
  type ReturnReason,
} from '../entities/seller-order.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import type { PricingSettings } from '../entities/seller-settings.entity';
import { inChunks } from '../in-chunks';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import { payoutOf } from '../pricing/pricing';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { stateOf } from './india-states';
import type { IncomingOrder, IngestResult } from './incoming-order';
import { dispatchAlert, MOST_ALERTS, newOrderAlert, platformNames } from './order-alerts';
import { pickupAddress } from './order-documents';
import {
  guessOrderColumns,
  MAX_PAISE,
  ordersFromRows,
  readSellerFile,
  type Columns,
  type OrderField,
  type RowErrors,
} from './order-file';
import {
  AT_RISK_MS,
  cancelProblem,
  DIRECT,
  IN_SHOPIFY,
  isAhead,
  isEnded,
  isOpen,
  LEFT_STATUSES,
  moveProblem,
  OPEN_STATUSES,
  reconcile,
  SHOPIFY,
  slaOf,
  zoneOf,
  type Sla,
} from './order-rules';
import type {
  ListOrdersDto,
  OrderPeriodDto,
  ReturnDto,
  SaleDto,
  SaveBuyerDto,
  SetStatusDto,
} from './seller-orders.dto';
import { setMany, type OrderChange } from './set-many';

const USUAL_DISPATCH_HOURS = 48;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const INSERT_CHUNK = 400;
const PAGE = 50;

/** What a person sees who may not open the payments. */
type Money = 'expectedPayoutPaise' | 'settledPaise' | 'settlementState' | 'settlements';
export type OrderView = Omit<SellerOrder, 'businessId' | 'requestId' | 'invoiceSeller' | Money> &
  Partial<Pick<SellerOrder, Money>> & { sla: Sla | null };

interface OrderSource {
  connectionId?: string | null;
  takeStock?: boolean;
  /** Of the form an own sale was typed in. */
  requestId?: string | null;
}

export interface OrderCounts {
  status: Record<OrderStatus, number>;
  sla: Record<Sla, number>;
}

export interface OrderImport extends IngestResult, RowErrors {
  /** Orders in the file without a problem. */
  orders: number;
  /** Lines without a price in the file: they got today's price of the catalog. */
  linesWithCatalogPrice: number;
}

/** Lines of the return table: `sold` and `returned` are orders, or pieces for a SKU. */
export interface ReturnShare {
  sold: number;
  returned: number;
  ratePct: number;
}

const cut = (text: string | null | undefined, max: number) => text?.trim().slice(0, max) || null;
const whole = (n: number, max: number) => Math.min(max, Math.max(0, Math.round(n) || 0));
const totalOf = (items: OrderItem[]) =>
  whole(
    items.reduce((sum, i) => sum + i.pricePaise * i.qty, 0),
    MAX_PAISE,
  );
const rate = (returned: number, sold: number) => (sold ? Math.round((returned / sold) * 1000) / 10 : 0);

@Injectable()
export class SellerOrdersService {
  private readonly queue = new KeyedMutationQueue();

  constructor(
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    @InjectRepository(SellerProfile, 'data') private readonly profiles: Repository<SellerProfile>,
    private readonly catalog: SellerCatalogReader,
    private readonly stock: SellerStockService,
    private readonly settings: SellerSettingsService,
    private readonly alerts: SellerAlertsService,
  ) {}

  /**
   * Everything that changes orders of one business, one after the other: a cancel must not run between the arrival of
   * an order and the moment its stock is taken. Artha runs as one process; the unique key, and the conditions in the
   * updates, hold for a second one too.
   */
  inTurn<T>(businessId: string, job: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => this.queue.enqueue(businessId, () => job().then(resolve, reject)));
  }

  /**
   * The one way in for orders from files and APIs: new ones take stock, known ones only move forward.
   * `takeStock: false` is for old orders, from before the stock was counted here: those pieces are already gone.
   */
  ingest(
    businessId: string,
    platformId: string,
    orders: IncomingOrder[],
    from: OrderSource = {},
  ): Promise<IngestResult> {
    return this.inTurn(businessId, () => this.ingestNow(businessId, platformId, orders, from));
  }

  private async ingestNow(
    businessId: string,
    platformId: string,
    incoming: IncomingOrder[],
    from: OrderSource,
  ): Promise<IngestResult> {
    const wanted = new Map<string, IncomingOrder>();
    const again: IncomingOrder[] = [];
    for (const order of incoming) {
      const orderId = cut(order.orderId, 80);
      if (!orderId) continue;
      if (wanted.has(orderId)) again.push(order);
      else wanted.set(orderId, order);
    }
    const ids = [...wanted.keys()];
    const known = new Set(
      (
        await inChunks(ids, orderId =>
          this.orders.find({ where: { businessId, platformId, orderId }, select: { id: true, orderId: true } }),
        )
      ).map(o => o.orderId),
    );
    const { created, unknownSkus } = await this.add(
      businessId,
      platformId,
      new Map([...wanted].filter(([id]) => !known.has(id))),
      from,
    );
    // With those that another request added in the meantime.
    const updated = await this.renew(businessId, platformId, new Map([...wanted].filter(([id]) => !created.has(id))));
    const result = { created: created.size, updated, unknownSkus };
    if (!again.length) return result;
    const rest = await this.ingestNow(businessId, platformId, again, from);
    return { ...result, updated: result.updated + rest.updated };
  }

  /**
   * Inserts first and takes the stock after, only for the orders this call really added. If the server stops in
   * between, those orders stay without `taken`: the stock is then too high by their pieces, and a cancel gives nothing
   * back. An error, unlike a stop, takes the orders out again, so the next import adds them whole.
   */
  private async add(
    businessId: string,
    platformId: string,
    incoming: Map<string, IncomingOrder>,
    from: OrderSource,
  ): Promise<{ created: Set<string>; unknownSkus: string[] }> {
    if (!incoming.size) return { created: new Set(), unknownSkus: [] };
    const [items, { platform, payout }] = await Promise.all([
      this.catalog.bySku(
        businessId,
        [...incoming.values()].flatMap(o => o.items.map(i => i.sku.trim())),
      ),
      this.payouts(businessId, platformId),
    ]);
    const now = new Date();
    const unknown = new Set<string>();
    const rows = [...incoming].map(([orderId, order]) => {
      const row = this.rowOf(orderId, order, items, platform?.dispatchSlaHours ?? USUAL_DISPATCH_HOURS);
      for (const item of row.items) if (!item.skuId) unknown.add(item.sku);
      return {
        ...row,
        id: randomUUID(),
        businessId,
        platformId,
        connectionId: from.connectionId ?? null,
        requestId: from.requestId ?? null,
        expectedPayoutPaise: payout(row),
      };
    });
    const ids = rows.map(r => r.id);
    let mine: typeof rows;
    try {
      for (let i = 0; i < rows.length; i += INSERT_CHUNK)
        await this.orders
          .createQueryBuilder()
          .insert()
          .values(rows.slice(i, i + INSERT_CHUNK))
          .orIgnore()
          .updateEntity(false)
          .execute();
      const added = new Set(
        (await inChunks(ids, id => this.orders.find({ where: { businessId, id }, select: { id: true } }))).map(
          o => o.id,
        ),
      );
      mine = rows.filter(r => added.has(r.id));
      if (from.takeStock !== false) await this.takeStock(businessId, mine);
    } catch (err) {
      for (let i = 0; i < ids.length; i += INSERT_CHUNK)
        await this.orders.delete({ businessId, id: In(ids.slice(i, i + INSERT_CHUNK)) });
      throw err;
    }

    const names = await platformNames(this.platforms);
    await this.alerts.raise(
      businessId,
      mine
        .filter(o => now.getTime() - o.orderedAt.getTime() < DAY_MS && !isEnded(o.status) && platformId !== SHOPIFY)
        .slice(-MOST_ALERTS)
        .map(o => newOrderAlert(o, names)),
    );
    // The background check looks only at orders that pass a limit from now on.
    await this.alerts.raise(businessId, mine.flatMap(o => dispatchAlert(o, names, now) ?? []).slice(-MOST_ALERTS));
    return { created: new Set(mine.map(o => o.orderId)), unknownSkus: [...unknown] };
  }

  /** `payout`: what the marketplace should pay for an order by today's rules. */
  private async payouts(businessId: string, platformId: string) {
    const [platform, profile, settings] = await Promise.all([
      this.platforms.findOneBy({ id: platformId }),
      this.profiles.findOneBy({ businessId }),
      this.settings.pricing(businessId),
    ]);
    const pickup = pickupAddress(profile) ?? undefined;
    const payout = (order: Parameters<typeof expectedPayout>[0]) =>
      platform && expectedPayout(order, platform, settings, pickup);
    return { platform, payout, tolerancePaise: settings.tolerancePaise };
  }

  private rowOf(orderId: string, order: IncomingOrder, catalog: Map<string, CatalogItem>, dispatchHours: number) {
    const items = order.items.map((i): OrderItem => {
      const code = i.sku.trim().slice(0, 80);
      const known = catalog.get(code);
      const size = [known?.sku.color, known?.sku.size].filter(Boolean).join(', ');
      return {
        sku: code,
        skuId: known?.sku.id ?? null,
        name: cut(i.name, 200) ?? (known ? `${known.product.name}${size ? ` (${size})` : ''}` : code),
        qty: whole(i.qty, 1_000_000),
        pricePaise: whole(i.pricePaise, MAX_PAISE),
        category: known?.product.category ?? null,
        hsn: known?.product.hsn ?? null,
        gstRate: known?.product.gstRate ?? null,
        weightG: known?.product.weightG ?? null,
        costPaise: known?.sku.costPaise ?? null,
        taken: [],
      };
    });
    return {
      orderId,
      status: order.status ?? 'new',
      ...detailsOf(order),
      items,
      totalPaise: totalOf(items),
      orderedAt: order.orderedAt,
      dispatchBy: order.dispatchBy ?? new Date(order.orderedAt.getTime() + dispatchHours * HOUR_MS),
      invoiceNo: null,
      invoicedAt: null,
      invoiceSeller: null,
      returnRecord: null,
      settlements: [],
      settledPaise: null,
      settlementState: null,
    };
  }

  private async takeStock(
    businessId: string,
    rows: { id: string; status: OrderStatus; items: OrderItem[] }[],
  ): Promise<void> {
    const lines = rows
      .filter(o => !isEnded(o.status))
      .flatMap(order => order.items.filter(i => i.skuId && i.qty > 0).map(item => ({ order, item })));
    const taken = await this.stock.take(
      businessId,
      lines.map(({ item }) => ({ skuId: item.skuId!, qty: item.qty })),
    );
    const changed = new Set<(typeof rows)[number]>();
    for (const [i, { order, item }] of lines.entries()) {
      if (!taken[i].length) continue;
      item.taken = taken[i];
      changed.add(order);
    }
    try {
      await setMany(
        this.orders,
        [...changed].map(o => ({ id: o.id, set: { items: o.items } })),
      );
    } catch (err) {
      await this.stock.giveBack(
        businessId,
        taken.map((t, i) => ({ skuId: lines[i].item.skuId!, taken: t })),
      );
      throw err;
    }
  }

  async importFile(
    businessId: string,
    platformId: string,
    file: { name: string; data: Buffer },
    columns: Columns<OrderField>,
    takeStock?: boolean,
  ): Promise<OrderImport> {
    if (platformId !== DIRECT && !(await this.platforms.existsBy({ id: platformId })))
      throw new NotFoundException('Marketplace not found');
    const rows = await readSellerFile(file.name, file.data, guessOrderColumns);
    const { orders, errors, errorCount } = ordersFromRows(rows, columns);
    const unpriced = orders.flatMap(o => (o.status === 'cancelled' ? [] : o.items.filter(i => i.pricePaise === null)));
    const catalog = await this.catalog.bySku(
      businessId,
      unpriced.map(i => i.sku),
    );
    for (const item of unpriced) item.pricePaise = catalog.get(item.sku)?.sku.pricePaise ?? null;
    const result = await this.ingest(
      businessId,
      platformId,
      orders.map(o => ({ ...o, items: o.items.map(i => ({ ...i, pricePaise: i.pricePaise ?? 0 })) })),
      { takeStock },
    );
    const linesWithCatalogPrice = unpriced.filter(i => i.pricePaise !== null).length;
    return { ...result, orders: orders.length, linesWithCatalogPrice, errors, errorCount };
  }

  /** Known orders: the status only moves forward, and only empty details are filled in. */
  private async renew(businessId: string, platformId: string, incoming: Map<string, IncomingOrder>): Promise<number> {
    if (!incoming.size) return 0;
    const known = await inChunks([...incoming.keys()], orderId =>
      this.orders.findBy({ businessId, platformId, orderId }),
    );
    const changes: OrderChange[] = [];
    const back: SellerOrder[] = [];
    const { payout, tolerancePaise } = await this.payouts(businessId, platformId);
    for (const order of known) {
      if (isEnded(order.status)) continue;
      const news = incoming.get(order.orderId)!;
      const set: Partial<SellerOrder> = {};
      if (news.status === 'cancelled' ? isOpen(order.status) : news.status && isNewer(news.status, order.status))
        set.status = news.status!;
      const { rawStatus, ...details } = detailsOf(news);
      if (rawStatus && rawStatus !== order.rawStatus) set.rawStatus = rawStatus;
      for (const field of Object.keys(details) as (keyof typeof details)[])
        if (!order[field] && details[field]) set[field] = details[field];
      // An invoice that was given stays as it is.
      const items = order.invoiceNo ? null : withPrices(order.items, news.items);
      if (items) {
        order.items = set.items = items;
        set.totalPaise = totalOf(items);
        const expected = (set.expectedPayoutPaise = payout({ ...order, ...set }));
        if (expected !== null && order.settledPaise !== null)
          set.settlementState = reconcile(expected, order.settledPaise, tolerancePaise);
      }
      if (set.status && isEnded(set.status)) set.settlementState = null;
      if (!Object.keys(set).length) continue;
      changes.push({ id: order.id, set });
      if (set.status === 'cancelled') back.push(order);
    }
    await setMany(this.orders, changes);
    await this.giveBack(businessId, back);
    return changes.length;
  }

  /** The status is saved before this: if the server stops here, the stock stays too low and `taken` says by how much. */
  private async giveBack(businessId: string, orders: SellerOrder[]): Promise<void> {
    const held = orders.filter(o => o.items.some(i => i.taken.length));
    if (!held.length) return;
    await this.stock.giveBack(
      businessId,
      held.flatMap(o => o.items.filter(i => i.skuId && i.taken.length).map(i => ({ skuId: i.skuId!, taken: i.taken }))),
    );
    await setMany(
      this.orders,
      held.map(o => ({ id: o.id, set: { items: o.items.map(i => ({ ...i, taken: [] })) } })),
    );
  }

  async list(businessId: string, query: ListOrdersDto, withMoney: boolean) {
    const now = new Date();
    const filtered = this.filtered(businessId, query);
    const page = query.page ?? 1;
    const limit = query.limit ?? PAGE;
    const rows = filtered.clone();
    if (query.status) rows.andWhere('o.status = :status', { status: query.status });
    if (query.sla) rows.andWhere(`(${slaSql(query.sla)})`, slaParams(now));
    const [[items, total], counts] = await Promise.all([
      rows
        .orderBy('o.orderedAt', 'DESC')
        .addOrderBy('o.id', 'ASC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      filtered
        .clone()
        .select('o.status', 'status')
        .addSelect('COUNT(*)', 'n')
        .addSelect(`SUM(CASE WHEN ${slaSql('at_risk')} THEN 1 ELSE 0 END)`, 'atrisk')
        .addSelect(`SUM(CASE WHEN ${slaSql('breached')} THEN 1 ELSE 0 END)`, 'late')
        .setParameters(slaParams(now))
        .groupBy('o.status')
        .getRawMany<{ status: OrderStatus; n: string; atrisk: string; late: string }>(),
    ]);
    const status = Object.fromEntries(ORDER_STATUSES.map(s => [s, 0])) as Record<OrderStatus, number>;
    const sla = { ok: 0, at_risk: 0, breached: 0 };
    for (const c of counts) {
      status[c.status] = Number(c.n);
      if (!isOpen(c.status)) continue;
      sla.at_risk += Number(c.atrisk);
      sla.breached += Number(c.late);
      sla.ok += Number(c.n) - Number(c.atrisk) - Number(c.late);
    }
    return { items: items.map(o => view(o, now, withMoney)), total, page, limit, counts: { status, sla } };
  }

  /** Marketplace, days and search: what the counts use too. */
  filtered(businessId: string, query: OrderPeriodDto): SelectQueryBuilder<SellerOrder> {
    const qb = this.orders.createQueryBuilder('o').where('o.businessId = :businessId', { businessId });
    if (query.platformId) qb.andWhere('o.platformId = :platformId', { platformId: query.platformId });
    const day = (date: string, plus: number) =>
      DateTransformer.to(new Date(Date.parse(`${date}T00:00:00+05:30`) + plus)) as string | Date;
    if (query.from) qb.andWhere('o.orderedAt >= :from', { from: day(query.from, 0) });
    if (query.to) qb.andWhere('o.orderedAt < :to', { to: day(query.to, DAY_MS) });
    const text = query.search?.trim().toLowerCase().replace(/[!%_]/g, '!$&');
    if (text)
      qb.andWhere(
        new Brackets(any => {
          for (const field of ['orderId', 'awb', 'invoiceNo'])
            any.orWhere(`LOWER(o.${field}) LIKE :text ESCAPE '!'`, { text: `%${text}%` });
          // In the JSON of an item the SKU stands between these two.
          any.orWhere(`LOWER(o.items) LIKE :sku ESCAPE '!'`, {
            sku: `%"sku":"%${JSON.stringify(text).slice(1, -1)}%","skuid"%`,
          });
        }),
      );
    return qb;
  }

  async one(businessId: string, id: string, withMoney: boolean): Promise<OrderView> {
    return view(await this.findOwn(businessId, id), new Date(), withMoney);
  }

  async findOwn(businessId: string, id: string): Promise<SellerOrder> {
    const order = await this.orders.findOneBy({ id, businessId });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /** The orders of the own Shopify store are only shown here. */
  private async findEditable(businessId: string, id: string): Promise<SellerOrder> {
    const order = await this.findOwn(businessId, id);
    if (order.platformId === SHOPIFY) throw new ConflictException(IN_SHOPIFY);
    return order;
  }

  /** A sale outside the marketplaces. */
  async sell(businessId: string, dto: SaleDto, withMoney: boolean): Promise<OrderView> {
    const items = await this.catalog.bySku(
      businessId,
      dto.items.map(i => i.sku),
    );
    const lines = dto.items.map(({ sku, qty, pricePaise }) => {
      const known = items.get(sku);
      if (!known) throw new BadRequestException(`${sku} is not in your catalog. Add the product first.`);
      const price = pricePaise ?? known.sku.pricePaise;
      if (price === null) throw new BadRequestException(`Enter the price of ${sku}: the catalog has none.`);
      return { sku, qty, pricePaise: price };
    });
    if (lines.reduce((sum, l) => sum + l.pricePaise * l.qty, 0) > MAX_PAISE)
      throw new BadRequestException('The amount of this sale is too large.');
    const orderedAt = dto.orderedAt ? new Date(dto.orderedAt) : new Date();
    if (orderedAt.getTime() > Date.now() + DAY_MS)
      throw new BadRequestException('The date of the sale is in the future.');

    return this.inTurn(businessId, async () => {
      const first = dto.requestId && (await this.orders.findOneBy({ businessId, requestId: dto.requestId }));
      if (first) {
        // Saved, but the answer was lost on its way, and the person pressed Save again.
        const again = {
          ...this.buyerOf(dto),
          orderId: dto.orderId?.trim() || first.orderId,
          orderedAt: dto.orderedAt ? orderedAt : first.orderedAt,
          awb: cut(dto.awb, 60),
          courier: cut(dto.courier, 60),
          items: lines,
        };
        if (saleText(again) !== saleText(first))
          throw new ConflictException(
            `This sale is already saved as ${first.orderId}, without your last changes. Close this form and open that order.`,
          );
        return view(first, new Date(), withMoney);
      }
      const orderId = dto.orderId?.trim() || (await this.nextSaleNumber(businessId));
      if (await this.orders.existsBy({ businessId, platformId: DIRECT, orderId }))
        throw new ConflictException(`You already have a sale with the number ${orderId}.`);
      const { created } = await this.ingestNow(
        businessId,
        DIRECT,
        [{ ...this.buyerOf(dto), orderId, status: 'new', orderedAt, awb: dto.awb, courier: dto.courier, items: lines }],
        { requestId: dto.requestId },
      );
      if (!created) throw new ConflictException(`You already have a sale with the number ${orderId}.`);
      return view(
        await this.orders.findOneByOrFail({ businessId, platformId: DIRECT, orderId }),
        new Date(),
        withMoney,
      );
    });
  }

  /** D-000001, D-000002, … after the highest one so far. */
  private async nextSaleNumber(businessId: string): Promise<string> {
    const latest = await this.orders.find({
      where: { businessId, platformId: DIRECT, orderId: Like('D-______') },
      select: { id: true, orderId: true },
      order: { orderId: 'DESC' },
      take: 100, // among them can be numbers the seller typed, such as D-SHOP-1
    });
    const last = latest.find(o => /^D-\d{6}$/.test(o.orderId));
    return `D-${String(Number(last?.orderId.slice(2) ?? 0) + 1).padStart(6, '0')}`;
  }

  private buyerOf(dto: SaveBuyerDto) {
    const state = dto.buyerState?.trim();
    if (state && !stateOf(state)) throw new BadRequestException(`"${state}" is not an Indian state.`);
    return {
      buyerName: dto.buyerName?.trim() || null,
      buyerState: stateOf(state)?.name ?? null,
      buyerPincode: dto.buyerPincode?.trim() || null,
    };
  }

  /** What a file or an API left out, for the invoice and the label. An invoice that was given stays as it is. */
  async saveBuyer(businessId: string, id: string, dto: SaveBuyerDto, withMoney: boolean): Promise<OrderView> {
    const buyer = this.buyerOf(dto);
    await this.inTurn(businessId, async () => {
      const order = await this.findEditable(businessId, id);
      if (order.invoiceNo) throw new ConflictException('This order has an invoice, so its buyer cannot change.');
      await this.orders.update(
        { id, businessId },
        {
          buyerName: dto.buyerName === undefined ? order.buyerName : buyer.buyerName,
          buyerState: dto.buyerState === undefined ? order.buyerState : buyer.buyerState,
          buyerPincode: dto.buyerPincode === undefined ? order.buyerPincode : buyer.buyerPincode,
        },
      );
    });
    return this.one(businessId, id, withMoney);
  }

  /** Each order answers for itself: one that cannot move does not stop the others. */
  async setStatus(businessId: string, { ids, status, awb, courier }: SetStatusDto) {
    const parcel = { ...(awb?.trim() && { awb: awb.trim() }), ...(courier?.trim() && { courier: courier.trim() }) };
    if (parcel.awb && ids.length > 1)
      throw new BadRequestException('A tracking number (AWB) belongs to one parcel. Ship these orders one by one.');
    return this.inTurn(businessId, async () => {
      const found = new Map((await inChunks(ids, id => this.orders.findBy({ businessId, id }))).map(o => [o.id, o]));
      const moved: string[] = [];
      const results = ids.map(id => {
        const order = found.get(id);
        if (!order) return { id, orderId: null, ok: false, status: null, error: 'Order not found' };
        if (order.platformId === SHOPIFY)
          return { id, orderId: order.orderId, ok: false, status: order.status, error: IN_SHOPIFY };
        // The same status again with a tracking number corrects that number.
        const corrects = order.status === status && Object.keys(parcel).length > 0;
        const error = corrects ? null : moveProblem(order.status, status, parcel.awb ?? order.awb);
        if (!error) moved.push(id);
        return { id, orderId: order.orderId, ok: !error, status: error ? order.status : status, error };
      });
      if (moved.length) await this.orders.update({ businessId, id: In(moved) }, { status, ...parcel });
      return { changed: moved.length, results };
    });
  }

  async cancel(businessId: string, id: string, withMoney: boolean): Promise<OrderView> {
    await this.inTurn(businessId, async () => {
      const order = await this.findEditable(businessId, id);
      const { affected } = await this.orders.update(
        { id, businessId, status: In([...OPEN_STATUSES]) },
        { status: 'cancelled', settlementState: null },
      );
      if (!affected)
        throw new ConflictException(
          cancelProblem(order.status) ?? 'This order was changed meanwhile. Reload the page.',
        );
      await this.giveBack(businessId, [order]);
    });
    return this.one(businessId, id, withMoney);
  }

  /** A return or an RTO of the whole order, once. Good pieces go back to the stock, damaged ones do not. */
  async recordReturn(businessId: string, id: string, dto: ReturnDto, withMoney: boolean): Promise<OrderView> {
    await this.inTurn(businessId, async () => {
      const order = await this.findEditable(businessId, id);
      if (isOpen(order.status))
        throw new ConflictException('This order has not left yet. Cancel it instead of recording a return.');
      if (order.status === 'cancelled')
        throw new ConflictException('This order was cancelled, so nothing can come back.');
      if (order.returnRecord) throw new ConflictException('The return of this order is already recorded.');
      const { kind, reason, condition } = dto;
      const { affected } = await this.orders.update(
        { id, businessId, returnRecord: IsNull() },
        {
          status: kind === 'rto' ? 'rto' : 'returned',
          settlementState: null, // the marketplace takes the money back
          returnRecord: { kind, reason, condition, note: dto.note?.trim() || null, at: new Date().toISOString() },
        },
      );
      if (!affected) throw new ConflictException('The return of this order is already recorded.');
      if (condition === 'good') await this.giveBack(businessId, [order]);
    });
    return this.one(businessId, id, withMoney);
  }

  /** Of the orders of the last `days` days that left the seller, how many came back, and why. */
  async returns(businessId: string, days: number) {
    const orders = await this.orders.find({
      where: {
        businessId,
        platformId: Not(SHOPIFY), // what comes back there is not known here
        orderedAt: MoreThan(new Date(Date.now() - days * DAY_MS)),
        status: In([...LEFT_STATUSES]),
      },
      select: { id: true, platformId: true, status: true, items: true, returnRecord: true },
    });
    const reasons = new Map<ReturnReason | null, number>();
    const skus = new Map<string, { name: string; sold: number; returned: number }>();
    const platforms = new Map<string, { sold: number; returned: number }>();
    const total = { returned: 0, rto: 0 };
    for (const order of orders) {
      const back = order.status === 'returned' || order.status === 'rto';
      if (back) {
        total[order.status as 'returned' | 'rto']++;
        const reason = order.returnRecord?.reason ?? null;
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
      const platform = platforms.get(order.platformId) ?? { sold: 0, returned: 0 };
      platforms.set(order.platformId, platform);
      platform.sold++;
      if (back) platform.returned++;
      for (const item of order.items) {
        const sku = skus.get(item.sku) ?? { name: item.name, sold: 0, returned: 0 };
        skus.set(item.sku, sku);
        sku.sold += item.qty;
        if (back) sku.returned += item.qty;
      }
    }
    const share = <T extends { sold: number; returned: number }>(row: T): T & ReturnShare => ({
      ...row,
      ratePct: rate(row.returned, row.sold),
    });
    const back = total.returned + total.rto;
    return {
      days,
      shipped: orders.length,
      ...total,
      ratePct: rate(back, orders.length),
      /** null: the marketplace reported it and the seller has not written down why. */
      byReason: [...reasons].map(([reason, count]) => ({ reason, orders: count })).sort((a, b) => b.orders - a.orders),
      bySku: [...skus]
        .filter(([, s]) => s.returned)
        .map(([sku, s]) => share({ sku, ...s }))
        .sort((a, b) => b.returned - a.returned || b.ratePct - a.ratePct)
        .slice(0, 50),
      byPlatform: [...platforms]
        .map(([platformId, p]) => share({ platformId, ...p }))
        .sort((a, b) => b.returned - a.returned),
    };
  }
}

/** The texts of a marketplace, no longer than the database keeps. */
const detailsOf = (order: IncomingOrder) => ({
  rawStatus: cut(order.rawStatus, 60),
  buyerName: cut(order.buyerName, 100),
  buyerState: cut(stateOf(order.buyerState)?.name ?? order.buyerState, 60),
  buyerPincode: cut(order.buyerPincode?.trim().replace(/^(\d{3})\s(\d{3})$/, '$1$2'), 10),
  awb: cut(order.awb, 60),
  courier: cut(order.courier, 60),
});

/** What was typed in an own sale, to tell the same form sent twice from a changed one. */
const saleText = (
  o: Pick<SellerOrder, 'orderId' | 'orderedAt' | 'buyerName' | 'buyerState' | 'buyerPincode' | 'awb' | 'courier'> & {
    items: Pick<OrderItem, 'sku' | 'qty' | 'pricePaise'>[];
  },
) =>
  JSON.stringify([
    o.orderId,
    o.orderedAt,
    o.buyerName,
    o.buyerState,
    o.buyerPincode,
    o.awb,
    o.courier,
    o.items.map(i => [i.sku, i.qty, i.pricePaise]),
  ]);

/** Some files have no prices: a later one fills them in. null: nothing to fill in. */
function withPrices(items: OrderItem[], news: IncomingOrder['items']): OrderItem[] | null {
  if (items.every(i => i.pricePaise)) return null;
  const prices = new Map(news.map(n => [n.sku.trim().slice(0, 80), whole(n.pricePaise, MAX_PAISE)]));
  const filled = items.map(i => (i.pricePaise ? i : { ...i, pricePaise: prices.get(i.sku) ?? 0 }));
  return filled.some((i, n) => i.pricePaise !== items[n].pricePaise) ? filled : null;
}

/** A marketplace can report a return of an order we still show as new: it left and came back since the last look. */
const isNewer = (to: OrderStatus, from: OrderStatus) => to === 'returned' || to === 'rto' || isAhead(to, from);

/** null: a price, a fee rule or a GST % is not known. */
function expectedPayout(
  order: { items: OrderItem[]; buyerState: string | null; buyerPincode: string | null },
  platform: SellerPlatform,
  settings: PricingSettings,
  pickup: { pincode: string; state: string } | undefined,
): number | null {
  const zone = zoneOf(pickup, { pincode: order.buyerPincode, state: order.buyerState }, settings.zone);
  let sum = 0;
  for (const item of order.items.filter(i => i.qty)) {
    const one = payoutOf(item, item.pricePaise, platform, settings, zone);
    if (one.missing.length || !item.pricePaise) return null;
    sum += one.payout * item.qty;
  }
  return order.items.length && Math.abs(sum) <= MAX_PAISE ? sum : null;
}

const slaParams = (now: Date) => ({
  now: DateTransformer.to(now) as string | Date,
  soon: DateTransformer.to(new Date(now.getTime() + AT_RISK_MS)) as string | Date,
});
/** The same limits as `slaOf`. */
const slaSql = (sla: Sla) =>
  `o.status IN (${OPEN_STATUSES.map(s => `'${s}'`).join(', ')}) AND ` +
  {
    ok: 'o.dispatchBy >= :soon',
    at_risk: 'o.dispatchBy >= :now AND o.dispatchBy < :soon',
    breached: 'o.dispatchBy < :now',
  }[sla];

/** Cost prices and payouts only for a role that opens the payments. */
export function view(order: SellerOrder, now: Date, withMoney: boolean): OrderView {
  const {
    businessId: _business,
    requestId: _request,
    invoiceSeller: _seller,
    expectedPayoutPaise,
    settledPaise,
    settlementState,
    settlements,
    ...rest
  } = order;
  return {
    ...rest,
    items: withMoney ? rest.items : rest.items.map(i => ({ ...i, costPaise: null })),
    sla: slaOf(order, now),
    ...(withMoney && { expectedPayoutPaise, settledPaise, settlementState, settlements }),
  };
}
