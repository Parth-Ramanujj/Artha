import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan, LessThanOrEqual, In } from 'typeorm';
import { ScheduledMessage, ScheduledMessageStatus } from './entities/scheduled-message.entity';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { CampaignRecipient, RecipientStatus } from './entities/campaign-recipient.entity';
import { ContactConsent, ConsentStatus } from './entities/contact-consent.entity';
import { Template } from '../template/entities/template.entity';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { EngineStatus } from '../../engine/interfaces/whatsapp-engine.interface';
import {
  CreateScheduledMessageDto,
  CreateCampaignDto,
  UpdateCampaignDto,
  AddCampaignRecipientsDto,
  UpdateConsentDto,
  ScheduleCampaignDto,
} from './dto/campaign.dto';
import { createLogger } from '../../common/services/logger.service';
import { sessionScopeVisible } from '../../common/security/session-scope';
import { EngineType, Session } from '../session/entities/session.entity';
import { notSuspended } from '../business/suspended';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { BusinessService } from '../business/business.service';
import { Conversation } from '../conversation/entities/conversation.entity';
import type { Contact } from '../conversation/entities/contact.entity';
import { ContactSegmentService } from '../conversation/contact-segment.service';
import { DND_TAG, hasDndTag } from '../conversation/dnd';
import { LidMappingStoreService } from '../../engine/identity/lid-mapping-store.service';
import { metaTemplateComponents, readMetaTemplate } from './campaign-meta-template';
import { MessageCostsService } from '../message-costs/message-costs.service';
import { WalletService } from '../wallet/wallet.service';

export const OPTED_OUT_REASON = 'Contact opted out (DND)';
/** What a claimed row reads until its send is confirmed: the honest state after a crash. */
const INTERRUPTED = 'Sending was interrupted; the message may have arrived';
const PLAN_ENDED = "The sales agent's plan for this business has ended";
const NOT_YOUR_NUMBER = 'That WhatsApp number is not available to this business';

const MAX_RECIPIENTS_PER_CAMPAIGN = 10_000;

const MAX_SCHEDULED_PER_BUSINESS = 1_000;

/** Later than this a scheduled message is out of date (an offer or reminder for yesterday), so it is not sent. */
const MAX_LATE_MS = 24 * 3_600_000;

