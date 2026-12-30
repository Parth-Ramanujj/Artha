import type { FeeKind, SellerPlatform } from '../../../types/sellerHub';
import { rupees } from '../../../utils/walletFormat.ts';
import type { MissingForPrice, PriceCell, PriceRow } from './types';

const minus = (value: number) => (value < 0 ? '−' : '');

/** "−₹12.00". rupees() alone writes "₹-12.00". */
export const signed = (paise: number) => `${minus(paise)}${rupees(Math.abs(paise))}`;

export const percent = (value: number) =>
  `${minus(value)}${Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;

const KIND: Record<Exclude<MissingForPrice, 'gst'>, FeeKind> = { commission: 'referral', shipping: 'shipping' };

/** Which fees Artha has no rule for at all, and which have rules that do not fit this product. */
export function whyMissing(missing: MissingForPrice[], platform: Pick<SellerPlatform, 'feeRules'>) {
  const fees = missing.filter(m => m !== 'gst');
  const known = (m: keyof typeof KIND) => platform.feeRules.some(r => r.kind === KIND[m]);
  return { unknown: fees.filter(m => !known(m)), noneFits: fees.filter(known) };
}

/** Shown when none are chosen: three whose fees are known, because only those have a profit to compare. */
export function firstPlatforms(platforms: SellerPlatform[]): SellerPlatform[] {
  const known = platforms.filter(p => !whyMissing(['commission', 'shipping'], p).unknown.length);
  return (known.length ? known : platforms).slice(0, 3);
}

/** The suggested price, when it is another one than now. */
export const newPrice = (cell: PriceCell | undefined) =>
  cell?.suggestion && cell.suggestion.pricePaise !== cell.pricePaise ? cell.suggestion : null;

/** What "use the suggested prices" changes on one marketplace. */
export function suggestedChanges(rows: PriceRow[], platformId: string) {
  return rows.flatMap(row => {
    const suggestion = newPrice(row.cells.find(c => c.platformId === platformId));
    return suggestion ? [{ skuId: row.skuId, ...suggestion }] : [];
  });
}
