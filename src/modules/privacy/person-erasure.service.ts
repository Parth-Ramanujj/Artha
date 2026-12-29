import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, EntityTarget, In, Like, Not, ObjectLiteral } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { StorageService } from '../../common/storage/storage.service';
import { chatKind, parseWaId } from '../../engine/identity/wa-id';
import { LidMapping } from '../../engine/identity/lid-mapping.entity';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { ChatArchiveMessage } from '../chat-archive/entities/chat-archive-message.entity';
import { ChatArchive } from '../chat-archive/entities/chat-archive.entity';
import { AiCall, AiCallOutcome } from '../ai-calling/entities/ai-call.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Campaign } from '../campaign/entities/campaign.entity';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { ScheduledMessage } from '../campaign/entities/scheduled-message.entity';
import { ShopifyCheckout } from '../commerce/entities/shopify.entity';
import { hasDndTag } from '../conversation/dnd';
import { ContactSegment } from '../conversation/entities/contact-segment.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Deal } from '../conversation/entities/deal.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import { FollowupRule } from '../conversation/entities/followup-rule.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Reminder } from '../conversation/entities/reminder.entity';
import { AssistantLink, MissedCall } from '../customer-care/entities/customer-care.entity';
import { GrowthGreetingLog } from '../growth/entities/growth.entity';
import { ConversationMapping } from '../integration/entities/conversation-mapping.entity';
import { LibraryAutomation, LibraryRun } from '../library/entities/library.entity';
import { MessageCharge } from '../message-costs/entities/message-charge.entity';
import { BatchStatus, MessageBatch } from '../message/entities/message-batch.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { SalesCompany, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { eraseProspect } from '../sales-agent/erase-prospect';
import { ScrapeProfile, ScrapeProfileKey } from '../scraper/entities/scrape-profile.entity';
import { searchText } from '../scraper/scraper-profile-data';
import { Session } from '../session/entities/session.entity';
import {
  SocialAccount,
  SocialCommentLog,
  SocialPlatform,
} from '../social-automation/entities/social-automation.entity';
import { SimCall } from '../sim-phone/entities/sim-call.entity';
import { SimMessage } from '../sim-phone/entities/sim-message.entity';
import { StatusUpdate } from '../status-store/entities/status-update.entity';
import { AdReferral } from '../wa-business/entities/ad-referral.entity';
import { WaCall } from '../wa-business/entities/wa-call.entity';
import { WhatsAppFormSubmission } from '../whatsapp-form/entities/whatsapp-form-submission.entity';
import { Lead } from '../workflow/entities/lead.entity';
import {
  canonicalPhone,
  deleteChatText,
  deleteMessages,
  deleteSocialChat,
  ownerIds,
  Person,
  personOfChat,
  phoneOfId,
  sessionIdsOf,
  socialChat,
} from './person-data';

const PLATFORM_OF: Record<string, SocialPlatform> = {
  ig: 'instagram',
  fb: 'facebook',
  tg: 'telegram',
  yt: 'youtube',
  x: 'x',
  li: 'linkedin',
};

/** Who a deal was with, once that person is erased. */
export const ERASED_NAME = 'Erased person';

/** How many rows of each kind were erased; `deals` were only made anonymous. */
export type ErasedCounts = Record<
  | 'contacts'
  | 'leads'
  | 'conversations'
  | 'messages'
  | 'socialMessages'
  | 'reminders'
  | 'followups'
  | 'salesProspects'
  | 'campaignRecipients'
  | 'scheduledMessages'
  | 'workflowRuns'
  | 'calls'
  | 'other'
  | 'deals'
  | 'chatArchives',
  number
>;

