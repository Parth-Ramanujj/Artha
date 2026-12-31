import { createHash } from 'crypto';
import { FindOptionsWhere, In, Not, Repository } from 'typeorm';
import type { SalesActivity, SalesOutboxItem, SalesProspect } from './entities/sales-agent.entity';
import { digitsOnly } from './sales-rules';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';

/**
 * Activity entry that keeps the "stop" of a person whose prospect was deleted. It holds only fingerprints of their
 * phone and email (`keys`), since the owner may have deleted them on request; older entries hold both in plain.
 */
export const KEPT_OPT_OUT = 'do_not_contact';

type Reachable = Partial<Pick<SalesProspect, 'phone' | 'email'>>;

const contactsOf = (p: Reachable) => [digitsOnly(p.phone ?? ''), (p.email ?? '').trim().toLowerCase()].filter(Boolean);
const fingerprint = (businessId: string, contact: string) =>
  createHash('sha256').update(`${businessId}:${contact}`).digest('hex');
export const fingerprintsOf = (businessId: string, p: Reachable) => contactsOf(p).map(c => fingerprint(businessId, c));

/** Finds every prospect of the business that is this person: the same phone or the same email. */
export function samePerson(
  p: Pick<SalesProspect, 'businessId' | 'phone' | 'email'>,
): Array<FindOptionsWhere<SalesProspect>> {
  const { businessId, phone, email } = p;
  return [...(phone ? [{ businessId, phone }] : []), ...(email ? [{ businessId, email }] : [])];
}

/** Adds a prospect; false when the same person was added elsewhere a moment ago. */
export async function saveNewProspect(prospects: Repository<SalesProspect>, prospect: SalesProspect): Promise<boolean> {
  try {
    await prospects.save(prospect);
    return true;
  } catch (err) {
    if (isUniqueConstraintError(err)) return false;
    throw err;
  }
}

/** This person said no: every prospect they are is opted out and nothing queued goes out. False when they all were. */
export async function optOutPerson(
  prospects: Repository<SalesProspect>,
  outbox: Repository<SalesOutboxItem>,
  prospect: SalesProspect,
): Promise<boolean> {
  const same = await prospects.find({ where: [{ id: prospect.id }, ...samePerson(prospect)], select: { id: true } });
  const ids = In(same.map(p => p.id));
  const { affected } = await prospects.update({ id: ids, status: Not('opted_out') }, { status: 'opted_out' });
  await outbox.update(
    { prospectId: ids, status: In(['pending_review', 'approved']) },
    { status: 'cancelled', error: 'this person asked not to be messaged' },
  );
  return !!affected;
}

/** They wrote START: the opt-outs the sales agent holds for this phone end, as the STOP confirmation promises. */
export async function clearDoNotContact(
  prospects: Repository<SalesProspect>,
  activity: Repository<SalesActivity>,
  businessId: string,
  phone: string,
): Promise<void> {
  await prospects.update({ businessId, phone, status: 'opted_out' }, { status: 'replied' });
  const kept = await activity.find({ where: { businessId, type: KEPT_OPT_OUT } });
  const key = fingerprint(businessId, phone);
  for (const { id, details } of kept) {
    if (details.phone === phone || keysIn(details).includes(key)) await activity.delete({ id });
  }
}

/** Activity entry for a deleted prospect whose emails carry an unsubscribe link that must keep working. */
export const EMAILED_AND_DELETED = 'emailed_and_deleted';

/** Activity entry whose id is that of a prospect merged into another one (`prospectId`); `row` is what it held. */
export const PROSPECT_MERGED = 'prospect_merged';

const keysIn = (details: Record<string, unknown>) => (details.keys as string[] | undefined) ?? [];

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
  const listed = new Set([
    ...[...optedOut, ...kept.map(a => a.details as Reachable)].flatMap(p => fingerprintsOf(businessId, p)),
    ...kept.flatMap(a => keysIn(a.details)),
  ]);
  return person => fingerprintsOf(businessId, person).some(k => listed.has(k));
}
