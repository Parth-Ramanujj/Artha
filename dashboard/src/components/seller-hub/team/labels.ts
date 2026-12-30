import type { SellerArea, SellerRole } from '../hub';

export const ROLE_LABEL: Record<SellerRole, string> = {
  owner: 'Owner',
  manager: 'Manager',
  catalog: 'Catalog staff',
  warehouse: 'Warehouse',
  accountant: 'Accountant',
};

export const AREA_LABEL: Record<SellerArea, string> = {
  overview: 'Overview',
  catalog: 'Catalog and photos',
  listings: 'Listings',
  stock: 'Stock',
  pricing: 'Prices',
  orders: 'Orders and returns',
  payments: 'Payments and analytics',
  connections: 'Connections',
  onboarding: 'Onboarding and marketplaces',
  papers: 'Business details and documents',
  team: 'Team',
};

const AREAS = Object.keys(AREA_LABEL) as SellerArea[];

/** The same as ROLE_AREAS of the API; roles.test.ts compares them. */
export const ROLE_AREAS: Record<SellerRole, readonly SellerArea[]> = {
  owner: AREAS,
  manager: AREAS.filter(a => a !== 'team'),
  catalog: ['overview', 'catalog', 'listings', 'stock'],
  warehouse: ['overview', 'stock', 'orders'],
  accountant: ['overview', 'pricing', 'orders', 'payments', 'onboarding', 'papers'],
};
