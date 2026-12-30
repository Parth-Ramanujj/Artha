import type { SellerAddress } from '../../../types/sellerHub';
import type { Step } from './orderRules';

export type OrderStatus = Step | 'cancelled' | 'returned' | 'rto';
export type Sla = 'ok' | 'at_risk' | 'breached';
export type ReturnReason =
  | 'size_fit'
  | 'damaged'
  | 'not_as_described'
  | 'wrong_item'
  | 'changed_mind'
  | 'quality'
  | 'buyer_not_available'
  | 'address_issue'
  | 'refused_at_door'
  | 'other';

export interface OrderItem {
  sku: string;
  /** null: not in the catalog, so its stock was not touched. */
  skuId: string | null;
  name: string;
  qty: number;
  /** For one piece, GST included. */
  pricePaise: number;
  hsn: string | null;
  gstRate: number | null;
  /** null also for a role that may not see it. */
  costPaise: number | null;
  /** Pieces this order holds from our stock. */
  taken: { warehouseId: string | null; qty: number }[];
}

export interface NewReturn {
  kind: 'return' | 'rto';
  reason: ReturnReason;
  condition: 'good' | 'damaged';
  note: string | null;
}

export interface Order {
  id: string;
  platformId: string;
  orderId: string;
  status: OrderStatus;
  /** The status in the marketplace's own words. */
  rawStatus: string | null;
  items: OrderItem[];
  totalPaise: number;
  orderedAt: string;
  dispatchBy: string;
  buyerName: string | null;
  buyerState: string | null;
  buyerPincode: string | null;
  awb: string | null;
  courier: string | null;
  invoiceNo: string | null;
  invoicedAt: string | null;
  returnRecord: (NewReturn & { at: string }) | null;
  /** null: not open any more. */
  sla: Sla | null;
  /** This and the next three are missing for a role without the payments. */
  expectedPayoutPaise?: number | null;
  settledPaise?: number | null;
  settlementState?: 'matched' | 'short' | 'over' | null;
  settlements?: { ref: string; paise: number; on: string | null }[];
}

export interface OrderList {
  items: Order[];
  total: number;
  page: number;
  limit: number;
  counts: { status: Record<OrderStatus, number>; sla: Record<Sla, number> };
}

export interface Buyer {
  buyerName?: string | null;
  buyerState?: string | null;
  buyerPincode?: string | null;
}

export interface NewSale extends Buyer {
  /** The same one again is the same sale: the server does not save it twice. */
  requestId: string;
  items: { sku: string; qty: number; pricePaise: number | null }[];
  orderId?: string;
  orderedAt?: string;
  awb?: string;
  courier?: string;
}

export interface Moved {
  changed: number;
  results: { id: string; orderId: string | null; ok: boolean; error: string | null }[];
}

export type OrderField =
  | 'orderId'
  | 'sku'
  | 'name'
  | 'qty'
  | 'price'
  | 'lineTotal'
  | 'status'
  | 'orderedAt'
  | 'dispatchBy'
  | 'buyerName'
  | 'buyerState'
  | 'buyerPincode'
  | 'awb'
  | 'courier';
/** The position of each field in the file, from 0. */
export type OrderColumns = Partial<Record<OrderField, number>>;

export interface OrderFilePreview {
  headings: string[];
  columns: OrderColumns;
  rows: string[][];
  rowCount: number;
}

export interface OrderImport {
  created: number;
  updated: number;
  unknownSkus: string[];
  linesWithCatalogPrice: number;
  /** The first 100. */
  errors: string[];
  errorCount: number;
}

export type DocumentKind = 'invoice' | 'label' | 'manifest';

interface Tax {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

export interface Invoice {
  id: string;
  orderId: string;
  invoiceNo: string;
  invoicedAt: string;
  seller: PrintedSeller;
  orderedAt: string;
  buyer: { name: string | null; state: string; stateCode: string; pincode: string | null };
  /** CGST and SGST; otherwise IGST. */
  sameState: boolean;
  lines: (Tax & { sku: string; name: string; hsn: string; gstRate: number; qty: number; pricePaise: number })[];
  totals: Tax;
  amountInWords: string;
}

export interface Label {
  id: string;
  orderId: string;
  platformId: string;
  buyer: { name: string | null; state: string | null; pincode: string | null };
  awb: string | null;
  courier: string | null;
  items: { sku: string; name: string; qty: number }[];
}

export interface Manifest {
  courier: string | null;
  orders: {
    id: string;
    orderId: string;
    awb: string | null;
    pincode: string | null;
    state: string | null;
    pieces: number;
  }[];
}

export interface PrintedSeller {
  name: string | null;
  gstin: string | null;
  address: SellerAddress | null;
  state: string | null;
}

export interface PrintedDocuments {
  kind: DocumentKind;
  /** On labels and courier lists; each invoice has its own. */
  seller: PrintedSeller;
  invoices: Invoice[];
  labels: Label[];
  manifests: Manifest[];
  blocked: { id: string; orderId: string; problems: string[] }[];
}

/** `sold` and `returned` are orders, or pieces for a SKU. */
interface Share {
  sold: number;
  returned: number;
  ratePct: number;
}

export interface Returns {
  days: number;
  shipped: number;
  returned: number;
  rto: number;
  ratePct: number;
  /** null: nobody wrote down why. */
  byReason: { reason: ReturnReason | null; orders: number }[];
  bySku: (Share & { sku: string; name: string })[];
  byPlatform: (Share & { platformId: string })[];
}

/** A SKU that can be sold, from the catalog or, without it, from the stock. */
export interface Sellable {
  sku: string;
  name: string;
  color: string | null;
  size: string | null;
  pieces: number;
  /** Not known without the catalog. */
  pricePaise: number | null;
}
