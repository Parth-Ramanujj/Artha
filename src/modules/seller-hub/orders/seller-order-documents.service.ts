import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerInvoiceCounter, SellerOrder, type PrintedSeller } from '../entities/seller-order.entity';
import { SellerProfile } from '../entities/seller-profile.entity';
import { inChunks } from '../in-chunks';
import {
  invoiceOf,
  invoiceProblems,
  labelOf,
  labelProblems,
  manifestProblems,
  manifestsOf,
  printedSeller,
  type DocumentKind,
  type Invoice,
  type Label,
  type Manifest,
} from './order-documents';
import { financialYear, invoiceNumber } from './order-rules';
import { SellerOrdersService } from './seller-orders.service';
import { setMany } from './set-many';

export interface PrintedDocuments {
  kind: DocumentKind;
  /** On labels and courier lists; each invoice has its own. */
  seller: PrintedSeller;
  invoices: Invoice[];
  labels: Label[];
  /** One list for each courier. */
  manifests: Manifest[];
  /** Orders that cannot be printed yet, with everything that is missing. */
  blocked: { id: string; orderId: string; problems: string[] }[];
}

/** The data of invoices, labels and courier lists; the dashboard prints them. */
@Injectable()
export class SellerOrderDocumentsService {
  constructor(
    @InjectRepository(SellerOrder, 'data') private readonly orders: Repository<SellerOrder>,
    @InjectRepository(SellerProfile, 'data') private readonly profiles: Repository<SellerProfile>,
    @InjectRepository(SellerInvoiceCounter, 'data') private readonly counters: Repository<SellerInvoiceCounter>,
    private readonly catalog: SellerCatalogReader,
    private readonly ordersService: SellerOrdersService,
  ) {}

  async print(businessId: string, ids: string[], kind: DocumentKind): Promise<PrintedDocuments> {
    // In turn: two people who click at once get the same number, not two.
    const { orders, profile } = await this.ordersService.inTurn(businessId, async () => {
      const profile = await this.profiles.findOneBy({ businessId });
      const orders = await this.load(businessId, ids);
      if (kind !== 'invoice') return { orders, profile };
      await this.completeItems(businessId, orders);
      await this.giveNumbers(
        businessId,
        orders.filter(o => !o.invoiceNo && !invoiceProblems(profile, o).length),
        printedSeller(profile, kind),
      );
      return { orders, profile };
    });
    const problemsOf = (order: SellerOrder) =>
      kind === 'invoice'
        ? invoiceProblems(profile, order)
        : kind === 'label'
          ? labelProblems(profile, order)
          : manifestProblems(order);
    const checked = orders.map(order => ({ order, problems: problemsOf(order) }));
    const ready = checked.filter(c => !c.problems.length).map(c => c.order);
    return {
      kind,
      seller: printedSeller(profile, kind),
      invoices: kind === 'invoice' ? ready.map(o => invoiceOf(profile, o)) : [],
      labels: kind === 'label' ? ready.map(labelOf) : [],
      manifests: kind === 'manifest' ? manifestsOf(ready) : [],
      blocked: checked
        .filter(c => c.problems.length)
        .map(({ order, problems }) => ({ id: order.id, orderId: order.orderId, problems })),
    };
  }

  /** In the order that was asked for. */
  private async load(businessId: string, ids: string[]): Promise<SellerOrder[]> {
    const found = new Map((await inChunks(ids, id => this.orders.findBy({ businessId, id }))).map(o => [o.id, o]));
    return [...new Set(ids)].map(id => {
      const order = found.get(id);
      if (!order) throw new NotFoundException('Order not found');
      return order;
    });
  }

  /** The HSN code and GST % the catalog did not have when the order arrived. What an order already has stays. */
  private async completeItems(businessId: string, orders: SellerOrder[]): Promise<void> {
    const lacking = orders.filter(o => !o.invoiceNo).flatMap(o => o.items.filter(i => !i.hsn || i.gstRate === null));
    if (!lacking.length) return;
    const catalog = await this.catalog.bySku(
      businessId,
      lacking.map(i => i.sku),
    );
    for (const item of lacking) {
      const product = catalog.get(item.sku)?.product;
      item.hsn ??= product?.hsn ?? null;
      item.gstRate ??= product?.gstRate ?? null;
    }
  }

  /**
   * One number for each order, the oldest first, and never the same to two. The counter moves first: if the server
   * stops right after, those numbers are skipped, which is allowed, and not used twice, which is not.
   */
  private async giveNumbers(businessId: string, orders: SellerOrder[], invoiceSeller: PrintedSeller): Promise<void> {
    if (!orders.length) return;
    const now = new Date();
    const year = financialYear(now);
    const mine = { businessId, financialYear: year };
    await this.counters
      .createQueryBuilder()
      .insert()
      .values({ ...mine, last: 0 })
      .orIgnore()
      .execute();
    let last: number;
    do last = (await this.counters.findOneByOrFail(mine)).last;
    while (!(await this.counters.update({ ...mine, last }, { last: last + orders.length })).affected);

    const oldestFirst = [...orders].sort((a, b) => a.orderedAt.getTime() - b.orderedAt.getTime());
    await setMany(
      this.orders,
      oldestFirst.map((o, i) => ({
        id: o.id,
        set: { invoiceNo: invoiceNumber(year, last + i + 1), invoicedAt: now, invoiceSeller, items: o.items },
      })),
      '"invoiceNo" IS NULL',
    );
    const saved = await inChunks(
      orders.map(o => o.id),
      id =>
        this.orders.find({
          where: { businessId, id },
          select: { id: true, invoiceNo: true, invoicedAt: true, invoiceSeller: true },
        }),
    );
    const numbers = new Map(saved.map(o => [o.id, o]));
    for (const order of orders) {
      const { invoiceNo, invoicedAt, invoiceSeller } = numbers.get(order.id)!;
      Object.assign(order, { invoiceNo, invoicedAt, invoiceSeller });
    }
  }
}
