import { plainMt, type Mt } from '../i18n/plainMt.ts';

/**
 * Approximate price Meta charges per delivered template message to an Indian (+91) number, in INR.
 * shortcut: Meta's India rates from 1 October 2026 as reported in the press, not yet checked on Meta's rate card;
 * the same numbers as message-cost-rules.ts on the server. Meta changes rates —
 * update here, or read them from Meta's pricing API, if the numbers drift.
 */
export const INDIA_TEMPLATE_RATES_INR: Record<string, number> = {
  MARKETING: 0.8631,
  UTILITY: 0.115,
  AUTHENTICATION: 0.115,
};

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Price per message and, when recipients are known, the campaign total. */
export function templatePrice(
  category: string,
  recipients = 0,
  mt: Mt = plainMt,
): { perMessage: string; total?: string; free: string } {
  const rate = INDIA_TEMPLATE_RATES_INR[category.toUpperCase()] ?? INDIA_TEMPLATE_RATES_INR.MARKETING;
  // Since 1 Oct 2026 every template is charged inside the 24h window; only a Click-to-WhatsApp ad window is free.
  const free = mt(
    'Charged even inside the 24-hour window (free only for people who came from a Click-to-WhatsApp ad).',
  );
  return {
    perMessage: mt('≈ {{price}} / message', { price: inr(rate) }),
    ...(recipients > 0
      ? { total: mt('≈ {{price}} for {{n}} people', { price: inr(rate * recipients), n: recipients }) }
      : {}),
    free,
  };
}
