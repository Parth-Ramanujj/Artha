import type { OrderStatus } from '../entities/seller-order.entity';

/** An order as it comes from a marketplace's API or file, before it is matched with the catalog. */
export interface IncomingOrder {
  /** The marketplace's own number, at most 80 characters. */
  orderId: string;
  /** null: in words we do not know; then a new order is `new`, and a known one keeps its status. */
  status: OrderStatus | null;
  rawStatus?: string | null;
  orderedAt: Date;
  /** Left out: from the dispatch hours of the marketplace. */
  dispatchBy?: Date | null;
  buyerName?: string | null;
  buyerState?: string | null;
  buyerPincode?: string | null;
  awb?: string | null;
  courier?: string | null;
  items: {
    sku: string;
    name?: string | null;
    qty: number;
    /** For one piece, GST included. */
    pricePaise: number;
  }[];
}

export interface IngestResult {
  /** Orders seen for the first time. */
  created: number;
  /** Known orders where something changed. */
  updated: number;
  /** SKU codes that are not in the catalog; their orders are kept, without stock and profit. */
  unknownSkus: string[];
}
