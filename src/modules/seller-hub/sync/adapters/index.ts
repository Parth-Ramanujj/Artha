import type { SellerAdapter } from '../adapter';
import { amazon } from './amazon';
import { etsy } from './etsy';
import { flipkart } from './flipkart';
import { sandbox } from './sandbox';

/** Practice always; a real marketplace only when SELLER_HUB_ADAPTERS names it, because none was tried with a real account. */
export function adaptersOn(): SellerAdapter[] {
  const named = (process.env.SELLER_HUB_ADAPTERS ?? '').split(',').map(n => n.trim().toLowerCase());
  return [sandbox, ...[amazon, flipkart, etsy].filter(a => named.includes(a.id))];
}

export const adapterOf = (id: string): SellerAdapter | undefined => adaptersOn().find(a => a.id === id);
