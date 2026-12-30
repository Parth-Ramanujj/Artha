import { request } from '../../../services/api';
import type { FormProduct } from './form/types';
import type { CatalogRow, ProductChange, SaveError } from './types';

const PRODUCTS = '/seller-hub/products';

interface ProductPage {
  items: (FormProduct & { images: unknown[] })[];
  total: number;
}

/** The archived products as rows of the sheet: GET products/rows has only the active ones. */
async function archivedRows(): Promise<CatalogRow[]> {
  const rows: CatalogRow[] = [];
  for (let page = 1, seen = 0; ; page++) {
    const { items, total } = await request<ProductPage>(`${PRODUCTS}?status=archived&limit=500&page=${page}`);
    for (const { skus, images, ...product } of items)
      rows.push(
        ...skus.map(sku => ({ ...product, ...sku, productId: product.id, photos: images.length }) as CatalogRow),
      );
    seen += items.length;
    if (!items.length || seen >= total) return rows;
  }
}

export const sheetApi = {
  rows: async (archived: boolean) =>
    archived ? archivedRows() : (await request<{ items: CatalogRow[] }>(`${PRODUCTS}/rows`)).items,
  /** Each product as a whole or not at all. */
  save: (products: ProductChange[]) =>
    request<{ saved: number; unchanged: number; errors: SaveError[] }>(`${PRODUCTS}/bulk`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'grid', products }),
    }),
  /** Whose saved views these are. The key itself changes with every login. */
  business: async () =>
    (await request<{ businessId: string | null }>('/auth/validate', { method: 'POST' })).businessId ?? 'default',
};
