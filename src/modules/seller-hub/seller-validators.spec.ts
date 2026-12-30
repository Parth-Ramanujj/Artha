import { isFssai, isGstin, isIfsc, isPan, looksLikeAadhaar } from './seller-validators';

describe('Checks for Indian business numbers', () => {
  it.each<[string, (v: string) => boolean, string, boolean]>([
    ['GSTIN', isGstin, '27AAPFU0939F1ZV', true],
    ['GSTIN', isGstin, '29AAICP2912R1ZR', true],
    ['GSTIN with a wrong check character', isGstin, '27AAPFU0939F1ZO', false],
    ['GSTIN with two swapped digits', isGstin, '27AAPFU0993F1ZV', false],
    ['GSTIN', isGstin, '', false],
    ['GSTIN of 14 characters', isGstin, '27AAPFU0939F1Z', false],
    ['GSTIN in small letters', isGstin, '27aapfu0939f1zv', false],
    ['PAN', isPan, 'AAPFU0939F', true],
    ['PAN of an unknown kind of holder', isPan, 'AAPXU0939F', false],
    ['PAN', isPan, 'AAPFU0939', false],
    ['IFSC', isIfsc, 'HDFC0001234', true],
    ['IFSC without the zero', isIfsc, 'HDFC1001234', false],
    ['FSSAI', isFssai, '10012022000123', true],
    ['FSSAI', isFssai, '30012022000123', false],
    ['FSSAI of 13 digits', isFssai, '1001202200012', false],
    ['Aadhaar', looksLikeAadhaar, '1234 5678 9012', true],
    ['Aadhaar', looksLikeAadhaar, '1234-5678-9012', true],
    ['Aadhaar', looksLikeAadhaar, '123456789012', true],
    ['Aadhaar', looksLikeAadhaar, '1234 5678 901', false],
    ['Aadhaar', looksLikeAadhaar, 'DL 1234 5678 9012', false],
  ])('%s: %p("%s") is %s', (_name, check, value, expected) => {
    expect(check(value)).toBe(expected);
  });
});
