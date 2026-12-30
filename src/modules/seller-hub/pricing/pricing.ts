import type { PricingSettings } from '../entities/seller-settings.entity';
import { isPercentFee, type FeeKind, type FeeRule, type Zone } from '../seller-rules';

/** What the calculation needs to know about one piece. */
export interface PricedItem {
  gstRate: number | null;
  costPaise: number | null;
  weightG: number | null;
  category: string | null;
}

/** A marketplace, as far as money goes. */
export interface PricedPlatform {
  id: string;
  feeRules: FeeRule[];
  gstOnFeesPct: number;
}

/** What the seller must fill in before the numbers can be trusted. */
export type MissingForPrice = 'commission' | 'shipping' | 'gst';

export interface FeeLine {
  kind: FeeKind;
  paise: number;
  rule: FeeRule;
}

/** One piece sold at one price on one marketplace. Everything in paise. */
export interface Payout {
  pricePaise: number;
  priceWithoutGst: number;
  fees: FeeLine[];
  feesTotal: number;
  feeGst: number;
  tcs: number;
  tds: number;
  /** What the marketplace pays the seller. */
  payout: number;
  /** null without a cost price. */
  profit: number | null;
  marginPct: number | null;
  /** Not empty: a part is unknown, so this marketplace is never "the best" and gets no suggested price. */
  missing: MissingForPrice[];
}

/** Charged once, or for each listing: not part of a sale. */
const NOT_PER_SALE: readonly FeeKind[] = ['setup', 'listing'];

const within = (value: number | null, from?: number | null, below?: number | null) =>
  (from == null && below == null) || (value !== null && value >= (from ?? 0) && value < (below ?? Infinity));

const limits = (r: FeeRule) =>
  [r.zone, r.minPaise ?? r.maxPaise, r.minGrams ?? r.maxGrams].filter(v => v !== null && v !== undefined).length;

/** The rule of each kind that applies: one with the category first, then the one with more limits, then the first. */
export function matchFees(rules: FeeRule[], item: PricedItem, pricePaise: number, zone: Zone): FeeRule[] {
  const category = item.category?.trim().toLowerCase();
  const chosen = new Map<FeeKind, FeeRule>();
  for (const rule of rules) {
    if (rule.category && rule.category.trim().toLowerCase() !== category) continue;
    if (rule.zone && rule.zone !== zone) continue;
    if (!within(pricePaise, rule.minPaise, rule.maxPaise) || !within(item.weightG, rule.minGrams, rule.maxGrams))
      continue;
    const now = chosen.get(rule.kind);
    const better = !now || (!!rule.category === !!now.category ? limits(rule) > limits(now) : !!rule.category);
    if (better) chosen.set(rule.kind, rule);
  }
  return [...chosen.values()];
}

/** What is left of one sale. The price has GST in it; percentage fees are charged on that price. */
export function payoutOf(
  item: PricedItem,
  pricePaise: number,
  platform: PricedPlatform,
  settings: PricingSettings,
  zone: Zone = settings.zone,
): Payout {
  const rules = matchFees(platform.feeRules, item, pricePaise, zone);
  const fees = rules
    .filter(r => !NOT_PER_SALE.includes(r.kind))
    .map(rule => ({
      kind: rule.kind,
      paise: isPercentFee(rule.kind) ? Math.round((pricePaise * rule.value) / 100) : rule.value,
      rule,
    }));
  const priceWithoutGst = Math.round(pricePaise / (1 + (item.gstRate ?? 0) / 100));
  const feesTotal = fees.reduce((sum, f) => sum + f.paise, 0);
  const feeGst = Math.round((feesTotal * platform.gstOnFeesPct) / 100);
  const tcs = Math.round((priceWithoutGst * settings.tcsPct) / 100);
  const tds = Math.round((pricePaise * settings.tdsPct) / 100);
  const profit =
    item.costPaise === null ? null : priceWithoutGst - feesTotal - (settings.claimFeeGst ? 0 : feeGst) - item.costPaise;
  const missing: MissingForPrice[] = [];
  if (!fees.some(f => f.kind === 'referral')) missing.push('commission');
  if (!fees.some(f => f.kind === 'shipping')) missing.push('shipping');
  if (item.gstRate === null) missing.push('gst');
  return {
    pricePaise,
    priceWithoutGst,
    fees,
    feesTotal,
    feeGst,
    tcs,
    tds,
    payout: pricePaise - feesTotal - feeGst - tcs - tds,
    profit,
    marginPct: profit === null || !priceWithoutGst ? null : (profit / priceWithoutGst) * 100,
    missing,
  };
}

