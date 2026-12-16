import { Repository } from 'typeorm';
import type { SalesActivity, SalesProspect } from './entities/sales-agent.entity';
import { digitsOnly } from './sales-rules';

/** Activity entry that keeps an opted-out person's phone and email after their prospect is deleted. */
export const KEPT_OPT_OUT = 'do_not_contact';

type Reachable = Partial<Pick<SalesProspect, 'phone' | 'email'>>;

/** Tells whether someone asked this business not to message them: as any of its prospects, or as a deleted one. */
export async function loadDoNotContact(
  prospects: Repository<SalesProspect>,
  activity: Repository<SalesActivity>,
  businessId: string,
): Promise<(person: Reachable) => boolean> {
  const [optedOut, kept] = await Promise.all([
    prospects.find({ where: { businessId, status: 'opted_out' } }),
    activity.find({ where: { businessId, type: KEPT_OPT_OUT } }),
  ]);
  const keys = (p: Reachable) => [digitsOnly(p.phone ?? ''), (p.email ?? '').trim().toLowerCase()].filter(Boolean);
  const listed = new Set([...optedOut, ...kept.map(a => a.details as Reachable)].flatMap(keys));
  return person => keys(person).some(k => listed.has(k));
}
