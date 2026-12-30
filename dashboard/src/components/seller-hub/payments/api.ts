import { request } from '../../../services/api';
import { query } from '../hub';
import type { PaymentFilePreview, PaymentImport, SettlementList } from './types';

export const PAYMENTS = ['seller-hub', 'payments'];

const upload = <T>(path: string, fields: Record<string, string | File>) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  return request<T>(`/seller-hub/orders/settlements${path}`, { method: 'POST', body });
};

export const paymentsApi = {
  list: (filters: Record<string, string | number>) =>
    request<SettlementList>(`/seller-hub/orders/settlements${query(filters)}`),
  previewFile: (file: File) => upload<PaymentFilePreview>('/import/preview', { file }),
  importFile: (file: File, platformId: string, columns: object) =>
    upload<PaymentImport>('/import', { file, platformId, columns: JSON.stringify(columns) }),
};
