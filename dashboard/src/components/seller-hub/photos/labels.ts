import type { PhotoState } from './types';

/** The filters of the tab; the empty one shows every product. */
export const FILTER_LABEL: Record<PhotoState | '', string> = {
  '': 'All',
  ok: 'Fine',
  problems: 'With problems',
  none: 'Without photo',
};
