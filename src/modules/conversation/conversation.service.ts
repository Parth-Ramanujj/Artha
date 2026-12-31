import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MoreThan, Repository } from 'typeorm';
import { Conversation, ConversationStatus } from './entities/conversation.entity';
import { Contact } from './entities/contact.entity';
import { Deal } from './entities/deal.entity';
import { UpdateConversationDto, CreateContactDto, UpdateContactDto } from './dto/conversation.dto';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { DND_TAG } from './dnd';
import { BusinessService } from '../business/business.service';
import { AdvisorAlertService } from './advisor-alert.service';
import { FeedbackService } from './feedback.service';
import { resolveSessionScope, sessionScopeVisible } from '../../common/security/session-scope';
import { parseRating, RATING_REPLY_DAYS } from './rating';
import { SlaService } from './sla.service';
import { csvCell, parseCsv, readCsvCell } from '../../common/utils/csv';

/** Conversations of one business, optionally only those on certain numbers (`numbers`: the key's limit). */
interface ConversationScope {
  sessionId?: string;
  numbers?: string[] | null;
}

const DAY_MS = 86_400_000;
/** As many as one export holds, so an exported file always fits. */
const MAX_IMPORT_ROWS = 10_000;
/** A customer is asked to rate a chat at most once in this many days, however often it is closed. */
const ASK_RATING_EVERY_DAYS = 30;

/** Days since this chat was last asked for a rating; Infinity when never. */
function daysSinceRatingAsked(conv: Conversation): number {
  const at = conv.metadata?.ratingAskedAt;
  return typeof at === 'string' ? (Date.now() - new Date(at).getTime()) / DAY_MS : Infinity;
}

/** The customer asked for a person: the AI stays quiet until the chat is closed or let go, at most this long. */
const HOLD_FOR_PERSON_MS = DAY_MS;

