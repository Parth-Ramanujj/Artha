import type { SalesActivity } from './entities/sales-agent.entity';

/** Activity entry that remembers how many found businesses were deleted: the lead limits still count them. */
export const LEADS_DELETED = 'leads_deleted';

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
