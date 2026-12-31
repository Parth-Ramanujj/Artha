import { randomBytes } from 'crypto';
import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository, MoreThan, MoreThanOrEqual, In, Not, Raw } from 'typeorm';
import { Lead, LeadClassifiedBy, LeadInterest, LeadStatus, LeadTemperature } from './entities/lead.entity';
import type { LeadClassification } from './lead-classifier.service';
import { Agent } from './entities/agent.entity';
import { phoneOfChat } from './inbound-message-filter';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import { chatKind } from '../../engine/identity/wa-id';
import {
  deleteChatText,
  deleteSocialChat,
  ownerIds,
  personOfChat,
  sessionIdsOf,
  socialChat,
} from '../privacy/person-data';
import { WorkflowRun } from './entities/workflow-run.entity';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { KeyedMutationQueue } from '../../common/utils/keyed-mutation-queue';

export type LeadWithFollowup = Lead & { followupSentAt: Date | null; followupRepliedAt: Date | null };

export interface LeadFilters {
  status?: LeadStatus;
  temperature?: LeadTemperature;
  /** Part of the lead number, phone or name. */
  search?: string;
}

export interface LeadStats {
  total: number;
  byStatus: Partial<Record<LeadStatus, number>>;
  byTemperature: Partial<Record<LeadTemperature, number>>;
  newSince: number;
  followupSent: number;
}

/** mainService of the plain lead captured from a customer's first message, before a flow learns more. */
const INBOUND_MAIN_SERVICE = 'general';

/** Statuses no person has acted on yet, so a flow or an AI call may still change them. */
const OPEN_STATUSES = [LeadStatus.NEW, LeadStatus.QUALIFIED, LeadStatus.ASSIGNED, LeadStatus.UNASSIGNED];

/** Won, lost or closed: the work on this lead is over, so a customer who writes again is a new lead. */
const FINISHED_STATUSES = [LeadStatus.CONVERTED, LeadStatus.CLOSED, LeadStatus.LOST];

/** Older leads can hold the digits of a privacy or social id as their phone; that is no number to call. */
const realPhone = (lead: Pick<Lead, 'chatId' | 'customerPhone'>): string =>
  !phoneOfChat(lead.chatId) && lead.customerPhone === lead.chatId.replace(/\D/g, '') ? '' : lead.customerPhone;

/** Time-ordered and collision-safe (the old 5 random digits clashed with the UNIQUE leadNumber). */
function generateLeadNumber(prefix: string): string {
  const time = Date.now().toString(36).toUpperCase();
  const random = randomBytes(3).toString('hex').toUpperCase();
  return `LD-${prefix}-${time}${random}`;
}

export interface CreateLeadDto {
  businessId: string;
  sessionId?: string;
  chatId: string;
  customerPhone: string;
  customerName?: string;
  mainService: string;
  selectedService: string;
  productCategory?: string;
  subProduct?: string;
  claimIssueType?: string;
  insuranceCompany?: string;
  issueDescription?: string;
  pincode: string;
  city?: string;
  state?: string;
  matchedAgent?: Agent;
  workflowId?: string;
  conversationId?: string;
  metadata?: Record<string, unknown>;
}

export interface InboundLead {
  businessId: string;
  sessionId: string;
  chatId: string;
  customerPhone?: string;
  customerName?: string;
  firstMessage?: string;
  /** Where the chat came from; WhatsApp unless said otherwise. */
  source?: 'whatsapp' | 'instagram' | 'facebook' | 'telegram' | 'youtube' | 'x' | 'linkedin';
}

@Injectable()
export class LeadService {
  private readonly logger = new Logger(LeadService.name);
  private readonly writes = new KeyedMutationQueue();

  constructor(
    @InjectRepository(Lead, 'data')
    private readonly leadRepo: Repository<Lead>,
    @InjectRepository(Agent, 'data')
    private readonly agentRepo: Repository<Agent>,
    @Optional()
    @InjectRepository(FollowupAttempt, 'data')
    private readonly attemptRepo?: Repository<FollowupAttempt>,
  ) {}

