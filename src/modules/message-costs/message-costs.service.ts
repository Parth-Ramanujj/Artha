import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { Session } from '../session/entities/session.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient, RecipientStatus } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { sessionScopeVisible } from '../../common/security/session-scope';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { buildCostSuggestions, estimateInr, type CostSuggestion } from './message-cost-rules';
import { explainDeliveryError } from './delivery-errors';
import { BusinessService } from '../business/business.service';
import { WalletService } from '../wallet/wallet.service';

/** What a Cloud API status webhook says about one message's price and delivery. */
export interface AckPricing {
  billable?: boolean;
  category?: string;
  type?: string;
  errorCode?: number;
  errorTitle?: string;
}

/** Whose costs a request may see: one business, and for a session-restricted key only its numbers. */
export interface CostScope {
  businessId: string;
  defaultBusinessId: string;
  allowedSessions?: string[] | null;
}

const DAY = 24 * 60 * 60 * 1000;
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
const isDelivered = (status: string) => status === 'delivered' || status === 'read';
const month = (d = new Date()) => d.toISOString().slice(0, 7);

type MetaBillEngine = {
  getPricingAnalytics?: (
    startUnix: number,
    endUnix: number,
  ) => Promise<Array<{ category: string; type: string; volume: number; cost: number }>>;
};

/** Records what each outgoing message costs and turns it into totals, a budget and saving advice. */
@Injectable()
export class MessageCostsService {
  private readonly logger = createLogger('MessageCostsService');

  constructor(
    @InjectRepository(MessageCharge, 'data') private readonly charges: Repository<MessageCharge>,
    @InjectRepository(MessageCostSetting, 'data') private readonly settings: Repository<MessageCostSetting>,
    @InjectRepository(Session, 'data') private readonly sessions: Repository<Session>,
    @InjectRepository(Message, 'data') private readonly messages: Repository<Message>,
    @InjectRepository(Campaign, 'data') private readonly campaigns: Repository<Campaign>,
    @InjectRepository(CampaignRecipient, 'data') private readonly recipients: Repository<CampaignRecipient>,
    @InjectRepository(Notification, 'data') private readonly notifications: Repository<Notification>,
    private readonly businesses: BusinessService,
    @Optional() private readonly engines?: EngineRegistry,
    @Optional() private readonly wallet?: WalletService,
  ) {}

  /** A send whose cost we want to attribute (campaign, one-off template). Never throws. */
  async recordSend(input: {
    sessionId: string;
    waMessageId: string;
    chatId: string;
    campaignId?: string;
    source: string;
  }) {
    try {
      const { sessionId, waMessageId, chatId, campaignId, source } = input;
      const { before, after } = await this.changeCharge({ sessionId, waMessageId, chatId, source }, row => ({
        campaignId: campaignId ?? row.campaignId,
        source,
      }));
      // WhatsApp reported this message before we knew its campaign, so the campaign has not counted it yet.
      if (after.campaignId && !before.campaignId && before.status !== 'sent')
        await this.advanceCampaign(after.campaignId, chatId, 'sent', after.status, after);
    } catch (err) {
      this.logger.warn(`Could not record send ${input.waMessageId}: ${String(err)}`);
    }
  }

