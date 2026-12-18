import { NotFoundException } from '@nestjs/common';
import { EntityManager, In, Not } from 'typeorm';
import { EMAILED_AND_DELETED, fingerprintsOf, KEPT_OPT_OUT, PROSPECT_MERGED } from './do-not-contact';
import {
  OutboxStatus,
  SalesActivity,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from './entities/sales-agent.entity';

/** Erases the person: the prospect, the chat, every message text and their number on the business that was found. */
export async function eraseProspect(db: EntityManager, businessId: string, id: string): Promise<void> {
  const prospect = await db.getRepository(SalesProspect).findOne({ where: { businessId, id } });
  if (!prospect) throw new NotFoundException('Prospect not found');
  const outbox = db.getRepository(SalesOutboxItem);
  const activity = db.getRepository(SalesActivity);
  const log = (type: string, details: Record<string, unknown>) =>
    activity.save(activity.create({ businessId, type, details }));
  const keys = fingerprintsOf(businessId, prospect);
  // Deleting the prospect must not undo their "stop".
  if (prospect.status === 'opted_out') await log(KEPT_OPT_OUT, { keys });
  // Nor break the unsubscribe link of an email they already have.
  else if (await outbox.count({ where: { businessId, prospectId: id, channel: 'email', status: 'sent' } })) {
    await log(EMAILED_AND_DELETED, { prospectId: id, keys });
  }
  // What went out stays without its text: the daily limit counts those rows.
  const sent = In<OutboxStatus>(['sending', 'sent']);
  await outbox.delete({ businessId, prospectId: id, status: Not(sent) });
  await outbox.update(
    { businessId, prospectId: id, status: sent },
    { subject: '', body: '', error: '', providerMessageId: '', inReplyTo: '' },
  );
  await db.getRepository(SalesConversation).delete({ businessId, prospectId: id });
  const notes = await activity.find({ where: { businessId, type: In(['opt_out', 'escalation']) } });
  for (const a of notes.filter(n => n.details.prospectId === id)) await activity.delete({ id: a.id });
  // Of the rows merged into this one only the link between the ids stays, for their unsubscribe links.
  const merged = await activity.find({ where: { businessId, type: PROSPECT_MERGED } });
  for (const a of merged.filter(n => n.details.prospectId === id)) {
    await activity.update({ id: a.id }, { details: { prospectId: id } });
  }
  if (prospect.companyId) {
    // The listing itself stays, so the next search does not bring the same business back as a new lead.
    await db
      .getRepository(SalesCompany)
      .update({ businessId, id: prospect.companyId }, { phone: '', profiledAt: new Date() });
  }
  await db.getRepository(SalesProspect).delete({ businessId, id });
}
