import type { FeeKind, FeeRule, Zone } from '../../../types/sellerHub';

/** All money in paise. */
export interface PricingSettings {
  targetMarginPct: number;
  minMarginPct: number;
  roundTo9: boolean;
  zone: Zone;
  tcsPct: number;
  tdsPct: number;
  claimFeeGst: boolean;
  tolerancePaise: number;
  /** Marketplace id: its price as a multiple of the catalog price. 1 is not in the list. */
  multipliers: Record<string, number>;
}

export type MissingForPrice = 'commission' | 'shipping' | 'gst';

/** One piece sold at one price on one marketplace. */
export interface Payout {
  pricePaise: number;
  priceWithoutGst: number;
  fees: { kind: FeeKind; paise: number; rule: FeeRule }[];
  feesTotal: number;
  feeGst: number;
  tcs: number;
  tds: number;
  payout: number;
  /** null without a cost price. */
  profit: number | null;
  marginPct: number | null;
  /** Not empty: payout and profit are too high. */
  missing: MissingForPrice[];
}

export interface Suggestion {
  pricePaise: number;
  marginPct: number;
  /** Even the MRP does not reach the target margin, so this is the MRP. */
  capped: boolean;
  belowMin: boolean;
}

export interface PriceCell {
  platformId: string;
  pricePaise: number | null;
  /** For this marketplace only, not from the catalog. */
  ownPrice: boolean;
  payout: Payout | null;
  suggestion: Suggestion | null;
}

export interface PriceRow {
  skuId: string;
  /** Not sent by the server yet. */
  productId: string;
  sku: string;
  name: string;
  color: string | null;
  size: string | null;
  mrpPaise: number | null;
  pricePaise: number | null;
  costPaise: number | null;
  gstRate: number | null;
  best: string | null;
  cells: PriceCell[];
}

export interface PriceTable {
  platforms: { id: string; name: string }[];
  items: PriceRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ApplyPrice {
  skuId: string;
  platformId: string;
  /** null: the catalog price again. */
  pricePaise: number | null;
}

export interface ApplyResult {
  saved: number;
  refused: { skuId: string; platformId: string; reason: string }[];
}