  /**
   * Looks for a customer's lead and writes it one at a time per business; otherwise two messages that arrive
   * together both find no lead and both add one.
   * shortcut: works inside one server process, add a unique index when more than one runs.
   */
  private inOrder<T>(businessId: string, work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.writes.enqueue(businessId, () => work().then(resolve, reject));
    });
  }

  createOrUpdateLead(dto: CreateLeadDto): Promise<Lead> {
    return this.inOrder(dto.businessId, () => this.findAndSaveLead(dto));
  }

  private async findAndSaveLead(dto: CreateLeadDto): Promise<Lead> {
    const cleanPhone = dto.customerPhone.replace(/[^0-9]/g, '');

    // 1. Reuse instead of duplicating: the same service asked again within 10 minutes, or the plain
    // lead captured from this customer's first WhatsApp message (now learning what they want).
    // Without a phone the chat identifies the customer; with one, it also finds their lead from before it was known.
    const unknownPhone = phoneOfChat(dto.chatId) ? [''] : ['', dto.chatId.replace(/\D/g, '')];
    const customer: FindOptionsWhere<Lead>[] = cleanPhone
      ? [{ customerPhone: cleanPhone }, { chatId: dto.chatId, customerPhone: In(unknownPhone) }]
      : [{ chatId: dto.chatId }];
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    const existing =
      (await this.leadRepo.findOne({
        where: customer.map(c => ({
          ...c,
          businessId: dto.businessId,
          mainService: dto.mainService,
          createdAt: MoreThan(tenMinutesAgo),
        })),
        order: { createdAt: 'DESC' },
      })) ??
      (await this.leadRepo.findOne({
        where: customer.map(c => ({
          ...c,
          // This lead can be years old: one a person already worked on stays as it is and this becomes a new lead.
          status: In(OPEN_STATUSES),
          businessId: dto.businessId,
          mainService: INBOUND_MAIN_SERVICE,
        })),
        order: { createdAt: 'DESC' },
      }));

    if (existing) {
      existing.customerPhone = cleanPhone || realPhone(existing);
      existing.mainService = dto.mainService || existing.mainService;
      existing.selectedService = dto.selectedService || existing.selectedService;
      existing.productCategory = dto.productCategory || existing.productCategory;
      existing.subProduct = dto.subProduct || existing.subProduct;
      existing.claimIssueType = dto.claimIssueType || existing.claimIssueType;
      existing.insuranceCompany = dto.insuranceCompany || existing.insuranceCompany;
      existing.issueDescription = dto.issueDescription || existing.issueDescription;
      existing.pincode = dto.pincode || existing.pincode;
      existing.workflowId = dto.workflowId || existing.workflowId;
      existing.conversationId = dto.conversationId || existing.conversationId;
      existing.customerName = existing.customerName || dto.customerName || null;

      if (dto.matchedAgent) {
        existing.matchedAgentId = dto.matchedAgent.id;
        existing.matchedAgentName = dto.matchedAgent.name;
        existing.matchedAgentPhone = dto.matchedAgent.phone;
        if (OPEN_STATUSES.includes(existing.status)) existing.status = LeadStatus.ASSIGNED;
      } else if (existing.status === LeadStatus.NEW) {
        existing.status = LeadStatus.QUALIFIED;
      }

      existing.metadata = { ...(existing.metadata || {}), ...(dto.metadata || {}) };
      const saved = await this.leadRepo.save(existing);
      this.logger.log(`Updated existing lead ${saved.leadNumber} for ${cleanPhone}`);
      return saved;
    }

    const leadNumber = generateLeadNumber(dto.mainService === 'mutual_fund' ? 'MF' : 'INS');

    const newLead = this.leadRepo.create({
      leadNumber,
      businessId: dto.businessId,
      sessionId: dto.sessionId || null,
      chatId: dto.chatId,
      customerPhone: cleanPhone,
      customerName: dto.customerName || null,
      mainService: dto.mainService,
      selectedService: dto.selectedService,
      productCategory: dto.productCategory || null,
      subProduct: dto.subProduct || null,
      claimIssueType: dto.claimIssueType || null,
      insuranceCompany: dto.insuranceCompany || null,
      issueDescription: dto.issueDescription || null,
      pincode: dto.pincode,
      city: dto.city || null,
      state: dto.state || null,
      matchedAgentId: dto.matchedAgent?.id || null,
      matchedAgentName: dto.matchedAgent?.name || null,
      matchedAgentPhone: dto.matchedAgent?.phone || null,
      status: dto.matchedAgent ? LeadStatus.ASSIGNED : LeadStatus.QUALIFIED,
      workflowId: dto.workflowId || null,
      conversationId: dto.conversationId || null,
      metadata: dto.metadata || null,
    });

    const saved = await this.leadRepo.save(newLead);
    this.logger.log(`Created qualified lead ${saved.leadNumber} for phone ${cleanPhone}`);

    // 3. Update agent lead capacity counter if assigned
    if (dto.matchedAgent?.id) {
      await this.agentRepo.increment({ id: dto.matchedAgent.id }, 'currentLeadsCount', 1).catch(() => {});
    }

    return saved;
  }

  captureInboundLead(input: InboundLead): Promise<{ lead: Lead; created: boolean }> {
    return this.inOrder(input.businessId, () =>
      this.findOrAddInboundLead(input).catch(err => {
        // Another server process added this customer's lead a moment ago: it is found now.
        if (isUniqueConstraintError(err)) return this.findOrAddInboundLead(input);
        throw err;
      }),
    );
  }

  private async findOrAddInboundLead(input: InboundLead): Promise<{ lead: Lead; created: boolean }> {
    const source = input.source ?? 'whatsapp';
    const digits = (input.customerPhone ?? '').replace(/[^0-9]/g, '');
    // Empty when WhatsApp hides the number behind a privacy id; the chat then identifies the lead.
    const cleanPhone = digits.length >= 7 ? digits : '';

    // Only an unfinished lead is reused, also when a finished one is newer.
    const open = { businessId: input.businessId, status: Not(In(FINISHED_STATUSES)) };
    const existing = await this.leadRepo.findOne({
      where: [...(cleanPhone ? [{ ...open, customerPhone: cleanPhone }] : []), { ...open, chatId: input.chatId }],
      order: { createdAt: 'DESC' },
    });
    if (existing) {
      let changed = false;
      if (!existing.customerName && input.customerName) {
        existing.customerName = input.customerName;
        changed = true;
      }
      const phone = realPhone(existing) || cleanPhone;
      if (phone !== existing.customerPhone) {
        existing.customerPhone = phone;
        changed = true;
      }
      return { lead: changed ? await this.leadRepo.save(existing) : existing, created: false };
    }

    // A returning customer keeps the name and the number known from the finished lead of this chat.
    const finished = await this.leadRepo.findOne({
      where: { businessId: input.businessId, chatId: input.chatId },
      order: { createdAt: 'DESC' },
    });
    const customerPhone = cleanPhone || (finished ? realPhone(finished) : '');

    const leadNumber = generateLeadNumber(
      source === 'instagram'
        ? 'IG'
        : source === 'facebook'
          ? 'FB'
          : source === 'telegram'
            ? 'TG'
            : source === 'youtube'
              ? 'YT'
              : source === 'x'
                ? 'X'
                : source === 'linkedin'
                  ? 'LI'
                  : 'WA',
    );
    const saved = await this.leadRepo.save(
      this.leadRepo.create({
        leadNumber,
        businessId: input.businessId,
        sessionId: input.sessionId,
        chatId: input.chatId,
        customerPhone,
        customerName: input.customerName || finished?.customerName || null,
        mainService: INBOUND_MAIN_SERVICE,
        selectedService: `${source}_enquiry`,
        pincode: '',
        status: LeadStatus.NEW,
        metadata: { source: `${source}_inbound` },
        firstMessage: input.firstMessage?.slice(0, 2000) || null,
      }),
    );
    this.logger.log(`Captured inbound lead ${saved.leadNumber} for ${customerPhone || input.chatId}`);
    return { lead: saved, created: true };
  }

  // Automatic classification never overwrites a choice a person made in the dashboard.
  async applyAutoClassification(id: string, result: LeadClassification): Promise<void> {
    const lead = await this.leadRepo.findOne({ where: { id }, select: { id: true, classifiedBy: true } });
    if (!lead || lead.classifiedBy === LeadClassifiedBy.MANUAL) return;
    await this.leadRepo.update(
      { id },
      {
        temperature: result.temperature,
        interest: result.interest,
        classifiedBy: result.classifiedBy,
        classificationReason: result.reason || null,
      },
    );
  }

  async updateClassification(
    id: string,
    change: { temperature?: LeadTemperature; interest?: LeadInterest },
    businessId?: string,
  ): Promise<Lead> {
    const lead = await this.leadRepo.findOne({ where: { id, ...(businessId ? { businessId } : {}) } });
    if (!lead) throw new NotFoundException('Lead not found');
    if (change.temperature) lead.temperature = change.temperature;
    if (change.interest) lead.interest = change.interest;
    lead.customerPhone = realPhone(lead);
    lead.classifiedBy = LeadClassifiedBy.MANUAL;
    lead.classificationReason = 'Set by a team member';
    return this.leadRepo.save(lead);
  }

  private listWhere(businessId?: string, filters: LeadFilters = {}) {
    const base: FindOptionsWhere<Lead> = {
      ...(businessId ? { businessId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.temperature ? { temperature: filters.temperature } : {}),
    };
    const search = filters.search?.trim().toLowerCase();
    if (!search) return base;
    const contains = Raw(column => `LOWER(${column}) LIKE :leadSearch ESCAPE '!'`, {
      leadSearch: `%${search.replace(/[!%_]/g, '!$&')}%`,
    });
    return [
      { ...base, leadNumber: contains },
      { ...base, customerPhone: contains },
      { ...base, customerName: contains },
    ];
  }

  /** The newest 500 leads, for callers that do not page. */
  async listLeads(businessId?: string, filters?: LeadFilters): Promise<LeadWithFollowup[]> {
    const where = this.listWhere(businessId, filters);
    return this.withFollowups(
      await this.leadRepo.find({ where, order: { createdAt: 'DESC', id: 'DESC' }, take: 500 }),
      businessId,
    );
  }

  async pageLeads(
    businessId: string | undefined,
    filters: LeadFilters,
    window: { limit: number; offset: number },
  ): Promise<{ data: LeadWithFollowup[]; total: number }> {
    const [leads, total] = await this.leadRepo.findAndCount({
      where: this.listWhere(businessId, filters),
      order: { createdAt: 'DESC', id: 'DESC' },
      take: window.limit,
      skip: window.offset,
    });
    return { data: await this.withFollowups(leads, businessId), total };
  }

  /** Counts over all leads of the business, for the tiles and filter menus of the Leads page. */
  async leadStats(businessId: string | undefined, since: Date): Promise<LeadStats> {
    const where = businessId ? { businessId } : {};
    const groups = await this.leadRepo
      .createQueryBuilder('l')
      .select('l.status', 'status')
      .addSelect('l.temperature', 'temperature')
      .addSelect('COUNT(*)', 'count')
      .where(where)
      .groupBy('l.status')
      .addGroupBy('l.temperature')
      .getRawMany<{ status: LeadStatus; temperature: LeadTemperature | null; count: string | number }>();
    const stats: LeadStats = { total: 0, byStatus: {}, byTemperature: {}, newSince: 0, followupSent: 0 };
    for (const { status, temperature, count } of groups) {
      const n = Number(count);
      stats.total += n;
      stats.byStatus[status] = (stats.byStatus[status] ?? 0) + n;
      if (temperature) stats.byTemperature[temperature] = (stats.byTemperature[temperature] ?? 0) + n;
    }
    stats.newSince = await this.leadRepo.count({ where: { ...where, createdAt: MoreThanOrEqual(since) } });
    if (this.attemptRepo) {
      const attempts = this.attemptRepo.createQueryBuilder('a').select('a.chatId');
      if (businessId) attempts.where('a.businessId = :businessId', { businessId });
      stats.followupSent = await this.leadRepo
        .createQueryBuilder('l')
        .where(where)
        .andWhere(`l.chatId IN (${attempts.getQuery()})`)
        .setParameters(attempts.getParameters())
        .getCount();
    }
    return stats;
  }

  private async withFollowups(rows: Lead[], businessId?: string): Promise<LeadWithFollowup[]> {
    const leads = rows.map(l => ({ ...l, customerPhone: realPhone(l) }));
    if (leads.length === 0 || !this.attemptRepo) {
      return leads.map(l => ({ ...l, followupSentAt: null, followupRepliedAt: null }));
    }

    const attempts = await this.attemptRepo.find({
      where: {
        chatId: In([...new Set(leads.map(l => l.chatId))]),
        ...(businessId ? { businessId } : {}),
      },
      order: { sentAt: 'ASC' },
    });
    const firstAttempt = new Map<string, FollowupAttempt>();
    for (const a of attempts) if (!firstAttempt.has(a.chatId)) firstAttempt.set(a.chatId, a);

    return leads.map(l => {
      const attempt = firstAttempt.get(l.chatId);
      return { ...l, followupSentAt: attempt?.sentAt ?? null, followupRepliedAt: attempt?.recoveredAt ?? null };
    });
  }

  async getLeadById(id: string): Promise<Lead | null> {
    return this.leadRepo.findOne({ where: { id } });
  }

  /**
   * Deletes a lead when the customer asks, with the stored messages of its chat with this business: a WhatsApp
   * chat on every number of the business, or the social chat (ig:, fb:, tg:, yt:, x:, li:) it came from.
   * The contact, deals, call records and other leads (without their first message) stay; PersonErasureService
   * removes those too.
   */
  async deleteLead(id: string, businessId?: string): Promise<{ deleted: true }> {
    const lead = await this.leadRepo.findOne({ where: { id, ...(businessId ? { businessId } : {}) } });
    if (!lead) throw new NotFoundException('Lead not found');
    const social = socialChat(lead.chatId);
    await this.leadRepo.manager.transaction(async m => {
      await m.delete(Lead, { id: lead.id });
      const owners = await ownerIds(m, lead.businessId);
      if (social) {
        await m.delete(WorkflowRun, { businessId: In(owners), chatId: lead.chatId });
        await m.update(Lead, { businessId: In(owners), chatId: lead.chatId }, { firstMessage: null });
        if (lead.sessionId) await deleteSocialChat(m, owners, [lead.sessionId], social[2]);
      } else if (chatKind(lead.chatId) === 'individual') {
        // A workflow can save a lead from a group; the group's messages belong to its other members too.
        const person = await personOfChat(m, lead.chatId, realPhone(lead));
        await deleteChatText(m, owners, await sessionIdsOf(m, owners, [lead.sessionId]), person);
      }
    });
    this.logger.log(`Deleted lead ${lead.leadNumber} on request`);
    return { deleted: true };
  }

  async updateLeadStatus(id: string, status: LeadStatus, businessId?: string): Promise<Lead> {
    const lead = await this.leadRepo.findOne({ where: { id, ...(businessId ? { businessId } : {}) } });
    if (!lead) throw new NotFoundException('Lead not found');
    lead.status = status;
    lead.customerPhone = realPhone(lead);
    if (status === LeadStatus.CONTACTED) {
      lead.contactedAt = new Date();
    }
    return this.leadRepo.save(lead).catch(err => {
      if (!isUniqueConstraintError(err)) throw err;
      throw new ConflictException('This customer already has a new lead. Use that one, or pick another status.');
    });
  }
}
