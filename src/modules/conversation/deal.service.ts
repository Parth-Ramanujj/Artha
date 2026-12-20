import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Deal, DealStage } from './entities/deal.entity';
import { Contact } from './entities/contact.entity';
import { Conversation } from './entities/conversation.entity';
import { Reminder } from './entities/reminder.entity';
import { CreateDealDto, UpdateDealDto } from './dto/deal.dto';
import { BusinessService } from '../business/business.service';
import { ownersOf } from './owners';
import { createLogger } from '../../common/services/logger.service';

interface DealLinkInput {
  contactId?: string | null;
  conversationId?: string | null;
}

const digitsOf = (phone: string | null) => (phone ?? '').replace(/\D/g, '');

@Injectable()
export class DealService {
  private readonly logger = createLogger('DealService');

  constructor(
    @InjectRepository(Deal, 'data')
    private readonly dealRepo: Repository<Deal>,
    @InjectRepository(Contact, 'data')
    private readonly contactRepo: Repository<Contact>,
    @InjectRepository(Conversation, 'data')
    private readonly conversationRepo: Repository<Conversation>,
    private readonly businessService: BusinessService,
  ) {}

  async findAll(
    businessId: string,
    filter?: { stage?: string; priority?: string; search?: string; contactId?: string },
  ): Promise<Deal[]> {
    const owners = await ownersOf(this.businessService, businessId);
    const qb = this.dealRepo
      .createQueryBuilder('deal')
      .where('deal.businessId IN (:...owners)', { owners })
      .orderBy('deal.updatedAt', 'DESC');

    if (filter?.stage) {
      qb.andWhere('deal.stage = :stage', { stage: filter.stage });
    }
    if (filter?.contactId) {
      qb.andWhere('deal.contactId = :contactId', { contactId: filter.contactId });
    }
    if (filter?.priority) {
      qb.andWhere('deal.priority = :priority', { priority: filter.priority });
    }
    if (filter?.search) {
      qb.andWhere(
        '(LOWER(deal.title) LIKE LOWER(:search) OR LOWER(deal.contactName) LIKE LOWER(:search) OR LOWER(deal.company) LIKE LOWER(:search) OR deal.contactPhone LIKE :search)',
        { search: `%${filter.search}%` },
      );
    }

    return this.withChats(owners, await qb.getMany());
  }

  async findOne(id: string, businessId: string): Promise<Deal> {
    const deal = await this.dealRepo.findOne({
      where: { id, businessId: In(await ownersOf(this.businessService, businessId)) },
    });
    if (!deal) {
      throw new NotFoundException(`Deal with ID "${id}" not found`);
    }
    return deal;
  }

  async create(businessId: string, dto: CreateDealDto): Promise<Deal> {
    const owners = await ownersOf(this.businessService, businessId);
    const contact = await this.resolveLinks(owners, dto);
    const contactName = dto.contactName ?? contact?.name ?? null;
    const contactPhone = dto.contactPhone ?? contact?.phone ?? null;
    if (!contactName || !contactPhone) {
      throw new BadRequestException('contactName and contactPhone are required unless a contact is linked');
    }

    const deal = this.dealRepo.create({
      ...dto,
      contactName,
      contactPhone,
      contactId: dto.contactId ?? null,
      conversationId: dto.conversationId ?? (await this.findChatFor(owners, contact, contactPhone)),
      businessId: owners[0],
      amount: dto.amount ?? 0,
      stage: dto.stage ?? DealStage.LEAD,
      stageChangedAt: new Date(),
      assignedTo: dto.assignedTo ?? 'Unassigned',
    });
    const saved = await this.dealRepo.save(deal);
    this.logger.log(`Created new deal "${saved.title}" for business=${owners[0]}`, { dealId: saved.id });
    return saved;
  }

