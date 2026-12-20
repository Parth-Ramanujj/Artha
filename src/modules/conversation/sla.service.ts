import { Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, Not, Repository } from 'typeorm';
import { SlaPolicy } from './entities/sla-policy.entity';
import { SlaEvent, SlaEventType } from './entities/sla-event.entity';
import { SlaTicket } from './entities/sla-ticket.entity';
import { Conversation, ConversationStatus } from './entities/conversation.entity';
import { CreateSlaPolicyDto, UpdateSlaPolicyDto } from './dto/sla-policy.dto';
import { AdvisorAlertService } from './advisor-alert.service';
import { BusinessService } from '../business/business.service';
import { notSuspended } from '../business/suspended';
import { ownersOf } from './owners';
import { DateTransformer } from '../../common/transformers/date.transformer';
import { createLogger } from '../../common/services/logger.service';

const CHECK_INTERVAL_MS = 60_000;
const CHECK_BATCH = 200;
/** Older messages are history replayed after a reconnect; they must not open tickets already overdue. */
const MAX_MESSAGE_AGE_MS = 2 * 60 * 60_000;
const MINUTE = 60_000;
const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / MINUTE));
const toDbDate = (date: Date) => DateTransformer.to(date) as Date;

type Target = 'first_response' | 'resolution';
const TARGET = {
  first_response: {
    met: SlaEventType.FIRST_RESPONSE_MET,
    breached: SlaEventType.FIRST_RESPONSE_BREACHED,
    minutes: 'firstResponseMinutes',
    dueAt: 'firstResponseDueAt',
    breachedAt: 'firstResponseBreachedAt',
    label: 'first response',
  },
  resolution: {
    met: SlaEventType.RESOLUTION_MET,
    breached: SlaEventType.RESOLUTION_BREACHED,
    minutes: 'resolutionMinutes',
    dueAt: 'resolutionDueAt',
    breachedAt: 'resolutionBreachedAt',
    label: 'resolution',
  },
} as const;

