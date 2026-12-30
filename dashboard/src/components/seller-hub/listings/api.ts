import type { Mt } from '../../../i18n/plainMt';
import { request, requestBlob } from '../../../services/api';
import { query } from '../hub';
import type {
  FileFormat,
  ListingMatrix,
  ListingPreview,
  ListingRow,
  ListingState,
  ListingStatus,
  ListingSummary,
  Mapping,
  MarketplaceAnswer,
  SaveListing,
  SaveMapping,
  TemplateColumns,
} from './types';

export const LISTINGS = ['seller-hub', 'listings'];
const BASE = '/seller-hub/listings';

/** The upload of one file; one the server would refuse for its size is not sent at all. */
function upload(file: File, mt: Mt): RequestInit {
  if (file.size > 5 * 1024 * 1024) throw new Error(mt('The file is over 5 MB.'));
  const body = new FormData();
  body.append('file', file);
  return { method: 'POST', body };
}

export const listingsApi = {
  summary: () => request<ListingSummary>(`${BASE}/summary`),
  matrix: (values: { search: string; page: number }) => request<ListingMatrix>(`${BASE}/matrix${query(values)}`),
  preview: (values: { platformId: string; search: string; state: ListingState | ''; page: number }) =>
    request<ListingPreview>(`${BASE}/preview${query(values)}`),
  save: (platformId: string, skuId: string, changes: SaveListing) =>
    request<ListingRow>(`${BASE}/${platformId}/${skuId}`, { method: 'PUT', body: JSON.stringify(changes) }),
  saveStatus: (platformId: string, skuIds: string[], status: ListingStatus) =>
    request<{ changed: number }>(`${BASE}/status`, {
      method: 'POST',
      body: JSON.stringify({ platformId, skuIds, status }),
    }),
  file: (platformId: string, format: FileFormat, live: boolean) =>
    requestBlob(`${BASE}/${platformId}/file${query({ format, live })}`),
  fill: async (platformId: string, file: File, live: boolean, mt: Mt) =>
    requestBlob(`${BASE}/${platformId}/fill${query({ live })}`, upload(file, mt)),
  stockFile: (platformId: string, format: FileFormat) =>
    requestBlob(`${BASE}/${platformId}/stock-file${query({ format })}`),
  readAnswer: async (platformId: string, file: File, mt: Mt) =>
    request<MarketplaceAnswer>(`${BASE}/${platformId}/result`, upload(file, mt)),
  mapping: (platformId: string) => request<Mapping>(`${BASE}/mapping/${platformId}`),
  saveMapping: (platformId: string, mapping: SaveMapping) =>
    request<Mapping>(`${BASE}/mapping/${platformId}`, { method: 'PUT', body: JSON.stringify(mapping) }),
  readTemplate: async (platformId: string, file: File, mt: Mt) =>
    request<TemplateColumns>(`${BASE}/mapping/${platformId}/template`, upload(file, mt)),
  /** Only to show what the catalog has where this marketplace has its own title or price. */
  product: (productId: string) =>
    request<{ name: string; title: string | null; skus: { id: string; pricePaise: number | null }[] }>(
      `/seller-hub/products/${productId}`,
    ),
};
