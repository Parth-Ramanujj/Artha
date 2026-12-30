import { request } from '../../../services/api';
import type { StockList, Warehouse } from './types';

const send = <T>(path: string, method: string, body?: unknown) =>
  request<T>(`/seller-hub/stock${path}`, { method, body: body ? JSON.stringify(body) : undefined });

export const stockApi = {
  list: () => request<StockList>('/seller-hub/stock'),
  /** The pieces counted in one warehouse (null: the main one), at most 5,000 at once. */
  count: (warehouseId: string | null, counts: { skuId: string; qty: number }[]) =>
    send<void>('', 'PUT', { warehouseId, counts }),
  /** Without `id`: a new one. */
  saveWarehouse: (id: string | null, body: Omit<Warehouse, 'id'>) =>
    id ? send<Warehouse>(`/warehouses/${id}`, 'PUT', body) : send<Warehouse>('/warehouses', 'POST', body),
  deleteWarehouse: (id: string) => send<{ movedToMain: number }>(`/warehouses/${id}`, 'DELETE'),
};