export function isHeldForPerson(conv: Pick<Conversation, 'metadata'>): boolean {
  const at = conv.metadata?.heldForPersonAt;
  return typeof at === 'string' && Date.now() - new Date(at).getTime() < HOLD_FOR_PERSON_MS;
}

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    @InjectRepository(Conversation, 'data')
    private readonly conversationRepo: Repository<Conversation>,
    @InjectRepository(Contact, 'data')
    private readonly contactRepo: Repository<Contact>,
    private readonly businessService: BusinessService,
    private readonly advisorAlerts: AdvisorAlertService,
    private readonly feedbackService: FeedbackService,
    @Optional() private readonly sla?: SlaService,
  ) {}

  private scopedConversations(businessId: string | null, scope: ConversationScope) {
    const qb = this.conversationRepo.createQueryBuilder('c');
    if (businessId) qb.where('c.businessId = :businessId', { businessId });
    const sessions = resolveSessionScope(scope.numbers, scope.sessionId);
    if (sessions) qb.andWhere(sessions.length ? 'c.sessionId IN (:...sessions)' : '1 = 0', { sessions });
    return qb;
  }

  async findAllConversations(
    businessId: string | null,
    opts: ConversationScope & {
      status?: ConversationStatus;
      assignedTo?: string;
      search?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<Conversation[]> {
    const qb = this.scopedConversations(businessId, opts);
    if (opts.search) {
      qb.andWhere(
        '(LOWER(c.chatName) LIKE :s OR LOWER(c.chatId) LIKE :s OR LOWER(c.lastMessagePreview) LIKE :s OR LOWER(c.assignedTo) LIKE :s)',
        { s: `%${opts.search.toLowerCase()}%` },
      );
    }
    if (opts.status) qb.andWhere('c.status = :status', { status: opts.status });
    if (opts.assignedTo) qb.andWhere('c.assignedTo = :assignedTo', { assignedTo: opts.assignedTo });

    // The id settles ties, so a row never shows on two pages or on none.
    qb.orderBy('c.lastMessageAt', 'DESC', 'NULLS LAST').addOrderBy('c.id', 'ASC');
    qb.take(opts.limit ?? 50);
    if (opts.offset) qb.skip(opts.offset);

    return qb.getMany();
  }

  /** Totals over every conversation, not just the page the Shared Inbox has loaded. */
  async countConversations(
    businessId: string | null,
    scope: ConversationScope = {},
  ): Promise<Record<'total' | 'unread' | ConversationStatus, number>> {
    const rows = await this.scopedConversations(businessId, scope)
      .select('c.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(c.unreadCount)', 'unread')
      .groupBy('c.status')
      .getRawMany<{ status: ConversationStatus; count: string | number; unread: string | number | null }>();
    const counts = { total: 0, unread: 0, open: 0, pending: 0, closed: 0 };
    for (const r of rows) {
      counts[r.status] = Number(r.count);
      counts.total += Number(r.count);
      counts.unread += Number(r.unread ?? 0);
    }
    return counts;
  }

  /** `numbers` is the calling key's limit (null = every number of the business). */
  async findOneConversation(id: string, businessId: string | null, numbers?: string[] | null): Promise<Conversation> {
    const conv = await this.conversationRepo.findOne({ where: { id } });
    if (!conv) throw new NotFoundException('Conversation not found');
    if ((businessId && conv.businessId !== businessId) || !sessionScopeVisible(numbers, conv.sessionId))
      throw new ForbiddenException('Not authorized for this conversation');
    return conv;
  }

  async getOrCreateConversation(
    businessId: string | null,
    sessionId: string,
    chatId: string,
    senderName?: string,
  ): Promise<Conversation> {
    // In a group the sender is one member, not the chat; setGroupName gives a group its name.
    const chatName = chatId.endsWith('@g.us') ? undefined : senderName;
    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    const existing = await this.conversationRepo.findOne({ where: { sessionId, chatId } });
    if (existing) {
      // Chats on a number without a business used to be saved as 'default', which no business id matches.
      const noBusiness = existing.businessId === 'default';
      if (noBusiness) existing.businessId = targetBusinessId;
      const renamed = !!chatName && chatName !== existing.chatName;
      if (renamed) existing.chatName = chatName;
      if (noBusiness || renamed) await this.conversationRepo.save(existing);
      return existing;
    }

    // The chat of an erased person is gone, but their "stop" is kept as a consent: follow-ups read only this tag.
    const optedOut = await this.conversationRepo.manager.existsBy(ContactConsent, {
      businessId: targetBusinessId,
      waContactId: chatId,
      channel: 'whatsapp',
      status: ConsentStatus.OPTED_OUT,
    });
    const conv = this.conversationRepo.create({
      ...(optedOut ? { tags: [DND_TAG] } : {}),
      businessId: targetBusinessId,
      sessionId,
      chatId,
      chatName: chatName ?? null,
      status: ConversationStatus.OPEN,
    });
    return this.conversationRepo.save(conv);
  }

  async updateConversation(
    id: string,
    businessId: string | null,
    dto: UpdateConversationDto,
    numbers?: string[] | null,
  ): Promise<Conversation> {
    const conv = await this.findOneConversation(id, businessId, numbers);
    const previousAssignee = conv.assignedTo;
    const closing = dto.status === ConversationStatus.CLOSED && conv.status !== ConversationStatus.CLOSED;
    const askRating =
      closing &&
      dto.askRating !== false &&
      !conv.chatId.endsWith('@g.us') &&
      daysSinceRatingAsked(conv) >= ASK_RATING_EVERY_DAYS;
    if (askRating) conv.metadata = { ...conv.metadata, ratingAskedAt: new Date().toISOString() };

    // Closed, or no longer assigned to anyone: the person is done, so the AI may answer again.
    if (closing || (previousAssignee && dto.assignedTo === null)) {
      conv.metadata = { ...conv.metadata, heldForPersonAt: undefined };
    }

    if (dto.status !== undefined) conv.status = dto.status;
    if (dto.assignedTo !== undefined) conv.assignedTo = dto.assignedTo;
    if (dto.assignedName !== undefined) conv.assignedName = dto.assignedName;
    if (dto.tags !== undefined) conv.tags = dto.tags;

    const saved = await this.conversationRepo.save(conv);
    this.runPostUpdateHooks(saved, previousAssignee, askRating);
    if (closing)
      this.sla?.onClosed(saved).catch(err => this.logger.warn(`SLA close of chat ${saved.id} failed: ${err}`));
    return saved;
  }

  /** Leaves the chat to the team after the customer asked for a person. */
  async holdForPerson(id: string, businessId: string | null): Promise<void> {
    const conv = await this.findOneConversation(id, businessId);
    conv.status = ConversationStatus.PENDING;
    conv.metadata = { ...conv.metadata, heldForPersonAt: new Date().toISOString() };
    await this.conversationRepo.save(conv);
  }

  private runPostUpdateHooks(conv: Conversation, previousAssignee: string | null, askRating: boolean) {
    if (!conv.businessId) return;

    if (conv.assignedTo && conv.assignedTo !== previousAssignee) {
      this.advisorAlerts
        .alertConversationAssigned(
          conv.businessId,
          conv.id,
          conv.chatName || conv.chatId,
          conv.assignedName || conv.assignedTo,
          conv.sessionId,
        )
        .catch(err => this.logger.warn(`Advisor assignment alert failed: ${err}`));
    }

    if (askRating) {
      const askedAt = conv.metadata?.ratingAskedAt;
      this.feedbackService
        .requestFeedbackViaWhatsApp(conv.businessId, {
          conversationId: conv.id,
          sessionId: conv.sessionId,
          chatId: conv.chatId,
        })
        .then(
          result => (result?.success === false ? (result.reason ?? 'unknown reason') : null),
          err => String(err),
        )
        .then(async problem => {
          if (!problem) return;
          this.logger.warn(`Feedback request failed: ${problem}`);
          // Not asked after all, so the next close may ask.
          const now = await this.conversationRepo.findOne({ where: { id: conv.id } });
          if (now?.metadata?.ratingAskedAt !== askedAt) return;
          await this.conversationRepo.update(conv.id, {
            metadata: { ...now?.metadata, ratingAskedAt: undefined },
          });
        })
        .catch(err => this.logger.warn(`Could not undo the rating request: ${err}`));
    }
  }

  async setGroupName(conv: Conversation, name: string): Promise<void> {
    if (name && name !== conv.chatName) await this.conversationRepo.update(conv.id, { chatName: name.slice(0, 200) });
  }

  /**
   * A customer who writes again needs an answer, so their closed chat goes back to Open. Only a bare
   * score after our rating question leaves it closed; a score with a comment is worth reading.
   */
  async reopenOnReply(conv: Conversation, body: string | undefined): Promise<void> {
    if (conv.status !== ConversationStatus.CLOSED) return;
    if (parseRating(body)?.comment === null && daysSinceRatingAsked(conv) < RATING_REPLY_DAYS) return;
    await this.conversationRepo.update(
      { id: conv.id, status: ConversationStatus.CLOSED },
      { status: ConversationStatus.OPEN },
    );
  }

  async updateLastMessage(
    sessionId: string,
    chatId: string,
    preview: string,
    timestamp: Date,
    fromMe: boolean,
  ): Promise<void> {
    await this.conversationRepo
      .createQueryBuilder()
      .update(Conversation)
      .set({
        lastMessageAt: timestamp,
        lastMessagePreview: preview?.substring(0, 200) ?? null,
        ...(fromMe ? {} : { lastInboundAt: timestamp }),
      })
      .where('sessionId = :sessionId AND chatId = :chatId', { sessionId, chatId })
      .execute();
  }

  async incrementUnread(sessionId: string, chatId: string): Promise<void> {
    await this.conversationRepo
      .createQueryBuilder()
      .update(Conversation)
      .set({ unreadCount: () => 'unreadCount + 1' })
      .where('sessionId = :sessionId AND chatId = :chatId', { sessionId, chatId })
      .execute();
  }

  /** Keeps the Shared Inbox in step when a chat is opened, or marked unread, in Chats. */
  async setUnread(sessionId: string, chatId: string, unreadCount: number): Promise<void> {
    await this.conversationRepo.update({ sessionId, chatId }, { unreadCount });
  }

  async unreadByChat(sessionId: string): Promise<Map<string, number>> {
    const rows = await this.conversationRepo.find({
      where: { sessionId, unreadCount: MoreThan(0) },
      select: { id: true, chatId: true, unreadCount: true },
    });
    return new Map(rows.map(r => [r.chatId, r.unreadCount]));
  }

  async resetUnread(id: string, businessId: string | null, numbers?: string[] | null): Promise<Conversation> {
    const conv = await this.findOneConversation(id, businessId, numbers);
    conv.unreadCount = 0;
    return this.conversationRepo.save(conv);
  }

  // ── Contact CRUD ──

  async findAllContacts(
    businessId: string | null,
    opts: { limit?: number; offset?: number; search?: string } = {},
  ): Promise<Contact[]> {
    const qb = this.contactRepo.createQueryBuilder('c');
    if (businessId) qb.where('c.businessId = :businessId', { businessId });

    if (opts.search) {
      qb.andWhere('(c.name LIKE :s OR c.phone LIKE :s OR c.waContactId LIKE :s)', { s: `%${opts.search}%` });
    }

    qb.orderBy('c.updatedAt', 'DESC');
    qb.take(opts.limit ?? 50);
    if (opts.offset) qb.skip(opts.offset);

    return qb.getMany();
  }

  async findOneContact(id: string, businessId: string | null): Promise<Contact> {
    const contact = await this.contactRepo.findOne({ where: { id } });
    if (!contact) throw new NotFoundException('Contact not found');
    if (businessId && contact.businessId !== businessId)
      throw new ForbiddenException('Not authorized for this contact');
    return contact;
  }

  async findContactByWaId(businessId: string, waContactId: string): Promise<Contact | null> {
    return this.contactRepo.findOne({ where: { businessId, waContactId } });
  }

  async createContact(businessId: string | null, dto: CreateContactDto): Promise<Contact> {
    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    const contact = this.contactRepo.create({
      businessId: targetBusinessId,
      waContactId: dto.waContactId,
      phone: dto.phone ?? null,
      name: dto.name ?? null,
      email: dto.email ?? null,
      notes: dto.notes ?? null,
      tags: dto.tags ?? null,
    });
    return this.contactRepo.save(contact);
  }

  async updateContact(id: string, businessId: string | null, dto: UpdateContactDto): Promise<Contact> {
    const contact = await this.findOneContact(id, businessId);

    if (dto.name !== undefined) contact.name = dto.name;
    if (dto.email !== undefined) contact.email = dto.email;
    if (dto.notes !== undefined) contact.notes = dto.notes;
    if (dto.tags !== undefined) contact.tags = dto.tags;
    if (dto.birthday !== undefined) contact.birthday = dto.birthday;
    if (dto.anniversary !== undefined) contact.anniversary = dto.anniversary;

    return this.contactRepo.save(contact);
  }

  async deleteContact(id: string, businessId: string | null): Promise<void> {
    const contact = await this.findOneContact(id, businessId);
    await this.contactRepo.manager.transaction(async db => {
      // updatedAt stays: unlinking is not a change to the deal, and old wins would count as today's.
      await db.update(Deal, { contactId: id }, { contactId: null, updatedAt: () => '"updatedAt"' });
      await db.remove(contact);
    });
  }

  async getOrCreateContact(businessId: string, waContactId: string, name?: string, phone?: string): Promise<Contact> {
    const existing = await this.findContactByWaId(businessId, waContactId);
    if (existing) return existing;

    return this.createContact(businessId, { waContactId, name, phone });
  }

  // ── Contact Import/Export ──

  async importContactsCsv(
    businessId: string | null,
    csv: string,
  ): Promise<{ imported: number; skipped: number; errors: string[] }> {
    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    const lines = parseCsv(csv);
    if (lines.length > MAX_IMPORT_ROWS + 1)
      throw new BadRequestException(`A file can hold at most ${MAX_IMPORT_ROWS} contacts; split it into smaller files`);
    if (lines.length < 2)
      return { imported: 0, skipped: 0, errors: ['CSV must have a header row and at least one data row'] };

    const header = lines[0].map(h => h.trim().toLowerCase());
    const waIdIdx = header.indexOf('wacontactid') !== -1 ? header.indexOf('wacontactid') : header.indexOf('phone');
    if (waIdIdx === -1) return { imported: 0, skipped: 0, errors: ['CSV must have a "waContactId" or "phone" column'] };

    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const row: Record<string, string> = {};
      header.forEach((h, idx) => {
        row[h] = readCsvCell((lines[i][idx] ?? '').trim());
      });

      const waContactId = row['wacontactid'] || row['phone'];
      if (!waContactId) {
        skipped++;
        continue;
      }
      const { phone, name, email, notes } = row;
      const problems = validateSync(plainToInstance(CreateContactDto, { waContactId, phone, name, email, notes }));
      if (problems.length) {
        errors.push(`Row ${i + 1}: ${problems.flatMap(p => Object.values(p.constraints ?? {})).join(', ')}`);
        continue;
      }

      try {
        const existing = await this.findContactByWaId(targetBusinessId, waContactId);
        if (existing) {
          if (row['name']) existing.name = row['name'];
          if (row['email']) existing.email = row['email'];
          if (row['phone']) existing.phone = row['phone'];
          if (row['notes']) existing.notes = row['notes'];
          if (row['tags'])
            existing.tags = row['tags']
              .split(';')
              .map(t => t.trim())
              .filter(Boolean);
          await this.contactRepo.save(existing);
        } else {
          const contact = this.contactRepo.create({
            businessId: targetBusinessId,
            waContactId,
            phone: row['phone'] || null,
            name: row['name'] || null,
            email: row['email'] || null,
            notes: row['notes'] || null,
            tags: row['tags']
              ? row['tags']
                  .split(';')
                  .map(t => t.trim())
                  .filter(Boolean)
              : null,
          });
          await this.contactRepo.save(contact);
        }
        imported++;
      } catch (err) {
        this.logger.warn(`Contact import row ${i + 1} failed: ${err instanceof Error ? err.message : String(err)}`);
        errors.push(`Row ${i + 1}: the contact could not be saved`);
      }
    }

    return { imported, skipped, errors };
  }

  async exportContactsCsv(businessId: string | null): Promise<string> {
    const contacts = await this.findAllContacts(businessId, { limit: MAX_IMPORT_ROWS });
    const header = 'waContactId,phone,name,email,notes,tags';
    const rows = contacts.map(c =>
      [c.waContactId, c.phone, c.name, c.email, c.notes, c.tags?.join(';')].map(csvCell).join(','),
    );
    return [header, ...rows].join('\n');
  }

  async exportConversationsCsv(businessId: string | null, numbers?: string[] | null): Promise<string> {
    const conversations = await this.findAllConversations(businessId, { numbers, limit: 10000 });
    const header = 'id,sessionId,chatId,chatName,status,assignedTo,assignedName,unreadCount,lastMessageAt,tags';
    const rows = conversations.map(c =>
      [
        ...[c.id, c.sessionId, c.chatId, c.chatName, c.status, c.assignedTo, c.assignedName].map(csvCell),
        String(c.unreadCount),
        c.lastMessageAt ? c.lastMessageAt.toISOString() : '',
        csvCell(c.tags?.join(';')),
      ].join(','),
    );
    return [header, ...rows].join('\n');
  }
}
