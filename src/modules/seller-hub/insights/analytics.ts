import type { OrderItem, SellerOrder } from '../entities/seller-order.entity';
import type { PricingSettings } from '../entities/seller-settings.entity';
import type { SellerAddress } from '../entities/seller-profile.entity';
import { OWN_SALES, zoneOf } from '../orders/order-rules';
import { payoutOf, type MissingForPrice, type PricedPlatform } from '../pricing/pricing';

const INDIA_MS = 5.5 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** YYYY-MM-DD in India. Not localDay(): that takes far too long for thousands of orders. */
export const dayOf = (at: Date) => new Date(at.getTime() + INDIA_MS).toISOString().slice(0, 10);

/** The last `days` days in India, today included, and when the first one starts and the last one ends. */
export function lastDays(days: number, now: Date): { days: string[]; from: Date; to: Date } {
  const today = Date.parse(dayOf(now));
  const list = Array.from({ length: days }, (_, i) => new Date(today - (days - 1 - i) * DAY_MS));
  return {
    days: list.map(d => d.toISOString().slice(0, 10)),
    from: new Date(list[0].getTime() - INDIA_MS),
    to: new Date(today + DAY_MS - INDIA_MS - 1),
  };
}

export type AnalysedOrder = Pick<
  SellerOrder,
  'platformId' | 'status' | 'items' | 'totalPaise' | 'orderedAt' | 'returnRecord' | 'buyerState' | 'buyerPincode'
>;

/**
 * Money in paise. Cancelled orders count nowhere. `revenue` has the returned orders in it and `returnsPaise` is their
 * part; fees, GST and cost are of the orders the buyer kept, and cost has the pieces that came back damaged too.
 */
interface Sums {
  orders: number;
  revenuePaise: number;
  returns: number;
  returnsPaise: number;
  feesPaise: number;
  feeGstPaise: number;
  gstPaise: number;
  costPaise: number;
  /** Only of pieces with a cost price; null: there are none. */
  profitPaise: number | null;
  marginPct: number | null;
  pieces: number;
  piecesWithoutCost: number;
  /** Sold where a fee or the GST is not known: their profit is too high. */
  piecesWithoutFees: number;
}

export interface MarketplaceSums extends Sums {
  platformId: string;
  missing: MissingForPrice[];
}

interface Tally extends Omit<MarketplaceSums, 'missing' | 'marginPct'> {
  missing: Set<MissingForPrice>;
  /** The price without GST of the pieces the profit is about. */
  base: number;
}

const tally = (platformId: string): Tally => ({
  platformId,
  orders: 0,
  revenuePaise: 0,
  returns: 0,
  returnsPaise: 0,
  feesPaise: 0,
  feeGstPaise: 0,
  gstPaise: 0,
  costPaise: 0,
  profitPaise: null,
  pieces: 0,
  piecesWithoutCost: 0,
  piecesWithoutFees: 0,
  missing: new Set(),
  base: 0,
});

const finish = ({ base, missing, ...sums }: Tally): MarketplaceSums => ({
  ...sums,
  marginPct: sums.profitPaise === null || !base ? null : (sums.profitPaise / base) * 100,
  missing: [...missing],
});

