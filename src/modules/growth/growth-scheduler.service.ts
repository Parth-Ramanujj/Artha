import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, IsNull, LessThan, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { EngineStatus } from '../../engine/interfaces/whatsapp-engine.interface';
import { AiService } from '../ai/ai.service';
import { BusinessService } from '../business/business.service';
import { notSuspended } from '../business/suspended';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { CampaignService } from '../campaign/campaign.service';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { Deal, DealStage } from '../conversation/entities/deal.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { notDndSql } from '../conversation/dnd';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { MessageService } from '../message/message.service';
import { fence, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import { Session } from '../session/entities/session.entity';
import { isReachablePersonalChat } from '../workflow/inbound-message-filter';
import { Lead, LeadStatus, LeadTemperature } from '../workflow/entities/lead.entity';
import { GreetingKind, GrowthGreetingLog, GrowthSettings } from './entities/growth.entity';
import { fillName, formatSummaryFallback, localDay, localDayBounds, nextDaily, SummaryFacts } from './growth-rules';

const TICK_MS = 60_000;
/** Gap between greeting sends so a batch does not look like a spam burst to WhatsApp. */
const SEND_GAP_MS = 1500;
/** Win-back only reaches chats that went quiet within this window after `winbackDays`, never ancient ones. */
const WINBACK_WINDOW_DAYS = 30;
/** Greetings that failed are tried again this often, for this long after the greeting time. */
const RETRY_EVERY_MS = 60 * 60_000;
const RETRY_FOR_MS = 3 * 60 * 60_000;
const OFFLINE = 'The WhatsApp number is not connected. This goes out today once it is back.';

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const contactChatId = (c: Contact) =>
  c.waContactId.includes('@') ? c.waContactId : `${c.phone ?? c.waContactId}@c.us`;

interface Recipient {
  chatId: string;
  name: string | null;
  kind: GreetingKind;
  periodKey: string;
  text: string;
}

@Injectable()
export class GrowthSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GrowthSchedulerService.name);
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;

  constructor(
    @InjectRepository(GrowthSettings, 'data') private readonly settingsRepo: Repository<GrowthSettings>,
    @InjectRepository(GrowthGreetingLog, 'data') private readonly greetingLog: Repository<GrowthGreetingLog>,
    @InjectRepository(Contact, 'data') private readonly contacts: Repository<Contact>,
    @InjectRepository(Conversation, 'data') private readonly conversations: Repository<Conversation>,
    @InjectRepository(Lead, 'data') private readonly leads: Repository<Lead>,
    @InjectRepository(Deal, 'data') private readonly deals: Repository<Deal>,
    @InjectRepository(Feedback, 'data') private readonly feedback: Repository<Feedback>,
    @InjectRepository(Message, 'data') private readonly messages: Repository<Message>,
    @InjectRepository(Session, 'data') private readonly sessions: Repository<Session>,
    private readonly messageService: MessageService,
    private readonly campaigns: CampaignService,
    private readonly ai: AiService,
    private readonly engines: EngineRegistry,
    @Optional() private readonly businesses?: BusinessService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  /** 'run' now, 'wait' for the number to come back today, or 'skip' a time that belongs to an earlier day. */
  private async decide(s: GrowthSettings, time: string, due: Date, now: Date): Promise<'run' | 'wait' | 'skip'> {
    if (await this.limits?.planEnded(s.businessId, 'social')) return 'skip';
    const today = localDay(s.timezone, now).date;
    if (localDay(s.timezone, due).date !== today && now < this.todayAt(s, time, now)) return 'skip';
    if (!s.sessionId || this.engines.get(s.sessionId)?.getStatus() === EngineStatus.READY) return 'run';
    return localDay(s.timezone, due).date === today ? 'wait' : 'skip';
  }

  private todayAt(s: GrowthSettings, time: string, now: Date): Date {
    const { start } = localDayBounds(s.timezone, now);
    return nextDaily(time, s.timezone, new Date(start.getTime() - 1)) ?? now;
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Fires due summaries and greetings. The next run is claimed BEFORE sending, so a slow send never doubles. */
  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const active = await notSuspended(this.businesses);
      const dueSummaries = await this.settingsRepo.find({
        where: { ...active, summaryEnabled: true, summaryNextRunAt: LessThanOrEqual(now) },
        take: 200,
      });
      for (const s of dueSummaries) {
        const plan = await this.decide(s, s.summaryTime, s.summaryNextRunAt!, now);
        if (plan === 'wait') {
          if (s.summaryLastError !== OFFLINE) await this.settingsRepo.update(s.id, { summaryLastError: OFFLINE });
          continue;
        }
        const claim = await this.settingsRepo.update(
          { id: s.id, summaryNextRunAt: s.summaryNextRunAt! },
          { summaryNextRunAt: nextDaily(s.summaryTime, s.timezone, now) },
        );
        if (!claim.affected || plan === 'skip') continue;
        try {
          await this.sendSummary(s, now);
          await this.settingsRepo.update(s.id, { summaryLastError: null });
        } catch (err) {
          this.logger.error(`Daily summary for ${s.businessId} failed: ${errMsg(err)}`);
          await this.settingsRepo.update(s.id, { summaryLastError: errMsg(err).slice(0, 2000) });
        }
      }

      const dueGreetings = await this.settingsRepo.find({
        where: { ...active, greetingsEnabled: true, greetingsNextRunAt: LessThanOrEqual(now) },
        take: 200,
      });
      for (const s of dueGreetings) {
        const plan = await this.decide(s, s.greetingTime, s.greetingsNextRunAt!, now);
        if (plan === 'wait') {
          if (s.greetingsLastError !== OFFLINE) await this.settingsRepo.update(s.id, { greetingsLastError: OFFLINE });
          continue;
        }
        const tomorrow = nextDaily(s.greetingTime, s.timezone, now);
        // Also when the rest goes out if the server stops half-way; people already greeted are skipped then.
        // Never past midnight: that would send the next day's greetings at night.
        const inAnHour = new Date(now.getTime() + RETRY_EVERY_MS);
        const sameDay = localDay(s.timezone, inAnHour).date === localDay(s.timezone, now).date;
        const resumeAt = sameDay ? inAnHour : tomorrow;
        const claim = await this.settingsRepo.update(
          { id: s.id, greetingsNextRunAt: s.greetingsNextRunAt! },
          { greetingsNextRunAt: plan === 'skip' ? tomorrow : resumeAt },
        );
        if (!claim.affected || plan === 'skip') continue;
        let again = false;
        try {
          const { failed } = await this.runGreetings(s, now);
          again =
            sameDay && failed > 0 && now.getTime() - this.todayAt(s, s.greetingTime, now).getTime() < RETRY_FOR_MS;
          await this.settingsRepo.update(s.id, {
            greetingsLastError: failed
              ? `${failed} greeting(s) could not be sent${again ? '; trying again in an hour' : ''}`
              : null,
          });
        } catch (err) {
          this.logger.error(`Greetings for ${s.businessId} failed: ${errMsg(err)}`);
          await this.settingsRepo.update(s.id, { greetingsLastError: errMsg(err).slice(0, 2000) });
        }
        // Not when the owner picked another time meanwhile.
        if (!again && resumeAt)
          await this.settingsRepo.update({ id: s.id, greetingsNextRunAt: resumeAt }, { greetingsNextRunAt: tomorrow });
      }
    } catch (err) {
      this.logger.error(`Growth scheduler tick failed: ${errMsg(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  // ── Greetings ──

  async runGreetings(s: GrowthSettings, now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
    if (!s.sessionId) throw new BadRequestException('Pick the WhatsApp number to send from');
    const { date, monthDay } = localDay(s.timezone, now);
    const year = date.slice(0, 4);
    const recipients: Recipient[] = [];

    const people = await this.contacts.find({
      where: [
        { businessId: s.businessId, birthday: monthDay },
        { businessId: s.businessId, anniversary: monthDay },
      ],
      take: 1000,
    });
    for (const c of people) {
      if (c.birthday === monthDay && s.birthdayText.trim()) {
        recipients.push({
          chatId: contactChatId(c),
          name: c.name,
          kind: 'birthday',
          periodKey: year,
          text: s.birthdayText,
        });
      }
      if (c.anniversary === monthDay && s.anniversaryText.trim()) {
        recipients.push({
          chatId: contactChatId(c),
          name: c.name,
          kind: 'anniversary',
          periodKey: year,
          text: s.anniversaryText,
        });
      }
    }

    if (s.winbackDays > 0 && s.winbackText.trim()) {
      const quietSince = new Date(now.getTime() - s.winbackDays * 86_400_000);
      const oldest = new Date(quietSince.getTime() - WINBACK_WINDOW_DAYS * 86_400_000);
      const quiet = await this.conversations
        .createQueryBuilder('c')
        .where('c.businessId = :businessId AND c.sessionId = :sessionId', {
          businessId: s.businessId,
          sessionId: s.sessionId,
        })
        .andWhere('c.lastMessageAt < :quietSince AND c.lastMessageAt > :oldest', { quietSince, oldest })
        .andWhere(notDndSql('c'))
        .orderBy('c.lastMessageAt', 'DESC')
        .take(s.dailySendCap * 2)
        .getMany();
      for (const c of quiet) {
        if (!isReachablePersonalChat(c.chatId) || !c.lastMessageAt) continue;
        // Keyed to the last message, so the same silence gets one nudge; a new conversation earns another later.
        const periodKey = new Date(c.lastMessageAt).toISOString().slice(0, 10);
        recipients.push({ chatId: c.chatId, name: c.chatName, kind: 'winback', periodKey, text: s.winbackText });
      }
    }

    const { start, end } = localDayBounds(s.timezone, now);
    let sentToday = await this.greetingLog.count({
      where: { businessId: s.businessId, status: 'sent', createdAt: Between(start, end) },
    });
    const result = { sent: 0, skipped: 0, failed: 0 };
    for (const r of recipients) {
      if (sentToday >= s.dailySendCap) break;
      const before = await this.greetingLog.findOne({
        where: { businessId: s.businessId, chatId: r.chatId, kind: r.kind, periodKey: r.periodKey },
      });
      // Only a greeting that failed today is tried again; yesterday's birthday wish is too late.
      if (before && (before.status !== 'failed' || new Date(before.createdAt) < start)) continue;
      const optedOut = await this.campaigns.isOptedOut(s.businessId, s.sessionId, r.chatId);
      // The log row is written before the send: its unique key is the claim, so a crash never double-sends.
      const log = await this.greetingLog
        .save(
          this.greetingLog.create({
            ...(before ? { id: before.id } : {}),
            businessId: s.businessId,
            chatId: r.chatId,
            name: r.name,
            kind: r.kind,
            periodKey: r.periodKey,
            status: optedOut ? 'skipped' : 'sent',
            error: optedOut ? 'Opted out' : null,
          }),
        )
        .catch(() => null);
      if (!log) continue;
      if (optedOut) {
        result.skipped++;
        continue;
      }
      try {
        await this.messageService.sendText(s.sessionId, { chatId: r.chatId, text: fillName(r.text, r.name) });
        result.sent++;
        sentToday++;
      } catch (err) {
        result.failed++;
        await this.greetingLog.update(log.id, { status: 'failed', error: errMsg(err).slice(0, 1000) });
      }
      await sleep(SEND_GAP_MS);
    }
    return result;
  }

  // ── Daily summary ──

  async buildFacts(s: GrowthSettings, now = new Date()): Promise<SummaryFacts> {
    const { start, end } = localDayBounds(s.timezone, now);
    const today = Between(start, end);
    const businessId = s.businessId;
    const sessionIds = (await this.sessions.find({ where: { businessId }, select: { id: true } })).map(x => x.id);

    const [newLeads, won, taggedComplaints, lowRatings, messagesIn, messagesOut, hotLeads, waiting] = await Promise.all(
      [
        this.leads.count({ where: { businessId, createdAt: today } }),
        this.deals.find({
          where: [
            { businessId, stage: DealStage.WON, stageChangedAt: Between(start, end) },
            // Deals saved before stageChangedAt existed only have their last edit.
            { businessId, stage: DealStage.WON, stageChangedAt: IsNull(), updatedAt: today },
          ],
          select: { amount: true },
        }),
        this.conversations
          .createQueryBuilder('c')
          .where('c.businessId = :businessId', { businessId })
          .andWhere('CAST(c.tags AS TEXT) LIKE :tag', { tag: '%"complaint"%' }) // tags is jsonb on Postgres
          .andWhere('c.updatedAt >= :start AND c.updatedAt < :end', { start, end })
          .getCount(),
        this.feedback.count({ where: { businessId, rating: LessThanOrEqual(2), createdAt: today } }),
        sessionIds.length
          ? this.messages.count({
              where: { sessionId: In(sessionIds), direction: MessageDirection.INCOMING, createdAt: today },
            })
          : 0,
        sessionIds.length
          ? this.messages.count({
              where: { sessionId: In(sessionIds), direction: MessageDirection.OUTGOING, createdAt: today },
            })
          : 0,
        this.leads.find({
          where: {
            businessId,
            status: In([LeadStatus.NEW, LeadStatus.QUALIFIED, LeadStatus.ASSIGNED, LeadStatus.UNASSIGNED]),
            temperature: In([LeadTemperature.HOT, LeadTemperature.WARM]),
            createdAt: MoreThan(new Date(now.getTime() - 14 * 86_400_000)),
          },
          order: { updatedAt: 'ASC' },
          take: 4,
        }),
        this.conversations.find({
          where: { businessId, status: ConversationStatus.PENDING, lastInboundAt: LessThan(now) },
          order: { lastInboundAt: 'ASC' },
          take: 4,
        }),
      ],
    );

    const followUps = [
      ...hotLeads.map(l => ({
        name: l.customerName || l.customerPhone,
        reason: `${l.temperature} lead, not contacted yet`,
      })),
      ...waiting.map(c => ({ name: c.chatName || c.chatId.replace(/@.*$/, ''), reason: 'waiting for a reply' })),
    ].slice(0, 4);

    return {
      date: localDay(s.timezone, now).date,
      newLeads,
      dealsWon: won.length,
      wonAmount: won.reduce((n, d) => n + Number(d.amount || 0), 0),
      complaints: taggedComplaints + lowRatings,
      messagesIn,
      messagesOut,
      followUps,
    };
  }

  /** The owner-facing text: AI-written from the numbers, or the plain template if the AI is unavailable. */
  async composeSummary(
    s: GrowthSettings,
    now = new Date(),
  ): Promise<{ text: string; facts: SummaryFacts; ai: boolean }> {
    const facts = await this.buildFacts(s, now);
    const fallback = formatSummaryFallback(facts);
    try {
      const { content } = await this.ai.complete(
        [
          {
            role: 'system',
            content: [
              "You write a business owner's end-of-day WhatsApp summary from the numbers given.",
              'At most 90 words. Start with one line on how the day went, then the key numbers, then who to follow up tomorrow.',
              'Use only the given numbers and names; never invent any. WhatsApp *bold* sparingly, at most 2 emojis.',
              UNTRUSTED_RULE,
            ].join('\n'),
          },
          { role: 'user', content: fence(JSON.stringify(facts), 'day-facts') },
        ],
        { maxTokens: 500, temperature: 0.4, reasoningEffort: 'low' },
      );
      return { text: content.trim().slice(0, 3000), facts, ai: true };
    } catch (err) {
      this.logger.warn(`Summary AI unavailable, sending plain summary: ${errMsg(err)}`);
      return { text: fallback, facts, ai: false };
    }
  }

  async sendSummary(s: GrowthSettings, now = new Date()): Promise<{ text: string }> {
    if (!s.sessionId || !s.ownerPhone) throw new BadRequestException('Pick the sending number and owner phone first');
    const { text } = await this.composeSummary(s, now);
    await this.messageService.sendText(s.sessionId, { chatId: `${s.ownerPhone}@c.us`, text });
    return { text };
  }
}
