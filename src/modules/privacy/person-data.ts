import { EntityManager, In, IsNull } from 'typeorm';
import { parseWaId } from '../../engine/identity/wa-id';
import { LidMapping } from '../../engine/identity/lid-mapping.entity';
import { BaileysStoredMessage } from '../../engine/adapters/baileys-stored-message.entity';
import { Business } from '../business/entities/business.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { SalesConversation, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { normalizePhone } from '../sales-agent/sales-rules';
import { Session } from '../session/entities/session.entity';
import { SocialDmThread, SocialMessage } from '../social-automation/entities/social-automation.entity';
import { AdReferral } from '../wa-business/entities/ad-referral.entity';
import { WhatsAppEvent } from '../whatsapp-logs/entities/whatsapp-event.entity';
import { Lead } from '../workflow/entities/lead.entity';
import { WorkflowRun } from '../workflow/entities/workflow-run.entity';
import { phoneOfChat } from '../workflow/inbound-message-filter';

/** Below both databases' limits on the number of bound values in one query. */
const CHUNK = 500;

export interface Person {
  /** Digits with country code, or '' when no number is known. */
  phone: string;
  /** Every id their chat can be stored under. Never empty strings. */
  chatIds: string[];
}

/** Digits with country code, however the number was written (a local one is Indian); '' when it is no number. */
export function canonicalPhone(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  // Letters mean another kind of id: the digits of ig:17841400000000000 are nobody's number.
  if (!/^[+\d\s().-]+$/.test(text) || text.replace(/\D/g, '').length < 7) return '';
  const digits = normalizePhone(text, '91');
  return digits.length <= 15 ? digits : '';
}

/** The number a chat or contact id shows by itself; '' for a privacy id, a social chat or a group. */
export const phoneOfId = (id: string) =>
  parseWaId(id).kind === 'user' ? phoneOfChat(parseWaId(id).userPart) : canonicalPhone(id);

/** A customer of a social account: `ig:123` is customer 123 of an Instagram account. */
export const socialChat = (chatId: string) => /^(ig|fb|tg|yt|x|li):(.+)$/.exec(chatId);

/**
 * Whether ten digits are an Indian number saved without its 91, as campaigns and contacts store a pasted one.
 * WhatsApp itself always sends the country code, so a chat that wrote to us from those digits is a number abroad.
 */
const isLocalNumber = async (m: EntityManager, digits: string) =>
  /^\d{10}$/.test(digits) &&
  !(await m.existsBy(Message, { chatId: `${digits}@c.us`, direction: MessageDirection.INCOMING }));

/** Every chat id of a phone number, with the privacy ids (@lid) WhatsApp shows the same person under. */
export async function chatIdsOfPhone(m: EntityManager, phone: string): Promise<string[]> {
  if (!phone) return [];
  const local = phone.startsWith('91') ? phone.slice(2) : '';
  const lids = await m.find(LidMapping, { where: { phone }, select: { lid: true } });
  return [
    `${phone}@c.us`,
    `${phone}@s.whatsapp.net`,
    phone,
    `+${phone}`,
    ...((await isLocalNumber(m, local)) ? [`${local}@c.us`, local] : []),
    ...lids.flatMap(l => (l.lid ? [`${l.lid}@lid`] : [])),
  ];
}

/**
 * The person behind a chat. The number comes from the chat itself; `knownPhone` counts only when the chat hides
 * it (a privacy id, a social chat), since a customer may have typed somebody else's number.
 */
export async function personOfChat(m: EntityManager, chatId: string, knownPhone?: string | null): Promise<Person> {
  const { kind, userPart } = parseWaId(chatId);
  const lid = kind === 'lid' ? await m.findOne(LidMapping, { where: { lid: userPart } }) : null;
  const shown = phoneOfId(chatId);
  const own = (await isLocalNumber(m, shown)) ? canonicalPhone(shown) : shown;
  // Old leads can hold the digits of the privacy id itself as their phone.
  const hidden = kind === 'lid' || !!socialChat(chatId);
  const phone = own || (hidden ? lid?.phone || (knownPhone === userPart ? '' : canonicalPhone(knownPhone)) : '');
  return { phone, chatIds: [...new Set([chatId, ...(await chatIdsOfPhone(m, phone))])].filter(Boolean) };
}

