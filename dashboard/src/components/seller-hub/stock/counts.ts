import type { StockIssue } from './labels';
import type { StockItem, StockList } from './types';

/** What was typed, by cell. */
export type Typed = Record<string, string>;
/** The main warehouse is ''. Ids have no space in them. */
export const cellOf = (warehouseId: string, skuId: string) => `${warehouseId} ${skuId}`;

export const piecesIn = (item: StockItem, warehouseId: string) =>
  warehouseId ? (item.byWarehouse[warehouseId] ?? 0) : item.main;

/** "1,200" → 1200; null: not a whole number from 0 to 1 crore, the most the server keeps. */
export function countOf(text: string): number | null {
  const plain = text.replace(/[,\s]/g, '');
  return /^\d{1,8}$/.test(plain) && Number(plain) <= 10_000_000 ? Number(plain) : null;
}

export interface CountChange {
  cell: string;
  text: string;
  warehouseId: string;
  skuId: string;
  qty: number;
}

/** What differs from the stock that was loaded, and the SKUs whose count is not a number. */
export function changesOf(typed: Typed, { warehouses, items }: StockList): { changes: CountChange[]; wrong: string[] } {
  const places = new Set(['', ...warehouses.map(w => w.id)]);
  const cells = Object.entries(typed);
  const bySku = new Map(cells.length ? items.map(i => [i.skuId, i]) : []);
  const changes: CountChange[] = [];
  const wrong = new Set<string>();
  for (const [cell, text] of cells) {
    const [warehouseId, skuId] = cell.split(' ');
    const item = bySku.get(skuId);
    if (!item || !places.has(warehouseId)) continue; // deleted meanwhile
    const qty = countOf(text);
    if (qty === null) wrong.add(item.sku);
    else if (qty !== piecesIn(item, warehouseId)) changes.push({ cell, text, warehouseId, skuId, qty });
  }
  return { changes, wrong: [...wrong] };
}

/** `low` leaves out what is empty: that has its own filter. */
export const issueOf = (item: StockItem): StockIssue | null => (item.total <= 0 ? 'out' : item.low ? 'low' : null);

export const isFound = (item: StockItem, search: string) =>
  `${item.sku}\n${item.name}`.toLowerCase().includes(search.trim().toLowerCase());
