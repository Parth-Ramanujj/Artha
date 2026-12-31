import { PROSPECT_MERGED } from './do-not-contact';
import type { SalesActivity } from './entities/sales-agent.entity';

/** Activity entry that remembers how many found businesses were deleted: the lead limits still count them. */
export const LEADS_DELETED = 'leads_deleted';

/**
 * Activity entry for what a search or lookup used: { leads, calls }. `leads` is only what the saved businesses do
 * not show (a lookup, or a paid search that found nothing new); `calls` are requests to paid map providers.
 */
export const SEARCH_USAGE = 'search_usage';

/** Entries kept for counting or looking up only, not work to show in an activity list. */
export const COUNTERS = [LEADS_DELETED, SEARCH_USAGE, PROSPECT_MERGED];

const DAY_MS = 86_400_000;
/** Leads are counted per Indian calendar day: IST is UTC+5:30 all year. */
const IST_OFFSET_MS = 330 * 60_000;
export const startOfIstDay = (now: Date) =>
  new Date(Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS);

/** Sum of one number over usage entries. */
export const usageSum = (entries: Array<Pick<SalesActivity, 'details'>>, key: 'leads' | 'calls') =>
  entries.reduce((sum, e) => sum + (Number(e.details?.[key]) || 0), 0);

/** Half an hour, so a slot never crosses midnight in India. */
const SLOT_MS = 30 * 60_000;

/** How many leads were found in each half hour, by the start of that half hour. */
export function countBySlot(foundAt: Date[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const at of foundAt) {
    const slot = new Date(Math.floor(at.getTime() / SLOT_MS) * SLOT_MS).toISOString();
    counts[slot] = (counts[slot] ?? 0) + 1;
  }
  return counts;
}

/** Deleted leads that were found since `since`. */
export function deletedSince(entries: Array<Pick<SalesActivity, 'details'>>, since: Date): number {
  return entries
    .flatMap(e => Object.entries(e.details.counts as Record<string, number>))
    .filter(([slot]) => Date.parse(slot) + SLOT_MS > since.getTime())
    .reduce((sum, [, n]) => sum + n, 0);
}