/** Whole rupees, up to the next one that ends in 9; below ₹10 only to the whole rupee. */
export const roundUpTo9 = (rupees: number): number => {
  const whole = Math.ceil(rupees);
  return whole < 10 ? whole : Math.ceil((whole - 9) / 10) * 10 + 9;
};

export interface Suggestion {
  pricePaise: number;
  marginPct: number;
  /** Even the MRP does not reach the target margin, so this is the MRP. */
  capped: boolean;
  /** Under the seller's minimum margin. */
  belowMin: boolean;
}

/** No MRP: look up to this price. */
const HIGHEST_RUPEES = 10_000_000;

/** The lowest price that reaches the target margin; null without a cost price or with a fee missing. */
export function suggestPrice(
  item: PricedItem & { mrpPaise: number | null },
  platform: PricedPlatform,
  settings: PricingSettings,
): Suggestion | null {
  const at = (rupees: number) => payoutOf(item, rupees * 100, platform, settings);
  if (item.costPaise === null || at(1).missing.includes('gst')) return null;
  const highest = item.mrpPaise === null ? HIGHEST_RUPEES : Math.floor(item.mrpPaise / 100);
  if (highest < 1) return null;
  const reaches = (rupees: number) => {
    const p = at(rupees);
    return !p.missing.length && p.marginPct! >= settings.targetMarginPct;
  };
  const answer = (pricePaise: number, capped: boolean): Suggestion | null => {
    const p = payoutOf(item, pricePaise, platform, settings);
    if (p.missing.length) return null;
    return { pricePaise, marginPct: p.marginPct!, capped, belowMin: p.marginPct! < settings.minMarginPct };
  };

  // Between two price limits of the fee rules the margin only rises with the price, so each part can be halved.
  const limits = platform.feeRules.flatMap(r => [r.minPaise, r.maxPaise]).filter((p): p is number => p != null);
  const starts = [...new Set([1, ...limits.map(p => Math.ceil(p / 100))])]
    .filter(p => p >= 1 && p <= highest)
    .sort((a, b) => a - b);
  for (const [i, start] of starts.entries()) {
    let [low, high] = [start, (starts[i + 1] ?? highest + 1) - 1];
    if (!reaches(high)) continue;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (reaches(middle)) high = middle;
      else low = middle + 1;
    }
    // The price that ends in 9 can be in the next part, with a higher fee: then the exact price stays.
    const nice = settings.roundTo9 ? roundUpTo9(low) : low;
    return answer((nice <= highest && reaches(nice) ? nice : low) * 100, false);
  }
  return item.mrpPaise === null ? null : answer(item.mrpPaise, true);
}

/** The price of a SKU on a marketplace: its own, else the catalog price times the marketplace's multiple. */
export function channelPrice(
  sku: { pricePaise: number | null; mrpPaise: number | null },
  platformId: string,
  settings: PricingSettings,
  listing?: { pricePaise: number | null } | null,
): number | null {
  if (listing?.pricePaise != null) return listing.pricePaise;
  const multiple = settings.multipliers[platformId];
  if (sku.pricePaise === null || !multiple || multiple === 1) return sku.pricePaise;
  const exact = Math.round(sku.pricePaise * multiple);
  const price = settings.roundTo9 ? roundUpTo9(exact / 100) * 100 : exact;
  return sku.mrpPaise === null ? price : Math.min(price, sku.mrpPaise);
}