  /** A Cloud API status webhook: store Meta's pricing, advance delivery, update the campaign. Never throws. */
  async recordStatus(
    sessionId: string,
    waMessageId: string,
    status: string,
    chatId: string | undefined,
    info: AckPricing,
  ) {
    try {
      // Only Cloud API sends carry pricing; other acks (no pricing, no error) are not ours to track.
      const tracked = info.billable !== undefined || info.category || info.errorCode || info.errorTitle;
      if (!tracked && !(await this.charges.existsBy({ sessionId, waMessageId }))) return;

      const { before, after } = await this.changeCharge(
        { sessionId, waMessageId, chatId: chatId ?? null, source: 'other' },
        row => {
          const next = {
            status: (STATUS_RANK[status] ?? 0) > (STATUS_RANK[row.status] ?? 0) ? status : row.status,
            category: info.category ? info.category.toLowerCase() : row.category,
            pricingType: info.type ? info.type.toLowerCase() : row.pricingType,
            billable: info.billable ?? row.billable,
            errorCode: info.errorCode || row.errorCode,
            errorTitle: info.errorTitle || row.errorTitle,
            chatId: row.chatId || (chatId ?? null),
          };
          return { ...next, estimatedInr: next.status === 'failed' ? 0 : estimateInr(next.category, next.billable) };
        },
      );

      if (after.campaignId && after.chatId && after.status !== before.status)
        await this.advanceCampaign(after.campaignId, after.chatId, before.status, after.status, after);
      // Meta bills a paid message once it is delivered; the customer's wallet is charged at the same
      // moment (failed messages cost nothing). The wallet ignores a repeat for the same message.
      const due = (row: MessageCharge) => isDelivered(row.status) && row.estimatedInr > 0;
      if (due(after) && !due(before)) {
        if (after.billable) await this.wallet?.chargeMessage(sessionId, waMessageId, after.category);
        await this.checkBudget(sessionId);
      }
    } catch (err) {
      this.logger.warn(`Could not record status for ${waMessageId}: ${String(err)}`);
    }
  }

