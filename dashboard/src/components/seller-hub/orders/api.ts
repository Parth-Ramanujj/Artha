import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { request } from '../../../services/api';
import { query } from '../hub';
import type { Step } from './orderRules';
import type {
  Buyer,
  DocumentKind,
  Moved,
  NewReturn,
  NewSale,
  Order,
  OrderColumns,
  OrderFilePreview,
  OrderImport,
  OrderList,
  PrintedDocuments,
  Returns,
  Sellable,
} from './types';

const post = <T>(path: string, body?: object) =>
  request<T>(`/seller-hub/orders${path}`, {
    method: 'POST',
    ...(body && { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });

const form = (values: Record<string, string | Blob>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.append(key, value);
  return data;
};

export const ordersApi = {
  list: (filters: Record<string, string | number>) => request<OrderList>(`/seller-hub/orders${query(filters)}`),
  one: (id: string) => request<Order>(`/seller-hub/orders/${id}`),
  sell: (sale: NewSale) => post<Order>('', sale),
  saveBuyer: (id: string, buyer: Buyer) =>
    request<Order>(`/seller-hub/orders/${id}/buyer`, { method: 'PUT', body: JSON.stringify(buyer) }),
  move: (ids: string[], status: Step, parcel: { awb?: string; courier?: string } = {}) =>
    post<Moved>('/status', { ids, status, ...parcel }),
  cancel: (id: string) => post<Order>(`/${id}/cancel`),
  recordReturn: (id: string, back: NewReturn) => post<Order>(`/${id}/return`, back),
  previewFile: (file: File) => post<OrderFilePreview>('/import/preview', form({ file })),
  importFile: (file: File, platformId: string, columns: OrderColumns, takeStock: boolean) =>
    post<OrderImport>(
      '/import',
      form({ file, platformId, columns: JSON.stringify(columns), takeStock: String(takeStock) }),
    ),
  documents: (ids: string[], kind: DocumentKind) => post<PrintedDocuments>('/documents', { ids, kind }),
  returns: (days: string) => request<Returns>(`/seller-hub/orders/returns${query({ days })}`),
  /** The catalog has the prices; a role without it still has the names in the stock. */
  sellable: async (withPrices: boolean): Promise<Sellable[]> => {
    if (withPrices) {
      const { items } = await request<{ items: (Sellable & { stockTotal: number })[] }>('/seller-hub/products/rows');
      return items.map(i => ({ ...i, pieces: i.stockTotal }));
    }
    const { items } = await request<{ items: (Sellable & { total: number })[] }>('/seller-hub/stock');
    return items.map(i => ({ ...i, pieces: i.total, pricePaise: null }));
  },
};

export const ORDERS = ['seller-hub', 'orders'];

/** Asks again for what a change of orders touches; with `stock` also for what depends on the pieces. */
export function useOrdersChanged() {
  const qc = useQueryClient();
  return useCallback(
    (stock = false) =>
      Promise.all(
        [
          'orders',
          'overview',
          'alerts',
          'payments',
          'analytics',
          ...(stock ? ['stock', 'catalog', 'listings'] : []),
        ].map(area => qc.invalidateQueries({ queryKey: ['seller-hub', area] })),
      ),
    [qc],
  );
}
