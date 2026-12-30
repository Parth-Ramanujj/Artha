import { useMutation, useQueryClient } from '@tanstack/react-query';
import { request } from '../../../services/api';
import { query } from '../hub';
import type { ApplyPrice, ApplyResult, PriceTable, PricingSettings } from './types';

export const PRICING = ['seller-hub', 'pricing'];

export const pricingApi = {
  settings: () => request<PricingSettings>('/seller-hub/pricing/settings'),
  saveSettings: (changes: Partial<PricingSettings>) =>
    request<PricingSettings>('/seller-hub/pricing/settings', { method: 'PUT', body: JSON.stringify(changes) }),
  table: (filters: { platformIds: string; search: string; page: number }) =>
    request<PriceTable>(`/seller-hub/pricing/table${query(filters)}`),
  apply: (items: ApplyPrice[]) =>
    request<ApplyResult>('/seller-hub/pricing/apply', { method: 'POST', body: JSON.stringify({ items }) }),
};

/** Runs until the table shows the new prices. */
export function useApplyPrices(onError: (e: Error) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: pricingApi.apply,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['seller-hub', 'listings'] });
      return qc.invalidateQueries({ queryKey: PRICING });
    },
    onError,
  });
}
