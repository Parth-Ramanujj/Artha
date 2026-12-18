/**
 * The most requests to paid map providers one search may make, all its words, cells and sources together. They run
 * on the platform's shared keys, so it also holds for a business without a plan limit.
 * The widest search with default settings (every source, 300 businesses, similar words) needs up to 54 requests for
 * each of at most 9 words, about 490; a 10 km grid of 5 km cells on Google alone up to 351.
 */
export const MAX_PAID_CALLS_PER_SEARCH = 500;
/** The same for one business and one day (IST): three of the widest searches, or over a thousand lookups. */
export const MAX_PAID_CALLS_PER_DAY = 1500;
/** Apify and Outscraper bill each result, not each request: every 20 (a page elsewhere) count as one request. */
export const RESULTS_PER_CALL = 20;

/** What one search or lookup used of the paid providers. */
export interface PaidCalls {
  calls: number;
  /** Shared by everything the business runs that day. */
  today: { day: number; calls: number };
  /** A provider gave an answer: one that is down or out of quota costs the customer nothing. */
  answered: boolean;
  /** New businesses saved. */
  added: number;
  /** The search ended: a request it left behind asks for no further page. */
  closed: boolean;
}

export function callsLeft(paid: PaidCalls): number {
  if (paid.closed) return 0;
  return Math.max(0, Math.min(MAX_PAID_CALLS_PER_SEARCH - paid.calls, MAX_PAID_CALLS_PER_DAY - paid.today.calls));
}

/** What the user reads when there are no calls left. */
export function ceilingNotice(paid: PaidCalls): string {
  return paid.today.calls >= MAX_PAID_CALLS_PER_DAY
    ? `Stopped: today's ${MAX_PAID_CALLS_PER_DAY} paid map requests for this business are used up. ` +
        'What was found is kept. Search again after midnight (IST), or use OpenStreetMap, which is free.'
    : `Stopped: one search may make ${MAX_PAID_CALLS_PER_SEARCH} paid map requests. ` +
        'What was found is kept. Search a smaller area to find the rest.';
}
