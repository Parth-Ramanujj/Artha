import { request, requestBlob } from '../../../../services/api';
import { query } from '../../hub';
import type {
  CatalogField,
  CopyResult,
  CreateProduct,
  FormProduct,
  ImportPreview,
  ImportResult,
  UpdateProduct,
  Version,
} from './types';

const PRODUCTS = '/seller-hub/products';
const post = <T>(path: string, body?: object) =>
  request<T>(`${PRODUCTS}${path}`, { method: 'POST', body: body && JSON.stringify(body) });

const withFile = (file: File, more: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(more)) form.append(name, value);
  form.append('file', file);
  return form;
};

/** The queries of one product's window, of the import and of the first products. */
export const FORM = ['seller-hub', 'catalog', 'form'];

export const formApi = {
  fields: () => request<{ items: CatalogField[] }>(`${PRODUCTS}/fields`),
  categories: () => request<{ categories: string[] }>(`${PRODUCTS}?limit=1`),
  get: (id: string) => request<FormProduct>(`${PRODUCTS}/${id}`),
  create: (body: CreateProduct) => post<FormProduct>('', body),
  update: (id: string, body: UpdateProduct) =>
    request<FormProduct>(`${PRODUCTS}/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => request<void>(`${PRODUCTS}/${id}`, { method: 'DELETE' }),
  archive: (id: string) => post<FormProduct>(`/${id}/archive`),
  bringBack: (id: string) => post<FormProduct>(`/${id}/restore-archived`),
  versions: (id: string) => request<{ items: Version[] }>(`${PRODUCTS}/${id}/versions`),
  restore: (id: string, versionId: string) => post<FormProduct>(`/${id}/versions/${versionId}/restore`),

  export: () => requestBlob(`${PRODUCTS}/export.csv`),
  preview: (file: File) =>
    request<ImportPreview>(`${PRODUCTS}/import/preview`, { method: 'POST', body: withFile(file) }),
  import: (file: File, columns: (string | null)[], create: boolean) =>
    request<ImportResult>(`${PRODUCTS}/import${query({ create })}`, {
      method: 'POST',
      body: withFile(file, { columns: JSON.stringify(columns) }),
    }),

  copy: (from: 'shopify' | 'whatsapp', sessionId?: string) => post<CopyResult>('/copy', { from, sessionId }),
  /** `updateExisting`: products copied before get the name, text and price of Shopify again. */
  copyAgain: (updateExisting: boolean) => post<CopyResult>('/copy', { from: 'shopify', updateExisting }),
  addExamples: () => post<{ added: number }>('/examples'),
  removeExamples: () => request<{ removed: number; kept: number }>(`${PRODUCTS}/examples`, { method: 'DELETE' }),
  /** How many products have a SKU like the ones of the examples. */
  examples: () => request<{ total: number }>(`${PRODUCTS}?search=DEMO-&limit=1`),
};
