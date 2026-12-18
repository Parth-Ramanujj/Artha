import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import type { Writable } from 'stream';
import { ILike, In, Like, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { HookManager } from '../../core/hooks';
import type { IncomingMessage, MessageType } from '../../engine/interfaces/whatsapp-engine.interface';
import { isFreshPersonalMessage, LEAD_MAX_MESSAGE_AGE_MS } from '../workflow/inbound-message-filter';
import {
  OutboxStatus,
  ProspectStatus,
  SalesActivity,
  SalesAgentConfig,
  SalesChannelName,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
  type SalesWhatsAppTemplate,
} from './entities/sales-agent.entity';
import { OptedOutError, SALES_CHANNELS, SalesChannel } from './channels/sales-channel';
import type { WhatsAppSalesChannel } from './channels/whatsapp.channel';
import { DEFAULT_DISCOVER_LIMIT, SalesDiscoveryService } from './discovery.service';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { isOptInMessage } from '../conversation/dnd';
import {
  clearDoNotContact,
  EMAILED_AND_DELETED,
  fingerprintsOf,
  KEPT_OPT_OUT,
  loadDoNotContact,
  optOutPerson,
  samePerson,
} from './do-not-contact';
import { SalesWriterService } from './writer.service';
import { HELD_PREFIX, SalesSenderService } from './sender.service';
import { SalesReplyHandlerService } from './reply-handler.service';
import { addToThread, inOrder } from './thread';
import { COUNTERS, countBySlot, LEADS_DELETED, SEARCH_USAGE } from './deleted-leads';
import { KeyedMutationQueue } from '../../common/utils/keyed-mutation-queue';
import {
  isOptOut,
  DEFAULT_TIMEZONE,
  digitsOnly,
  EMAIL_RE,
  inQuietHours,
  isTimezone,
  normalizePhone,
  phoneToChatId,
  quietRefusal,
} from './sales-rules';
import type { DiscoverDto, LookupDto, ProspectInputDto, UpdateSalesAgentConfigDto } from './dto/sales-agent.dto';

const TICK_MS = 60_000;
const WRITES_PER_CYCLE = 5;
const PROFILES_PER_CYCLE = 10;
const EXPORT_PAGE = 1000;
const DAY_MS = 86_400_000;
/** How a message without words shows in the chat. Calls, deleted and withheld messages are not answers. */
const MEDIA_LABEL: Partial<Record<MessageType, string>> = {
  voice: '[voice message]',
  audio: '[audio]',
  image: '[photo]',
  video: '[video]',
  document: '[document]',
  sticker: '[sticker]',
  location: '[location]',
  contact: '[contact]',
};
const LIST_PAGE = 500;
const CHATS_PAGE = 200;
export interface Paged<T> {
  items: T[];
  total: number;
}
const pageOf = (page: number | undefined, take: number) => ({
  skip: (Math.max(page ?? 1, 1) - 1) * take,
  take,
});
const asPage = <T>([items, total]: [T[], number], page?: number): T[] | Paged<T> => (page ? { items, total } : items);
/** The same reply by hand within this time is a double click, not a second message. */
const SAME_REPLY_MS = 10 * 60_000;

/** Excel sheet name for a search: "business — place", max 31 chars, no []:*?/\, unique in the book. */
export function sheetName(details: Record<string, unknown> | null | undefined, used: Set<string>): string {
  const d = details ?? {};
  const label = [d.business || d.query, d.place].filter(Boolean).join(' - ');
  const base = (
    String(label)
      .replace(/[[\]:*?/\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Search'
  ).slice(0, 31);
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  used.add(name.toLowerCase());
  return name;
}

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
};
const list = (v: unknown) =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [])
    .map(x => str(x, 200))
    .filter(Boolean)
    .slice(0, 50);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** A Meta template as Meta names it (lower-case words and _), or null to send free text. */
export function cleanTemplate(v: unknown): SalesWhatsAppTemplate | null {
  const t = (v ?? {}) as { name?: unknown; language?: unknown; params?: unknown };
  const name = str(t.name, 512);
  if (!/^[a-z0-9_]+$/.test(name)) return null;
  const language = str(t.language, 10);
  return {
    name,
    language: /^[a-z]{2,3}(_[A-Za-z]{2,4})?$/.test(language) ? language : 'en',
    params: (Array.isArray(t.params) ? t.params : []).slice(0, 10).map(x => str(x, 200) || '-'),
  };
}

export function defaultConfig(businessId: string): Partial<SalesAgentConfig> {
  return {
    businessId,
    enabled: false,
    requireApproval: true,
    sendingPaused: false,
    persona: { name: '', company: '', role: '', tone: 'friendly, direct', website: '' },
    product: {
      name: '',
      description: '',
      pricing: '',
      benefits: [],
      goal: 'book a 15 minute call',
      bookingUrl: '',
      objectionResponses: {},
    },
    icp: { industries: [], titles: [], geography: [] },
    whatsapp: {
      enabled: true,
      sessionId: '',
      maxDailySends: 20,
      optOutLine: 'Reply STOP if you would rather not hear from us.',
      defaultCountryCode: '91',
    },
    email: {
      enabled: false,
      integrationId: '',
      imapHost: '',
      imapPort: 993,
      maxDailySends: 30,
      optOutLine: 'Not interested? Reply "no thanks" and I won\'t email again.',
      postalAddress: '',
    },
    schedule: {
      heartbeatMinutes: 15,
      quietStart: '21:00',
      quietEnd: '09:00',
      timezone: DEFAULT_TIMEZONE,
    },
    lastCycleAt: null,
  };
}

/**
 * Orchestrates the sales agent: the heartbeat (profile → write → send), inbound replies from every
 * channel, and the dashboard's reads and actions. Channels are injected, so a channel missing from
 * the build (email off) simply never appears here.
 */
@Injectable()
export class SalesAgentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SalesAgentService.name);
  private timer?: NodeJS.Timeout;
  private hookId?: string;
  private readonly running = new Set<string>();
  /** Two lists added at once for one business are added one after the other, so nobody is added twice. */
  private readonly adding = new KeyedMutationQueue();
  /** Sends the owner makes run one after the other, so a double click finds what the first click sent. */
  private readonly sending = new KeyedMutationQueue();
  private readonly deleting = new KeyedMutationQueue();
  private readonly claiming = new KeyedMutationQueue();
  /** When the replies of a business were last read, per channel. */
  private readonly repliesRead = new Map<string, number>();

  constructor(
    @Inject(SALES_CHANNELS) private readonly channels: SalesChannel[],
    private readonly hookManager: HookManager,
    private readonly discovery: SalesDiscoveryService,
    private readonly writer: SalesWriterService,
    private readonly sender: SalesSenderService,
    private readonly handler: SalesReplyHandlerService,
    @InjectRepository(SalesAgentConfig, 'data') private readonly configs: Repository<SalesAgentConfig>,
    @InjectRepository(SalesCompany, 'data') private readonly companies: Repository<SalesCompany>,
    @InjectRepository(SalesProspect, 'data') private readonly prospects: Repository<SalesProspect>,
    @InjectRepository(SalesOutboxItem, 'data') private readonly outbox: Repository<SalesOutboxItem>,
    @InjectRepository(SalesConversation, 'data') private readonly conversations: Repository<SalesConversation>,
    @InjectRepository(SalesActivity, 'data') private readonly activity: Repository<SalesActivity>,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    // Before auto-STOP (840), which ends the chain, so a STOP reaches the prospect too; and before the workflow
    // trigger (900): replies are recorded and sequences stopped first.
    this.hookId = this.hookManager.register(
      'sales-agent-replies',
      'message:received',
      ctx => {
        const msg = ctx.data as IncomingMessage;
        const readable = msg.body?.trim() || MEDIA_LABEL[msg.type];
        if (ctx.sessionId && isFreshPersonalMessage(msg, LEAD_MAX_MESSAGE_AGE_MS) && readable) {
          void this.onWhatsAppMessage(ctx.sessionId, msg).catch(err =>
            this.logger.warn(`Sales reply handling failed: ${err instanceof Error ? err.message : String(err)}`),
          );
        }
        return Promise.resolve({ continue: true });
      },
      830,
    );
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.hookId) this.hookManager.unregister(this.hookId);
  }

  availableChannels(): SalesChannelName[] {
    return this.channels.map(c => c.name);
  }

  private channel(name: SalesChannelName | null): SalesChannel | undefined {
    return this.channels.find(c => c.name === name);
  }

  // ---------------------------------------------------------------- heartbeat

  async tick(now = new Date()): Promise<void> {
    const due = (await this.configs.find({ where: { enabled: true } })).filter(
      c => !c.lastCycleAt || now.getTime() - c.lastCycleAt.getTime() >= c.schedule.heartbeatMinutes * 60_000,
    );
    for (const config of due) {
      await this.runCycle(config, now).catch(err =>
        this.logger.error(
          `Sales cycle failed for ${config.businessId}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  /** One heartbeat: read replies, then (outside quiet hours) profile, write and send. */
  async runCycle(config: SalesAgentConfig, now = new Date()) {
    if (this.running.has(config.businessId)) return { skipped: 'already running' };
    this.running.add(config.businessId);
    const summary = { replies: 0, profiled: 0, written: 0, sent: 0, quiet: false };
    try {
      const ended = await this.planEnded(config.businessId);
      summary.replies = await this.pollReplies(config, now, ended);
      if (inQuietHours(config.schedule, now)) {
        summary.quiet = true;
      } else if (!ended) {
        summary.profiled = await this.discovery.profilePending(
          config.businessId,
          config.whatsapp.defaultCountryCode || '91',
          PROFILES_PER_CYCLE,
        );
        summary.written = await this.writePending(config);
        summary.sent = await this.sender.drain(
          config,
          this.channels,
          now,
          async () => (await this.configs.findOne({ where: { id: config.id } }))?.sendingPaused ?? true,
        );
      }
      await this.configs.update(config.id, { lastCycleAt: now });
      // Quiet cycles are not logged, so the activity feed only shows work.
      if (summary.replies + summary.profiled + summary.written + summary.sent > 0) {
        await this.log(config.businessId, 'cycle', summary);
      }
      return summary;
    } finally {
      this.running.delete(config.businessId);
    }
  }

  private async writePending(config: SalesAgentConfig): Promise<number> {
    const ready = this.channels.filter(c => c.isReady(config));
    if (!ready.length) return 0;
    const candidates = await this.prospects.find({
      // Only those a ready channel can reach: the others stay 'new' and would fill every batch.
      where: ready.map(c => ({
        businessId: config.businessId,
        status: 'new' as const,
        [c.name === 'email' ? 'email' : 'phone']: Not(''),
      })),
      order: { createdAt: 'ASC' },
      take: WRITES_PER_CYCLE * 4,
    });
    let written = 0;
    for (const prospect of candidates) {
      if (written >= WRITES_PER_CYCLE) break;
      // Order of `channels` is the preference: WhatsApp first, then email.
      const channel = ready.find(c => c.recipientFor(prospect));
      if (!channel) {
        // A phone or email nobody can be reached on; left 'new' it would be read again in every cycle.
        await this.prospects.update({ id: prospect.id, status: 'new' }, { status: 'write_failed' });
        continue;
      }
      // Where first messages go out as a template, WhatsApp refuses a follow-up until they write.
      const firstOnly = (channel.firstTemplate?.(config) ?? null) !== null;
      if (await this.writer.write(config, prospect, channel.name, firstOnly)) written++;
    }
    return written;
  }

  /** After the plan ended, replies are still read so a "stop" counts, but the agent does no work of its own. */
  private async planEnded(businessId: string): Promise<boolean> {
    return (await this.limits?.planEnded(businessId, 'sales')) ?? false;
  }

  private async pollReplies(config: SalesAgentConfig, now: Date, forPerson: boolean): Promise<number> {
    let handled = 0;
    for (const channel of this.channels) {
      if (!channel.pollReplies || !channel.isReady(config)) continue;
      // Goes back to the last time it worked, so a "stop" sent while the mailbox could not be read is still found.
      // shortcut: kept in memory; after a restart it reads the last two days (or since the last cycle, if longer).
      const readKey = `${config.id} ${channel.name}`;
      const twoDaysAgo = now.getTime() - 2 * 86_400_000;
      const from = this.repliesRead.get(readKey) ?? Math.min(config.lastCycleAt?.getTime() ?? twoDaysAgo, twoDaysAgo);
      const since = new Date(from - 3_600_000);
      const byEmail = new Map<string, SalesProspect>();
      try {
        const replies = await channel.pollReplies(config, since, async from => {
          const p = await this.prospects.findOne({
            where: { businessId: config.businessId, email: from, channel: channel.name },
          });
          if (p) byEmail.set(from, p);
          return !!p;
        });
        for (const reply of replies) {
          const prospect = byEmail.get(reply.from);
          if (!prospect) continue;
          const outcome = await this.handler.handle(config, prospect, channel.name, { ...reply, forPerson });
          if (outcome !== 'duplicate') handled++;
        }
        this.repliesRead.set(readKey, now.getTime());
      } catch (err) {
        this.logger.warn(`Reading ${channel.name} replies failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return handled;
  }

  private async onWhatsAppMessage(sessionId: string, msg: IncomingMessage): Promise<void> {
    const configs = (await this.configs.find()).filter(c => c.whatsapp?.sessionId === sessionId);
    if (!configs.length) return;
    const whatsapp = this.whatsappChannel();
    const phone = await whatsapp.phoneOf(sessionId, msg);
    if (!phone) return;
    for (const config of configs) {
      if (isOptInMessage(msg.body)) {
        await clearDoNotContact(this.prospects, this.activity, config.businessId, phone);
      }
      const known = await this.prospects.find({
        where: { businessId: config.businessId, phone },
        order: { createdAt: 'ASC' },
      });
      // One number can be several prospects: the answer belongs to the one messaged here last. That also covers
      // a lead that moved on to email, which was messaged here first.
      const last = await this.outbox.findOne({
        where: { prospectId: In(known.map(p => p.id)), channel: 'whatsapp', status: 'sent' },
        order: { sentAt: 'DESC' },
      });
      const prospect =
        known.find(p => p.id === last?.prospectId) ??
        known.find(p => !p.channel || p.channel === 'whatsapp') ??
        // Only ever emailed: what they write here is no answer to us, but a refusal counts everywhere.
        (isOptOut(msg.body ?? '') ? known[0] : undefined);
      if (!prospect) continue;
      const text = msg.body?.trim() ? msg.body : MEDIA_LABEL[msg.type]!;
      // A voice note or photo without words is an answer too, one only a person can read.
      const forPerson = !msg.body?.trim() || (await this.planEnded(config.businessId));
      const reply = { from: phone, text, ref: msg.id, forPerson };
      await this.handler.handle(config, prospect, 'whatsapp', reply, () => whatsapp.onOptOut(config, msg.chatId));
    }
  }

  // ---------------------------------------------------------------- config

  async getConfig(businessId: string): Promise<SalesAgentConfig> {
    const existing = await this.configs.findOne({ where: { businessId } });
    if (existing) return existing;
    return this.configs.save(this.configs.create(defaultConfig(businessId)));
  }

  async setPaused(businessId: string, paused: boolean) {
    const { id } = await this.getConfig(businessId);
    await this.configs.update(id, { sendingPaused: paused });
    return { sendingPaused: paused };
  }

  async updateConfig(businessId: string, dto: UpdateSalesAgentConfigDto): Promise<SalesAgentConfig> {
    const config = await this.getConfig(businessId);
    if (dto.requireApproval === false && config.requireApproval && dto.confirm !== 'autopilot') {
      throw new BadRequestException('Type "autopilot" to confirm sending without approval');
    }
    const wasApproval = config.requireApproval;
    if (dto.enabled !== undefined) config.enabled = dto.enabled;
    if (dto.requireApproval !== undefined) config.requireApproval = dto.requireApproval;
    if (dto.sendingPaused !== undefined) config.sendingPaused = dto.sendingPaused;

    const p = { ...config.persona, ...dto.persona };
    config.persona = {
      name: str(p.name, 100),
      company: str(p.company, 100),
      role: str(p.role, 100),
      tone: str(p.tone, 100),
      website: str(p.website, 200),
    };
    const pr = { ...config.product, ...dto.product };
    const objections: Record<string, unknown> =
      pr.objectionResponses && typeof pr.objectionResponses === 'object' ? pr.objectionResponses : {};
    config.product = {
      name: str(pr.name, 200),
      description: str(pr.description, 2000),
      pricing: str(pr.pricing, 500),
      benefits: list(pr.benefits),
      goal: str(pr.goal, 200),
      bookingUrl: str(pr.bookingUrl, 300),
      objectionResponses: Object.fromEntries(
        Object.entries(objections)
          .map(([k, v]): [string, string] => [str(k, 100), str(v, 1000)])
          .filter(([k, v]) => k && v)
          .slice(0, 30),
      ),
    };
    const icp = { ...config.icp, ...dto.icp };
    config.icp = { industries: list(icp.industries), titles: list(icp.titles), geography: list(icp.geography) };
    const wa = { ...config.whatsapp, ...dto.whatsapp };
    config.whatsapp = {
      enabled: bool(wa.enabled, true),
      sessionId: str(wa.sessionId, 64),
      maxDailySends: num(wa.maxDailySends, 0, 500, 20),
      optOutLine: str(wa.optOutLine, 200),
      defaultCountryCode: digitsOnly(str(wa.defaultCountryCode, 4)),
      template: cleanTemplate(wa.template),
    };
    const em = { ...config.email, ...dto.email };
    config.email = {
      enabled: bool(em.enabled, false),
      integrationId: str(em.integrationId, 36),
      imapHost: str(em.imapHost, 200),
      imapPort: num(em.imapPort, 1, 65535, 993),
      maxDailySends: num(em.maxDailySends, 0, 500, 30),
      maxHourlySends: num(em.maxHourlySends, 0, 500, 0),
      optOutLine: str(em.optOutLine, 300),
      postalAddress: str(em.postalAddress, 300),
    };
    const s = { ...config.schedule, ...dto.schedule };
    const timezone = str(s.timezone, 64) || DEFAULT_TIMEZONE;
    if (dto.schedule?.timezone !== undefined && !isTimezone(timezone)) {
      throw new BadRequestException(`"${timezone}" is not a timezone. Use a name like Asia/Kolkata`);
    }
    const hhmm = (v: unknown, fallback: string) => (/^\d{1,2}:\d{2}$/.test(str(v, 5)) ? str(v, 5) : fallback);
    config.schedule = {
      heartbeatMinutes: num(s.heartbeatMinutes, 5, 1440, 15),
      quietStart: hhmm(s.quietStart, '21:00'),
      quietEnd: hhmm(s.quietEnd, '09:00'),
      timezone,
    };

    const saved = await this.configs.save(config);
    if (!wasApproval && saved.requireApproval) {
      // Back to approval mode: anything autopilot cleared but hasn't sent waits for a person again.
      await this.outbox.update(
        { businessId, status: 'approved', approvedBy: Not('you') },
        { status: 'pending_review', error: 'approval mode was turned back on' },
      );
    }
    return saved;
  }

  async runNow(businessId: string) {
    return this.runCycle(await this.getConfig(businessId));
  }

  // ---------------------------------------------------------------- dashboard reads

  async overview(businessId: string) {
    const config = await this.getConfig(businessId);
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);
    const countBy = async <T extends string>(repo: Repository<{ status: T }>, statuses: readonly T[]) =>
      Object.fromEntries(
        await Promise.all(
          statuses.map(async s => [s, await repo.count({ where: { businessId, status: s } as never })] as const),
        ),
      );
    const sentToday = Object.fromEntries(
      await Promise.all(
        this.channels.map(
          async c =>
            [
              c.name,
              await this.outbox.count({
                where: { businessId, channel: c.name, status: 'sent', sentAt: MoreThanOrEqual(dayStart) },
              }),
            ] as const,
        ),
      ),
    );
    return {
      enabled: config.enabled,
      requireApproval: config.requireApproval,
      sendingPaused: config.sendingPaused,
      lastCycleAt: config.lastCycleAt,
      quietNow: inQuietHours(config.schedule),
      channels: this.channels.map(c => ({ name: c.name, ready: c.isReady(config), dailyCap: c.dailyCap(config) })),
      sentToday,
      companies: await this.companies.count({ where: { businessId } }),
      prospects: await countBy(
        this.prospects as unknown as Repository<{ status: ProspectStatus }>,
        ['found', 'new', 'queued', 'contacted', 'replied', 'lost', 'opted_out', 'write_failed'] as const,
      ),
      outbox: await countBy(
        this.outbox as unknown as Repository<{ status: OutboxStatus }>,
        ['pending_review', 'approved', 'sent', 'failed'] as const,
      ),
      needsHuman: await this.conversations.count({ where: { businessId, status: 'needs_human' } }),
    };
  }

  /** Discover searches, newest first, with what each looked for and found. */
  async listSearches(businessId: string) {
    const rows = await this.activity.find({
      where: { businessId, type: 'discover' },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return rows.map(r => ({ ...r.details, id: r.id, createdAt: r.createdAt }));
  }

  /** The businesses one search added (repeats of earlier finds stay with the search that found them). */
  searchCompanies(businessId: string, searchId: string) {
    return this.companies.find({ where: { businessId, searchId }, order: { createdAt: 'ASC' }, take: 5000 });
  }

  /** Searches to export or delete: one by id, or all of them. */
  private async findSearches(businessId: string, id?: string) {
    const rows = await this.activity.find({
      where: { businessId, type: 'discover', ...(id ? { id } : {}) },
      order: { createdAt: 'DESC' },
    });
    if (id && !rows.length) throw new NotFoundException('Search not found');
    return rows;
  }

  /**
   * Writes one .xlsx to `out`, a sheet per search. Streams rows a page at a time,
   * so a big export never holds the whole sheet (or table) in memory.
   */
  async exportSearches(businessId: string, out: Writable, id?: string): Promise<void> {
    const searches = await this.findSearches(businessId, id);
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: false, useSharedStrings: false });
    const names = new Set<string>();
    for (const s of searches) {
      const sheet = book.addWorksheet(sheetName(s.details, names));
      sheet
        .addRow(['Business', 'Phone', 'Email', 'Website', 'Location', 'Industry', 'Signals', 'Status', 'Found on'])
        .commit();
      for (let skip = 0; ; skip += EXPORT_PAGE) {
        const rows = await this.companies.find({
          where: { businessId, searchId: s.id },
          select: {
            id: true,
            name: true,
            phone: true,
            website: true,
            location: true,
            industry: true,
            signals: true,
            createdAt: true,
          },
          order: { createdAt: 'ASC', id: 'ASC' },
          skip,
          take: EXPORT_PAGE,
        });
        if (!rows.length) break;
        const prospects = await this.prospects.find({
          where: { businessId, companyId: In(rows.map(r => r.id)) },
          select: { companyId: true, email: true, phone: true, status: true },
        });
        const byCompany = new Map(prospects.map(p => [p.companyId, p]));
        for (const c of rows) {
          const p = byCompany.get(c.id);
          const phone = c.phone || p?.phone;
          sheet
            .addRow([
              c.name,
              phone ? `+${phone}` : '',
              p?.email ?? '',
              c.website,
              c.location,
              c.industry,
              c.signals.map(x => x.code.toLowerCase().replace(/_/g, ' ')).join(', '),
              p?.status ?? '',
              c.createdAt,
            ])
            .commit();
        }
        if (rows.length < EXPORT_PAGE) break;
      }
      sheet.commit();
    }
    if (!searches.length) book.addWorksheet('No searches').commit();
    await book.commit();
  }

  /**
   * Deletes searches (one, or all) with the businesses they found, to keep the database small.
   * Prospects not contacted yet go too; ones already messaged stay (their chats and replies matter), just unlinked.
   */
  deleteSearches(businessId: string, id?: string) {
    // One at a time: two at once would count the same leads twice against the plan.
    return inOrder(this.deleting, businessId, () => this.deleteInTurn(businessId, id));
  }

  private async deleteInTurn(businessId: string, id?: string) {
    const searches = await this.findSearches(businessId, id);
    const live = this.discovery.jobStatus(businessId)?.running;
    let removed = 0;
    let companies = 0;
    let prospects = 0;
    for (const s of searches) {
      if (live && s.details?.running) {
        if (id) throw new BadRequestException('This search is still running. Stop it first.');
        continue;
      }
      const foundAt: Date[] = [];
      for (;;) {
        // Batches keep each query small; the loop ends when the search has no companies left.
        const batch = await this.companies.find({
          where: { businessId, searchId: s.id },
          select: { id: true, createdAt: true },
          take: 500,
        });
        if (!batch.length) break;
        const ids = batch.map(c => c.id);
        for (const c of batch) foundAt.push(c.createdAt);
        const gone = await this.prospects.delete({
          businessId,
          companyId: In(ids),
          status: In(['found', 'new', 'write_failed']),
        });
        prospects += gone.affected ?? 0;
        await this.prospects.update({ businessId, companyId: In(ids) }, { companyId: null });
        companies += (await this.companies.delete({ businessId, id: In(ids) })).affected ?? 0;
      }
      // They were found and paid for: deleting them does not give the plan's lead limit back.
      const counts = countBySlot(foundAt);
      if (Object.keys(counts).length) await this.log(businessId, LEADS_DELETED, { counts });
      await this.activity.delete({ businessId, id: s.id });
      removed++;
    }
    return { searches: removed, companies, prospects };
  }

  /** The owner picks which found businesses Arjun writes to (or tries again); only those join the outreach. */
  async startOutreach(businessId: string, ids: string[]) {
    // Messaged before on another channel: starting again would send them a second first message.
    const reached = await this.outbox.find({
      where: { businessId, prospectId: In(ids), status: 'sent' },
      select: { id: true, prospectId: true },
    });
    const fresh = ids.filter(id => !reached.some(r => r.prospectId === id));
    const res = await this.prospects.update(
      { businessId, id: In(fresh), status: In(['found', 'write_failed']) },
      { status: 'new', writeAttempts: 0 },
    );
    return { started: res.affected ?? 0 };
  }

  listCompanies(businessId: string) {
    return this.companies.find({ where: { businessId }, order: { createdAt: 'DESC' }, take: 500 });
  }

  // The three lists below give a plain list (its first part) without `page`, and { items, total } with it.

  async listProspects(
    businessId: string,
    { status, q, page }: { status?: string; q?: string; page?: number } = {},
  ): Promise<SalesProspect[] | Paged<SalesProspect>> {
    const within = status ? { businessId, status: status as ProspectStatus } : { businessId };
    const text = typeof q === 'string' ? q.trim() : '';
    const like = ILike(`%${text}%`);
    // Phones are stored as digits only: "+91 98765" finds 9198765….
    const phone = text && /^[\d\s()+-]+$/.test(text) ? digitsOnly(text) : '';
    const found = await this.prospects.findAndCount({
      where: text
        ? [
            { ...within, name: like },
            { ...within, companyName: like },
            { ...within, email: like },
            ...(phone ? [{ ...within, phone: Like(`%${phone}%`) }] : []),
          ]
        : within,
      order: { createdAt: 'DESC', id: 'DESC' },
      ...pageOf(page, LIST_PAGE),
    });
    return asPage(found, page);
  }

  async listOutbox(businessId: string, status?: string, page?: number) {
    const waiting = status === 'pending_review' || status === 'approved';
    const [rows, total] = await this.outbox.findAndCount({
      where: status ? { businessId, status: status as OutboxStatus } : { businessId },
      // What goes out next comes first; of what is done, the newest.
      order: { ...(status === 'sent' ? { sentAt: 'DESC' } : { sendAt: waiting ? 'ASC' : 'DESC' }), id: 'ASC' },
      ...pageOf(page, LIST_PAGE),
    });
    const config = await this.getConfig(businessId);
    const items = (await this.withProspects(businessId, rows)).map(r => {
      const cold = r.kind === 'sequence' && r.step === 1 && (r.status === 'pending_review' || r.status === 'approved');
      const template = cold ? this.channel(r.channel)?.firstTemplate?.(config) : null;
      // What goes out instead of `body`; '' while the owner has not chosen one.
      return typeof template === 'string' ? { ...r, template } : r;
    });
    return asPage([items, total], page);
  }

  async listConversations(businessId: string, page?: number) {
    const { skip, take } = pageOf(page, CHATS_PAGE);
    const [rows, total] = await this.conversations
      .createQueryBuilder('c')
      .where('c.businessId = :businessId', { businessId })
      // Those that need a person first, so none of them falls off the first page.
      .orderBy(`CASE WHEN c.status = 'needs_human' THEN 0 ELSE 1 END`, 'ASC')
      .addOrderBy('c.updatedAt', 'DESC')
      .addOrderBy('c.id', 'ASC')
      .skip(skip)
      .take(take)
      .getManyAndCount();
    return asPage([await this.withProspects(businessId, rows), total], page);
  }

  listActivity(businessId: string) {
    return this.activity.find({
      where: { businessId, type: Not(In(COUNTERS)) },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }

  private async withProspects<T extends { prospectId: string }>(businessId: string, rows: T[]) {
    const ids = [...new Set(rows.map(r => r.prospectId))];
    const prospects = ids.length ? await this.prospects.find({ where: { businessId, id: In(ids) } }) : [];
    const byId = new Map(prospects.map(p => [p.id, p]));
    return rows.map(r => {
      const p = byId.get(r.prospectId);
      return {
        ...r,
        prospect: p
          ? { name: p.name, companyName: p.companyName, phone: p.phone, email: p.email, status: p.status }
          : null,
      };
    });
  }

  // ---------------------------------------------------------------- dashboard actions

  /** Starts the search in the background; the dashboard polls discoverStatus(). */
  async discover(businessId: string, dto: DiscoverDto) {
    const config = await this.getConfig(businessId);
    // A hired agent stops at the lead caps the platform owner set, and when its plan has ended.
    const allowance = await this.limits?.allowance(businessId, 'sales');
    if (allowance?.blocked) throw new ForbiddenException(allowance.blocked);
    const room = Math.min(...Object.values(allowance?.remaining ?? {}));
    return this.discovery.startDiscover(businessId, {
      ...dto,
      limit: Number.isFinite(room) ? Math.min(dto.limit ?? DEFAULT_DISCOVER_LIMIT, room) : dto.limit,
      // Without a place in the query, the first target place from settings is used.
      location: dto.location || config.icp.geography[0],
      countryCode: config.whatsapp.defaultCountryCode || '91',
      // The owner's other target businesses, tried when this one finds nothing new.
      fallbackQueries: [
        ...config.icp.industries,
        ...(Array.isArray(config.pipeline?.queries) ? (config.pipeline.queries as unknown[]) : []),
      ].filter((q): q is string => typeof q === 'string'),
    });
  }

  /** Businesses in one pincode, returned and not saved (see SalesDiscoveryService.lookup). Counts as one lead. */
  async lookup(businessId: string, dto: LookupDto) {
    // Counted before it runs, one at a time, so many lookups at once cannot all pass on the last lead.
    const counted = await inOrder(this.claiming, businessId, async () => {
      const allowance = await this.limits?.allowance(businessId, 'sales');
      if (allowance?.blocked) throw new ForbiddenException(allowance.blocked);
      return this.activity.save(this.activity.create({ businessId, type: SEARCH_USAGE, details: { leads: 1 } }));
    });
    let used = false;
    try {
      const config = await this.getConfig(businessId);
      const countryCode = config.whatsapp.defaultCountryCode || '91';
      const { paid, ...found } = await this.discovery.lookup(businessId, { ...dto, countryCode });
      used = paid || found.businesses.length > 0;
      return found;
    } finally {
      // It failed, or a free source had nothing: not counted after all.
      if (!used) await this.activity.delete({ businessId, id: counted.id });
    }
  }

  regions(country: string, parent?: string) {
    return this.discovery.regions(country, parent);
  }

  discoverStatus(businessId: string) {
    return this.discovery.jobStatus(businessId);
  }

  stopDiscover(businessId: string) {
    return this.discovery.stopDiscover(businessId);
  }

  addProspects(businessId: string, input: ProspectInputDto[]) {
    return inOrder(this.adding, businessId, () => this.addEach(businessId, input));
  }

  private async addEach(businessId: string, input: ProspectInputDto[]) {
    const config = await this.getConfig(businessId);
    const doNotContact = await loadDoNotContact(this.prospects, this.activity, businessId);
    let added = 0;
    let skipped = 0;
    // Of the skipped ones: those without a phone or email that can be written to.
    let invalid = 0;
    for (const p of input) {
      let phone = normalizePhone(p.phone ?? '', config.whatsapp.defaultCountryCode || '91');
      if (!phoneToChatId(phone)) phone = '';
      let email = (p.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) email = '';
      if (!phone && !email) {
        skipped++;
        invalid++;
        continue;
      }
      const dupe = await this.prospects.findOne({ where: samePerson({ businessId, phone, email }) });
      if (dupe || doNotContact({ phone, email })) {
        skipped++;
        continue;
      }
      await this.prospects.save(
        this.prospects.create({
          businessId,
          name: p.name?.trim() ?? '',
          companyName: p.companyName?.trim() ?? '',
          title: p.title?.trim() ?? '',
          phone,
          email,
          notes: p.notes?.trim() ?? '',
          source: 'manual',
          status: 'new',
        }),
      );
      added++;
    }
    return { added, skipped, invalid };
  }

  /** Erases the person: the prospect, the chat, every message text and their number on the business that was found. */
  async removeProspect(businessId: string, id: string) {
    await this.prospects.manager.transaction(async db => {
      const prospect = await db.getRepository(SalesProspect).findOne({ where: { businessId, id } });
      if (!prospect) throw new NotFoundException('Prospect not found');
      const outbox = db.getRepository(SalesOutboxItem);
      const activity = db.getRepository(SalesActivity);
      const log = (type: string, details: Record<string, unknown>) =>
        activity.save(activity.create({ businessId, type, details }));
      const keys = fingerprintsOf(businessId, prospect);
      // Deleting the prospect must not undo their "stop".
      if (prospect.status === 'opted_out') await log(KEPT_OPT_OUT, { keys });
      // Nor break the unsubscribe link of an email they already have.
      else if (await outbox.count({ where: { businessId, prospectId: id, channel: 'email', status: 'sent' } })) {
        await log(EMAILED_AND_DELETED, { prospectId: id, keys });
      }
      // What went out stays without its text: the daily limit counts those rows.
      const sent = In<OutboxStatus>(['sending', 'sent']);
      await outbox.delete({ businessId, prospectId: id, status: Not(sent) });
      await outbox.update(
        { businessId, prospectId: id, status: sent },
        { subject: '', body: '', error: '', providerMessageId: '', inReplyTo: '' },
      );
      await db.getRepository(SalesConversation).delete({ businessId, prospectId: id });
      const notes = await activity.find({ where: { businessId, type: In(['opt_out', 'escalation']) } });
      for (const a of notes.filter(n => n.details.prospectId === id)) await activity.delete({ id: a.id });
      if (prospect.companyId) {
        // The listing itself stays, so the next search does not bring the same business back as a new lead.
        await db
          .getRepository(SalesCompany)
          .update({ businessId, id: prospect.companyId }, { phone: '', profiledAt: new Date() });
      }
      await db.getRepository(SalesProspect).delete({ businessId, id });
    });
  }

  /** The owner was told "no" somewhere the agent cannot see: by phone, in person, in a mailbox it cannot read. */
  async optOutProspect(businessId: string, id: string) {
    const prospect = await this.prospects.findOne({ where: { businessId, id } });
    if (!prospect) throw new NotFoundException('Prospect not found');
    await this.markOptedOut(prospect, 'owner');
  }

  /** The unsubscribe link of an email; it keeps working after the owner deleted the prospect. */
  async unsubscribe(id: string) {
    const prospect = await this.prospects.findOne({ where: { id } });
    if (prospect) return this.markOptedOut(prospect, 'unsubscribe link');
    const sent = await this.outbox.findOne({ where: { prospectId: id, status: 'sent' } });
    if (!sent) return;
    const { businessId } = sent;
    const deleted = await this.activity.find({ where: { businessId, type: EMAILED_AND_DELETED } });
    const entry = deleted.find(a => a.details.prospectId === id);
    if (!entry) return;
    const { prospectId: _gone, ...contacts } = entry.details;
    await this.log(businessId, KEPT_OPT_OUT, contacts);
    await this.activity.delete({ id: entry.id });
  }

  private async markOptedOut(prospect: SalesProspect, by: string) {
    if (!(await optOutPerson(this.prospects, this.outbox, prospect))) return;
    await this.log(prospect.businessId, 'opt_out', { prospectId: prospect.id, by });
  }

  private async waitingRow(businessId: string, id: string, statuses: OutboxStatus[] = ['pending_review']) {
    const row = await this.outbox.findOne({ where: { businessId, id } });
    if (!row) throw new NotFoundException('Outbox message not found');
    if (!statuses.includes(row.status)) throw new BadRequestException(`This message is ${row.status}`);
    return row;
  }

  async approve(businessId: string, id: string) {
    const row = await this.waitingRow(businessId, id);
    await this.outbox.update(row.id, { status: 'approved', approvedBy: 'you', error: '' });
    return { approved: 1 };
  }

  /** Approves every pending message except those autopilot held: each of those needs its own look. */
  async approveAll(businessId: string) {
    const rows = await this.outbox.find({ where: { businessId, status: 'pending_review' } });
    const toApprove = rows.filter(r => !r.error.startsWith(HELD_PREFIX));
    if (toApprove.length) {
      await this.outbox.update(
        { id: In(toApprove.map(r => r.id)) },
        { status: 'approved', approvedBy: 'you', error: '' },
      );
    }
    return { approved: toApprove.length, held: rows.length - toApprove.length };
  }

  /** Also takes back a message that was approved, until the moment it is being sent. */
  async reject(businessId: string, id: string) {
    const waiting: OutboxStatus[] = ['pending_review', 'approved'];
    const row = await this.waitingRow(businessId, id, waiting);
    const { affected } = await this.outbox.update({ id: row.id, status: In(waiting) }, { status: 'rejected' });
    if (!affected) throw new BadRequestException('This message is already being sent');
    // An earlier step the owner approved still goes out.
    await this.sender.endSequence(row, 'found', 'an earlier step was rejected');
    return { rejected: 1 };
  }

  async edit(businessId: string, id: string, input: { subject?: string; body: string }) {
    const row = await this.waitingRow(businessId, id);
    await this.outbox.update(row.id, { body: input.body.trim(), subject: input.subject?.trim() ?? row.subject });
    return this.outbox.findOne({ where: { id: row.id } });
  }

  /** The approved templates of the sales number, and the one a first message goes out as. */
  async whatsappTemplates(businessId: string) {
    const config = await this.getConfig(businessId);
    if (!config.whatsapp?.sessionId) throw new BadRequestException('Connect a WhatsApp number first');
    const templates = await this.whatsappChannel().templates(config.whatsapp.sessionId);
    return { needed: templates !== null, templates: templates ?? [], selected: config.whatsapp.template ?? null };
  }

  /** Picks the approved template first messages go out as; an empty name goes back to free text. */
  async setWhatsappTemplate(businessId: string, input: unknown) {
    const config = await this.getConfig(businessId);
    const template = cleanTemplate(input);
    if (template && config.whatsapp?.sessionId) {
      const approved = await this.whatsappChannel().templates(config.whatsapp.sessionId);
      if (approved && !approved.some(t => t.name === template.name && t.language === template.language)) {
        throw new BadRequestException('That template is not approved on this WhatsApp number');
      }
    }
    config.whatsapp = { ...config.whatsapp, template };
    await this.configs.save(config);
    return { selected: template };
  }

  /** The owner writes to a lead themselves, inside the chat; it is kept in the conversation like any reply. */
  replyInConversation(businessId: string, id: string, text: string) {
    return inOrder(this.sending, id, () => this.replyInTurn(businessId, id, text));
  }

  private async replyInTurn(businessId: string, id: string, text: string) {
    const conv = await this.conversations.findOne({ where: { businessId, id } });
    if (!conv) throw new NotFoundException('Conversation not found');
    const prospect = await this.prospects.findOne({ where: { businessId, id: conv.prospectId } });
    const channel = this.channels.find(c => c.name === conv.channel);
    const config = await this.getConfig(businessId);
    const quiet = quietRefusal(config.schedule);
    if (quiet) throw new BadRequestException(quiet);
    const to = prospect && channel?.recipientFor(prospect);
    if (!channel || !to || !channel.isReady(config))
      throw new BadRequestException('This lead cannot be reached on this channel now');
    if ((await loadDoNotContact(this.prospects, this.activity, businessId))(prospect)) throw new OptedOutError();
    if (await this.isRepeat(prospect.id, [text.trim()], SAME_REPLY_MS)) {
      throw new BadRequestException('This message was just sent to them');
    }
    const lastEmail =
      channel.name === 'email' &&
      (await this.outbox.findOne({
        where: { prospectId: prospect.id, channel: 'email' },
        order: { createdAt: 'DESC' },
      }));
    const subject =
      channel.name === 'email'
        ? `Re: ${((lastEmail && lastEmail.subject) || 'your message').replace(/^re:\s*/i, '')}`
        : '';
    const res = await channel.send(config, { to, subject, body: text.trim(), name: prospect.name });
    await this.recordSent(prospect, channel.name, { subject, body: text.trim() }, res.messageId);
    // Answered by a person: the agent's own draft would be a second answer.
    await this.outbox.update(
      { prospectId: prospect.id, status: In(['pending_review', 'approved']) },
      { status: 'cancelled', error: 'you replied yourself' },
    );
    const saved = await addToThread(
      this.conversations,
      { businessId, prospectId: prospect.id, channel: channel.name },
      { from: 'agent', text: text.trim() },
    );
    await this.conversations.update(id, { status: 'open' });
    return { ...conv, ...saved, status: 'open' as const };
  }

  /**
   * The owner messages chosen leads now: the approved template to anyone outside the 24-hour window,
   * their own text to everyone else. Each result is kept in the lead's chat.
   */
  sendNow(businessId: string, ids: string[], text = '') {
    return inOrder(this.sending, businessId, () => this.sendInTurn(businessId, ids, text));
  }

  private async sendInTurn(businessId: string, ids: string[], text: string) {
    const config = await this.getConfig(businessId);
    const quiet = quietRefusal(config.schedule);
    if (quiet) throw new BadRequestException(quiet);
    const channel = this.whatsappChannel();
    if (!channel.isReady(config)) throw new BadRequestException('Connect a WhatsApp number first');
    const leads = await this.prospects.find({ where: { businessId, id: In(ids) } });
    const template = `Template: ${config.whatsapp.template?.name}`;
    let sent = 0;
    const failed: Array<{ name: string; error: string }> = [];
    for (const p of leads) {
      const to = channel.recipientFor(p);
      const name = p.name || p.companyName || p.phone;
      if (!to) {
        failed.push({ name, error: 'no WhatsApp number' });
        continue;
      }
      try {
        // Quiet hours can begin while a long list goes out: the rest of it waits.
        const nowQuiet = quietRefusal(config.schedule);
        if (nowQuiet) throw new BadRequestException(nowQuiet);
        // Read for each lead: a long list takes minutes, and someone may say stop meanwhile.
        if ((await loadDoNotContact(this.prospects, this.activity, businessId))(p)) {
          throw new Error('asked not to be messaged');
        }
        if (await this.isRepeat(p.id, [text.trim(), template], DAY_MS)) {
          throw new BadRequestException('this message was already sent to them');
        }
        if (await this.outbox.count({ where: { prospectId: p.id, status: 'sending' } })) {
          throw new BadRequestException('another message to them is being sent right now');
        }
        const res = await channel.send(config, { to, subject: '', body: text.trim(), name: p.name, first: true });
        const body = res.template ? `Template: ${res.template}` : text.trim();
        await this.recordSent(p, 'whatsapp', { subject: '', body }, res.messageId);
        await this.prospects.update(
          { id: p.id, status: In(['found', 'new', 'queued', 'write_failed']) },
          { status: 'contacted' },
        );
        await this.sender.appendToThread(config, p, channel, body);
        sent++;
      } catch (err) {
        failed.push({ name, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
      }
    }
    return { sent, failed };
  }

  /** The last thing in their chat is this very message: a double click, or a request sent again after a timeout. */
  private async isRepeat(prospectId: string, texts: string[], withinMs: number): Promise<boolean> {
    const conv = await this.conversations.findOne({ where: { prospectId } });
    const last = conv?.thread.at(-1);
    return last?.from === 'agent' && texts.includes(last.text) && Date.now() - Date.parse(last.at) < withinMs;
  }

  /** What the owner sent counts in the daily limit and the Sent list like the agent's own messages. */
  private async recordSent(
    prospect: SalesProspect,
    channel: SalesChannelName,
    message: { subject: string; body: string },
    messageId: string,
  ) {
    const now = new Date();
    await this.outbox.save(
      this.outbox.create({
        businessId: prospect.businessId,
        prospectId: prospect.id,
        channel,
        kind: 'reply',
        step: 0,
        subject: message.subject.slice(0, 200),
        body: message.body,
        status: 'sent',
        approvedBy: 'you',
        sendAt: now,
        sentAt: now,
        providerMessageId: messageId.slice(0, 300),
      }),
    );
  }

  private whatsappChannel() {
    const channel = this.channels.find(c => c.name === 'whatsapp') as WhatsAppSalesChannel | undefined;
    if (!channel) throw new BadRequestException('WhatsApp is not available');
    return channel;
  }

  async setConversationStatus(businessId: string, id: string, status: 'open' | 'needs_human' | 'closed') {
    const conv = await this.conversations.findOne({ where: { businessId, id } });
    if (!conv) throw new NotFoundException('Conversation not found');
    await this.conversations.update(id, { status });
    return { ...conv, status };
  }

  private async log(businessId: string, type: string, details: Record<string, unknown>) {
    await this.activity.save(this.activity.create({ businessId, type, details }));
  }
}