/** Everything the analytics page shows of the orders, in one pass. */
export function analyse(input: {
  orders: AnalysedOrder[];
  days: string[];
  platforms: PricedPlatform[];
  settings: PricingSettings;
  pickup?: SellerAddress;
  /** SKU id → what was not known when the order came. */
  later: Map<string, { costPaise: number | null; gstRate: number | null }>;
}) {
  const { orders, days, settings, pickup, later } = input;
  const platforms = new Map(input.platforms.map(p => [p.id, p]));
  const total = tally('');
  const marketplaces = new Map<string, Tally>();
  const daily = new Map(
    days.map(day => [day, { day, orders: 0, revenuePaise: 0, profitPaise: null as number | null }]),
  );
  const skus = new Map<
    string,
    {
      sku: string;
      skuId: string | null;
      name: string;
      pieces: number;
      revenuePaise: number;
      profitPaise: number | null;
    }
  >();

  for (const order of orders) {
    const point = daily.get(dayOf(order.orderedAt));
    if (order.status === 'cancelled' || !point) continue;
    let sums = marketplaces.get(order.platformId);
    if (!sums) marketplaces.set(order.platformId, (sums = tally(order.platformId)));
    const all = [sums, total];
    const earn = (paise: number) => {
      for (const s of [...all, point]) s.profitPaise = (s.profitPaise ?? 0) + paise;
    };
    const costOf = (item: OrderItem) =>
      item.costPaise ?? (item.skuId ? (later.get(item.skuId)?.costPaise ?? null) : null);

    point.orders++;
    point.revenuePaise += order.totalPaise;
    for (const s of all) {
      s.orders++;
      s.revenuePaise += order.totalPaise;
    }
    if (order.status === 'returned' || order.status === 'rto') {
      const damaged = order.returnRecord?.condition === 'damaged' ? order.items : [];
      const lost = damaged.reduce((sum, item) => sum + (costOf(item) ?? 0) * item.qty, 0);
      const unknown = damaged.reduce((sum, item) => sum + (costOf(item) === null ? item.qty : 0), 0);
      for (const s of all) {
        s.returns++;
        s.returnsPaise += order.totalPaise;
        s.costPaise += lost;
        s.piecesWithoutCost += unknown;
      }
      if (lost) earn(-lost);
      continue;
    }

    const direct = OWN_SALES.includes(order.platformId); // no marketplace, so no fees
    const platform = platforms.get(order.platformId) ?? { id: order.platformId, feeRules: [], gstOnFeesPct: 0 };
    const zone = zoneOf(pickup, { pincode: order.buyerPincode, state: order.buyerState }, settings.zone);
    for (const item of order.items) {
      const { qty, pricePaise, weightG, category } = item;
      const gstRate = item.gstRate ?? (item.skuId ? (later.get(item.skuId)?.gstRate ?? null) : null);
      const p = payoutOf({ gstRate, costPaise: costOf(item), weightG, category }, pricePaise, platform, settings, zone);
      const missing = direct ? p.missing.filter(m => m === 'gst') : p.missing;
      const profit = p.profit === null ? null : p.profit * qty;
      for (const s of all) {
        s.pieces += qty;
        s.feesPaise += p.feesTotal * qty;
        s.feeGstPaise += p.feeGst * qty;
        s.gstPaise += (pricePaise - p.priceWithoutGst) * qty;
        if (missing.length) s.piecesWithoutFees += qty;
        for (const m of missing) s.missing.add(m);
        if (profit === null) s.piecesWithoutCost += qty;
        else {
          s.costPaise += costOf(item)! * qty;
          s.base += p.priceWithoutGst * qty;
        }
      }
      if (profit !== null) earn(profit);

      let sku = skus.get(item.sku);
      if (!sku)
        skus.set(
          item.sku,
          (sku = { sku: item.sku, skuId: item.skuId, name: item.name, pieces: 0, revenuePaise: 0, profitPaise: null }),
        );
      sku.pieces += qty;
      sku.revenuePaise += pricePaise * qty;
      if (profit !== null) sku.profitPaise = (sku.profitPaise ?? 0) + profit;
    }
  }

  const { platformId: _all, missing: _missing, ...sums } = finish(total);
  return {
    ...sums,
    ordersToday: daily.get(days[days.length - 1])!.orders,
    marketplaces: [...marketplaces.values()].map(finish).sort((a, b) => b.revenuePaise - a.revenuePaise),
    topSkus: [...skus.values()].sort((a, b) => b.revenuePaise - a.revenuePaise).slice(0, 10),
    daily: [...daily.values()],
  };
}