@Injectable()
export class SlaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('SlaService');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @InjectRepository(SlaPolicy, 'data') private readonly policyRepo: Repository<SlaPolicy>,
    @InjectRepository(SlaEvent, 'data') private readonly eventRepo: Repository<SlaEvent>,
    @InjectRepository(SlaTicket, 'data') private readonly ticketRepo: Repository<SlaTicket>,
    @InjectRepository(Conversation, 'data') private readonly conversationRepo: Repository<Conversation>,
    private readonly businesses: BusinessService,
    private readonly alerts: AdvisorAlertService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.checkDue(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** A message in a chat: a customer's opens a ticket, the business's first reply answers it. */
  async onMessage(conv: Conversation, fromMe: boolean, at: Date): Promise<void> {
    if (!conv.businessId || conv.chatId.endsWith('@g.us') || Date.now() - at.getTime() > MAX_MESSAGE_AGE_MS) return;
    const open = await this.ticketRepo.findOne({ where: { openKey: conv.id } });
    if (fromMe) {
      if (!open || open.firstRespondedAt || at < open.startedAt) return;
      const claim = await this.ticketRepo.update({ id: open.id, firstRespondedAt: IsNull() }, { firstRespondedAt: at });
      if (claim.affected) await this.finish(open, 'first_response', at);
      return;
    }
    if (open || conv.status === ConversationStatus.CLOSED) return;

    const defaults = await ownersOf(this.businesses, '');
    const owners = defaults.includes(conv.businessId) ? defaults : [conv.businessId];
    const policy = await this.policyRepo.findOne({
      where: { businessId: In(owners), enabled: true },
      order: { priority: 'ASC', createdAt: 'ASC' },
    });
    if (!policy) return;
    try {
      await this.ticketRepo.insert({
        businessId: conv.businessId,
        sessionId: conv.sessionId,
        conversationId: conv.id,
        openKey: conv.id,
        policyId: policy.id,
        policyName: policy.name,
        firstResponseMinutes: policy.firstResponseMinutes,
        resolutionMinutes: policy.resolutionMinutes,
        startedAt: at,
        firstResponseDueAt: new Date(at.getTime() + policy.firstResponseMinutes * MINUTE),
        resolutionDueAt: new Date(at.getTime() + policy.resolutionMinutes * MINUTE),
      });
    } catch (error) {
      // Another message of the same chat opened it at the same moment (unique openKey).
      if (!(await this.ticketRepo.exists({ where: { openKey: conv.id } }))) throw error;
    }
  }

  /** The chat was closed: the open ticket is resolved. */
  async onClosed(conv: Pick<Conversation, 'id'>, at = new Date()): Promise<void> {
    const open = await this.ticketRepo.findOne({ where: { openKey: conv.id } });
    if (!open) return;
    const claim = await this.ticketRepo.update(
      { id: open.id, resolvedAt: IsNull() },
      { resolvedAt: at, openKey: null },
    );
    if (claim.affected) await this.finish(open, 'resolution', at);
  }

  /** Records breaches of open tickets past a deadline and alerts each once. Returns how many. */
  async checkDue(now = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let alerted = 0;
    try {
      const base = { openKey: Not(IsNull()), ...(await notSuspended(this.businesses)) };
      const due = await this.ticketRepo.find({
        where: [
          {
            ...base,
            firstRespondedAt: IsNull(),
            firstResponseBreachedAt: IsNull(),
            firstResponseDueAt: LessThanOrEqual(toDbDate(now)),
          },
          { ...base, resolutionBreachedAt: IsNull(), resolutionDueAt: LessThanOrEqual(toDbDate(now)) },
        ],
        order: { startedAt: 'ASC' },
        take: CHECK_BATCH,
      });
      for (const ticket of due) {
        for (const target of ['first_response', 'resolution'] as const) {
          try {
            if (await this.breach(ticket, target, now)) alerted++;
          } catch (error) {
            this.logger.warn(`SLA breach check of ticket ${ticket.id} failed: ${error}`);
          }
        }
      }
    } catch (error) {
      this.logger.error(`SLA check failed: ${error}`);
    } finally {
      this.running = false;
    }
    return alerted;
  }

  private async breach(ticket: SlaTicket, target: Target, now: Date): Promise<boolean> {
    const t = TARGET[target];
    const dueAt = ticket[t.dueAt];
    if (dueAt > now || ticket[t.breachedAt] || (target === 'first_response' && ticket.firstRespondedAt)) return false;
    // Only one run may claim a breach, so a restart or an overlapping run never alerts twice.
    const claim = await this.ticketRepo.update(
      {
        id: ticket.id,
        openKey: Not(IsNull()),
        [t.breachedAt]: IsNull(),
        ...(target === 'first_response' ? { firstRespondedAt: IsNull() } : {}),
      },
      { [t.breachedAt]: now },
    );
    if (!claim.affected) return false;
    ticket[t.breachedAt] = now;
    await this.saveEvent(ticket, t.breached, null);
    const conv = await this.conversationRepo.findOne({ where: { id: ticket.conversationId } });
    const name = conv?.chatName || conv?.chatId.split('@')[0] || 'A customer';
    await this.alerts
      .alertSlaBreach(
        ticket.businessId,
        { conversationId: ticket.conversationId, sessionId: ticket.sessionId, name },
        ticket.policyName,
        t.label,
        minutesBetween(dueAt, now),
      )
      .catch(error => this.logger.warn(`SLA breach alert of ticket ${ticket.id} failed: ${error}`));
    return true;
  }

  /** The reply or the close came: a breach already recorded gets its real minutes, otherwise met or late. */
  private async finish(ticket: SlaTicket, target: Target, at: Date) {
    const t = TARGET[target];
    const actual = minutesBetween(ticket.startedAt, at);
    if (ticket[t.breachedAt]) {
      await this.eventRepo.update({ ticketId: ticket.id, type: t.breached }, { actualMinutes: actual, resolvedAt: at });
      return;
    }
    await this.saveEvent(ticket, actual > ticket[t.minutes] ? t.breached : t.met, actual, at, target);
  }

  private saveEvent(ticket: SlaTicket, type: SlaEventType, actual: number | null, at?: Date, target?: Target) {
    const t =
      TARGET[
        target ??
          (type === SlaEventType.RESOLUTION_BREACHED || type === SlaEventType.RESOLUTION_MET
            ? 'resolution'
            : 'first_response')
      ];
    return this.eventRepo.save(
      this.eventRepo.create({
        businessId: ticket.businessId,
        sessionId: ticket.sessionId,
        ticketId: ticket.id,
        conversationId: ticket.conversationId,
        policyId: ticket.policyId,
        type,
        targetMinutes: ticket[t.minutes],
        actualMinutes: actual,
        deadlineAt: ticket[t.dueAt],
        resolvedAt: at ?? null,
      }),
    );
  }

  async findAllPolicies(businessId: string) {
    return this.policyRepo.find({
      where: { businessId },
      order: { priority: 'ASC', createdAt: 'DESC' },
    });
  }

  async findOnePolicy(id: string, businessId: string) {
    const policy = await this.policyRepo.findOne({ where: { id, businessId } });
    if (!policy) throw new NotFoundException('SLA policy not found');
    return policy;
  }

  async createPolicy(businessId: string, dto: CreateSlaPolicyDto) {
    const policy = this.policyRepo.create({ ...dto, businessId });
    return this.policyRepo.save(policy);
  }

  async updatePolicy(id: string, businessId: string, dto: UpdateSlaPolicyDto) {
    const policy = await this.findOnePolicy(id, businessId);
    Object.assign(policy, dto);
    return this.policyRepo.save(policy);
  }

  async removePolicy(id: string, businessId: string) {
    const policy = await this.findOnePolicy(id, businessId);
    await this.policyRepo.remove(policy);
  }

  /** `numbers`: the key's number limit; null means every number. */
  private eventQuery(businessId: Promise<string[]>, numbers: string[] | null) {
    return businessId.then(owners => {
      const qb = this.eventRepo.createQueryBuilder('e').where('e.businessId IN (:...owners)', { owners });
      return numbers ? qb.andWhere('e.sessionId IN (:...numbers)', { numbers: numbers.length ? numbers : [''] }) : qb;
    });
  }

  async getEvents(
    businessId: string,
    opts?: { conversationId?: string; type?: string; limit?: number; offset?: number },
    numbers: string[] | null = null,
  ) {
    const qb = (await this.eventQuery(ownersOf(this.businesses, businessId), numbers)).orderBy('e.createdAt', 'DESC');

    if (opts?.conversationId) qb.andWhere('e.conversationId = :cid', { cid: opts.conversationId });
    if (opts?.type) qb.andWhere('e.type = :type', { type: opts.type });
    qb.take(Math.min(opts?.limit || 200, 500));
    if (opts?.offset) qb.skip(opts.offset);

    return qb.getMany();
  }

  async getBreachStats(businessId: string, numbers: string[] | null = null) {
    const count = async (types: SlaEventType[]) =>
      (await this.eventQuery(ownersOf(this.businesses, businessId), numbers))
        .andWhere('e.type IN (:...types)', { types })
        .getCount();
    const breaches = await count([SlaEventType.FIRST_RESPONSE_BREACHED, SlaEventType.RESOLUTION_BREACHED]);
    const met = await count([SlaEventType.FIRST_RESPONSE_MET, SlaEventType.RESOLUTION_MET]);
    const total = met + breaches;
    return { total, breaches, met, complianceRate: total > 0 ? Math.round((met / total) * 100) : null };
  }
}
