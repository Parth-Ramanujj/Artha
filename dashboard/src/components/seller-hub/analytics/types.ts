import type { MissingForPrice } from '../pricing/types';

/** Money in paise. Cancelled orders are not in it; `revenuePaise` has the returned ones, `returnsPaise` is their part. */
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
  /** Their profit is too high. */
  piecesWithoutFees: number;
}

export interface MarketplaceSums extends Sums {
  platformId: string;
  missing: MissingForPrice[];
}

export interface DaySums {
  /** YYYY-MM-DD */
  day: string;
  orders: number;
  revenuePaise: number;
  profitPaise: number | null;
}

export interface Analytics extends Sums {
  days: number;
  from: string;
  to: string;
  ordersToday: number;
  marketplaces: MarketplaceSums[];
  topSkus: { sku: string; name: string; pieces: number; revenuePaise: number; profitPaise: number | null }[];
  daily: DaySums[];
  liveListings: number;
  stockOuts: number;
  failedSyncs: number;
}