  async update(id: string, businessId: string, dto: UpdateDealDto): Promise<Deal> {
    const deal = await this.findOne(id, businessId);
    const owners = await ownersOf(this.businessService, businessId);
    let contact = await this.resolveLinks(owners, dto);
    const previousStage = deal.stage;
    const person = () => `${deal.contactId ?? ''}|${digitsOf(deal.contactPhone)}`;
    const previousPerson = person();
    const { contactId: previousContactId, contactPhone: previousPhone } = deal;
    // Fields that were not sent are undefined on the dto: copying them would empty the deal and restart its stage clock.
    Object.assign(deal, Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined)));
    if (deal.contactId && !contact) {
      contact = await this.contactRepo.findOne({ where: { id: deal.contactId, businessId: In(owners) } });
    }
    // Only the phone was changed, to one that is not the linked contact's: the deal is now about someone else.
    const phone = digitsOf(deal.contactPhone);
    if (
      deal.contactId === previousContactId &&
      phone !== digitsOf(previousPhone) &&
      ![contact?.phone, contact?.waContactId].some(own => own && digitsOf(own) === phone)
    ) {
      deal.contactId = null;
      contact = null;
    }
    // A deal moved to another person must not keep the first one's chat: follow-ups would reach the wrong customer.
    if (person() !== previousPerson && dto.conversationId === undefined) deal.conversationId = null;
    // Deals made before auto-linking (or before the customer first wrote) get their chat on the next edit.
    if (!deal.conversationId) {
      deal.conversationId = await this.findChatFor(owners, contact, deal.contactPhone);
    }
    // Stage-based follow-ups count idle time from the stage change, so a deal moved to a new stage is not nudged at once.
    if (deal.stage !== previousStage) deal.stageChangedAt = new Date();
    const updated = await this.dealRepo.save(deal);
    this.logger.log(`Updated deal "${updated.title}" for business=${businessId}`, {
      dealId: updated.id,
      stage: updated.stage,
    });
    return updated;
  }

  async remove(id: string, businessId: string): Promise<void> {
    const deal = await this.findOne(id, businessId);
    // Its reminders go too: they would keep notifying staff about a deal that is gone.
    await this.dealRepo.manager.transaction(async db => {
      await db.delete(Reminder, { dealId: id });
      await db.remove(deal);
    });
    this.logger.log(`Removed deal "${id}" for business=${businessId}`);
  }

  private async resolveLinks(owners: string[], link: DealLinkInput): Promise<Contact | null> {
    const scope = { businessId: In(owners) };
    let contact: Contact | null = null;
    if (link.contactId) {
      contact = await this.contactRepo.findOne({ where: { id: link.contactId, ...scope } });
      if (!contact) throw new BadRequestException(`Linked contact "${link.contactId}" not found`);
    }
    if (link.conversationId) {
      const conversation = await this.conversationRepo.findOne({ where: { id: link.conversationId, ...scope } });
      if (!conversation) throw new BadRequestException(`Linked conversation "${link.conversationId}" not found`);
    }
    return contact;
  }

  /**
   * The WhatsApp chat a deal belongs to, so deal-stage follow-ups can reach it: the linked contact's chat,
   * else the 1:1 chat for the deal phone. The most recently active match wins; null when none exists yet.
   */
  private async findChatFor(owners: string[], contact: Contact | null, phone: string | null): Promise<string | null> {
    const chatIds = this.chatIdsOf(contact?.waContactId, phone);
    if (chatIds.length === 0) return null;
    const chat = await this.conversationRepo.findOne({
      where: { chatId: In(chatIds), businessId: In(owners) },
      order: { lastMessageAt: 'DESC' },
    });
    return chat?.id ?? null;
  }

  private chatIdsOf(waContactId: string | undefined, phone: string | null): string[] {
    const chatIds = waContactId ? [waContactId] : [];
    const digits = digitsOf(phone);
    // shortcut: phone-to-chat matching only covers @c.us chats; an @lid-only chat links via its contact instead.
    if (digits.length >= 8) chatIds.push(`${digits}@c.us`);
    return chatIds;
  }

  /**
   * Shows the chat of deals whose customer first wrote after the deal was saved. Nothing is stored here.
   * Two lookups per 500 such deals, which also stays below the database's limit on bound values.
   */
  private async withChats(owners: string[], deals: Deal[]): Promise<Deal[]> {
    const unlinked = deals.filter(d => !d.conversationId);
    for (let i = 0; i < unlinked.length; i += 500) {
      const batch = unlinked.slice(i, i + 500);
      const contactIds = batch.flatMap(d => d.contactId ?? []);
      const contacts = contactIds.length
        ? await this.contactRepo.find({
            where: { id: In(contactIds), businessId: In(owners) },
            select: { id: true, waContactId: true },
          })
        : [];
      const waIds = new Map(contacts.map(c => [c.id, c.waContactId]));
      const chatIds = batch.map(d => this.chatIdsOf(waIds.get(d.contactId ?? ''), d.contactPhone));
      const chats = await this.conversationRepo.find({
        where: { chatId: In(chatIds.flat()), businessId: In(owners) },
        select: { id: true, chatId: true },
        order: { lastMessageAt: 'ASC' },
      });
      // Oldest first, so the most recently active chat of each number is the one that stays.
      const latest = new Map(chats.map((c, at) => [c.chatId, { id: c.id, at }]));
      batch.forEach((deal, n) => {
        const own = chatIds[n].flatMap(id => latest.get(id) ?? []).sort((a, b) => b.at - a.at);
        deal.conversationId = own[0]?.id ?? null;
      });
    }
    return deals;
  }

  async getMetrics(businessId: string): Promise<{
    totalValue: number;
    activeCount: number;
    wonCount: number;
    lostCount: number;
    winRate: number;
    byStage: Record<string, { count: number; totalAmount: number }>;
  }> {
    // Counted in the database: one row per stage, not every deal loaded into memory (PERF-01).
    const rows = await this.dealRepo
      .createQueryBuilder('d')
      .select('d.stage', 'stage')
      .addSelect('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(d.amount), 0)', 'total')
      .where('d.businessId IN (:...owners)', { owners: await ownersOf(this.businessService, businessId) })
      .groupBy('d.stage')
      .getRawMany<{ stage: DealStage; count: string | number; total: string | number | null }>();
    let totalValue = 0;
    let wonCount = 0;
    let lostCount = 0;
    let activeCount = 0;
    const byStage: Record<string, { count: number; totalAmount: number }> = {};

    for (const r of rows) {
      const count = Number(r.count);
      const totalAmount = Number(r.total) || 0;
      totalValue += totalAmount;
      if (r.stage === DealStage.WON) wonCount += count;
      else if (r.stage === DealStage.LOST) lostCount += count;
      else activeCount += count;
      byStage[r.stage] = { count, totalAmount };
    }

    const closed = wonCount + lostCount;
    const winRate = closed > 0 ? Math.round((wonCount / closed) * 100) : 0;

    return {
      totalValue,
      activeCount,
      wonCount,
      lostCount,
      winRate,
      byStage,
    };
  }
}
