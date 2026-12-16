import { In, Not } from 'typeorm';
import type { BusinessService } from './business.service';

/**
 * A `where` part that leaves out deactivated businesses, for background jobs: the API key check that stops them
 * on every route never runs there.
 */
export async function notSuspended(businesses: Pick<BusinessService, 'suspendedIds'> | undefined) {
  const ids = (await businesses?.suspendedIds()) ?? [];
  return ids.length ? { businessId: Not(In(ids)) } : {};
}
