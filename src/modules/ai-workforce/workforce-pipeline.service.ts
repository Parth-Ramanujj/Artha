import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
  Type,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityTarget, In, Not, ObjectLiteral, Repository } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { toE164 } from '../ai-calling/contacts';
import { AiCall, AiCallStatus } from '../ai-calling/entities/ai-call.entity';
import { DealService } from '../conversation/deal.service';
import { Deal, DealPriority, DealStage } from '../conversation/entities/deal.entity';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from '../sales-agent/entities/sales-agent.entity';
import { optOutPerson } from '../sales-agent/do-not-contact';
import type { DiscoverChoice } from '../sales-agent/discovery.service';
import { COUNTERS } from '../sales-agent/deleted-leads';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { fence, inQuietHours, looksLikeMetaReply, phoneToChatId, preSendProblems } from '../sales-agent/sales-rules';
import { SalesWriterService } from '../sales-agent/writer.service';
import { SocialPost } from '../social-automation/entities/social-automation.entity';
import { MetaError } from '../../engine/adapters/cloud-api.adapter';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import {
  callAt,
  CALL_REFUSALS,
  cleanPipeline,
  discoveryFor,
  emailAt,
  followUpAt,
  LeadSignals,
  LeadStage,
  LeadTiming,
  localDayStart,
  nextProblems,
  PAUSABLE,
  PausableAgent,
  PipelineSettings,
  PipelineStep,
  stageOf,
  Temperature,
  temperatureOf,
} from './pipeline-rules';

const TICK_MS = 60_000;
const RUN_EVERY_MS = 15 * 60_000;
/** A pass still going after this holds back only its own business; the others take their turn. */
const RUN_TIMEOUT_MS = 10 * 60_000;
/** Leads that may fail in one step and pass before the step itself counts as broken. */
const LEAD_FAILURES = 3;
/** Autopilot not run for this long while switched on: the owner is told. */
const STALE_MS = 60 * 60_000;
// Every connected map source in turn (one without a key is skipped) plus similar words: OpenStreetMap
// alone knows few offices such as insurance agents. Only businesses with a phone: those are the leads it can reach.
const SEARCH_WIDELY = { source: 'all', expand: true, phoneOnly: true } as const;

/** Artha's own search options, offered to partners; the hire's daily lead allowance still applies. */
export interface SearchNowInput {
  query?: string;
  location?: string;
  source?: DiscoverChoice;
  radiusKm?: number;
  grid?: boolean;
  cellKm?: number;
  expand?: boolean;
  areas?: string[];
  pincodes?: string[];
}
const DAY_MS = 86_400_000;
/** shortcut: the newest 2000 leads of a business are worked and shown; page the snapshot when one outgrows that. */
const LEAD_CAP = 2000;
const LEADS_SHOWN = 300;
const CALLS_PER_RUN = 5;
const WRITES_PER_RUN = 5;
const DEALS_PER_RUN = 10;
const OPEN_CALL = new Set<string>([
  AiCallStatus.QUEUED,
  AiCallStatus.DIALING,
  AiCallStatus.RINGING,
  AiCallStatus.IN_PROGRESS,
]);
const HEAT: Record<Temperature, number> = { hot: 0, warm: 1, cold: 2 };

interface LeadRow {
  prospect: SalesProspect;
  conv: SalesConversation | null;
  call: AiCall | null;
  category: string;
  location: string;
  sent: { whatsapp: number; email: number };
  /** The next message already waiting in the outbox. */
  queued: { at: Date; channel: string } | null;
  lastActivityAt: Date;
  timing: LeadTiming;
  signals: LeadSignals;
  temperature: Temperature;
  stage: LeadStage;
}

const later = (a: Date | null, b: Date | null) => (!a || (b && b > a) ? b : a);
const sooner = (a: Date | null, b: Date | null) => (!a || (b && b < a) ? b : a);
const oneLine = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** What the owner reads: our own refusal as written; a provider's raw error (may hold internals) in plain words. */
const problemText = (err: unknown) =>
  err instanceof HttpException && err.getStatus() < 500
    ? oneLine(err instanceof MetaError ? err.plain : err.message, 200)
    : 'A service it needs did not answer';
const STEP_LABEL: Record<PipelineStep, string> = {
  search: "Arjun's search",
  closing: 'Closing refused leads',
  calling: 'Calls',
  email: 'Email hand-off',
  followUps: 'Follow-ups',
  crm: 'CRM deals',
  engine: 'Autopilot',
};

/** Error handling inside one step of a pass. */
interface StepGuard {
  /** One lead failed: skip it. True once enough leads failed that the step should stop this pass. */
  skip(err: unknown): boolean;
  /** The step cannot go on this pass (provider down, not set up). */
  stop(err: unknown): void;
}

function describeActivity(type: string, d: Record<string, unknown>): string {
  const n = (key: string) => Number(d[key]) || 0;
  const text = (key: string, fallback = '') => (typeof d[key] === 'string' ? oneLine(d[key], 80) : fallback);
  // [count, one, many]
  const parts = (items: Array<[number, string, string]>) =>
    items
      .filter(([count]) => count > 0)
      .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
      .join(', ');
  switch (type) {
    case 'discover':
      return d.running
        ? `Searching for ${text('query', 'businesses')}`
        : `Search for ${text('query', 'businesses')} added ${n('added')} new businesses`;
    case 'cycle':
      return (
        parts([
          [n('replies'), 'reply read', 'replies read'],
          [n('profiled'), 'website checked', 'websites checked'],
          [n('written'), 'message written', 'messages written'],
          [n('sent'), 'message sent', 'messages sent'],
        ]) || 'Checked for work'
      );
    case 'pipeline':
      return (
        parts([
          [n('calls'), 'call queued', 'calls queued'],
          [n('emails'), 'lead moved to email', 'leads moved to email'],
          [n('followUps'), 'follow-up written', 'follow-ups written'],
          [n('deals'), 'deal opened in CRM', 'deals opened in CRM'],
          [n('stopped'), 'lead stopped after a no', 'leads stopped after a no'],
        ]) || (text('search') ? `Started today's search: ${text('search')}` : 'Checked every lead')
      );
    case 'opt_out':
      return 'A lead said no and was taken off every list';
    case 'escalation':
      return 'A reply needs a person';
    default:
      return type.replace(/_/g, ' ');
  }
}

/**
 * Lead autopilot: makes the hired agents work one lead together. The sales agent finds businesses
 * every day and writes to them on WhatsApp; a lead that stays silent gets a call, then email; a lead
 * that answers is rated HOT / WARM, opened as a CRM deal when hot, and followed up until it says no.
 *
 * The sales agent's own heartbeat still writes and sends: this service only decides the hand-offs,
 * and reads everything back as one picture for the dashboard. Off until a business switches it on.
 */
