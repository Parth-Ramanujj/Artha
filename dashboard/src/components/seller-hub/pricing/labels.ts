import type { MissingForPrice } from './types';

// English texts, shown through mt(). areaLabels.test.ts checks their translations.

export const MISSING_LABEL: Record<MissingForPrice, string> = {
  commission: 'Commission',
  shipping: 'Shipping',
  gst: 'GST %',
};
