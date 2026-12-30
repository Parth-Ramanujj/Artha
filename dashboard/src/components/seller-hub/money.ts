/** What a person typed as rupees, in paise. null: empty. NaN: not an amount. "1,180.50" → 118050. */
export function paiseOf(text: string): number | null {
  const plain = text.replace(/[₹,\s]/g, '');
  if (!plain) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(plain)) return NaN;
  const [whole, part = ''] = plain.split('.');
  return Number(whole) * 100 + Number(part.padEnd(2, '0')); // not × 100: 1.15 × 100 is 114.99999999999999
}

/** Paise as text for an input: 118050 → "1180.50", 118000 → "1180". */
export const rupeesText = (paise: number | null) =>
  paise === null || Number.isNaN(paise) ? '' : paise % 100 ? (paise / 100).toFixed(2) : String(paise / 100);
