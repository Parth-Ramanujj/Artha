/** The parts of the Seller Hub that a role opens or not. Every route belongs to exactly one. */
export const SELLER_AREAS = [
  'overview',
  'catalog',
  'listings',
  'stock',
  'pricing',
  'orders',
  'payments',
  'connections',
  'onboarding',
  'papers',
  'team',
] as const;
export type SellerArea = (typeof SELLER_AREAS)[number];

export const SELLER_ROLES = ['owner', 'manager', 'catalog', 'warehouse', 'accountant'] as const;
export type SellerRole = (typeof SELLER_ROLES)[number];

export const ROLE_AREAS: Record<SellerRole, readonly SellerArea[]> = {
  owner: SELLER_AREAS,
  manager: SELLER_AREAS.filter(a => a !== 'team'),
  catalog: ['overview', 'catalog', 'listings', 'stock'],
  warehouse: ['overview', 'stock', 'orders'],
  accountant: ['overview', 'pricing', 'orders', 'payments', 'onboarding', 'papers'],
};