const words = (text: string | null | undefined): string[] =>
  (text ?? '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

@Injectable()
export class PersonErasureService {
  private readonly logger = createLogger('PersonErasure');

  constructor(
    @InjectDataSource('data') private readonly db: DataSource,
    private readonly calls: AiCallingService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Erases everything one business stores about one person, found by a contact or a lead of theirs. All or nothing.
   * A key without a business (the platform admin) erases in the business the contact or lead belongs to.
   *
   * Kept on purpose: invoices and wallet entries (the books), message costs without the chat, deals without the
   * person, a "stop" under their number so nobody writes to them again, and the phone-to-privacy-id table, which all
   * businesses share and which is how a kept "stop" is recognised.
   */
  async erase(
    businessId: string | null,
    by: { contactId?: string; leadId?: string },
  ): Promise<{ erased: ErasedCounts; optOutKept: boolean }> {
    const { files, ...result } = await this.db.transaction(m => this.eraseIn(m, businessId, by));
    for (const file of files) {
      await this.storage
        .deleteFile(file)
        .catch(err =>
          this.logger.warn(`Could not delete ${file}: ${err instanceof Error ? err.message : String(err)}`),
        );
    }
    this.logger.log(`Erased a person on request: ${JSON.stringify(result.erased)}`);
    return result;
  }

  private async eraseIn(m: EntityManager, keyBusiness: string | null, by: { contactId?: string; leadId?: string }) {
    const scope = keyBusiness ? { businessId: keyBusiness } : {};
    const contact = by.contactId ? await m.findOne(Contact, { where: { ...scope, id: by.contactId } }) : null;
    const lead = by.leadId ? await m.findOne(Lead, { where: { ...scope, id: by.leadId } }) : null;
    const start = contact
      ? { businessId: contact.businessId, chatId: contact.waContactId, phone: contact.phone }
      : lead && { businessId: lead.businessId, chatId: lead.chatId, phone: lead.customerPhone };
    if (!start) throw new NotFoundException(by.contactId ? 'Contact not found' : 'Lead not found');
    if (['group', 'channel', 'status', 'broadcast'].includes(chatKind(start.chatId))) {
      throw new BadRequestException('This is a group or channel, not a person');
    }

    const owners = await ownerIds(m, start.businessId);
    const businessId = In(owners);
    const person = await personOfChat(m, start.chatId, start.phone);
    const { contacts, leads } = await this.findRows(m, owners, person);
    const { phone, chatIds } = person;
    const chatId = In(chatIds);
    const anyPhone = In(phone ? chatIds : []); // holds the bare numbers too

    const conversations = await m.find(Conversation, { where: { businessId, chatId } });
    const conversationId = In(conversations.map(c => c.id));
    const sessionIds = await sessionIdsOf(
      m,
      owners,
      [...conversations, ...leads].map(row => row.sessionId),
    );
    const sessionId = In(sessionIds);
    const numbers = await m.find(Session, { where: { id: sessionId }, select: { id: true, phone: true } });
    if (phone && numbers.some(s => s.phone?.replace(/\D/g, '') === phone)) {
      throw new BadRequestException(
        'This is one of your own WhatsApp numbers, not a customer. Delete the lead instead',
      );
    }
    const del = async (entity: EntityTarget<ObjectLiteral>, ...where: ObjectLiteral[]) =>
      (await m.delete(entity, where)).affected ?? 0;

    const emails = new Set(contacts.flatMap(c => c.email?.trim().toLowerCase() || []));
    const prospects = (
      await m.find(SalesProspect, {
        where: { businessId },
        select: { id: true, businessId: true, phone: true, email: true, name: true, status: true, dealId: true },
      })
    ).filter(p => (phone && canonicalPhone(p.phone) === phone) || emails.has(p.email.trim().toLowerCase()));
    const calls = await m.find(AiCall, {
      where: [
        { businessId, phone: anyPhone },
        { businessId, leadId: In(leads.map(l => l.id)) },
      ],
    });

    const refusals = await m.find(ContactConsent, {
      where: { businessId, waContactId: chatId, status: ConsentStatus.OPTED_OUT },
    });
    const optedOut =
      refusals.some(c => c.channel === 'whatsapp') ||
      conversations.some(c => hasDndTag(c.tags)) ||
      prospects.some(p => p.status === 'opted_out') ||
      calls.some(c => c.outcome === AiCallOutcome.DO_NOT_CALL && c.channel === 'phone');

    const deals = await this.anonymiseDeals(m, owners, {
      phone,
      names: [
        ...contacts.map(c => c.name),
        ...leads.map(l => l.customerName),
        ...conversations.map(c => c.chatName),
        ...prospects.map(p => p.name),
      ],
      contactIds: contacts.map(c => c.id),
      conversationIds: conversations.map(c => c.id),
      dealIds: prospects.flatMap(p => p.dealId || []),
    });
    const reminders = await m.find(Reminder, {
      where: [
        { businessId, dealId: In(deals) },
        { businessId, conversationId },
      ],
      select: { id: true },
    });
    let other = await this.eraseNotifications(m, owners, person, [
      ...[contacts, leads, conversations, prospects, reminders].flatMap(rows => rows.map(r => r.id)),
      ...deals,
    ]);

    const text = await deleteChatText(m, owners, sessionIds, person);
    const inGroups = await m.find(Message, {
      where: [
        { sessionId, author: chatId },
        // Only what came in: on a sent message `from` is the business's own number.
        { sessionId, from: chatId, direction: MessageDirection.INCOMING },
      ],
      select: { id: true, sessionId: true, waMessageId: true },
    });
    const messages = text.messages + (await deleteMessages(m, inGroups));

    let socialMessages = 0;
    for (const [, prefix, userId] of chatIds.flatMap(id => [socialChat(id) ?? []]).filter(found => found.length)) {
      const platform = PLATFORM_OF[prefix];
      const accounts = await m.find(SocialAccount, { where: { businessId, platform }, select: { id: true } });
      const accountIds = accounts.map(a => a.id);
      socialMessages += await deleteSocialChat(m, owners, accountIds, userId);
      other += await del(SocialCommentLog, { businessId, platform, fromUserId: userId });
    }

    const simRows = { businessId, number: anyPhone };
    if (await m.exists(SimCall, { where: { ...simRows, status: Not('ended') } })) {
      throw new BadRequestException('End this call first, then delete it');
    }

    for (const p of prospects) await eraseProspect(m, p.businessId, p.id);
    await m.update(SalesCompany, { businessId, phone: anyPhone }, { phone: '', profiledAt: new Date() });
    const erasedCalls = await this.calls.eraseCalls(calls, m);

    const campaigns = await m.find(Campaign, { where: { businessId }, select: { id: true } });
    const campaignRecipients = await del(CampaignRecipient, { campaignId: In(campaigns.map(c => c.id)), chatId });
    const scheduledMessages = await del(ScheduledMessage, { businessId, chatId });

    const statuses = await m.find(StatusUpdate, { where: { sessionId, contactJid: chatId } });
    const files = statuses.flatMap(s => s.mediaPath || []);
    other += await del(StatusUpdate, { sessionId, contactJid: chatId });
    other += await del(Feedback, { businessId, conversationId }, { businessId, chatId });
    other += await del(ConversationMapping, { sessionId, chatId });
    other += await del(WhatsAppFormSubmission, { businessId, chatId });
    other += await del(AssistantLink, { businessId, chatId }, { businessId, phone: anyPhone });
    other += await del(MissedCall, { businessId, phone: anyPhone });
    other += await del(SimCall, simRows);
    other += await del(SimMessage, simRows);
    other += await del(AdReferral, { sessionId, phone: anyPhone });
    other += await del(WaCall, { sessionId, phone: anyPhone });
    other += await del(GrowthGreetingLog, { businessId, chatId });
    other += await this.eraseFromLists(m, owners, sessionIds, person, contacts);

    let chatArchives = 0;
    if (phone) {
      const archives = await m.find(ChatArchive, { where: { businessId, phone }, select: { id: true } });
      if (archives.length > 0) {
        await del(ChatArchiveMessage, { archiveId: In(archives.map(a => a.id)) });
        chatArchives = await del(ChatArchive, { id: In(archives.map(a => a.id)) });
      }
    }

    // Profiles built from links: one that is this person goes; one that only lists them loses that entry.
    const needles = [...(phone ? [phone.slice(-10)] : []), ...emails];
    const profiles = needles.length
      ? await m.find(ScrapeProfile, {
          where: needles.map(needle => ({ businessId, search: Like(`%${needle}%`) })),
          select: { id: true, name: true, data: true },
        })
      : [];
    // The search finds a longer number that holds these digits too: only the same number counts.
    const isThem = (phones: string[], mails: string[]) =>
      phones.some(p => !!phone && canonicalPhone(p) === phone) || mails.some(e => emails.has(e.trim().toLowerCase()));
    const whole = profiles.filter(({ data }) =>
      isThem(
        [...data.phones.map(p => p.value), ...data.accounts.filter(a => a.platform === 'whatsapp').map(a => a.handle)],
        data.emails.map(e => e.value),
      ),
    );
    for (const profile of profiles.filter(p => !whole.includes(p))) {
      const people = profile.data.people.filter(one => !isThem(one.phones, one.emails));
      const removed = profile.data.people.length - people.length;
      if (!removed) continue;
      const data = { ...profile.data, people };
      await m.update(ScrapeProfile, profile.id, { data, search: searchText(profile.name, data) });
      other += removed;
    }
    if (whole.length > 0) {
      await del(ScrapeProfileKey, { profileId: In(whole.map(p => p.id)) });
      other += await del(ScrapeProfile, { id: In(whole.map(p => p.id)) });
    }

    // What a message cost and what a shop order was worth stay, without the person.
    await m.update(MessageCharge, { sessionId, chatId }, { chatId: null });
    await m.update(ShopifyCheckout, { businessId, phone: anyPhone, status: 'waiting' }, { status: 'skipped' });
    const checkouts = await m.update(
      ShopifyCheckout,
      { businessId, phone: anyPhone },
      { phone: null, firstName: null, checkoutUrl: null },
    );
    other += checkouts.affected ?? 0;

    const erased: ErasedCounts = {
      contacts: await del(Contact, { id: In(contacts.map(c => c.id)) }),
      leads: await del(Lead, { id: In(leads.map(l => l.id)) }),
      conversations: await del(Conversation, { id: conversationId }),
      messages,
      socialMessages,
      reminders: await del(Reminder, { id: In(reminders.map(r => r.id)) }),
      followups: await del(FollowupAttempt, { businessId, conversationId }, { businessId, chatId }),
      salesProspects: prospects.length,
      campaignRecipients,
      scheduledMessages,
      workflowRuns: text.workflowRuns,
      calls: erasedCalls,
      other,
      deals: deals.length,
      chatArchives,
    };
    await this.keepOptOut(m, owners, person, optedOut);
    return { erased, optOutKept: optedOut || refusals.length > 0, files };
  }

  /**
   * The person's contacts and leads. Adds to `person` the chats those rows show under the same number: a privacy id
   * or a social chat. A row whose own chat is another number is somebody else who typed this one: it stays, and
   * only the number is taken off it.
   */
  private async findRows(m: EntityManager, owners: string[], person: Person) {
    const { phone } = person;
    const allContacts = await m.find(Contact, {
      where: { businessId: In(owners) },
      select: { id: true, waContactId: true, phone: true, name: true, email: true },
    });
    const allLeads = await m.find(Lead, {
      where: { businessId: In(owners) },
      select: { id: true, chatId: true, customerPhone: true, customerName: true, sessionId: true },
    });
    const hasPhone = (number: string | null) => !!phone && canonicalPhone(number) === phone;
    const hidden = [
      ...allContacts.filter(c => hasPhone(c.phone)).map(c => c.waContactId),
      ...allLeads.filter(l => hasPhone(l.customerPhone)).map(l => l.chatId),
    ].filter(id => socialChat(id) || parseWaId(id).kind === 'lid');
    // A privacy id that WhatsApp mapped to another number belongs to that number.
    const mapped = await m.find(LidMapping, { where: { lid: In(hidden.map(id => parseWaId(id).userPart)) } });
    const foreign = new Map(mapped.flatMap(l => (l.phone && l.phone !== phone ? [[`${l.lid}@lid`, l.phone]] : [])));
    person.chatIds = [...new Set([...person.chatIds, ...hidden.filter(id => !foreign.has(id))])];

    const chats = new Set(person.chatIds);
    const own = (chatId: string) => chats.has(chatId) || (!!phone && phoneOfId(chatId) === phone);
    const typed = allContacts.filter(c => !own(c.waContactId) && hasPhone(c.phone));
    await m.update(Contact, { id: In(typed.map(c => c.id)) }, { phone: null });
    const otherPhone = (chatId: string) => foreign.get(chatId) || phoneOfId(chatId);
    const theirs = allLeads.filter(l => own(l.chatId) || hasPhone(l.customerPhone));
    const typedLeads = theirs.filter(l => !own(l.chatId) && otherPhone(l.chatId));
    for (const l of typedLeads) await m.update(Lead, l.id, { customerPhone: otherPhone(l.chatId) });
    return {
      contacts: allContacts.filter(c => own(c.waContactId)),
      leads: theirs.filter(l => !typedLeads.includes(l)),
    };
  }

  /** Deals stay in the books with their amount, stage and dates. Returns their ids. */
  private async anonymiseDeals(
    m: EntityManager,
    owners: string[],
    who: {
      phone: string;
      names: Array<string | null>;
      contactIds: string[];
      conversationIds: string[];
      dealIds: string[];
    },
  ): Promise<string[]> {
    const all = await m.find(Deal, {
      where: { businessId: In(owners) },
      select: { id: true, title: true, contactName: true, contactPhone: true, contactId: true, conversationId: true },
    });
    const deals = all.filter(
      d =>
        who.contactIds.includes(d.contactId ?? '') ||
        who.conversationIds.includes(d.conversationId ?? '') ||
        who.dealIds.includes(d.id) ||
        (!!who.phone && canonicalPhone(d.contactPhone) === who.phone),
    );
    for (const d of deals) {
      const names = [...who.names, d.contactName].map(words).filter(name => name.length);
      const parts = new Set(names.flat().filter(w => w.length > 2));
      const title = ` ${words(d.title).join(' ')} `;
      const personal =
        words(d.title).some(w => parts.has(w)) ||
        // A short name, such as Om, counts only as a whole.
        names.some(name => title.includes(` ${name.join(' ')} `)) ||
        (!!who.phone && d.title.replace(/\D/g, '').includes(who.phone.slice(-10)));
      await m.update(Deal, d.id, {
        contactName: ERASED_NAME,
        contactPhone: '',
        contactId: null,
        conversationId: null,
        company: null,
        notes: null,
        ...(personal ? { title: 'Deal' } : {}),
        // updatedAt stays: old wins would otherwise count as today's.
        updatedAt: () => '"updatedAt"',
      });
    }
    return deals.map(d => d.id);
  }

  /** Bell messages about the person: they name a row, a chat or the number of theirs. */
  private async eraseNotifications(m: EntityManager, owners: string[], person: Person, ids: string[]) {
    const marks = new Set([...ids, ...person.chatIds]);
    const all = await m.find(Notification, {
      where: { businessId: In(owners) },
      select: { id: true, title: true, message: true, data: true },
    });
    const about = all.filter(n =>
      [...JSON.stringify([n.title, n.message, n.data]).matchAll(/[\w:@.+-]+/g)].some(
        ([part]) => marks.has(part) || (!!person.phone && part.replace(/^\D+|\D+$/g, '') === person.phone),
      ),
    );
    return (await m.delete(Notification, { id: In(about.map(n => n.id)) })).affected ?? 0;
  }

  /** Takes the person out of lists that are kept as one JSON value: posts, follow-up rules, segments, bulk sends. */
  private async eraseFromLists(
    m: EntityManager,
    owners: string[],
    sessionIds: string[],
    { chatIds }: Person,
    contacts: Contact[],
  ): Promise<number> {
    const businessId = In(owners);
    const theirs = new Set(chatIds);
    const contactIds = new Set(contacts.map(c => c.id));
    const without = (list: string[], gone = theirs) => list.filter(id => !gone.has(id));
    let changed = 0;

    for (const a of await m.find(LibraryAutomation, { where: { businessId } })) {
      const left = without(a.chatIds);
      if (left.length === a.chatIds.length) continue;
      const nobody = !left.length && !a.postToStatus;
      await m.update(LibraryAutomation, a.id, { chatIds: left, ...(nobody ? { enabled: false } : {}) });
      changed++;
    }
    for (const r of await m.find(LibraryRun, { where: { businessId }, select: { id: true, failedChatIds: true } })) {
      const failed = r.failedChatIds ?? [];
      const left = without(failed);
      if (left.length === failed.length) continue;
      await m.update(LibraryRun, r.id, { failedChatIds: left.length ? left : null });
      changed++;
    }
    for (const rule of await m.find(FollowupRule, { where: { businessId } })) {
      const list = rule.conditions?.chatIds;
      if (!Array.isArray(list) || !list.some((id: string) => theirs.has(id))) continue;
      // An empty list means nobody here, not everybody.
      rule.conditions = { ...rule.conditions, chatIds: without(list as string[]) };
      await m.save(rule);
      changed++;
    }
    for (const s of await m.find(ContactSegment, { where: { businessId } })) {
      const members = s.staticContactIds ?? [];
      const left = without(members, contactIds);
      if (left.length === members.length) continue;
      s.staticContactIds = left;
      if (s.type === 'static') s.contactCount = left.length;
      await m.save(s);
      changed++;
    }

    const batches = await m
      .createQueryBuilder(MessageBatch, 'b')
      .where({ sessionId: In(sessionIds) })
      .andWhere(
        `(${chatIds.map((_, i) => `CAST(b.messages AS TEXT) LIKE :chat${i}`).join(' OR ')})`,
        Object.fromEntries(chatIds.map((id, i) => [`chat${i}`, `%"${id}"%`])),
      )
      .getMany();
    for (const b of batches) {
      if (!b.messages.some(msg => theirs.has(msg.chatId))) continue;
      if (b.status === BatchStatus.PENDING || b.status === BatchStatus.PROCESSING) {
        throw new BadRequestException('A bulk send to this person is still running. Stop it or wait, then erase again');
      }
      // Sent entries keep their place, because the batch counts by position; unsent ones could still be resumed.
      const unsent = b.messages.filter((msg, i) => i >= b.currentIndex && theirs.has(msg.chatId)).length;
      b.messages = b.messages
        .filter((msg, i) => i < b.currentIndex || !theirs.has(msg.chatId))
        .map(msg => (theirs.has(msg.chatId) ? { chatId: '', type: msg.type, content: {} } : msg));
      b.results = (b.results ?? []).map(r => (theirs.has(r.chatId) ? { chatId: '', status: r.status } : r));
      if (b.progress && unsent) {
        const { total, pending } = b.progress;
        b.progress = { ...b.progress, total: total - unsent, pending: Math.max(0, pending - unsent) };
      }
      await m.save(b);
      changed++;
    }
    return changed;
  }

  /** A "stop" outlives the person's data, with nothing but the id it is recognised by. Other consents go. */
  private async keepOptOut(m: EntityManager, owners: string[], { chatIds }: Person, optedOut: boolean) {
    const theirs = { businessId: In(owners), waContactId: In(chatIds) };
    await m.delete(ContactConsent, { ...theirs, status: Not(ConsentStatus.OPTED_OUT) });
    await m.update(ContactConsent, theirs, { source: null, consentedAt: null });
    if (!optedOut) return;
    for (const waContactId of chatIds.filter(id => /@(c\.us|lid)$/.test(id))) {
      const key = { businessId: owners[0], waContactId, channel: 'whatsapp' };
      if (await m.existsBy(ContactConsent, key)) continue;
      await m.save(m.create(ContactConsent, { ...key, status: ConsentStatus.OPTED_OUT, revokedAt: new Date() }));
    }
  }
}
