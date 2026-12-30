import { request } from '../../../services/api';
import type { AssistStatus, DraftLanguage, DraftPart, ListingDraft } from './types';

const post = <T>(path: string, body: unknown) =>
  request<T>(`/seller-hub/${path}`, { method: 'POST', body: JSON.stringify(body) });

export const assistApi = {
  status: () => request<AssistStatus>('/seller-hub/assist/status'),
  /** Nothing is saved by it. */
  draft: (body: { productId: string; platformId: string; language: DraftLanguage; notes?: string }) =>
    post<ListingDraft>('assist/draft', body),
  /** One part of the draft. Its version in the history says that it came from the AI. */
  apply: async (productId: string, part: DraftPart, value: string) => {
    const { errors } = await post<{ errors: { message: string }[] }>('products/bulk', {
      reason: 'ai',
      products: [{ productId, fields: { [part]: value } }],
    });
    if (errors.length) throw new Error(errors.map(e => e.message).join(' ')); // the answer itself is 200
  },
};
