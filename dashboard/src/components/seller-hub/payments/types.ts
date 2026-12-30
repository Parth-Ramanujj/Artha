import type { OrderStatus } from '../orders/types';

export type PaymentState = 'matched' | 'short' | 'over';

/** What one order should have paid, and what came. In paise. */
export interface Settlement {
  id: string;
  platformId: string;
  orderId: string;
  status: OrderStatus;
  orderedAt: string;
  /** null: the fees are not known, or the order was cancelled or came back. */
  expectedPaise: number | null;
  /** null: no payment yet. */
  paidPaise: number | null;
  differencePaise: number | null;
  /** null: not paid yet, or not checked. */
  state: PaymentState | null;
  payments: { ref: string; paise: number; on: string | null }[];
}

export interface SettlementList {
  items: Settlement[];
  total: number;
  page: number;
  limit: number;
  /** Of all orders of the filters, whatever the state asked for. */
  counts: Record<PaymentState | 'unpaid' | 'unchecked', number>;
  totals: { expectedPaise: number; paidPaise: number; differencePaise: number };
}

export type PaymentField = 'orderId' | 'amount' | 'ref' | 'on' | 'type';

export interface PaymentFilePreview {
  headings: string[];
  /** The position of each field in the file, from 0. */
  columns: Partial<Record<PaymentField, number>>;
  /** The first ones. */
  rows: string[][];
  rowCount: number;
}

export interface PaymentImport {
  updated: number;
  unchanged: number;
  states: Record<PaymentState | 'unchecked', number>;
  /** The first 100. */
  unknownOrders: string[];
  unknownCount: number;
  rowsWithoutOrder: number;
  /** The first 100. */
  errors: string[];
  errorCount: number;
}
