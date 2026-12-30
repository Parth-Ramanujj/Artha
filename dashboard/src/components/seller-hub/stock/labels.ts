export type StockIssue = 'low' | 'out';

/** The filters of the tab; the empty one shows every SKU. */
export const ISSUE_LABEL: Record<StockIssue | '', string> = { '': 'All', low: 'Low', out: 'Out of stock' };
