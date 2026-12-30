import type { QueryClient } from '@tanstack/react-query';
import { API_BASE_URL, request, requestBlob, uploadWithProgress } from '../../../services/api';
import type { ImageRules } from '../../../types/sellerHub';
import { query, type HubTab } from '../hub';
import type { Photo, PhotoRow, PhotoState, ProductTexts } from './types';

const product = (id: string) => `/seller-hub/products/${encodeURIComponent(id)}`;

export const photosApi = {
  product: (id: string) => request<ProductTexts>(product(id)),
  /** Why no photo can be uploaded; null: it can. Only the list of products says it. */
  uploadBlockedReason: () =>
    request<{ uploadBlockedReason: string | null }>('/seller-hub/products?limit=1').then(r => r.uploadBlockedReason),
  upload: (id: string, file: File, onProgress: (percent: number) => void) => {
    const form = new FormData();
    form.append('file', file);
    return uploadWithProgress<{ items: Photo[] }>(`${product(id)}/images`, form, onProgress).then(r => r.items);
  },
  addLink: (id: string, url: string) =>
    request<{ items: Photo[] }>(`${product(id)}/images/link`, { method: 'POST', body: JSON.stringify({ url }) }).then(
      r => r.items,
    ),
  /** Every photo of the product, in the new order. A description that is left out stays. */
  arrange: (id: string, images: { id: string; alt?: string | null }[]) =>
    request<{ items: Photo[] }>(`${product(id)}/images`, { method: 'PUT', body: JSON.stringify({ images }) }).then(
      r => r.items,
    ),
  remove: (id: string, imageId: string) =>
    request<{ items: Photo[] }>(`${product(id)}/images/${encodeURIComponent(imageId)}`, { method: 'DELETE' }).then(
      r => r.items,
    ),
  check: (filters: { platformId: string; state: string; search: string; page: number; limit: number }) =>
    request<{ items: PhotoRow[]; total: number; counts: Record<PhotoState | 'all', number>; rules: ImageRules }>(
      `/seller-hub/assist/photos${query(filters)}`,
    ),
  zip: (platformId: string, productIds: string[]) =>
    requestBlob(
      `/seller-hub/assist/photos/${encodeURIComponent(platformId)}/zip${query({ productIds: productIds.join(',') })}`,
    ),
};

/** The address of a photo for <img>: the API can be on another host than this page. */
export const photoSrc = (link: string | null) =>
  link?.startsWith('/api/') ? API_BASE_URL + link.slice('/api'.length) : (link ?? undefined);

/** Loads these parts again after a change that they show. */
export const refresh = (qc: QueryClient, ...areas: (HubTab | 'alerts')[]) =>
  Promise.all(areas.map(area => qc.invalidateQueries({ queryKey: ['seller-hub', area] })));
