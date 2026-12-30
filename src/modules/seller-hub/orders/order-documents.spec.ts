import { amountInWords } from './order-documents';

it('writes an amount in Indian words', () => {
  expect([0, 100, 118_000, 12_345_650, 210_000_000_005, 1900, 9900_00].map(amountInWords)).toEqual([
    'Zero Rupees Only',
    'One Rupee Only',
    'One Thousand One Hundred Eighty Rupees Only',
    'One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees and Fifty Paise Only',
    'Two Hundred Ten Crore Rupees and Five Paise Only',
    'Nineteen Rupees Only',
    'Nine Thousand Nine Hundred Rupees Only',
  ]);
});
