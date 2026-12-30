import type { Mt } from '../../i18n/plainMt';
import type { FeeRule } from '../../types/sellerHub';
import { rupees } from '../../utils/walletFormat.ts';
import { FEE_LABEL, ZONE_LABEL } from './labels.ts';

export const isPercentFee = (kind: FeeRule['kind']) => kind === 'referral' || kind === 'collection';

/** "Commission 0% · price below ₹1,000.00 · Fashion": one fee with its limits, in words. */
export function feeText(rule: FeeRule, mt: Mt): string {
  const { minPaise: from, maxPaise: below, minGrams, maxGrams } = rule;
  return [
    `${mt(FEE_LABEL[rule.kind])} ${isPercentFee(rule.kind) ? `${rule.value}%` : rupees(rule.value)}`,
    from && mt('price from {{price}}', { price: rupees(from) }),
    below && mt('price below {{price}}', { price: rupees(below) }),
    rule.category,
    minGrams && mt('from {{grams}} g', { grams: minGrams }),
    maxGrams && mt('below {{grams}} g', { grams: maxGrams }),
    rule.zone && mt(ZONE_LABEL[rule.zone]),
    rule.note,
  ]
    .filter(Boolean)
    .join(' · ');
}