  /**
   * Changes one message's row as a single step. Meta's reports for a message can arrive together, and at the
   * same moment as our own send: the write only lands on the row as it was read, otherwise it is read again.
   * So for each step exactly one caller sees it happen, and counts it.
   */
  private async changeCharge(
    seed: Pick<MessageCharge, 'sessionId' | 'waMessageId' | 'chatId' | 'source'>,
    change: (row: MessageCharge) => Partial<MessageCharge>,
  ): Promise<{ before: MessageCharge; after: MessageCharge }> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const row = await this.charges.findOne({
        where: { sessionId: seed.sessionId, waMessageId: seed.waMessageId },
      });
      if (!row) {
        await this.charges.insert({ ...seed, status: 'sent' }).catch((err: unknown) => {
          if (!isUniqueConstraintError(err)) throw err; // someone else just wrote it
        });
        continue;
      }
      const patch = change(row);
      const written = await this.charges.update(
        {
          id: row.id,
          status: row.status,
          campaignId: row.campaignId ?? IsNull(),
          category: row.category ?? IsNull(),
          billable: row.billable ?? IsNull(),
        },
        patch,
      );
      if (written.affected) return { before: row, after: { ...row, ...patch } };
    }
    throw new Error('the row kept changing');
  }

  /** Campaign delivery counters were never fed by acks; this keeps recipients and totals honest. */
  private async advanceCampaign(
    campaignId: string,
    chatId: string,
    before: string,
    after: string,
    row: Pick<MessageCharge, 'errorCode' | 'errorTitle'>,
  ) {
    const recipientStatus =
      after === 'read'
        ? RecipientStatus.READ
        : after === 'delivered'
          ? RecipientStatus.DELIVERED
          : after === 'failed'
            ? RecipientStatus.FAILED
            : null;
    if (!recipientStatus) return;
    await this.recipients.update(
      // "delivered" may be written after "read" when both arrive together; it must not undo it.
      { campaignId, chatId, ...(after === 'delivered' ? { status: Not(RecipientStatus.READ) } : {}) },
      after === 'failed'
        ? { status: recipientStatus, errorMessage: explainDeliveryError(row.errorCode, row.errorTitle).why }
        : { status: recipientStatus, deliveredAt: new Date() },
    );
    const wasDelivered = isDelivered(before);
    if (isDelivered(after) && !wasDelivered) {
      await this.campaigns.increment({ id: campaignId }, 'deliveredCount', 1);
    } else if (after === 'failed' && !wasDelivered) {
      await this.campaigns.increment({ id: campaignId }, 'failedCount', 1);
    }
  }

  /** The business's numbers, narrowed to the ones a session-restricted API key may see. */
  private async sessionIdsFor(scope: CostScope): Promise<string[]> {
    const rows = await this.sessions.find({ select: { id: true, businessId: true } });
    return rows
      .filter(s => (s.businessId ?? scope.defaultBusinessId) === scope.businessId)
      .filter(s => sessionScopeVisible(scope.allowedSessions, s.id))
      .map(s => s.id);
  }

  async summary(scope: CostScope, days: number) {
    const businessId = scope.businessId;
    const sessionIds = await this.sessionIdsFor(scope);
    const since = new Date(Date.now() - days * DAY);
    const rows = sessionIds.length
      ? await this.charges.find({
          where: { sessionId: In(sessionIds), createdAt: MoreThanOrEqual(since) },
          // Only the columns totalled below: one row per message, so full entities cost real RAM.
          select: {
            id: true,
            category: true,
            estimatedInr: true,
            billable: true,
            createdAt: true,
            campaignId: true,
            chatId: true,
            status: true,
          },
        })
      : [];

    const byCategory: Record<string, { messages: number; paid: number; free: number; inr: number }> = {};
    const byDay: Record<string, { messages: number; inr: number }> = {};
    const byCampaign = new Map<
      string,
      { messages: number; delivered: number; failed: number; inr: number; chats: Set<string> }
    >();
    let inr = 0;
    let free = 0;
    for (const r of rows) {
      const cat = r.category ?? 'unknown';
      const c = (byCategory[cat] ??= { messages: 0, paid: 0, free: 0, inr: 0 });
      c.messages++;
      c.inr += r.estimatedInr;
      if (r.estimatedInr > 0) c.paid++;
      else if (r.billable === false) c.free++;
      if (r.billable === false) free++;
      inr += r.estimatedInr;
      const day = r.createdAt.toISOString().slice(0, 10);
      const d = (byDay[day] ??= { messages: 0, inr: 0 });
      d.messages++;
      d.inr += r.estimatedInr;
      if (r.campaignId) {
        const k = byCampaign.get(r.campaignId) ?? {
          messages: 0,
          delivered: 0,
          failed: 0,
          inr: 0,
          chats: new Set<string>(),
        };
        k.messages++;
        k.inr += r.estimatedInr;
        if (r.status === 'delivered' || r.status === 'read') k.delivered++;
        if (r.status === 'failed') k.failed++;
        if (r.chatId) k.chats.add(r.chatId);
        byCampaign.set(r.campaignId, k);
      }
    }

    const campaignIds = [...byCampaign.keys()];
    const names = campaignIds.length
      ? await this.campaigns.find({
          where: { id: In(campaignIds) },
          select: { id: true, name: true, startedAt: true, createdAt: true },
        })
      : [];
    const campaigns = await Promise.all(
      names.map(async c => {
        const k = byCampaign.get(c.id)!;
        const replies = await this.countRepliers(sessionIds, [...k.chats], c.startedAt ?? c.createdAt);
        return {
          id: c.id,
          name: c.name,
          messages: k.messages,
          delivered: k.delivered,
          failed: k.failed,
          inr: round(k.inr),
          replies,
          costPerReply: replies ? round(k.inr / replies) : null,
        };
      }),
    );

    const settings = await this.getSettings(businessId);
    const monthSpend = await this.monthSpend(sessionIds);
    return {
      days,
      totals: { messages: rows.length, inr: round(inr), free, paid: rows.filter(r => r.estimatedInr > 0).length },
      byCategory: Object.entries(byCategory).map(([category, v]) => ({ category, ...v, inr: round(v.inr) })),
      byDay: Object.entries(byDay)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, v]) => ({ date, ...v, inr: round(v.inr) })),
      campaigns: campaigns.sort((a, b) => b.inr - a.inr),
      budget: { monthlyBudgetInr: settings.monthlyBudgetInr, monthSpendInr: round(monthSpend) },
    };
  }

  /** People among `chatIds` who wrote to us after `since` (a campaign reply). */
  private async countRepliers(sessionIds: string[], chatIds: string[], since: Date): Promise<number> {
    if (!chatIds.length || !sessionIds.length) return 0;
    const rows = await this.messages
      .createQueryBuilder('m')
      .select('DISTINCT m.chatId', 'chatId')
      .where('m.sessionId IN (:...sessionIds)', { sessionIds })
      .andWhere('m.direction = :dir', { dir: MessageDirection.INCOMING })
      .andWhere('m.chatId IN (:...chatIds)', { chatIds: chatIds.slice(0, 5000) })
      .andWhere('m.createdAt >= :since', { since })
      .getRawMany<{ chatId: string }>();
    return rows.length;
  }

  private async monthSpend(sessionIds: string[]): Promise<number> {
    if (!sessionIds.length) return 0;
    const start = new Date(`${month()}-01T00:00:00Z`);
    const rows = await this.charges.find({
      where: { sessionId: In(sessionIds), createdAt: Between(start, new Date()) },
      select: { estimatedInr: true },
    });
    return rows.reduce((s, r) => s + r.estimatedInr, 0);
  }

  async suggestions(scope: CostScope, days: number): Promise<CostSuggestion[]> {
    const sessionIds = await this.sessionIdsFor(scope);
    if (!sessionIds.length) return [];
    const since = new Date(Date.now() - days * DAY);
    // shortcut: newest 20k charges per period; enough for small businesses, aggregate in SQL beyond that.
    const charges = await this.charges.find({
      where: { sessionId: In(sessionIds), createdAt: MoreThanOrEqual(since) },
      order: { createdAt: 'DESC' },
      take: 20_000,
    });
    const chatIds = [...new Set(charges.map(c => c.chatId).filter((c): c is string => Boolean(c)))];
    const incoming = new Map<string, number[]>();
    for (let i = 0; i < chatIds.length; i += 500) {
      const rows = await this.messages.find({
        where: {
          sessionId: In(sessionIds),
          chatId: In(chatIds.slice(i, i + 500)),
          direction: MessageDirection.INCOMING,
          createdAt: MoreThanOrEqual(new Date(since.getTime() - DAY)),
        },
        select: { chatId: true, createdAt: true },
      });
      for (const r of rows) incoming.set(r.chatId, [...(incoming.get(r.chatId) ?? []), r.createdAt.getTime()]);
    }
    return buildCostSuggestions(charges, incoming);
  }

  /**
   * For a campaign about to go out: how many of these numbers are inside their free 24h window right
   * now, and how many failed before.
   */
  async precheck(scope: CostScope, chatIds: string[]) {
    const sessionIds = await this.sessionIdsFor(scope);
    if (!sessionIds.length || !chatIds.length) return { inWindow: 0, failedBefore: 0 };
    const ids = chatIds.slice(0, 5000);
    const open = await this.messages
      .createQueryBuilder('m')
      .select('DISTINCT m.chatId', 'chatId')
      .where('m.sessionId IN (:...sessionIds)', { sessionIds })
      .andWhere('m.direction = :dir', { dir: MessageDirection.INCOMING })
      .andWhere('m.chatId IN (:...ids)', { ids })
      .andWhere('m.createdAt >= :since', { since: new Date(Date.now() - DAY) })
      .getRawMany<{ chatId: string }>();
    const failed = await this.charges
      .createQueryBuilder('c')
      .select('DISTINCT c.chatId', 'chatId')
      .where('c.sessionId IN (:...sessionIds)', { sessionIds })
      .andWhere('c.status = :failed', { failed: 'failed' })
      .andWhere('c.chatId IN (:...ids)', { ids })
      .getRawMany<{ chatId: string }>();
    return { inWindow: open.length, failedBefore: failed.length };
  }

  /**
   * What WhatsApp reported for one sent message: accepted only (no webhook yet), delivered, read or
   * failed — with Meta's reason and what to do. Only for numbers in the caller's scope.
   */
  async deliveryStatus(scope: CostScope, sessionId: string, waMessageId: string) {
    if (!(await this.sessionIdsFor(scope)).includes(sessionId)) return { status: 'unknown' as const };
    const row = await this.charges.findOne({ where: { sessionId, waMessageId } });
    if (!row) return { status: 'unknown' as const };
    const base = {
      status: row.status as 'sent' | 'delivered' | 'read' | 'failed',
      category: row.category,
      billable: row.billable,
      estimatedInr: row.estimatedInr,
      // Meta sends pricing with the first status webhook; none yet means the webhook may not reach us.
      webhookSeen: row.category !== null || row.billable !== null || row.status !== 'sent',
      updatedAt: row.updatedAt,
    };
    if (row.status !== 'failed') return base;
    return {
      ...base,
      errorCode: row.errorCode,
      errorTitle: row.errorTitle,
      ...explainDeliveryError(row.errorCode, row.errorTitle),
    };
  }

  /** Meta's own bill for a Cloud API number (pricing_analytics), when Meta returns it. */
  async metaBill(scope: CostScope, sessionId: string, days: number) {
    if (!(await this.sessionIdsFor(scope)).includes(sessionId)) {
      return { available: false, reason: 'That WhatsApp number is not available to you.' };
    }
    const engine = this.engines?.get(sessionId) as MetaBillEngine | undefined;
    if (!engine?.getPricingAnalytics)
      return { available: false, reason: 'Only connected Cloud API numbers have a Meta bill.' };
    const end = Math.floor(Date.now() / 1000);
    try {
      const rows = await engine.getPricingAnalytics(end - days * 86_400, end);
      return {
        available: true,
        rows,
        totalCost: round(rows.reduce((s, r) => s + r.cost, 0)),
        totalVolume: rows.reduce((s, r) => s + r.volume, 0),
      };
    } catch (err) {
      return {
        available: false,
        reason: `Meta did not return the bill: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async getSettings(businessId: string): Promise<{ monthlyBudgetInr: number | null }> {
    const row = await this.settings.findOne({ where: { businessId } });
    return { monthlyBudgetInr: row?.monthlyBudgetInr ?? null };
  }

  async updateSettings(businessId: string, monthlyBudgetInr: number | null) {
    const row = (await this.settings.findOne({ where: { businessId } })) ?? this.settings.create({ businessId });
    row.monthlyBudgetInr = monthlyBudgetInr;
    row.alertedMonth = null; // a new budget may warrant a fresh alert this month
    await this.settings.save(row);
    return { monthlyBudgetInr: row.monthlyBudgetInr };
  }

  /** Sends one in-app notification per month once spend passes 80% of the budget. */
  private async checkBudget(sessionId: string) {
    const session = await this.sessions.findOne({ where: { id: sessionId }, select: { id: true, businessId: true } });
    if (!session) return;
    // A number without a business belongs to the default one, as on the Message Costs page.
    const defaultBusinessId = (await this.businesses.getOrCreateDefaultBusiness()).id;
    const businessId = session.businessId ?? defaultBusinessId;
    const setting = await this.settings.findOne({ where: { businessId } });
    if (!setting?.monthlyBudgetInr || setting.alertedMonth === month()) return;
    const spend = await this.monthSpend(await this.sessionIdsFor({ businessId, defaultBusinessId }));
    if (spend < setting.monthlyBudgetInr * 0.8) return;
    const claimed = await this.settings.update(
      { id: setting.id, alertedMonth: setting.alertedMonth ?? IsNull() },
      { alertedMonth: month() },
    );
    if (!claimed.affected) return; // another message just sent this alert
    await this.notifications.insert({
      businessId,
      recipientId: null,
      type: 'budget_alert',
      title: `WhatsApp spend reached ${Math.round((spend / setting.monthlyBudgetInr) * 100)}% of your budget`,
      message: `≈ ₹${round(spend)} of ₹${setting.monthlyBudgetInr} this month.`,
      data: { route: '/message-costs' },
      read: false,
      readAt: null,
    });
  }
}

const round = (n: number) => Math.round(n * 100) / 100;
