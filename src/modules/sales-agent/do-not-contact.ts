import { Repository } from 'typeorm';
import type { SalesActivity, SalesProspect } from './entities/sales-agent.entity';
import { digitsOnly } from './sales-rules';

/** Activity entry that keeps an opted-out person's phone and email after their prospect is deleted. */
export const KEPT_OPT_OUT = 'do_not_contact';

/** They wrote START: the opt-outs the sales agent holds for this phone end, as the STOP confirmation promises. */
export async function clearDoNotContact(
  prospects: Repository<SalesProspect>,
  activity: Repository<SalesActivity>,
  businessId: string,
  phone: string,
): Promise<void> {
  await prospects.update({ businessId, phone, status: 'opted_out' }, { status: 'replied' });
  const kept = await activity.find({ where: { businessId, type: KEPT_OPT_OUT } });
  for (const a of kept.filter(k => (k.details as Reachable).phone === phone)) await activity.delete({ id: a.id });
}

/** Activity entry for a deleted prospect whose emails carry an unsubscribe link that must keep working. */
export const EMAILED_AND_DELETED = 'emailed_and_deleted';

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
