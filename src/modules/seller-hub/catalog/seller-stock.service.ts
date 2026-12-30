import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Subject } from 'rxjs';
import { In, Repository } from 'typeorm';
import type { Taken } from '../entities/seller-order.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import { OneAtATime } from '../one-at-a-time';

export const MAX_STOCK = 10_000_000;
const CHUNK = 400;

/**
 * The only place that changes stock. `seller_skus.stock` is the total; `seller_warehouse_stock` says how much of it is
 * in a warehouse other than the main one, so the main one holds the rest.
 */
@Injectable()
export class SellerStockService {
  /** After the stock of these SKUs changed; the stock sync listens. */
  readonly changed = new Subject<{ businessId: string; skuIds: string[] }>();
  /** Two at once would both take the last piece. */
  private readonly queue = new OneAtATime();

  constructor(
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerWarehouse, 'data') private readonly warehouses: Repository<SellerWarehouse>,
    @InjectRepository(SellerWarehouseStock, 'data') private readonly placed: Repository<SellerWarehouseStock>,
  ) {}

  /** The counted number of pieces in one warehouse (null: the main one). SKUs of another business are refused. */
  async set(businessId: string, counts: { skuId: string; qty: number }[], warehouseId: string | null = null) {
    if (counts.some(c => !Number.isInteger(c.qty) || c.qty < 0 || c.qty > MAX_STOCK))
      throw new BadRequestException('Stock is a whole number from 0');
    const wanted = new Map(counts.map(c => [c.skuId, c.qty])); // the last one counts
    await this.queue.run(businessId, async () => {
      if (warehouseId && !(await this.warehouses.existsBy({ id: warehouseId, businessId })))
        throw new NotFoundException('Warehouse not found');
      const { stock, rows } = await this.load(businessId, [...wanted.keys()]);
      if (stock.size !== wanted.size) throw new NotFoundException('SKU not found');
      const delta = new Map<string, number>();
      const placed = new Map<string, number>();
      const first: Pick<SellerWarehouseStock, 'businessId' | 'warehouseId' | 'skuId' | 'qty'>[] = [];
      for (const [skuId, qty] of wanted) {
        const own = rows.get(skuId) ?? [];
        const row = own.find(r => r.warehouseId === warehouseId);
        const now = warehouseId ? (row?.qty ?? 0) : stock.get(skuId)! - own.reduce((sum, r) => sum + r.qty, 0);
        delta.set(skuId, qty - now);
        if (row) placed.set(row.id, qty - now);
        else if (warehouseId && qty) first.push({ businessId, warehouseId, skuId, qty });
      }
      for (let i = 0; i < first.length; i += CHUNK) await this.placed.insert(first.slice(i, i + CHUNK));
      await this.add(this.skus, 'stock', delta);
      await this.add(this.placed, 'qty', placed);
      this.announce(businessId, delta);
    });
  }

  /**
   * Takes pieces for orders, as many as there are, and says from where; one answer per request, in the same order.
   * One place that has them all goes first, then the main warehouse, then the others.
   */
  async take(businessId: string, wants: { skuId: string; qty: number }[]): Promise<Taken[][]> {
    if (!wants.length) return [];
    return this.queue.run(businessId, async () => {
      const { stock, rows } = await this.load(businessId, [...new Set(wants.map(w => w.skuId))]);
      const places = new Map<string, { rowId: string | null; warehouseId: string | null; qty: number }[]>();
      for (const [skuId, total] of stock) {
        const others = (rows.get(skuId) ?? []).filter(r => r.qty > 0);
        const main = total - others.reduce((sum, r) => sum + r.qty, 0);
        places.set(skuId, [
          { rowId: null, warehouseId: null, qty: Math.max(0, main) },
          ...others.map(r => ({ rowId: r.id, warehouseId: r.warehouseId, qty: r.qty })),
        ]);
      }
      const delta = new Map<string, number>();
      const placed = new Map<string, number>();
      const answers = wants.map(({ skuId, qty }) => {
        const from = places.get(skuId) ?? [];
        const single = from.find(p => p.qty >= qty);
        const taken: Taken[] = [];
        let left = qty;
        for (const place of single ? [single] : from) {
          const n = Math.min(left, place.qty);
          if (n <= 0) continue;
          place.qty -= n;
          left -= n;
          taken.push({ warehouseId: place.warehouseId, qty: n });
          delta.set(skuId, (delta.get(skuId) ?? 0) - n);
          if (place.rowId) placed.set(place.rowId, (placed.get(place.rowId) ?? 0) - n);
        }
        return taken;
      });
      await this.add(this.skus, 'stock', delta);
      await this.add(this.placed, 'qty', placed);
      this.announce(businessId, delta);
      return answers;
    });
  }

  /** Puts pieces back where they came from; a warehouse deleted since then gives them to the main one. */
  async giveBack(businessId: string, back: { skuId: string; taken: Taken[] }[]): Promise<void> {
    if (!back.some(b => b.taken.length)) return;
    await this.queue.run(businessId, async () => {
      const { stock, rows } = await this.load(businessId, [...new Set(back.map(b => b.skuId))]);
      const known = new Set(
        (await this.warehouses.find({ where: { businessId }, select: { id: true } })).map(w => w.id),
      );
      const delta = new Map<string, number>();
      const placed = new Map<string, number>();
      for (const { skuId, taken } of back) {
        if (!stock.has(skuId)) continue; // deleted from the catalog
        for (const { warehouseId, qty } of taken) {
          delta.set(skuId, (delta.get(skuId) ?? 0) + qty);
          if (!warehouseId || !known.has(warehouseId)) continue;
          const own = rows.get(skuId) ?? [];
          const row = own.find(r => r.warehouseId === warehouseId);
          if (row) placed.set(row.id, (placed.get(row.id) ?? 0) + qty);
          else {
            const id = (await this.placed.insert({ businessId, warehouseId, skuId, qty })).identifiers[0].id as string;
            rows.set(skuId, [...own, { id, businessId, warehouseId, skuId, qty } as SellerWarehouseStock]);
          }
        }
      }
      await this.add(this.skus, 'stock', delta);
      await this.add(this.placed, 'qty', placed);
      this.announce(businessId, delta);
    });
  }

  /** Its pieces are in the main warehouse afterwards: the total of each SKU stays the same. */
  async removeWarehouse(businessId: string, id: string): Promise<{ movedToMain: number }> {
    return this.queue.run(businessId, async () => {
      if (!(await this.warehouses.existsBy({ id, businessId }))) throw new NotFoundException('Warehouse not found');
      const there = { businessId, warehouseId: id };
      const movedToMain = Number((await this.placed.sum('qty', there)) ?? 0);
      await this.placed.delete(there);
      await this.warehouses.delete({ id, businessId });
      return { movedToMain };
    });
  }

  private async load(businessId: string, skuIds: string[]) {
    const stock = new Map<string, number>();
    const rows = new Map<string, SellerWarehouseStock[]>();
    for (let i = 0; i < skuIds.length; i += CHUNK) {
      const ids = In(skuIds.slice(i, i + CHUNK));
      for (const s of await this.skus.find({ where: { businessId, id: ids }, select: { id: true, stock: true } }))
        stock.set(s.id, s.stock);
      for (const row of await this.placed.find({ where: { businessId, skuId: ids } })) {
        const own = rows.get(row.skuId);
        if (own) own.push(row);
        else rows.set(row.skuId, [row]);
      }
    }
    return { stock, rows };
  }

  /** Adds, not sets, in few statements: thousands of orders can arrive together. */
  private async add<T extends SellerSku | SellerWarehouseStock>(
    repo: Repository<T>,
    column: 'stock' | 'qty',
    delta: Map<string, number>,
  ): Promise<void> {
    const changes = [...delta].filter(([, n]) => n);
    const name = repo.manager.connection.driver.escape(column);
    for (let i = 0; i < changes.length; i += CHUNK) {
      const part = changes.slice(i, i + CHUNK);
      const cases = part.map((_, n) => `WHEN :id${n} THEN CAST(:n${n} AS integer)`).join(' ');
      await repo
        .createQueryBuilder()
        .update()
        .set({ [column]: () => `${name} + CASE id ${cases} ELSE 0 END` } as never)
        .where('id IN (:...ids)', { ids: part.map(([id]) => id) })
        .setParameters(
          Object.fromEntries<string | number>(
            part.flatMap(([id, n], at) => [
              [`id${at}`, id],
              [`n${at}`, n],
            ]),
          ),
        )
        .execute();
    }
  }

  private announce(businessId: string, delta: Map<string, number>): void {
    const skuIds = [...delta].filter(([, n]) => n).map(([id]) => id);
    if (skuIds.length) this.changed.next({ businessId, skuIds });
  }
}