@Injectable()
export class CampaignService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('CampaignService');
  private schedulerTimer?: ReturnType<typeof setInterval>;
  private ticking = false;
  /** The delivery worker of each campaign. A later start waits for the earlier worker, so two never run at once. */
  private readonly workers = new Map<string, Promise<void>>();

  constructor(
    @InjectRepository(ScheduledMessage, 'data')
    private readonly scheduledRepo: Repository<ScheduledMessage>,
    @InjectRepository(Campaign, 'data')
    private readonly campaignRepo: Repository<Campaign>,
    @InjectRepository(CampaignRecipient, 'data')
    private readonly recipientRepo: Repository<CampaignRecipient>,
    @InjectRepository(ContactConsent, 'data')
    private readonly consentRepo: Repository<ContactConsent>,
    @InjectRepository(Template, 'data')
    private readonly templateRepo: Repository<Template>,
    private readonly businessService: BusinessService,
    private readonly engines: EngineRegistry,
    @InjectRepository(Conversation, 'data')
    private readonly conversationRepo: Repository<Conversation>,
    @Optional() private readonly messageCosts?: MessageCostsService,
    @Optional() private readonly wallet?: WalletService,
    @Optional() private readonly lids?: LidMappingStoreService,
    // Not @Optional(): the app must not start without it. Only tests that use no segment leave it out.
    private readonly segments?: ContactSegmentService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  /** Campaigns come with the sales agent: nothing goes out by itself after its hire ended. */
  private async assertPlanRuns(businessId: string): Promise<void> {
    if (await this.limits?.planEnded(businessId, 'sales')) throw new Error(PLAN_ENDED);
  }

  /**
   * True when the contact opted out: a DND tag on its chat in this session (set by a workflow's opt-out
   * step) or an opted-out consent record. Checked right before each send, since a campaign runs for hours.
   */
  async isOptedOut(businessId: string, sessionId: string, chatId: string): Promise<boolean> {
    const ids = await this.idsOf(sessionId, chatId);
    // An imported contact may have its consent saved under the Indian number without the country code.
    if (/^91\d{10}@c\.us$/.test(chatId)) ids.push(chatId.slice(2, 12));
    const consent = await this.consentRepo.findOne({
      where: { businessId, waContactId: In(ids), channel: 'whatsapp', status: ConsentStatus.OPTED_OUT },
      select: { id: true },
    });
    if (consent) return true;
    const conversations = await this.conversationRepo.find({
      where: { sessionId, chatId: In(ids) },
      select: { id: true, tags: true },
    });
    return conversations.some(c => hasDndTag(c.tags));
  }

  /**
   * Every id this person can be stored under: the chat id, the bare number, and, because WhatsApp shows one
   * person under a phone number or a privacy id (@lid), the other of those two when it is known.
   */
  async idsOf(sessionId: string, chatId: string, knownPhone?: string | null): Promise<string[]> {
    const user = chatId.replace(/@.*$/, '');
    const ids = [chatId, user];
    if (chatId.endsWith('@lid')) {
      const resolve = async () => this.engines.get(sessionId)?.resolveContactPhone(chatId);
      const phone = (knownPhone || this.lids?.getCached(user) || (await resolve().catch(() => null)) || '').replace(
        /\D/g,
        '',
      );
      if (phone) ids.push(phone, `${phone}@c.us`);
    } else {
      ids.push(`${user}@c.us`, ...(this.lids?.lidsForPhone(user) ?? []).map(lid => `${lid}@lid`));
    }
    return [...new Set(ids)];
  }

  /** They asked to hear from us again: takes the opt-out tag off their chats in this session. */
  async clearDnd(sessionId: string, chatIds: string[]): Promise<void> {
    const chats = await this.conversationRepo.find({
      where: { sessionId, chatId: In(chatIds) },
      select: { id: true, tags: true },
    });
    for (const c of chats.filter(chat => hasDndTag(chat.tags))) {
      await this.conversationRepo.update(c.id, { tags: (c.tags ?? []).filter(t => t !== DND_TAG) });
    }
  }

  onModuleInit(): void {
    this.schedulerTimer = setInterval(() => {
      void this.checkScheduledJobs().catch(err =>
        this.logger.error('Error during scheduled jobs check', err instanceof Error ? err.message : String(err)),
      );
    }, 60_000); // 60s like the other schedulers: fewer idle DB hits on a small host
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
    }
  }

  /** The number's engine once it can send. After a restart it exists for a while before it is connected. */
  private readyEngine(sessionId: string) {
    const engine = this.engines.get(sessionId);
    return engine?.getStatus() === EngineStatus.READY ? engine : undefined;
  }

  private readySessions(): string[] {
    return [...this.engines.keys()].filter(id => this.readyEngine(id));
  }

  private async checkScheduledJobs(): Promise<void> {
    if (this.ticking) return; // a slow tick must not be overtaken by the next one, which would re-send its messages
    this.ticking = true;
    try {
      await this.runScheduledJobs();
    } finally {
      this.ticking = false;
    }
  }

  private async runScheduledJobs(): Promise<void> {
    const now = new Date();
    const tooLate = LessThan(new Date(now.getTime() - MAX_LATE_MS));
    await this.scheduledRepo.update(
      { status: ScheduledMessageStatus.PENDING, scheduledAt: tooLate },
      {
        status: ScheduledMessageStatus.FAILED,
        errorMessage:
          'Not sent: for more than 24 hours after the scheduled time the WhatsApp number was offline or the business was deactivated',
      },
    );
    await this.campaignRepo.update(
      { status: CampaignStatus.SCHEDULED, scheduledAt: tooLate },
      { status: CampaignStatus.PAUSED },
    );

    const active = await notSuspended(this.businessService);
    await this.resumeInterrupted(active);

    // Only connected numbers: rows of an offline one would fill every batch and block all other customers.
    const sessionId = In(this.readySessions());

    // 1. Process due scheduled messages
    const dueMessages = await this.scheduledRepo.find({
      where: {
        ...active,
        sessionId,
        status: ScheduledMessageStatus.PENDING,
        scheduledAt: LessThanOrEqual(now),
      },
      order: { scheduledAt: 'ASC' },
      take: 20,
    });

    for (const msg of dueMessages) {
      try {
        const engine = this.readyEngine(msg.sessionId);
        if (!engine) {
          this.logger.warn(`Session ${msg.sessionId} not ready for scheduled message ${msg.id}`);
          continue;
        }

        if (!(await this.businessService.mayUseSession(msg.businessId, msg.sessionId))) {
          throw new Error(NOT_YOUR_NUMBER);
        }
        await this.assertPlanRuns(msg.businessId);

        if (await this.isOptedOut(msg.businessId, msg.sessionId, msg.chatId)) {
          msg.status = ScheduledMessageStatus.CANCELLED;
          msg.errorMessage = OPTED_OUT_REASON;
          await this.scheduledRepo.save(msg);
          this.logger.log(`Skipped scheduled message ${msg.id}: ${msg.chatId} opted out`);
          continue;
        }

        // Claimed before the send: not sent again after a crash, nor when it was cancelled while this batch ran.
        const claim = await this.scheduledRepo.update(
          { id: msg.id, status: ScheduledMessageStatus.PENDING },
          { status: ScheduledMessageStatus.FAILED, errorMessage: INTERRUPTED },
        );
        if (!claim.affected) continue;
        await engine.sendTextMessage(msg.chatId, msg.content);
        msg.status = ScheduledMessageStatus.SENT;
        msg.sentAt = new Date();
        msg.errorMessage = null;
        await this.scheduledRepo.save(msg);
        this.logger.log(`Delivered scheduled message ${msg.id} to ${msg.chatId}`);
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        msg.status = ScheduledMessageStatus.FAILED;
        msg.errorMessage = errorMsg;
        await this.scheduledRepo.save(msg);
        this.logger.warn(`Failed scheduled message ${msg.id}: ${errorMsg}`);
      }
    }

    // 2. Process due scheduled campaigns
    const dueCampaigns = await this.campaignRepo.find({
      where: {
        ...active,
        sessionId,
        status: CampaignStatus.SCHEDULED,
        scheduledAt: LessThanOrEqual(now),
      },
      order: { scheduledAt: 'ASC' },
      take: 5,
    });

    for (const camp of dueCampaigns) {
      this.logger.log(`Auto-starting scheduled campaign: ${camp.name} (${camp.id})`);
      try {
        await this.assertPlanRuns(camp.businessId);
        await this.startCampaign(camp.id, camp.businessId);
      } catch (err) {
        this.logger.warn(
          `Failed to auto-start scheduled campaign ${camp.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        // Out of the queue, or five broken campaigns would be retried forever ahead of everyone else's.
        await this.campaignRepo.update(
          { id: camp.id, status: CampaignStatus.SCHEDULED },
          { status: CampaignStatus.PAUSED },
        );
      }
    }
  }

  /** Delivery lives in memory, so after a restart a running campaign has no worker until its number is back. */
  private async resumeInterrupted(active: Awaited<ReturnType<typeof notSuspended>>): Promise<void> {
    const running = await this.campaignRepo.find({
      where: { ...active, status: CampaignStatus.RUNNING, sessionId: In(this.readySessions()) },
      select: { id: true },
    });
    for (const { id } of running) {
      if (this.workers.has(id)) continue;
      this.logger.log(`Resuming campaign ${id} after a restart`);
      this.launchWorker(id);
    }
  }

  // ── Scheduled Messages ──

  async createScheduledMessage(
    businessId: string | null,
    dto: CreateScheduledMessageDto,
    apiKeyId?: string,
  ): Promise<ScheduledMessage> {
    const scheduledAt = new Date(dto.scheduledAt);
    if (scheduledAt <= new Date()) {
      throw new BadRequestException('scheduledAt must be in the future');
    }

    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;

    const count = await this.scheduledRepo.count({
      where: { businessId: targetBusinessId, status: ScheduledMessageStatus.PENDING },
    });
    if (count >= MAX_SCHEDULED_PER_BUSINESS) {
      throw new BadRequestException(
        `Maximum of ${String(MAX_SCHEDULED_PER_BUSINESS)} pending scheduled messages per business`,
      );
    }

    const msg = this.scheduledRepo.create({
      businessId: targetBusinessId,
      sessionId: dto.sessionId,
      chatId: dto.chatId,
      content: dto.content,
      scheduledAt,
      status: ScheduledMessageStatus.PENDING,
      createdBy: apiKeyId ?? null,
    });
    return this.scheduledRepo.save(msg);
  }

  async findScheduledMessages(
    businessId: string | null,
    opts: { status?: ScheduledMessageStatus; limit?: number; offset?: number } = {},
  ): Promise<ScheduledMessage[]> {
    const qb = this.scheduledRepo.createQueryBuilder('m');
    if (businessId) qb.where('m.businessId = :businessId', { businessId });
    // Waiting messages first: they are the ones that can still be cancelled.
    qb.orderBy(`CASE WHEN m.status = '${ScheduledMessageStatus.PENDING}' THEN 0 ELSE 1 END`, 'ASC')
      .addOrderBy('m.scheduledAt', 'DESC')
      .take(opts.limit ?? 50);
    if (opts.status) qb.andWhere('m.status = :status', { status: opts.status });
    if (opts.offset) qb.skip(opts.offset);
    return qb.getMany();
  }

  async cancelScheduledMessage(id: string, businessId: string | null): Promise<ScheduledMessage> {
    const msg = await this.scheduledRepo.findOne({ where: { id } });
    if (!msg) throw new NotFoundException('Scheduled message not found');
    if (businessId && msg.businessId !== businessId) throw new ForbiddenException('Not authorized');
    if (msg.status !== ScheduledMessageStatus.PENDING) {
      throw new BadRequestException('Only pending messages can be cancelled');
    }
    msg.status = ScheduledMessageStatus.CANCELLED;
    return this.scheduledRepo.save(msg);
  }

  // ── Campaigns ──

  async createCampaign(businessId: string | null, dto: CreateCampaignDto, apiKeyId?: string): Promise<Campaign> {
    if (!dto.templateId && !dto.messageContent && !readMetaTemplate(dto.messageOptions ?? null)) {
      throw new BadRequestException('Either templateId, messageContent or an approved Meta template is required');
    }

    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    if (dto.templateId) await this.assertTemplateUsable(targetBusinessId, dto.templateId);

    const campaign = this.campaignRepo.create({
      businessId: targetBusinessId,
      name: dto.name,
      description: dto.description ?? null,
      sessionId: dto.sessionId,
      templateId: dto.templateId ?? null,
      messageContent: dto.messageContent ?? null,
      messageOptions: dto.messageOptions ?? null,
      ratePerMinute: dto.ratePerMinute ?? 10,
      targetFilters: dto.targetFilters ?? null,
      status: CampaignStatus.DRAFT,
      createdBy: apiKeyId ?? null,
    });
    return this.campaignRepo.save(campaign);
  }

  /** Templates belong to a WhatsApp number; without this a campaign could send another customer's text. */
  private async assertTemplateUsable(businessId: string, templateId: string): Promise<void> {
    const tpl = await this.templateRepo.findOne({ where: { id: templateId }, select: { id: true, sessionId: true } });
    if (!tpl || !(await this.businessService.mayUseSession(businessId, tpl.sessionId))) {
      throw new BadRequestException('Template not found');
    }
  }

  async findCampaigns(
    businessId: string | null,
    opts: { status?: CampaignStatus; limit?: number; offset?: number } = {},
  ): Promise<Campaign[]> {
    const qb = this.campaignRepo.createQueryBuilder('c');
    if (businessId) qb.where('c.businessId = :businessId', { businessId });
    qb.orderBy('c.createdAt', 'DESC').take(opts.limit ?? 50);
    if (opts.status) qb.andWhere('c.status = :status', { status: opts.status });
    if (opts.offset) qb.skip(opts.offset);
    return qb.getMany();
  }

  async findOneCampaign(id: string, businessId: string | null): Promise<Campaign> {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (businessId && campaign.businessId !== businessId) throw new ForbiddenException('Not authorized');
    return campaign;
  }

  async updateCampaign(id: string, businessId: string | null, dto: UpdateCampaignDto): Promise<Campaign> {
    const campaign = await this.findOneCampaign(id, businessId);
    if (campaign.status !== CampaignStatus.DRAFT) {
      throw new BadRequestException('Only draft campaigns can be updated');
    }

    if (dto.name !== undefined) campaign.name = dto.name;
    if (dto.description !== undefined) campaign.description = dto.description ?? null;
    if (dto.templateId) await this.assertTemplateUsable(campaign.businessId, dto.templateId);
    if (dto.templateId !== undefined) campaign.templateId = dto.templateId ?? null;
    if (dto.messageContent !== undefined) campaign.messageContent = dto.messageContent ?? null;
    if (dto.messageOptions !== undefined) campaign.messageOptions = dto.messageOptions ?? null;
    if (dto.ratePerMinute !== undefined) campaign.ratePerMinute = dto.ratePerMinute;
    if (dto.targetFilters !== undefined) {
      const segmentId = campaign.targetFilters?.segmentId; // the mark of addRecipients() cannot be edited away
      campaign.targetFilters = segmentId ? { ...dto.targetFilters, segmentId } : (dto.targetFilters ?? null);
    }

    return this.campaignRepo.save(campaign);
  }

  async scheduleCampaign(id: string, businessId: string | null, dto: ScheduleCampaignDto): Promise<Campaign> {
    const campaign = await this.findOneCampaign(id, businessId);
    if (campaign.status !== CampaignStatus.DRAFT) {
      throw new BadRequestException('Only draft campaigns can be scheduled');
    }

    const recipientCount = await this.recipientRepo.count({ where: { campaignId: id } });
    if (recipientCount === 0) {
      throw new BadRequestException('Campaign has no recipients');
    }

    const scheduledAt = new Date(dto.scheduledAt);
    if (scheduledAt <= new Date()) {
      throw new BadRequestException('scheduledAt must be in the future');
    }

    campaign.status = CampaignStatus.SCHEDULED;
    campaign.scheduledAt = scheduledAt;
    campaign.totalRecipients = recipientCount;
    return this.campaignRepo.save(campaign);
  }

  async pauseCampaign(id: string, businessId: string | null): Promise<Campaign> {
    const campaign = await this.findOneCampaign(id, businessId);
    const done = await this.campaignRepo.update(
      { id: campaign.id, status: CampaignStatus.RUNNING },
      { status: CampaignStatus.PAUSED },
    );
    if (!done.affected) throw new BadRequestException('Only running campaigns can be paused');
    return this.findOneCampaign(id, businessId);
  }

  async cancelCampaign(id: string, businessId: string | null): Promise<Campaign> {
    const campaign = await this.findOneCampaign(id, businessId);
    // A running one stops before its next message: the worker re-reads the status each time.
    const open = [CampaignStatus.DRAFT, CampaignStatus.SCHEDULED, CampaignStatus.RUNNING, CampaignStatus.PAUSED];
    const done = await this.campaignRepo.update(
      { id: campaign.id, status: In(open) },
      { status: CampaignStatus.CANCELLED },
    );
    if (!done.affected) throw new BadRequestException('Campaign cannot be cancelled in its current state');
    return this.findOneCampaign(id, businessId);
  }

  async deleteCampaign(id: string, businessId: string | null): Promise<void> {
    const campaign = await this.findOneCampaign(id, businessId);
    if (campaign.status !== CampaignStatus.DRAFT) {
      throw new BadRequestException('Only draft campaigns can be deleted');
    }
    await this.recipientRepo.delete({ campaignId: id });
    await this.campaignRepo.remove(campaign);
  }

  normalizeChatId(input: string): string {
    const trimmed = input.trim();
    if (trimmed.endsWith('@c.us') || trimmed.endsWith('@g.us') || trimmed.endsWith('@newsletter')) {
      return trimmed;
    }
    const digits = trimmed.replace(/[^\d]/g, '');
    if (!digits) return '';
    return `${digits}@c.us`;
  }

  // ── Campaign Execution ──

  async startCampaign(id: string, businessId: string | null): Promise<Campaign> {
    const campaign = await this.findOneCampaign(id, businessId);
    if (campaign.status === CampaignStatus.COMPLETED) {
      throw new BadRequestException('Campaign is already completed');
    }
    if (campaign.status === CampaignStatus.CANCELLED) {
      throw new BadRequestException('Campaign has been cancelled');
    }

    if (!(await this.businessService.mayUseSession(campaign.businessId, campaign.sessionId))) {
      throw new ForbiddenException(NOT_YOUR_NUMBER);
    }

    const totalRecipients = await this.recipientRepo.count({ where: { campaignId: id } });
    if (totalRecipients === 0) {
      throw new BadRequestException('Campaign has no recipients. Please add recipients first.');
    }

    const pendingCount = await this.recipientRepo.count({
      where: { campaignId: id, status: RecipientStatus.PENDING },
    });
    if (pendingCount === 0) {
      throw new BadRequestException('All recipients in this campaign have already been processed.');
    }

    if (!this.readyEngine(campaign.sessionId)) {
      throw new BadRequestException(
        `WhatsApp session "${campaign.sessionId}" is not active or ready. Please start the session first.`,
      );
    }

    // One atomic switch to RUNNING: a second click, tab or scheduler tick changes no row and is refused.
    const claimed = await this.campaignRepo.update(
      { id, status: In([CampaignStatus.DRAFT, CampaignStatus.SCHEDULED, CampaignStatus.PAUSED]) },
      { status: CampaignStatus.RUNNING, totalRecipients, startedAt: campaign.startedAt || new Date() },
    );
    if (!claimed.affected) throw new BadRequestException('Campaign is already running');

    this.launchWorker(id);
    return this.findOneCampaign(id, businessId);
  }

  private launchWorker(id: string): void {
    const worker = (this.workers.get(id) ?? Promise.resolve()).then(() => this.processCampaignDelivery(id));
    this.workers.set(id, worker);
    void worker.finally(() => {
      if (this.workers.get(id) === worker) this.workers.delete(id);
    });
  }

  private async processCampaignDelivery(campaignId: string): Promise<void> {
    this.logger.log(`Starting delivery worker for campaign ${campaignId}`);

    try {
      const campaign = await this.campaignRepo.findOne({ where: { id: campaignId } });
      if (!campaign || campaign.status !== CampaignStatus.RUNNING) return;

      if (!this.engines.get(campaign.sessionId)) {
        this.logger.warn(`No active engine for session ${campaign.sessionId}. Pausing campaign ${campaignId}.`);
        campaign.status = CampaignStatus.PAUSED;
        await this.campaignRepo.save(campaign);
        return;
      }

      // The written text wins: the dashboard fills it from the template and the operator may have edited it.
      let baseText = campaign.messageContent || '';
      if (!baseText && campaign.templateId) {
        const tpl = await this.templateRepo.findOne({ where: { id: campaign.templateId } });
        if (tpl) {
          const parts: string[] = [];
          if (tpl.header) parts.push(tpl.header);
          if (tpl.body) parts.push(tpl.body);
          if (tpl.footer) parts.push(tpl.footer);
          baseText = parts.join('\n\n');
        }
      }

      const metaTemplate = readMetaTemplate(campaign.messageOptions);

      const pendingRecipients = await this.recipientRepo.find({
        where: { campaignId, status: RecipientStatus.PENDING },
        order: { createdAt: 'ASC' },
      });

      const rate = campaign.ratePerMinute || 10;
      const delayMs = Math.max(1000, Math.floor(60_000 / rate));

      for (const recipient of pendingRecipients) {
        // Re-check campaign state to support pausing / cancelling mid-run
        const check = await this.campaignRepo.findOne({
          where: { id: campaignId },
          select: { id: true, status: true },
        });

        if (!check || check.status !== CampaignStatus.RUNNING) {
          this.logger.log(`Campaign ${campaignId} was paused or cancelled during delivery.`);
          return;
        }
        // It stays RUNNING and goes on by itself if the business is switched back on, or the number is back.
        if ((await this.businessService.suspendedIds()).includes(campaign.businessId)) return;
        // Paused, not waiting: a hire renewed months later must not send the rest of an old campaign by itself.
        if (await this.limits?.planEnded(campaign.businessId, 'sales')) {
          await this.campaignRepo.update({ id: campaignId }, { status: CampaignStatus.PAUSED });
          this.logger.warn(`Campaign ${campaignId} paused: ${PLAN_ENDED}`);
          return;
        }
        const engine = this.readyEngine(campaign.sessionId);
        if (!engine) return;

        try {
          if (await this.isOptedOut(campaign.businessId, campaign.sessionId, recipient.chatId)) {
            recipient.status = RecipientStatus.SKIPPED;
            recipient.errorMessage = OPTED_OUT_REASON;
            await this.recipientRepo.save(recipient);
            this.logger.log(`Campaign ${campaignId} skipped ${recipient.chatId}: opted out`);
            continue;
          }

          let sent: { id: string };
          if (metaTemplate) {
            if (typeof engine.sendTemplateMessage !== 'function') {
              throw new Error('This WhatsApp number cannot send approved Meta templates (Cloud API only)');
            }
            // A prepaid customer whose wallet can't cover the next message: pause instead of sending
            // messages nobody will pay for. Recharging and pressing Start continues where it stopped.
            const afford = await this.wallet?.canAfford(campaign.sessionId, metaTemplate.category ?? 'marketing');
            if (afford && !afford.ok) {
              await this.campaignRepo.update({ id: campaignId }, { status: CampaignStatus.PAUSED });
              await this.wallet?.notify(
                campaign.businessId,
                'Campaign paused: wallet balance too low',
                `${campaign.name}: ${afford.reason}`,
              );
              this.logger.warn(`Campaign ${campaignId} paused: ${afford.reason}`);
              return;
            }
            if (!(await this.claimRecipient(recipient.id))) continue;
            sent = await engine.sendTemplateMessage(
              recipient.chatId,
              metaTemplate.name,
              metaTemplate.language,
              metaTemplateComponents(metaTemplate, recipient.contactName),
            );
          } else {
            if (!(await this.claimRecipient(recipient.id))) continue;
            // A function, so that "$&" inside a name is not read as a replacement pattern.
            const text = baseText.replace(/\{\{\s*name\s*\}\}/gi, () => recipient.contactName?.trim() || 'there');
            sent = await engine.sendTextMessage(recipient.chatId, text);
          }

          // Only Cloud API numbers are charged per message. Ties Meta's price and delivery status (from the
          // status webhook) back to this campaign. The message is already out: a failure here must not mark it failed.
          if (typeof engine.sendTemplateMessage === 'function') {
            await this.messageCosts
              ?.recordSend({
                sessionId: campaign.sessionId,
                waMessageId: sent.id,
                chatId: recipient.chatId,
                campaignId,
                source: 'campaign',
              })
              .catch((err: unknown) => this.logger.warn(`Cost of message ${sent.id} not recorded: ${String(err)}`));
          }

          await this.recipientRepo.update({ id: recipient.id }, { sentAt: new Date() });
          // Only from the claimed state: WhatsApp may have reported delivered, read or failed already.
          await this.recipientRepo.update(
            { id: recipient.id, status: RecipientStatus.FAILED, errorMessage: INTERRUPTED },
            { status: RecipientStatus.SENT, errorMessage: null },
          );

          await this.campaignRepo.increment({ id: campaignId }, 'sentCount', 1);
          this.logger.log(`Campaign ${campaignId} message sent to ${recipient.chatId}`);
        } catch (sendErr) {
          const errText = sendErr instanceof Error ? sendErr.message : String(sendErr);
          this.logger.warn(`Campaign ${campaignId} failed sending to ${recipient.chatId}: ${errText}`);

          recipient.status = RecipientStatus.FAILED;
          recipient.errorMessage = errText;
          await this.recipientRepo.save(recipient);

          await this.campaignRepo.increment({ id: campaignId }, 'failedCount', 1);
        }

        // Delay between sends according to ratePerMinute
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      // Check remaining pending
      const remaining = await this.recipientRepo.count({
        where: { campaignId, status: RecipientStatus.PENDING },
      });

      if (remaining === 0) {
        await this.campaignRepo.update(
          { id: campaignId, status: CampaignStatus.RUNNING },
          { status: CampaignStatus.COMPLETED, completedAt: new Date() },
        );
        this.logger.log(`Campaign ${campaignId} completed!`);
      }
    } catch (err) {
      this.logger.error(`Error in processCampaignDelivery: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Takes a recipient before the send, so no one is messaged twice even if two workers meet or the server stops
   * half-way. Until the send is confirmed the row reads as failed, which is the honest state after a crash.
   */
  private async claimRecipient(id: string): Promise<boolean> {
    const claimed = await this.recipientRepo.update(
      { id, status: RecipientStatus.PENDING },
      { status: RecipientStatus.FAILED, errorMessage: INTERRUPTED },
    );
    return !!claimed.affected;
  }

  // ── Campaign Recipients ──

  async addRecipients(
    campaignId: string,
    businessId: string | null,
    dto: AddCampaignRecipientsDto,
  ): Promise<{ added: number; withoutNumber?: number }> {
    const campaign = await this.findOneCampaign(campaignId, businessId);
    if (![CampaignStatus.DRAFT, CampaignStatus.PAUSED, CampaignStatus.SCHEDULED].includes(campaign.status)) {
      throw new BadRequestException('Recipients can only be added to draft, scheduled, or paused campaigns');
    }

    const existing = await this.recipientRepo.find({
      where: { campaignId },
      select: { chatId: true },
    });
    const existingSet = new Set(existing.map(r => r.chatId));

    const newRecipients: CampaignRecipient[] = [];
    const add = (chatId: string, name?: string | null) => {
      if (!chatId || existingSet.has(chatId)) return;
      if (existingSet.size >= MAX_RECIPIENTS_PER_CAMPAIGN) {
        throw new BadRequestException(
          `Maximum of ${String(MAX_RECIPIENTS_PER_CAMPAIGN)} recipients per campaign; nobody was added`,
        );
      }
      existingSet.add(chatId); // also drops a number pasted twice in the same list
      newRecipients.push(
        this.recipientRepo.create({
          campaignId,
          chatId,
          contactName: name?.trim() || null,
          status: RecipientStatus.PENDING,
        }),
      );
    };

    dto.chatIds?.forEach((id, i) => add(this.normalizeChatId(id), dto.names?.[i]));
    let withoutNumber = 0;
    if (dto.segmentId) {
      for await (const members of this.segments!.eachMember(dto.segmentId, campaign.businessId)) {
        for (const member of members) {
          const number = this.numberOf(member);
          if (number) add(this.normalizeChatId(number), member.name);
          else withoutNumber++;
        }
      }
    }

    if (newRecipients.length > 0) {
      // First, so the list is never readable without this mark: findRecipients() refuses it to some keys.
      if (dto.segmentId) {
        await this.campaignRepo.update(campaignId, {
          targetFilters: { ...campaign.targetFilters, segmentId: dto.segmentId },
        });
      }
      // In chunks: a database takes only so many values in one statement. Still all or nothing.
      await this.recipientRepo.save(newRecipients, { chunk: 500 });
      // Only the count: the campaign may have been changed while a long list was read.
      await this.campaignRepo.update(campaignId, { totalRecipients: existingSet.size });
    }

    return { added: newRecipients.length, ...(dto.segmentId ? { withoutNumber } : {}) };
  }

  /**
   * The phone number of a contact, or '' when it has none. The numbers WhatsApp itself gave come first: they have
   * the country code. One that a person typed or imported may lack it.
   */
  private numberOf(contact: Pick<Contact, 'waContactId' | 'phone'>): string {
    const [user, server = 'c.us'] = contact.waContactId.split('@');
    // An id without '@' is the phone column of an import.
    const own = server === 'c.us' || server === 's.whatsapp.net' ? user : '';
    // A privacy id (@lid) is made of digits too, but it is not a phone number.
    const known = server === 'lid' ? (this.lids?.getCached(user) ?? '') : '';
    const usable = (value: string) => /^[\d\s()+-]+$/.test(value) && /^\d{8,15}$/.test(value.replace(/\D/g, ''));
    const withCode = (typed: string) => {
      const digits = typed.replace(/\D/g, '').replace(/^0+/, '');
      // shortcut: 10 digits without '+' are taken as Indian; ask for the country code if customers elsewhere import.
      return usable(typed) && !typed.trim().startsWith('+') && digits.length === 10 ? `91${digits}` : typed;
    };
    const isTyped = !contact.waContactId.includes('@');
    return [isTyped ? withCode(own) : own, known, withCode(contact.phone ?? '')].find(usable) ?? '';
  }

  async findRecipients(
    campaignId: string,
    businessId: string | null,
    opts: { status?: RecipientStatus; limit?: number; offset?: number } = {},
    key: { numbers?: string[] | null; mayUseSegments: boolean } = { mayUseSegments: true },
  ): Promise<CampaignRecipient[]> {
    const campaign = await this.findOneCampaign(campaignId, businessId);
    if (!sessionScopeVisible(key.numbers, campaign.sessionId)) {
      throw new ForbiddenException('That WhatsApp number is not available to you');
    }
    if (campaign.targetFilters?.segmentId && !key.mayUseSegments) {
      throw new ForbiddenException('This campaign has people from a contact segment, which this API key may not see');
    }
    const qb = this.recipientRepo
      .createQueryBuilder('r')
      .where('r.campaignId = :campaignId', { campaignId })
      .orderBy('r.createdAt', 'ASC')
      .addOrderBy('r.id', 'ASC') // rows of one paste share a time; without this, pages could repeat or skip people
      .take(opts.limit ?? 100);
    if (opts.status) qb.andWhere('r.status = :status', { status: opts.status });
    if (opts.offset) qb.skip(opts.offset);
    return qb.getMany();
  }

  // ── Consent ──

  async getConsent(
    businessId: string | null,
    waContactId: string,
    channel: string = 'whatsapp',
  ): Promise<ContactConsent | null> {
    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    return this.consentRepo.findOne({ where: { businessId: targetBusinessId, waContactId, channel } });
  }

  async findConsents(
    businessId: string | null,
    opts: { status?: ConsentStatus; limit?: number; offset?: number } = {},
  ): Promise<ContactConsent[]> {
    const qb = this.consentRepo.createQueryBuilder('c');
    if (businessId) qb.where('c.businessId = :businessId', { businessId });
    qb.orderBy('c.updatedAt', 'DESC').take(opts.limit ?? 50);
    if (opts.status) qb.andWhere('c.status = :status', { status: opts.status });
    if (opts.offset) qb.skip(opts.offset);
    return qb.getMany();
  }

  async updateConsent(
    businessId: string | null,
    waContactId: string,
    dto: UpdateConsentDto,
    channel: string = 'whatsapp',
  ): Promise<ContactConsent> {
    const targetBusinessId = businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    let consent = await this.consentRepo.findOne({ where: { businessId: targetBusinessId, waContactId, channel } });

    if (!consent) {
      consent = this.consentRepo.create({
        businessId: targetBusinessId,
        waContactId,
        channel,
      });
    }

    consent.status = dto.status;
    consent.source = dto.source ?? null;

    if (dto.status === ConsentStatus.OPTED_IN) {
      consent.consentedAt = new Date();
      consent.revokedAt = null;
    } else if (dto.status === ConsentStatus.OPTED_OUT) {
      consent.revokedAt = new Date();
    }

    return this.consentRepo.save(consent);
  }

  // ── Analytics ──

  /** Without a business (the owner's key) it counts every campaign, like the campaign list. */
  async getAnalyticsSummary(businessId: string, numbers: string[] | null = null) {
    const qb = this.campaignRepo
      .createQueryBuilder('c')
      .leftJoin(Session, 's', 's.id = c.sessionId')
      .select(['c.status AS status', 'c.sentCount AS sent', 'c.deliveredCount AS delivered', 'c.failedCount AS failed'])
      .addSelect('s.engineType', 'engineType');
    if (businessId) qb.andWhere('c.businessId = :businessId', { businessId });
    if (numbers?.length) qb.andWhere('c.sessionId IN (:...numbers)', { numbers });
    const campaigns = (
      await qb.getRawMany<{
        status: CampaignStatus;
        sent: number;
        delivered: number;
        failed: number;
        engineType: EngineType | null;
      }>()
    ).map(r => ({
      status: r.status,
      sentCount: Number(r.sent),
      deliveredCount: Number(r.delivered),
      failedCount: Number(r.failed),
      official: r.engineType === EngineType.CLOUD_API,
    }));
    const total = campaigns.length;
    const completed = campaigns.filter(c => c.status === CampaignStatus.COMPLETED).length;
    const active = campaigns.filter(
      c => c.status === CampaignStatus.RUNNING || c.status === CampaignStatus.SCHEDULED,
    ).length;
    const failed = campaigns.filter(c => c.status === CampaignStatus.CANCELLED).length;

    let totalSent = 0;
    let totalDelivered = 0;
    let totalFailed = 0;
    // Only official (Cloud API) numbers report delivery; the rate leaves the other numbers' messages out.
    let measuredSent = 0;
    for (const c of campaigns) {
      totalSent += c.sentCount;
      totalDelivered += c.deliveredCount;
      totalFailed += c.failedCount;
      if (c.official) measuredSent += c.sentCount;
    }

    return {
      totalCampaigns: total,
      completed,
      active,
      failed,
      totalSent,
      totalDelivered,
      totalFailed,
      deliveryRate: measuredSent > 0 ? Math.round((totalDelivered / measuredSent) * 100) : 0,
      unmeasuredSent: totalSent - measuredSent,
    };
  }

  /** Without a business (the owner's key) it finds every campaign, like the campaign list. */
  async getCampaignStats(campaignId: string, businessId: string, numbers: string[] | null = null) {
    const campaign = await this.campaignRepo.findOne({
      where: { id: campaignId, ...(businessId ? { businessId } : {}) },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (!sessionScopeVisible(numbers, campaign.sessionId)) {
      throw new ForbiddenException('That WhatsApp number is not available to you');
    }

    // Count in SQL: large campaigns have thousands of recipients, no need to load them.
    const counts = await this.recipientRepo
      .createQueryBuilder('r')
      .select('r.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('r.campaignId = :campaignId', { campaignId })
      .groupBy('r.status')
      .getRawMany<{ status: string; count: string | number }>();
    const statusBreakdown: Record<string, number> = {};
    let totalRecipients = 0;
    for (const { status, count } of counts) {
      statusBreakdown[status] = Number(count);
      totalRecipients += Number(count);
    }

    return {
      campaign: { id: campaign.id, name: campaign.name, status: campaign.status },
      totalRecipients,
      statusBreakdown,
      sentCount: campaign.sentCount ?? 0,
      deliveredCount: campaign.deliveredCount ?? 0,
      failedCount: campaign.failedCount ?? 0,
    };
  }
}