/** The ids a business's rows carry: the default business also owns rows saved before that was filled in. */
export async function ownerIds(m: EntityManager, businessId: string): Promise<string[]> {
  const fallback = await m.findOne(Business, { where: { slug: 'default' } });
  const defaults = [...(fallback ? [fallback.id] : []), 'default', ''];
  return defaults.includes(businessId) ? defaults : [businessId];
}

/** The business's WhatsApp numbers, with those of `seen` (numbers on its own rows) that were removed since. */
export async function sessionIdsOf(
  m: EntityManager,
  owners: string[],
  seen: Array<string | null> = [],
): Promise<string[]> {
  const own = await m.find(Session, {
    where: [{ businessId: In(owners) }, ...(owners.includes('') ? [{ businessId: IsNull() }] : [])],
    select: { id: true },
  });
  const extra = [...new Set(seen.flatMap(id => id || []))];
  const known = await m.find(Session, { where: { id: In(extra) }, select: { id: true } });
  return [...own.map(s => s.id), ...extra.filter(id => !known.some(s => s.id === id))];
}

/** Deletes messages with the copy the WhatsApp engine keeps of each; the search index follows by itself. */
export async function deleteMessages(m: EntityManager, rows: Array<Pick<Message, 'id' | 'sessionId' | 'waMessageId'>>) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    for (const sessionId of new Set(part.map(r => r.sessionId))) {
      const waMessageId = In(part.filter(r => r.sessionId === sessionId && r.waMessageId).map(r => r.waMessageId));
      await m.delete(BaileysStoredMessage, { sessionId, waMessageId });
    }
    await m.delete(Message, { id: In(part.map(r => r.id)) });
  }
  return rows.length;
}

/**
 * Deletes what was said in the one-to-one chats of a person: the stored WhatsApp messages (photos and files are
 * inside them) and every other place that holds their words. The conversation row and their leads stay, emptied.
 */
export async function deleteChatText(
  m: EntityManager,
  owners: string[],
  sessionIds: string[],
  { phone, chatIds }: Person,
): Promise<{ messages: number; workflowRuns: number }> {
  const businessId = In(owners);
  const sessionId = In(sessionIds);
  const chatId = In(chatIds);
  const messages = await deleteMessages(
    m,
    await m.find(Message, {
      where: { sessionId, chatId },
      select: { id: true, sessionId: true, waMessageId: true },
    }),
  );
  await m.update(Conversation, { businessId, chatId }, { lastMessagePreview: null, unreadCount: 0 });
  // A run keeps the message that started it and every answer.
  const runs = await m.delete(WorkflowRun, { businessId, chatId });
  await m.update(Lead, { businessId, chatId }, { firstMessage: null });
  // The message log quotes the first words, under the chat id without its domain.
  await m.delete(WhatsAppEvent, { sessionId, phone: In(chatIds.map(id => id.replace(/@.*$/, ''))) });
  if (phone) {
    await m.update(AdReferral, { sessionId, phone }, { firstMessage: null });
    // The sales agent keeps its own copy of the chat, in one list with its emails.
    const prospects = await m.find(SalesProspect, { where: { businessId, phone }, select: { id: true } });
    const copies = await m.find(SalesConversation, { where: { prospectId: In(prospects.map(p => p.id)) } });
    for (const c of copies) {
      const thread = c.thread.filter(e => (e.channel ?? c.channel) !== 'whatsapp');
      await m.update(SalesConversation, c.id, { thread });
    }
  }
  return { messages, workflowRuns: runs.affected ?? 0 };
}

/** Deletes a social chat. After a "stop" the bare thread row stays, so the customer is not messaged again. */
export async function deleteSocialChat(
  m: EntityManager,
  owners: string[],
  accountIds: string[],
  threadId: string,
): Promise<number> {
  const where = { businessId: In(owners), accountId: In(accountIds), threadId };
  const { affected } = await m.delete(SocialMessage, where);
  await m.update(
    SocialDmThread,
    { ...where, mode: 'stopped' },
    { reason: null, leadName: null, leadPhone: null, requirement: null },
  );
  await m.delete(SocialDmThread, { ...where, mode: In(['bot', 'human']) });
  return affected ?? 0;
}
