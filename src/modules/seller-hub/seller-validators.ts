import { GSTIN } from '../wa-business/invoice-pdf';

// Format checks only, on text already trimmed and upper-cased. Nothing is looked up at a government or bank service.

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The pattern and the check character, which catches one mistyped or two swapped characters. */
export function isGstin(v: string): boolean {
  if (!GSTIN.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = CHARS.indexOf(v[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === v[14];
}

/** The fourth letter is the kind of holder: P a person, C a company, F a firm and so on. */
export const isPan = (v: string) => /^[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]$/.test(v);

export const isIfsc = (v: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v);

export const isFssai = (v: string) => /^[12]\d{13}$/.test(v);

export const looksLikeAadhaar = (v: string) => /^\d{12}$/.test(v.replace(/[\s-]/g, ''));
