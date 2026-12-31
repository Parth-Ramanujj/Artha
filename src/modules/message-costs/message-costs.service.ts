import { Injectable, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { FILL_CHARGE_BUSINESS_SQL } from '../../database/migrations/1793720000000-AddMessageChargesBusiness';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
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
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { monthStartIst } from '../wa-business/usage-limits';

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
/** A reply counts for a campaign up to three days after the campaign ended. */
const REPLY_WINDOW = 3 * DAY;
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
const isDelivered = (status: string) => status === 'delivered' || status === 'read';
// Days and months follow India time (owner decision 2026-12-21); IST has no daylight saving.
const IST = 330 * 60_000;
const month = (d = new Date()) => new Date(d.getTime() + IST).toISOString().slice(0, 7);

type MetaBillEngine = {
  getPricingAnalytics?: (
    startUnix: number,
    endUnix: number,
  ) => Promise<Array<{ category: string; type: string; volume: number; cost: number }>>;
};

/** Records what each outgoing message costs and turns it into totals, a budget and saving advice. */
@Injectable()
export class MessageCostsService implements OnApplicationBootstrap {
  private readonly logger = createLogger('MessageCostsService');

  /**
   * Charges saved before they carried a business get one, also where `synchronize` keeps the schema and the
   * migration never runs; otherwise their spending would vanish from the page. Only rows still without one are
   * touched: after the first start, those of numbers deleted earlier. Not awaited, so start-up does not wait.
   */
  onApplicationBootstrap(): void {
    this.charges.query(FILL_CHARGE_BUSINESS_SQL).catch((err: unknown) => {
      this.logger.warn(`Could not give old charges their business: ${String(err)}`);
    });
  }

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
          return {
            ...next,
            estimatedInr: next.status === 'failed' ? 0 : estimateInr(next.category, next.billable, next.pricingType),
          };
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
        const businessId = await this.businessOf(seed.sessionId);
        await this.charges.insert({ ...seed, businessId, status: 'sent' }).catch((err: unknown) => {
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
  /** The business a number belongs to; a number without one belongs to the default business. */
  private async businessOf(sessionId: string): Promise<string | null> {
    const session = await this.sessions.findOne({ where: { id: sessionId }, select: { id: true, businessId: true } });
    if (!session) return null;
    return session.businessId ?? (await this.businesses.getOrCreateDefaultBusiness()).id;
  }

  private async sessionIdsFor(scope: CostScope): Promise<string[]> {
    const rows = await this.sessions.find({ select: { id: true, businessId: true } });
    return rows
      .filter(s => (s.businessId ?? scope.defaultBusinessId) === scope.businessId)
      .filter(s => sessionScopeVisible(scope.allowedSessions, s.id))
      .map(s => s.id);
  }

  async summary(scope: CostScope, days: number) {
    const businessId = scope.businessId;
    const since = new Date(Date.now() - days * DAY);
    const price = await this.priceSql(businessId);
    // Totals are counted in the database: one row per message would block the server on a busy business.
    // Three small groupings: one grouping by all five columns costs SQLite more than these together.
    type Group = { messages: number | string; inr: number | string | null; paid: number | string };
    const grouped = (...cols: Array<[string, string]>) => {
      const qb = this.charged(price, scope, since)
        .select('COUNT(*)', 'messages')
        .addSelect(`SUM(${price.sql})`, 'inr')
        .addSelect(`SUM(CASE WHEN ${price.sql} > 0 THEN 1 ELSE 0 END)`, 'paid');
      for (const [sql, alias] of cols) qb.addSelect(sql, alias).addGroupBy(sql);
      return qb;
    };
    const num = (g: Group) => ({ n: Number(g.messages), cost: Number(g.inr ?? 0), paidN: Number(g.paid) });
    const [types, daily, sends] = await Promise.all([
      grouped(['c."category"', 'category'], ['c."billable"', 'billable']).getRawMany<
        Group & { category: string | null; billable: boolean | number | null }
      >(),
      grouped([this.daySql('c."createdAt"'), 'day']).getRawMany<Group & { day: string }>(),
      grouped(['c."campaignId"', 'campaignId'], ['c."status"', 'status'])
        .andWhere('c."campaignId" IS NOT NULL')
        .getRawMany<Group & { campaignId: string; status: string }>(),
    ]);

    const byCategory: Record<string, { messages: number; paid: number; free: number; inr: number }> = {};
    const byDay: Record<string, { messages: number; inr: number }> = {};
    const byCampaign = new Map<
      string,
      { messages: number; delivered: number; failed: number; inr: number; chats: Set<string> }
    >();
    let messages = 0;
    let inr = 0;
    let free = 0;
    let paid = 0;
    for (const g of types) {
      const { n, cost, paidN } = num(g);
      const notBillable = g.billable !== null && !Number(g.billable); // SQLite gives 0/1, PostgreSQL false/true
      const c = (byCategory[g.category ?? 'unknown'] ??= { messages: 0, paid: 0, free: 0, inr: 0 });
      c.messages += n;
      c.inr += cost;
      c.paid += paidN;
      if (notBillable) {
        c.free += n - paidN;
        free += n;
      }
      messages += n;
      inr += cost;
      paid += paidN;
    }
    for (const g of daily) {
      const { n, cost } = num(g);
      const d = (byDay[g.day] ??= { messages: 0, inr: 0 });
      d.messages += n;
      d.inr += cost;
    }
    for (const g of sends) {
      const { n, cost } = num(g);
      const k = byCampaign.get(g.campaignId) ?? { messages: 0, delivered: 0, failed: 0, inr: 0, chats: new Set() };
      k.messages += n;
      k.inr += cost;
      if (g.status === 'delivered' || g.status === 'read') k.delivered += n;
      if (g.status === 'failed') k.failed += n;
      byCampaign.set(g.campaignId, k);
    }
    if (byCampaign.size) {
      // The people each campaign reached, for its replies: far fewer rows than messages.
      const reached = await this.charges
        .createQueryBuilder('c')
        .select('DISTINCT c."campaignId"', 'campaignId')
        .addSelect('c."chatId"', 'chatId')
        .where('c."businessId" = :businessId', { businessId })
        .andWhere('c."createdAt" >= :since', { since })
        .andWhere('c."campaignId" IS NOT NULL')
        .andWhere('c."chatId" IS NOT NULL')
        .getRawMany<{ campaignId: string; chatId: string }>();
      for (const r of reached) byCampaign.get(r.campaignId)?.chats.add(r.chatId);
    }

    const campaignIds = [...byCampaign.keys()];
    const names = campaignIds.length
      ? await this.campaigns.find({
          where: { id: In(campaignIds) },
          select: { id: true, name: true, sessionId: true, startedAt: true, createdAt: true, completedAt: true },
        })
      : [];
    const replyCounts = await this.repliesByCampaign(
      names.map(c => ({
        id: c.id,
        sessionId: c.sessionId,
        start: c.startedAt ?? c.createdAt,
        end: new Date((c.completedAt ?? new Date()).getTime() + REPLY_WINDOW),
        chats: byCampaign.get(c.id)!.chats,
      })),
    );
    const campaigns = names.map(c => {
      const k = byCampaign.get(c.id)!;
      const replies = replyCounts.get(c.id) ?? 0;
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
    });

    const settings = await this.getSettings(businessId);
    const monthSpend = await this.monthSpend(scope);
    return {
      days,
      // 'wallet': what the business's wallet was charged; 'estimate': Meta's price per message.
      pricing: price.source,
      totals: { messages, inr: round(inr), free, paid },
      byCategory: Object.entries(byCategory).map(([category, v]) => ({ category, ...v, inr: round(v.inr) })),
      byDay: Object.entries(messages ? withEveryDay(byDay, since) : byDay)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, v]) => ({ date, ...v, inr: round(v.inr) })),
      campaigns: campaigns.sort((a, b) => b.inr - a.inr),
      budget: { monthlyBudgetInr: settings.monthlyBudgetInr, monthSpendInr: round(monthSpend) },
    };
  }

  /**
   * People who answered each campaign: a message from someone the campaign reached, on the campaign's own number,
   * between its start and three days after it ended. Someone two campaigns reached counts for the later one.
   */
  private async repliesByCampaign(
    campaigns: Array<Pick<Campaign, 'id' | 'sessionId'> & { start: Date; end: Date; chats: Set<string> }>,
  ): Promise<Map<string, number>> {
    const repliers = new Map(campaigns.map(c => [c.id, new Set<string>()]));
    const sessionIds = [...new Set(campaigns.map(c => c.sessionId))];
    const chatIds = [...new Set(campaigns.flatMap(c => [...c.chats]))];
    if (!sessionIds.length || !chatIds.length) return new Map();
    const since = new Date(Math.min(...campaigns.map(c => c.start.getTime())));
    for (const ids of chunks(chatIds)) {
      const rows = await this.messages.find({
        where: {
          sessionId: In(sessionIds),
          chatId: In(ids),
          direction: MessageDirection.INCOMING,
          createdAt: MoreThanOrEqual(since),
        },
        select: { chatId: true, sessionId: true, createdAt: true },
      });
      for (const m of rows) {
        const t = m.createdAt.getTime();
        const answered = campaigns
          .filter(c => c.sessionId === m.sessionId && c.chats.has(m.chatId))
          .filter(c => c.start.getTime() <= t && t <= c.end.getTime())
          .sort((a, b) => b.start.getTime() - a.start.getTime())[0];
        if (answered) repliers.get(answered.id)!.add(m.chatId);
      }
    }
    return new Map([...repliers].map(([id, set]) => [id, set.size]));
  }

  private async monthSpend(scope: CostScope): Promise<number> {
    const start = monthStartIst();
    const price = await this.priceSql(scope.businessId);
    const row = await this.charged(price, scope, start)
      .select(`SUM(${price.sql})`, 'inr')
      .getRawOne<{ inr: number | string | null }>();
    return Number(row?.inr ?? 0);
  }

  /**
   * The price of each message as this business sees it, as SQL over `c` (message_charges): what its wallet was
   * charged when it pays through the wallet (owner decision 2026-12-21), else Meta's estimate. A message the
   * wallet did not charge costs nothing.
   */
  private async priceSql(businessId: string) {
    const wallet = Boolean(await this.wallet?.paysByWallet(businessId));
    return wallet
      ? { source: 'wallet' as const, businessId, sql: 'COALESCE(-w."amountPaise", 0) / 100.0' }
      : { source: 'estimate' as const, businessId, sql: 'c."estimatedInr"' };
  }

  /** The business's messages since `since`, joined to their wallet charge when the price comes from the wallet. */
  private charged(price: { source: 'wallet' | 'estimate'; businessId: string }, scope: CostScope, since: Date) {
    const qb = this.charges
      .createQueryBuilder('c')
      .where('c."businessId" = :businessId', { businessId: scope.businessId })
      .andWhere('c."createdAt" >= :since', { since });
    const limit = scope.allowedSessions;
    if (limit?.length) qb.andWhere('c."sessionId" IN (:...limit)', { limit });
    // The wallet's reference is "msg:<session>:<wamid>" (WalletService.chargeMessage), unique per charge.
    if (price.source === 'wallet')
      qb.leftJoin(
        WalletTransaction,
        'w',
        `w."type" = 'charge' AND w."businessId" = :walletBusiness AND w."reference" = 'msg:' || c."sessionId" || ':' || c."waMessageId"`,
        { walletBusiness: price.businessId },
      );
    return qb;
  }

  /** The India-time day of a stored UTC timestamp as YYYY-MM-DD, in the running database's dialect. */
  private daySql(column: string): string {
    return this.charges.manager.connection.options.type === 'postgres'
      ? `to_char(${column} + interval '330 minutes', 'YYYY-MM-DD')`
      : `strftime('%Y-%m-%d', ${column}, '+330 minutes')`;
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
      // Only what the tips read: 20,000 full rows cost three times as long.
      select: {
        chatId: true,
        category: true,
        pricingType: true,
        billable: true,
        status: true,
        errorCode: true,
        estimatedInr: true,
        createdAt: true,
      },
    });
    const chatIds = new Set(charges.map(c => c.chatId).filter((c): c is string => Boolean(c)));
    const incoming = new Map<string, number[]>();
    // Each IN query scans the numbers' whole period again, so beyond one group of 500 people one scan of the
    // period's incoming messages is far cheaper (10,000 people: 59 ms instead of 865 ms).
    const rows = chatIds.size
      ? await this.messages.find({
          where: {
            sessionId: In(sessionIds),
            ...(chatIds.size <= 500 ? { chatId: In([...chatIds]) } : {}),
            direction: MessageDirection.INCOMING,
            createdAt: MoreThanOrEqual(new Date(since.getTime() - DAY)),
          },
          select: { chatId: true, createdAt: true },
        })
      : [];
    for (const r of rows) {
      if (!chatIds.has(r.chatId)) continue;
      const times = incoming.get(r.chatId);
      if (times) times.push(r.createdAt.getTime());
      else incoming.set(r.chatId, [r.createdAt.getTime()]);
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
    let inWindow = 0;
    let failedBefore = 0;
    for (const ids of chunks([...new Set(chatIds)])) {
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
      inWindow += open.length;
      failedBefore += failed.length;
    }
    return { inWindow, failedBefore };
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
    const spend = await this.monthSpend({ businessId, defaultBusinessId });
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
/** Adds the days without messages, so the chart does not put 30 November next to 16 December. */
const withEveryDay = (byDay: Record<string, { messages: number; inr: number }>, since: Date) => {
  for (let t = since.getTime(); t <= Date.now(); t += DAY)
    byDay[new Date(t + IST).toISOString().slice(0, 10)] ??= { messages: 0, inr: 0 };
  return byDay;
};
/** Groups of 500 ids, so an IN list stays far below the database's limit on query values. */
const chunks = <T>(items: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