@Injectable()
export class WorkforcePipelineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkforcePipelineService.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;
  /** Businesses whose pass has not finished yet, so a slow one never runs twice at once. */
  /** Passes under way: config id to when the pass started. */
  private readonly running = new Map<string, number>();

  constructor(
    @InjectRepository(WorkforceHire, 'data') private readonly hires: Repository<WorkforceHire>,
    @InjectRepository(WorkforceCustomer, 'data') private readonly customers: Repository<WorkforceCustomer>,
    @InjectDataSource('data') private readonly data: DataSource,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit() {
    // shortcut: in-process timer like the other agents; two replicas would both run it, move to a queue lock then.
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private repo<T extends ObjectLiteral>(entity: EntityTarget<T>): Repository<T> {
    return this.data.getRepository(entity);
  }

  /** A service from another module, or null when that module is not part of this build. */
  private optional<T>(type: Type<T>): T | null {
    try {
      return this.moduleRef.get(type, { strict: false });
    } catch {
      return null;
    }
  }

  private sales(): SalesAgentService {
    const service = this.optional(SalesAgentService);
    if (!service) throw new ServiceUnavailableException('The sales agent is switched off on this server');
    return service;
  }

  /** Which agents run for a business, and the daily lead allowance of its sales hire. */
  private async hired(businessId: string) {
    const all = await this.hires.find({ where: { customerBusinessId: businessId } });
    const live = all.filter(h => !h.stoppedAt && new Date(h.endsAt).getTime() > Date.now());
    const ids = new Set(live.map(h => h.agentId));
    const allowances = live
      .filter(h => h.agentId === 'sales' || h.agentId === 'team')
      .map(h => Number(h.limits?.dailyLeads))
      .filter(n => n > 0);
    return {
      // A business never sold through AI Workforce (the owner's own) may use every agent.
      has: (...agentIds: string[]) => !all.length || ids.has('team') || agentIds.some(id => ids.has(id)),
      dailyLeads: allowances.length ? Math.max(...allowances) : null,
    };
  }

  // ── engine ──

  async tick(now = new Date()): Promise<void> {
    const sales = this.optional(SalesAgentService);
    if (!sales || this.ticking) return;
    this.ticking = true;
    try {
      for (const config of await this.repo(SalesAgentConfig).find({ where: { enabled: true } })) {
        const settings = cleanPipeline(null, config.pipeline);
        const lastRun = Date.parse(settings.lastRunAt);
        if (!settings.enabled || (Number.isFinite(lastRun) && now.getTime() - lastRun < RUN_EVERY_MS)) continue;
        const startedAt = this.running.get(config.id);
        if (startedAt !== undefined) {
          if (now.getTime() - startedAt < STALE_MS) continue;
          // A pass that old waits on something that will never answer; without this it blocked the business until a restart.
          this.logger.error(`Lead autopilot for ${config.businessId} was stuck for an hour; starting a new pass`);
        }
        const started = now.getTime();
        this.running.set(config.id, started);
        const pass = this.run(sales, config, settings, now)
          .catch(err => this.logger.error(`Lead autopilot failed for ${config.businessId}: ${message(err)}`))
          .finally(() => {
            if (this.running.get(config.id) === started) this.running.delete(config.id);
          });
        if (!(await this.finishes(pass, RUN_TIMEOUT_MS))) {
          this.logger.error(`Lead autopilot for ${config.businessId} still running after 10 minutes; moving on`);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /** True when `pass` settles within `ms`. */
  private async finishes(pass: Promise<unknown>, ms: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), ms);
      timer.unref();
    });
    try {
      return await Promise.race([pass.then(() => true), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One pass over a business: today's search, then every hand-off that is due. */
  async run(sales: SalesAgentService, config: SalesAgentConfig, settings: PipelineSettings, now = new Date()) {
    const businessId = config.businessId;
    const done = { search: '', stopped: 0, calls: 0, emails: 0, followUps: 0, deals: 0 };
    let searchedDay = '';
    // What each step reports this pass: a problem for the owner, or null once it worked.
    const outcome: Partial<Record<PipelineStep, string | null>> = {};
    const fail = (step: PipelineStep, err: unknown) => {
      this.logger.warn(`Lead autopilot ${step} failed for ${businessId}: ${message(err)}`);
      outcome[step] ??= problemText(err);
    };
    try {
      const hired = await this.hired(businessId);
      if (!hired.has('sales')) return done;
      const quiet = inQuietHours(config.schedule, now);
      const on = (agent: PausableAgent) => !settings.paused.includes(agent);
      // Each step stands alone: one failing (calls down, model down, a bad lead) never stops the others.
      const turn = async (step: PipelineStep, work: (guard: StepGuard) => Promise<number>) => {
        let failures = 0;
        const guard: StepGuard = {
          skip: err => {
            this.logger.warn(`Lead autopilot ${step} skipped a lead for ${businessId}: ${message(err)}`);
            if (++failures < LEAD_FAILURES) return false;
            fail(step, err);
            return true;
          },
          stop: err => fail(step, err),
        };
        try {
          const count = await work(guard);
          outcome[step] ??= null;
          return count;
        } catch (err) {
          fail(step, err);
          return 0;
        }
      };

      const search = quiet || !on('sales') ? null : discoveryFor(settings, now, config.schedule.timezone);
      if (!on('sales')) outcome.search = null;
      // An earlier or hand-started search still going: today's turn waits for the next pass.
      if (search && !sales.discoverStatus(businessId)?.running) {
        try {
          await sales.discover(businessId, {
            ...SEARCH_WIDELY,
            query: search.query,
            location: search.location || undefined,
            limit: Math.min(settings.leadsPerDay, hired.dailyLeads ?? settings.leadsPerDay),
          });
          searchedDay = search.day;
          done.search = [search.query, search.location].filter(Boolean).join(' in ');
          outcome.search = null;
        } catch (err) {
          fail('search', err); // tried again on the next pass
        }
      }

      const { rows, calls } = await this.snapshot(businessId);

      // A no on a call is a no everywhere.
      done.stopped = await turn('closing', async guard => {
        let stopped = 0;
        for (const row of rows) {
          const refused = CALL_REFUSALS.has(row.signals.callOutcome ?? '');
          if (!refused || row.prospect.status === 'lost' || row.prospect.status === 'opted_out') continue;
          try {
            await this.close(
              row.prospect,
              row.signals.callOutcome === 'do_not_call' ? 'opted_out' : 'lost',
              'no on a call',
            );
            stopped++;
          } catch (err) {
            if (guard.skip(err)) break;
          }
        }
        return stopped;
      });

      // A won or lost deal ends what was still waiting to go out. Answers to what they asked (inReplyTo) stay.
      const closed = rows.filter(r => r.timing.dealClosed && r.timing.pending > 0).map(r => r.prospect.id);
      if (closed.length) {
        await this.repo(SalesOutboxItem).update(
          { prospectId: In(closed), inReplyTo: '', status: In(['pending_review', 'approved']) },
          { status: 'cancelled', error: 'stopped: the deal is won or lost' },
        );
      }

      const active = rows.filter(r => r.stage !== 'stopped');
      if (!quiet) {
        const calling = hired.has('calling') && on('calling') ? this.optional(AiCallingService) : null;
        if (calling) {
          done.calls = await turn('calling', guard => this.ring(calling, config, settings, active, calls, now, guard));
        } else outcome.calling = null;
        done.emails = await turn('email', guard => this.moveToEmail(sales, config, settings, active, now, guard));
        done.followUps = await turn('followUps', guard => this.followUp(config, settings, active, now, guard));
      }
      if (hired.has('crm') && on('crm')) done.deals = await turn('crm', guard => this.syncDeals(config, rows, guard));
      else outcome.crm = null;
      outcome.engine = null;
      return done;
    } catch (err) {
      fail('engine', err);
      return done;
    } finally {
      // Settings are re-read so an edit made during this pass is not overwritten.
      const fresh = await this.repo(SalesAgentConfig).findOne({ where: { id: config.id } });
      const saved = cleanPipeline(null, fresh?.pipeline);
      saved.lastRunAt = now.toISOString();
      saved.problems = nextProblems(saved.problems, outcome, now);
      if (searchedDay) saved.lastDiscoveryDay = searchedDay;
      await this.repo(SalesAgentConfig).update(config.id, { pipeline: { ...saved } });
      if (done.search || done.stopped + done.calls + done.emails + done.followUps + done.deals > 0) {
        await this.repo(SalesActivity).save(
          this.repo(SalesActivity).create({ businessId, type: 'pipeline', details: done }),
        );
      }
    }
  }

  private async ring(
    calling: AiCallingService,
    config: SalesAgentConfig,
    settings: PipelineSettings,
    rows: LeadRow[],
    calls: AiCall[],
    now: Date,
    guard: StepGuard,
  ): Promise<number> {
    const dayStart = localDayStart(now, config.schedule.timezone);
    const today = calls.filter(c => c.createdAt >= dayStart).length;
    let budget = Math.min(CALLS_PER_RUN, settings.maxCallsPerDay - today);
    let queued = 0;
    for (const row of rows) {
      if (budget <= 0) break;
      const at = callAt(row.timing, settings);
      if (!at || at > now || !toE164(row.prospect.phone)) continue;
      const p = row.prospect;
      const about = [p.companyName, row.category, row.location].map(v => oneLine(v, 80)).filter(Boolean);
      try {
        await calling.queueCall(config.businessId, {
          phone: p.phone,
          name: oneLine(p.name || p.companyName, 100) || null,
          briefing: `A lead our sales agent found${about.length ? `: ${about.join(', ')}` : ''}. We wrote to them on WhatsApp about ${oneLine(config.product.name, 100) || 'our service'} and have had no answer yet. Goal of this call: ${oneLine(config.product.goal, 150) || 'book a short call'}.`,
        });
        queued++;
        budget--;
      } catch (err) {
        if (err instanceof BadRequestException) continue; // this one number cannot be queued
        // Anything else (no voice agent, calling not set up) fails for every lead: stop until the next pass.
        guard.stop(err);
        break;
      }
    }
    return queued;
  }

  private async moveToEmail(
    sales: SalesAgentService,
    config: SalesAgentConfig,
    settings: PipelineSettings,
    rows: LeadRow[],
    now: Date,
    guard: StepGuard,
  ): Promise<number> {
    const writer = this.optional(SalesWriterService);
    const ready =
      !!config.email?.enabled && !!config.email.integrationId && sales.availableChannels().includes('email');
    if (!writer || !ready) return 0;
    let tried = 0;
    let moved = 0;
    for (const row of rows) {
      if (tried >= WRITES_PER_RUN) break;
      const at = emailAt(row.timing, settings);
      if (!at || at > now) continue;
      tried++;
      try {
        if (await writer.write(config, row.prospect, 'email')) moved++;
      } catch (err) {
        if (guard.skip(err)) break;
      }
    }
    return moved;
  }

  private async followUp(
    config: SalesAgentConfig,
    settings: PipelineSettings,
    rows: LeadRow[],
    now: Date,
    guard: StepGuard,
  ): Promise<number> {
    const ai = this.optional(AiService);
    const writer = this.optional(SalesWriterService);
    if (!ai || !writer) return 0;
    let tried = 0;
    let written = 0;
    for (const row of rows) {
      if (tried >= WRITES_PER_RUN) break;
      const at = followUpAt(row.timing, row.temperature, settings);
      // A channel the owner switched off gets no follow-ups either.
      if (!at || at > now || !row.conv || !config[row.conv.channel]?.enabled) continue;
      tried++;
      const conv = row.conv;
      const history = conv.thread
        .slice(-6)
        .map(e => `${e.from === 'agent' ? 'You' : 'Prospect'}: ${e.text}`)
        .join('\n');
      let body: string;
      try {
        const { content } = await ai.complete(
          [
            { role: 'system', content: writer.systemPrompt(config) },
            {
              role: 'user',
              content: [
                'The prospect answered earlier and has now gone quiet. Write ONE short follow-up, under 45 words, that adds one new useful point and ends with one easy question.',
                conv.channel === 'whatsapp'
                  ? 'This is WhatsApp: short, conversational, no subject, no sign-off block.'
                  : 'This is email: plain text, no subject line in the body.',
                'Rules: never repeat an earlier message, never push after a refusal, never invent facts, prices or promises. No em dashes, no exclamation marks.',
                `Conversation so far:\n${fence(history, 'conversation')}`,
                'Write ONLY the message text.',
              ].join('\n\n'),
            },
          ],
          { maxTokens: 300, temperature: 0.6 },
        );
        body = content.trim();
      } catch (err) {
        guard.stop(err);
        break; // the model is down: nothing else will draft either
      }
      const subject = conv.channel === 'email' ? 'Re: our conversation' : '';
      if (!body || looksLikeMetaReply(body) || preSendProblems(conv.channel, 'reply', { subject, body }).length) {
        continue;
      }
      const outbox = this.repo(SalesOutboxItem);
      try {
        // The AI took its time: whatever the lead wrote or the owner did meanwhile wins.
        const [lead, chat] = await Promise.all([
          this.repo(SalesProspect).findOne({ where: { id: row.prospect.id } }),
          this.repo(SalesConversation).findOne({ where: { id: conv.id } }),
        ]);
        if (lead?.status !== 'replied' || chat?.thread.length !== conv.thread.length) continue;
        await outbox.save(
          outbox.create({
            businessId: config.businessId,
            prospectId: row.prospect.id,
            channel: conv.channel,
            kind: 'reply',
            step: 0,
            subject,
            body,
            status: config.requireApproval ? 'pending_review' : 'approved',
            approvedBy: config.requireApproval ? '' : 'autopilot',
            sendAt: new Date(),
          }),
        );
      } catch (err) {
        if (guard.skip(err)) break;
        continue;
      }
      written++;
    }
    return written;
  }

  /** CRM: a hot lead becomes a deal; a lead that said no closes its deal as lost. */
  private async syncDeals(config: SalesAgentConfig, rows: LeadRow[], guard: StepGuard): Promise<number> {
    const deals = this.optional(DealService);
    if (!deals) return 0;
    let opened = 0;
    for (const row of rows) {
      try {
        opened += await this.syncDeal(deals, config, row, opened < DEALS_PER_RUN);
      } catch (err) {
        if (guard.skip(err)) break;
      }
    }
    return opened;
  }

  /** One lead's deal: closed when it said no, opened when it is hot. 1 when a deal was opened. */
  private async syncDeal(deals: DealService, config: SalesAgentConfig, row: LeadRow, mayOpen: boolean) {
    const p = row.prospect;
    if (row.stage === 'stopped') {
      if (p.dealId) await this.loseDeal(deals, config.businessId, p.dealId);
      return 0;
    }
    // shortcut: a deal needs a phone, so an email-only hot lead stays on the board without one.
    if (row.temperature !== 'hot' || p.dealId || !p.phone || !mayOpen) return 0;
    const who = oneLine(p.companyName || p.name, 120) || p.phone;
    const reply = [...(row.conv?.thread ?? [])].reverse().find(e => e.from === 'prospect');
    const deal = await deals.create(config.businessId, {
      title: `${who} - ${oneLine(config.product.name, 80) || 'new lead'}`.slice(0, 200),
      contactName: oneLine(p.name || p.companyName, 120) || p.phone,
      contactPhone: p.phone,
      stage: DealStage.QUALIFIED,
      priority: DealPriority.HIGH,
      notes: [
        'Found and qualified by the AI team.',
        row.category && `Category: ${row.category}`,
        reply && `Their last message: "${oneLine(reply.text, 300)}"`,
        row.call?.summary && `Call summary: ${oneLine(row.call.summary, 300)}`,
      ]
        .filter(Boolean)
        .join('\n'),
      tags: ['ai-pipeline'],
    });
    await this.repo(SalesProspect).update(p.id, { dealId: deal.id });
    return 1;
  }

  private async loseDeal(deals: DealService, businessId: string, dealId: string) {
    const deal = await deals.findOne(dealId, businessId).catch(() => null);
    if (deal && deal.stage !== DealStage.WON && deal.stage !== DealStage.LOST) {
      await deals.update(dealId, businessId, { stage: DealStage.LOST });
    }
  }

  /** Ends a lead on every channel: nothing queued goes out and no further step picks it up. */
  private async close(prospect: SalesProspect, status: 'lost' | 'opted_out', reason: string) {
    if (status === 'opted_out') await optOutPerson(this.repo(SalesProspect), this.repo(SalesOutboxItem), prospect);
    // Never over an opt-out: that one also counts for whoever is added later with this phone or email.
    else await this.repo(SalesProspect).update({ id: prospect.id, status: Not('opted_out') }, { status });
    await this.repo(SalesOutboxItem).update(
      { prospectId: prospect.id, status: In(['pending_review', 'approved']) },
      { status: 'cancelled', error: `stopped: ${reason}` },
    );
    await this.repo(SalesConversation).update({ prospectId: prospect.id }, { status: 'closed' });
    prospect.status = status;
  }

  // ── reading ──

  /** Every lead of a business with what each agent did to it, newest activity first. */
  private async snapshot(businessId: string): Promise<{ rows: LeadRow[]; calls: AiCall[]; outbox: SalesOutboxItem[] }> {
    const prospects = await this.repo(SalesProspect).find({
      where: { businessId },
      order: { updatedAt: 'DESC' },
      take: LEAD_CAP,
    });
    const companyIds = [...new Set(prospects.map(p => p.companyId).filter((id): id is string => !!id))];
    const companies: SalesCompany[] = [];
    for (let i = 0; i < companyIds.length; i += 500) {
      companies.push(
        ...(await this.repo(SalesCompany).find({
          where: { businessId, id: In(companyIds.slice(i, i + 500)) },
          select: { id: true, industry: true, location: true },
        })),
      );
    }
    const dealIds = prospects.map(p => p.dealId).filter((id): id is string => !!id);
    const closedDeals = dealIds.length
      ? await this.repo(Deal).find({
          where: { businessId, id: In(dealIds), stage: In([DealStage.WON, DealStage.LOST]) },
          select: { id: true },
        })
      : [];
    const closedDealIds = new Set(closedDeals.map(d => d.id));
    const nudges = await this.repo(FollowupAttempt).find({
      where: { businessId },
      select: { id: true, chatId: true, sentAt: true },
      order: { sentAt: 'DESC' },
      take: LEAD_CAP,
    });
    const nudgeByChat = new Map<string, Date>();
    for (const n of nudges) if (!nudgeByChat.has(n.chatId)) nudgeByChat.set(n.chatId, n.sentAt);
    const [convs, outbox, calls] = await Promise.all([
      this.repo(SalesConversation).find({ where: { businessId }, order: { updatedAt: 'DESC' }, take: LEAD_CAP }),
      this.repo(SalesOutboxItem).find({
        where: { businessId },
        select: { id: true, prospectId: true, channel: true, status: true, sendAt: true, sentAt: true },
        order: { createdAt: 'DESC' },
        take: LEAD_CAP * 5,
      }),
      this.repo(AiCall).find({
        where: { businessId },
        select: {
          id: true,
          phone: true,
          status: true,
          outcome: true,
          leadTemperature: true,
          summary: true,
          error: true,
          createdAt: true,
        },
        order: { createdAt: 'DESC' },
        take: LEAD_CAP,
      }),
    ]);

    const companyById = new Map(companies.map(c => [c.id, c]));
    const convByProspect = new Map(convs.map(c => [c.prospectId, c]));
    // Newest first, so the first call seen for a number is its latest.
    const callByPhone = new Map<string, AiCall>();
    for (const c of calls) if (!callByPhone.has(c.phone)) callByPhone.set(c.phone, c);

    const zero = () => ({
      pending: 0,
      pendingWhatsApp: 0,
      queued: null as LeadRow['queued'],
      firstWhatsApp: null as Date | null,
      lastWhatsApp: null as Date | null,
      lastSent: null as Date | null,
      sent: { whatsapp: 0, email: 0 },
    });
    const box = new Map<string, ReturnType<typeof zero>>();
    for (const o of outbox) {
      const b = box.get(o.prospectId) ?? zero();
      box.set(o.prospectId, b);
      if (o.status === 'pending_review' || o.status === 'approved' || o.status === 'sending') {
        b.pending++;
        if (o.channel === 'whatsapp') b.pendingWhatsApp++;
        if (!b.queued || o.sendAt < b.queued.at) b.queued = { at: o.sendAt, channel: o.channel };
      } else if (o.status === 'sent' && o.sentAt) {
        b.sent[o.channel]++;
        b.lastSent = later(b.lastSent, o.sentAt);
        if (o.channel === 'whatsapp') {
          b.firstWhatsApp = sooner(b.firstWhatsApp, o.sentAt);
          b.lastWhatsApp = later(b.lastWhatsApp, o.sentAt);
        }
      }
    }

    const rows = prospects.map((p): LeadRow => {
      const conv = convByProspect.get(p.id) ?? null;
      const call = callByPhone.get(toE164(p.phone) ?? '') ?? null;
      const company = p.companyId ? companyById.get(p.companyId) : undefined;
      const b = box.get(p.id) ?? zero();
      const thread = conv?.thread ?? [];
      const signals: LeadSignals = {
        status: p.status,
        intent: conv?.intent ?? '',
        stage: conv?.stage ?? '',
        callOutcome: call?.outcome ?? null,
        callTemperature: call?.leadTemperature ?? null,
        hasCall: !!call,
      };
      const lastWords = thread.length ? new Date(thread[thread.length - 1].at) : null;
      return {
        prospect: p,
        conv,
        call,
        category: company?.industry ?? '',
        location: company?.location ?? '',
        sent: b.sent,
        queued: b.queued,
        lastActivityAt:
          [b.lastSent, lastWords, call?.createdAt ?? null]
            .filter((d): d is Date => !!d && Number.isFinite(d.getTime()))
            .reduce<Date | null>(later, null) ?? p.createdAt,
        timing: {
          status: p.status,
          channel: p.channel,
          phone: p.phone,
          email: p.email,
          firstWhatsAppAt: b.firstWhatsApp,
          lastWhatsAppAt: b.lastWhatsApp,
          pendingWhatsApp: b.pendingWhatsApp,
          pending: b.pending,
          hasCall: !!call,
          callOpen: !!call && OPEN_CALL.has(call.status),
          conversationStatus: conv?.status ?? 'open',
          thread,
          dealClosed: !!p.dealId && closedDealIds.has(p.dealId),
          lastRuleNudgeAt: nudgeByChat.get(phoneToChatId(p.phone) ?? '') ?? null,
        },
        signals,
        temperature: temperatureOf(signals),
        stage: stageOf(signals),
      };
    });
    return { rows, calls, outbox };
  }

  /** What happens to a lead next, and when. Hand-offs only count while the autopilot is on. */
  private nextStep(row: LeadRow, settings: PipelineSettings): { at: Date; action: string } | null {
    if (row.stage === 'stopped') return null;
    const options: Array<[Date | null, string]> = [
      [row.queued?.at ?? null, row.queued?.channel === 'email' ? 'Email' : 'WhatsApp message'],
    ];
    if (row.timing.callOpen && row.call) options.push([row.call.createdAt, 'AI call']);
    if (settings.enabled) {
      options.push(
        [callAt(row.timing, settings), 'AI call'],
        [emailAt(row.timing, settings), 'Move to email'],
        [followUpAt(row.timing, row.temperature, settings), 'Follow-up'],
      );
    }
    let best: { at: Date; action: string } | null = null;
    for (const [at, action] of options) if (at && (!best || at < best.at)) best = { at, action };
    return best;
  }

  /** The whole pipeline of one business as one picture: agents, funnel, rated leads, today, alerts. */
  async overview(businessId: string, now = new Date()) {
    const sales = this.sales();
    const config = await sales.getConfig(businessId);
    const settings = cleanPipeline(null, config.pipeline);
    const ai = this.optional(AiService);
    const [view, hired, { rows, calls, outbox }, activity, posts, assistant, liveSessions] = await Promise.all([
      sales.overview(businessId),
      this.hired(businessId),
      this.snapshot(businessId),
      this.repo(SalesActivity).find({
        where: { businessId, type: Not(In(COUNTERS)) },
        order: { createdAt: 'DESC' },
        take: 25,
      }),
      this.repo(SocialPost).find({
        where: { businessId, status: In(['published', 'scheduled']) },
        select: { id: true, status: true, scheduledAt: true, publishedAt: true },
        order: { createdAt: 'DESC' },
        take: 200,
      }),
      ai ? ai.getConfig(businessId) : null,
      this.repo(Session).find({ where: { businessId, status: SessionStatus.READY }, select: { id: true } }),
    ]);
    const liveNumbers = liveSessions.length;

    const dayStart = localDayStart(now, config.schedule.timezone);
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);
    const isToday = (d: Date | null | undefined) => !!d && d >= dayStart && d < dayEnd;
    const sentToday = (channel: string) =>
      outbox.filter(o => o.channel === channel && o.status === 'sent' && isToday(o.sentAt)).length;
    const repliedAt = (r: LeadRow) => r.timing.thread.filter(e => e.from === 'prospect').map(e => new Date(e.at));
    const steps = new Map(rows.map(r => [r.prospect.id, this.nextStep(r, settings)]));
    const active = rows.filter(r => r.stage !== 'stopped');
    const heat = (t: Temperature) => active.filter(r => r.temperature === t).length;

    const channel = (name: string) => view.channels.find(c => c.name === name);
    const callsToday = calls.filter(c => isToday(c.createdAt)).length;
    // Provider errors (Twilio account, server URL) are the platform's to fix: customers get a plain line.
    const waiting = calls.find(c => c.status === AiCallStatus.QUEUED && c.error);
    const onHold = 'Calls are on hold and go out by themselves once calling is available again';
    const published = posts.filter(p => p.status === 'published' && p.publishedAt);
    const nextPost = posts
      .filter(p => p.status === 'scheduled' && p.scheduledAt && p.scheduledAt > now)
      .map(p => p.scheduledAt as Date)
      .reduce<Date | null>(sooner, null);
    const todaySearch = discoveryFor(settings, now, config.schedule.timezone);
    // Without Arjun there are no leads to write to: Saarthi then answers the customer's own WhatsApp chats.
    const solo = !hired.has('sales');
    const whatsappReady = liveNumbers > 0;
    // A connected number becomes the sales sender when the config has none, or its old one is gone, so the
    // Command Center matches the admin panel without anyone reopening the WhatsApp tab. (Mirrors sendSalesFrom.)
    if (!solo && liveSessions.length && !liveSessions.some(s => s.id === config.whatsapp.sessionId)) {
      config.whatsapp = {
        ...config.whatsapp,
        sessionId: liveSessions[0].id,
        enabled: config.whatsapp.sessionId ? config.whatsapp.enabled : true,
      };
      await this.repo(SalesAgentConfig).update(config.id, { whatsapp: config.whatsapp });
    }
    const state = (on: boolean, blocked = false) => (blocked ? 'blocked' : on ? 'working' : 'idle');
    // Problems from the last pass count only while the autopilot is on.
    const problems = settings.enabled ? settings.problems : {};
    const paused = (agent: PausableAgent) => settings.paused.includes(agent);
    const whatsappOn = solo ? !!assistant?.enabled : !!config.whatsapp.enabled;

    const agents = [
      {
        id: 'sales',
        hired: hired.has('sales'),
        on: !paused('sales'),
        state: paused('sales') ? 'off' : state(config.enabled && settings.enabled, !!problems.search),
        today: rows.filter(r => isToday(r.prospect.createdAt)).length,
        total: rows.length,
        note: paused('sales')
          ? 'Switched off: no new searches'
          : !settings.queries.length
            ? 'Not told what to look for yet'
            : todaySearch
              ? `Next search: ${[todaySearch.query, todaySearch.location].filter(Boolean).join(' in ')}`
              : "Today's search is done",
      },
      {
        id: 'whatsapp',
        hired: hired.has('sales', 'whatsapp'),
        on: whatsappOn,
        // A missing number is a problem to fix, so it outranks a switch.
        state: !(solo ? whatsappReady : config.whatsapp.sessionId)
          ? 'blocked'
          : !whatsappOn
            ? 'off'
            : state(solo || (config.enabled && !config.sendingPaused)),
        today: sentToday('whatsapp'),
        total: rows.reduce((n, r) => n + r.sent.whatsapp, 0),
        note: solo
          ? !whatsappReady
            ? 'WhatsApp number not connected'
            : assistant?.enabled
              ? 'Answers your WhatsApp chats'
              : 'AI replies are switched off'
          : !config.whatsapp.sessionId
            ? 'WhatsApp number not connected'
            : whatsappOn
              ? `Up to ${channel('whatsapp')?.dailyCap ?? 0} messages a day`
              : 'Switched off: sends nothing',
      },
      {
        id: 'email',
        hired: hired.has('sales'),
        on: !!config.email.enabled,
        state:
          config.email.integrationId && !config.email.enabled
            ? 'off'
            : state(config.enabled && !config.sendingPaused && !!channel('email')?.ready, !!problems.email),
        today: sentToday('email'),
        total: rows.reduce((n, r) => n + r.sent.email, 0),
        note: !config.email.integrationId
          ? 'Mailbox not connected'
          : !config.email.enabled
            ? 'Switched off: sends nothing'
            : settings.emailAfterDays > 0
              ? `Takes over after ${settings.emailAfterDays} quiet days on WhatsApp`
              : 'Only for leads without a phone',
      },
      {
        id: 'calling',
        hired: hired.has('calling'),
        on: !paused('calling'),
        state: paused('calling')
          ? 'off'
          : state(settings.enabled && settings.callAfterHours > 0, !!waiting || !!problems.calling),
        today: callsToday,
        total: rows.filter(r => r.call).length,
        note: paused('calling')
          ? 'Switched off: makes no calls'
          : waiting
            ? onHold
            : settings.callAfterHours > 0
              ? `Rings after ${settings.callAfterHours} h without a reply`
              : 'Calls are switched off',
      },
      {
        id: 'social',
        hired: hired.has('social'),
        state: state(!!nextPost || published.some(p => (p.publishedAt as Date).getTime() > now.getTime() - 7 * DAY_MS)),
        today: published.filter(p => isToday(p.publishedAt)).length,
        total: published.filter(p => (p.publishedAt as Date).getTime() > now.getTime() - 7 * DAY_MS).length,
        note: nextPost ? 'Next post is scheduled' : 'No post scheduled',
        nextAt: nextPost,
      },
      {
        id: 'crm',
        hired: hired.has('crm'),
        on: !paused('crm'),
        state: paused('crm') ? 'off' : state(settings.enabled, !!problems.crm),
        today: heat('hot'),
        total: rows.filter(r => r.prospect.dealId).length,
        note: paused('crm')
          ? 'Switched off: opens no new deals'
          : `${rows.filter(r => r.prospect.dealId).length} deals opened from hot leads`,
      },
    ];

    const alerts: Array<{ level: 'error' | 'warn' | 'info'; text: string }> = [];
    // Only about agents this customer hired: someone with just Saarthi or Meera never hears about Arjun.
    if (!solo && !config.enabled) alerts.push({ level: 'error', text: 'The sales agent is not switched on yet.' });
    // "Connected" is a linked number, same as the Saarthi node: switched off (enabled=false) is not "no number".
    if (hired.has('sales', 'whatsapp') && !(solo ? whatsappReady : config.whatsapp.sessionId)) {
      alerts.push({ level: 'error', text: 'No WhatsApp number is connected.' });
    }
    if (config.sendingPaused) alerts.push({ level: 'warn', text: 'Sending is paused.' });
    if (settings.enabled && !settings.queries.length) {
      alerts.push({ level: 'warn', text: 'Autopilot is on but has nothing to look for.' });
    }
    const lastRun = Date.parse(settings.lastRunAt);
    if (config.enabled && settings.enabled && Number.isFinite(lastRun) && now.getTime() - lastRun > STALE_MS) {
      alerts.push({
        level: 'error',
        text: `Autopilot has not run for ${Math.floor((now.getTime() - lastRun) / 3_600_000)} h. It starts again by itself; if this stays, contact support.`,
      });
    }
    for (const [step, problem] of Object.entries(problems) as Array<[PipelineStep, { text: string }]>) {
      alerts.push({
        level: step === 'engine' ? 'error' : 'warn',
        text: `${STEP_LABEL[step]}: ${problem.text}. It tries again by itself every 15 minutes.`,
      });
    }
    if (waiting) alerts.push({ level: 'warn', text: `${onHold}.` });
    if (view.outbox.pending_review) {
      alerts.push({ level: 'warn', text: `${view.outbox.pending_review} messages are waiting for approval.` });
    }
    if (view.needsHuman) alerts.push({ level: 'warn', text: `${view.needsHuman} conversations need a person.` });

    const categories = new Map<string, { name: string; total: number; hot: number; warm: number; cold: number }>();
    for (const r of active) {
      const name = r.category || 'Other';
      const c = categories.get(name) ?? { name, total: 0, hot: 0, warm: 0, cold: 0 };
      categories.set(name, c);
      c.total++;
      c[r.temperature]++;
    }

    const leads = [...rows]
      .sort(
        (a, b) =>
          Number(a.stage === 'stopped') - Number(b.stage === 'stopped') ||
          HEAT[a.temperature] - HEAT[b.temperature] ||
          b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
      )
      .slice(0, LEADS_SHOWN)
      .map(r => {
        const p = r.prospect;
        const reply = [...r.timing.thread].reverse().find(e => e.from === 'prospect');
        return {
          id: p.id,
          name: p.name || p.companyName || p.phone || p.email,
          company: p.companyName,
          category: r.category || 'Other',
          location: r.location,
          phone: p.phone,
          email: p.email,
          temperature: r.temperature,
          stage: r.stage,
          needsHuman: r.conv?.status === 'needs_human',
          hasDeal: !!p.dealId,
          sent: r.sent,
          call: r.call
            ? { status: r.call.status, outcome: r.call.outcome, summary: oneLine(r.call.summary ?? '', 300) }
            : null,
          lastReply: reply ? { text: oneLine(reply.text, 240), at: reply.at } : null,
          lastActivityAt: r.lastActivityAt,
          next: steps.get(p.id) ?? null,
          thread: r.timing.thread.slice(-6).map(e => ({ from: e.from, text: oneLine(e.text, 280), at: e.at })),
        };
      });

    const work = await this.workLog(businessId, rows, calls, sales.discoverStatus(businessId));

    return {
      settings,
      autopilot: config.enabled && settings.enabled,
      approvalMode: config.requireApproval,
      quietNow: view.quietNow,
      timezone: config.schedule.timezone,
      agents,
      funnel: {
        found: rows.length,
        reached: rows.filter(r => r.sent.whatsapp + r.sent.email > 0).length,
        called: rows.filter(r => r.call).length,
        replied: rows.filter(r => repliedAt(r).length > 0).length,
        hot: heat('hot'),
        stopped: rows.length - active.length,
      },
      temperature: { hot: heat('hot'), warm: heat('warm'), cold: heat('cold') },
      today: {
        found: agents[0].today,
        whatsapp: agents[1].today,
        email: agents[2].today,
        calls: callsToday,
        replies: rows.filter(r => repliedAt(r).some(isToday)).length,
        followUpsDue: active.filter(r => {
          const step = steps.get(r.prospect.id);
          return !!step && step.at < dayEnd;
        }).length,
      },
      categories: [...categories.values()].sort((a, b) => b.total - a.total || b.hot - a.hot).slice(0, 12),
      leads,
      totalLeads: rows.length,
      activity: activity.map(a => ({ at: a.createdAt, type: a.type, text: describeActivity(a.type, a.details ?? {}) })),
      alerts,
      work,
      plan: {
        queries: settings.queries,
        locations: settings.locations,
        leadsPerDay: Math.min(settings.leadsPerDay, hired.dailyLeads ?? settings.leadsPerDay),
        nextSearch: todaySearch ? { query: todaySearch.query, location: todaySearch.location } : null,
      },
    };
  }

  /**
   * What each agent did, step by step, in words a customer reads: Arjun's searches (the exact query, area,
   * source and how many it found), every message Saarthi and email sent or wait to send, each call and its
   * outcome, Meera's posts and the deals Smriti opened. Only text the customer's own leads wrote is shown.
   */
  private async workLog(
    businessId: string,
    rows: LeadRow[],
    calls: AiCall[],
    live: { running: boolean; progress: string; found: number; added: number; startedAt: string } | null,
  ) {
    const name = new Map(rows.map(r => [r.prospect.id, r.prospect.name || r.prospect.companyName || 'A lead']));
    const callee = new Map(rows.filter(r => r.call).map(r => [r.call!.id, name.get(r.prospect.id)]));
    const [searches, messages, posts] = await Promise.all([
      this.repo(SalesActivity).find({
        where: { businessId, type: 'discover' },
        order: { createdAt: 'DESC' },
        take: 10,
      }),
      this.repo(SalesOutboxItem).find({
        where: { businessId },
        select: {
          id: true,
          prospectId: true,
          channel: true,
          kind: true,
          step: true,
          status: true,
          subject: true,
          body: true,
          sendAt: true,
          sentAt: true,
          createdAt: true,
        },
        order: { createdAt: 'DESC' },
        take: 40,
      }),
      this.repo(SocialPost).find({
        where: { businessId },
        select: {
          id: true,
          platform: true,
          caption: true,
          status: true,
          scheduledAt: true,
          publishedAt: true,
          createdAt: true,
        },
        order: { createdAt: 'DESC' },
        take: 10,
      }),
    ]);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const num = (v: unknown) => Number(v) || 0;
    const toMessage = (o: SalesOutboxItem) => ({
      at: o.sentAt ?? o.sendAt ?? o.createdAt,
      to: name.get(o.prospectId) ?? 'A lead',
      kind: o.kind === 'reply' ? 'reply' : o.step > 1 ? 'follow-up' : 'first message',
      status: o.status,
      subject: oneLine(o.subject ?? '', 120),
      text: oneLine(o.body ?? '', 220),
    });
    return {
      sales: {
        live: live?.running
          ? { progress: live.progress, found: live.found, added: live.added, startedAt: live.startedAt }
          : null,
        searches: searches.map(a => {
          const d = a.details ?? {};
          const sources = Array.isArray(d.sources) ? (d.sources as Array<Record<string, unknown>>) : [];
          return {
            at: a.createdAt,
            query: oneLine(str(d.query), 120),
            understood: oneLine(str(d.business), 100),
            place: oneLine(str(d.place), 120),
            radiusKm: num(d.radiusKm),
            sources: sources.map(r => ({
              source: str(r.source),
              found: num(r.found),
              added: num(r.added),
              failed: !!r.error,
            })),
            found: num(d.found),
            added: num(d.added),
            running: d.running === true,
            failed: !!d.error,
          };
        }),
      },
      whatsapp: messages
        .filter(o => o.channel === 'whatsapp')
        .slice(0, 12)
        .map(toMessage),
      email: messages
        .filter(o => o.channel === 'email')
        .slice(0, 12)
        .map(toMessage),
      calling: calls.slice(0, 12).map(c => ({
        at: c.createdAt,
        to: callee.get(c.id) ?? 'A lead',
        status: c.status,
        outcome: c.outcome ?? null,
        temperature: c.leadTemperature ?? null,
        summary: oneLine(c.summary ?? '', 220),
        waiting: c.status === AiCallStatus.QUEUED && !!c.error,
      })),
      social: posts.map(p => ({
        at: p.publishedAt ?? p.scheduledAt ?? p.createdAt,
        platform: p.platform,
        status: p.status,
        text: oneLine(p.caption ?? '', 200),
      })),
      crm: rows
        .filter(r => r.prospect.dealId || r.temperature === 'hot')
        .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime())
        .slice(0, 12)
        .map(r => ({
          at: r.lastActivityAt,
          name: name.get(r.prospect.id),
          temperature: r.temperature,
          deal: !!r.prospect.dealId,
          stage: r.stage,
        })),
    };
  }

  // ── actions ──

  async updateSettings(businessId: string, input: unknown): Promise<PipelineSettings> {
    const config = await this.sales().getConfig(businessId);
    const wasOn = cleanPipeline(null, config.pipeline).enabled;
    const next = cleanPipeline(input, config.pipeline);
    if (next.enabled) {
      if (!next.queries.length) throw new BadRequestException('Add at least one kind of business to look for');
      if (!(await this.hired(businessId)).has('sales')) {
        throw new ForbiddenException('Hire the sales agent (or the full team) first');
      }
      // Switching autopilot back on: forget the old run time, so the next tick starts a pass at once and it
      // never warns "has not run for N h" about the hours it was switched off.
      if (!wasOn) next.lastRunAt = '';
    }
    await this.repo(SalesAgentConfig).update(config.id, { pipeline: { ...next } });
    return next;
  }

  /** Switches one agent on or off; the rest of the team carries on as before. */
  async setAgent(businessId: string, agent: string, on: boolean) {
    const ai = this.optional(AiService);
    // Saarthi without Arjun is the business's own WhatsApp auto-reply.
    if (agent === 'whatsapp' && ai && !(await this.hired(businessId)).has('sales')) {
      await ai.updateConfig(businessId, { enabled: on });
      return { agent, on };
    }
    const config = await this.sales().getConfig(businessId);
    if (agent === 'whatsapp' || agent === 'email') {
      const linked = agent === 'whatsapp' ? config.whatsapp.sessionId : config.email.integrationId;
      if (on && !linked) {
        throw new BadRequestException(
          agent === 'whatsapp' ? 'Connect a WhatsApp number first' : 'Connect a mailbox first',
        );
      }
      await this.repo(SalesAgentConfig).update(config.id, { [agent]: { ...config[agent], enabled: on } });
      return { agent, on };
    }
    const pausable = PAUSABLE.find(a => a === agent);
    if (!pausable) throw new BadRequestException('This agent has no on/off switch');
    const settings = cleanPipeline(null, config.pipeline);
    const paused = settings.paused.filter(a => a !== pausable).concat(on ? [] : [pausable]);
    await this.repo(SalesAgentConfig).update(config.id, { pipeline: { ...settings, paused } });
    return { agent, on };
  }

  /** Arjun's search on demand, outside the daily autopilot turn. */
  async searchNow(businessId: string, input: SearchNowInput) {
    const hired = await this.hired(businessId);
    if (!hired.has('sales')) throw new ForbiddenException('Hire the sales agent (or the full team) first');
    const settings = cleanPipeline(null, (await this.sales().getConfig(businessId)).pipeline);
    const query = input.query?.trim() || settings.queries[0];
    if (!query) throw new BadRequestException('Say what kind of business to look for');
    const areas = [...(input.pincodes ?? []), ...(input.areas ?? [])].map(a => a.trim()).filter(Boolean);
    return this.sales().discover(businessId, {
      source: input.source ?? SEARCH_WIDELY.source,
      expand: input.expand ?? SEARCH_WIDELY.expand,
      phoneOnly: SEARCH_WIDELY.phoneOnly,
      radiusKm: input.radiusKm,
      grid: input.grid,
      cellKm: input.cellKm,
      areas: areas?.length ? areas : undefined,
      query,
      location: input.location?.trim() || settings.locations[0] || undefined,
      limit: Math.min(settings.leadsPerDay, hired.dailyLeads ?? settings.leadsPerDay),
    });
  }

  /** "No" from the owner's side: stops a lead on every channel, its queued call and its deal included. */
  async stopLead(businessId: string, prospectId: string) {
    const prospect = await this.repo(SalesProspect).findOne({ where: { id: prospectId, businessId } });
    if (!prospect) throw new NotFoundException('Lead not found');
    await this.close(prospect, 'lost', 'stopped by the owner');
    const phone = toE164(prospect.phone);
    const calling = this.optional(AiCallingService);
    if (phone && calling) {
      const queued = await this.repo(AiCall).find({ where: { businessId, phone, status: AiCallStatus.QUEUED } });
      for (const call of queued) await calling.cancelCall(businessId, call.id).catch(() => undefined);
    }
    const deals = this.optional(DealService);
    if (prospect.dealId && deals) await this.loseDeal(deals, businessId, prospect.dealId);
    return { stopped: true };
  }

  // ── a partner steering one of its customers ──

  private async own(partner: WorkforcePartner, customerId: string) {
    const customer = await this.customers.findOne({ where: { businessId: customerId, partnerId: partner.id } });
    if (!customer) throw new NotFoundException('Customer not found');
  }

  async partnerOverview(partner: WorkforcePartner, customerId: string) {
    await this.own(partner, customerId);
    return this.overview(customerId);
  }

  async partnerUpdateSettings(partner: WorkforcePartner, customerId: string, input: unknown) {
    await this.own(partner, customerId);
    return this.updateSettings(customerId, input);
  }

  async partnerSetAgent(partner: WorkforcePartner, customerId: string, agent: string, on: boolean) {
    await this.own(partner, customerId);
    return this.setAgent(customerId, agent, on);
  }

  async partnerSearchNow(partner: WorkforcePartner, customerId: string, input: SearchNowInput) {
    await this.own(partner, customerId);
    return this.searchNow(customerId, input);
  }

  async partnerStopLead(partner: WorkforcePartner, customerId: string, prospectId: string) {
    await this.own(partner, customerId);
    return this.stopLead(customerId, prospectId);
  }
}
