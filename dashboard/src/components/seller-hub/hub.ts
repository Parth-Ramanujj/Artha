import { createContext, useCallback, useContext } from 'react';
import { useSearchParams } from 'react-router-dom';
import { request } from '../../services/api';
import type { SellerPlatform } from '../../types/sellerHub';

/** The parts of the Seller Hub a role opens or not: SELLER_AREAS of the API. */
export type SellerArea =
  | 'overview'
  | 'catalog'
  | 'listings'
  | 'stock'
  | 'pricing'
  | 'orders'
  | 'payments'
  | 'connections'
  | 'onboarding'
  | 'papers'
  | 'team';
export type SellerRole = 'owner' | 'manager' | 'catalog' | 'warehouse' | 'accountant';

/** Every tab, in the order of the page, with the area that opens it. The id is what `?tab=` holds. */
export const TAB_AREA = {
  overview: 'overview',
  catalog: 'catalog',
  photos: 'catalog',
  stock: 'stock',
  listings: 'listings',
  orders: 'orders',
  returns: 'orders',
  pricing: 'pricing',
  payments: 'payments',
  analytics: 'payments',
  connections: 'connections',
  onboarding: 'onboarding',
  profile: 'papers',
  documents: 'papers',
  marketplaces: 'onboarding',
  team: 'team',
} as const satisfies Record<string, SellerArea>;
export type HubTab = keyof typeof TAB_AREA;

export interface Hub {
  role: SellerRole;
  can: (area: SellerArea) => boolean;
  /** The marketplaces that are shown, in order. */
  platforms: SellerPlatform[];
  platformName: (id: string) => string;
  /**
   * Opens a tab, with its filters: `open('orders?sla=breached')`, as the links of alerts are written.
   * useUnsavedWarning() in a tab asks first when something there is not saved.
   */
  open: (link: string) => void;
}

export const HubContext = createContext<Hub | null>(null);

export function useHub(): Hub {
  const hub = useContext(HubContext);
  if (!hub) throw new Error('useHub is for the tabs of the Seller Hub');
  return hub;
}

/** The filters of the open tab, kept in the address so that a link and a reload show the same. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    /** An empty value takes the filter away. Another filter starts at page 1 again. */
    (patch: Record<string, string | number | null>) =>
      setParams(
        old => {
          const next = new URLSearchParams(old);
          if (!('page' in patch)) next.delete('page');
          for (const [key, value] of Object.entries(patch))
            if (value === null || value === '') next.delete(key);
            else next.set(key, String(value));
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return { get: (key: string) => params.get(key) ?? '', page: Math.max(1, Number(params.get('page')) || 1), set };
}

/** The filters as `?a=b`, without the empty ones. */
export function query(values: Record<string, string | number | boolean | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  const text = params.toString();
  return text && `?${text}`;
}

export const myRole = () => request<{ role: SellerRole; areas: SellerArea[] }>('/seller-hub/team/me');
export const ME = ['seller-hub', 'team', 'me'];
