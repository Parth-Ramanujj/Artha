import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, MoreThanOrEqual, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { SalesActivity, SalesCompany } from '../sales-agent/entities/sales-agent.entity';
import {
  COUNTERS,
  deletedSince,
  LEADS_DELETED,
  SEARCH_USAGE,
  startOfIstDay,
  usageSum,
} from '../sales-agent/deleted-leads';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { Business } from '../business/entities/business.entity';
import { trialEndOf } from '../business/trial';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceUsage } from './entities/workforce-usage.entity';
import { AiWorkforceService } from './ai-workforce.service';
import {
  capsFor,
  CATALOG_AGENTS,
  findAgent,
  LIMIT_METRICS,
  metricsOf,
  TRIAL_CAPS,
  type Caps,
  type LimitMetric,
} from './workforce-catalog';

const DAY_MS = 86_400_000;
const CYCLE_MS = 30 * DAY_MS;

/** Start of the 30-day cycle that `at` falls in, when the first one began at `first`. */
const cycleStartAt = (first: number, at: number) => first + Math.floor(Math.max(0, at - first) / CYCLE_MS) * CYCLE_MS;

const endOf = (h: WorkforceHire) => Math.min(h.endsAt.getTime(), h.stoppedAt?.getTime() ?? Infinity);

/**
 * When the hire's 30-day cycles began. The caps belong to the customer: a hire that starts before the cycle of
 * an earlier one is over goes on with that cycle, so stopping and hiring again does not give a full cap.
 */
function firstCycleOf(hire: WorkforceHire, related: WorkforceHire[]): number {
  const start = hire.startsAt.getTime();
  let first = start;
  let lastEnd = -Infinity;
  for (const h of related
    .filter(h => h.startsAt.getTime() <= start)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
    const from = h.startsAt.getTime();
    // The last moment it ran, not the end itself: a full 30 days ends with its cycle.
    if (lastEnd === -Infinity || from >= cycleStartAt(first, lastEnd - 1) + CYCLE_MS) first = from;
    lastEnd = Math.max(lastEnd, endOf(h));
  }
  return first;
}

export interface HireUsage {
  /** The caps in force: the super admin's (hire, else partner, else price list), tightened by the partner's own limit for the hire. */
  caps: Caps;
  used: Partial<Record<LimitMetric, number>>;
  period: { today: string; cycleStart: string; cycleEnd: string };
}

export interface Allowance {
  /** Why the agent's work must wait, or null when it may run. */
  blocked: string | null;
  /** What is left under each cap; a metric without a cap is missing. */
  remaining: Partial<Record<LimitMetric, number>>;
}

/**
 * Usage caps on hired agents (the super admin's and the partner's own limit for its customer), checked
 * where the money is spent (lead searches, phone calls). A business with no hire of an agent was never sold it (e.g. the owner's own workspace) and is
 * not limited here; once sold, the agent's work stops when its hire ends or a cap is used up.
 */
@Injectable()
export class WorkforceLimitsService {
  private readonly logger = createLogger('WorkforceLimits');

  constructor(
    @InjectRepository(WorkforceHire, 'data') private readonly hires: Repository<WorkforceHire>,
    @InjectRepository(WorkforcePartner, 'data') private readonly partners: Repository<WorkforcePartner>,
    @InjectDataSource('data') private readonly data: DataSource,
    private readonly workforce: AiWorkforceService,
  ) {}

  /** The caps in force for one hire and what its customer used: today (IST) and in this 30-day cycle. */
  async usageOf(hire: WorkforceHire, now = new Date(), metrics = metricsOf(hire.agentId)): Promise<HireUsage> {
    const partner = hire.partnerId ? await this.partners.findOne({ where: { id: hire.partnerId } }) : null;
    const related = await this.relatedHires(hire);
    const cycleStart = new Date(cycleStartAt(firstCycleOf(hire, related), now.getTime()));
    const cycleEnd = new Date(cycleStart.getTime() + CYCLE_MS);
    // A 30-day cap is for 30 hired days: fewer days in this cycle give their part of it.
    const share = (m: LimitMetric) => {
      if (m === 'dailyLeads') return 1;
      const hired = related
        .filter(h => metricsOf(h.agentId).includes(m))
        .map(h => Math.min(endOf(h), cycleEnd.getTime()) - Math.max(h.startsAt.getTime(), cycleStart.getTime()))
        .reduce((sum, ms) => sum + Math.max(0, ms), 0);
      return Math.min(1, hired / CYCLE_MS);
    };
    const caps = capsFor(await this.workforce.catalog(), hire.agentId, partner, hire, share);
    const today = startOfIstDay(now);
    const businessId = hire.customerBusinessId;
    const used: HireUsage['used'] = {};

    // A lead is a business the sales agent found: each one cost a paid map or search lookup.
    // It counts also after the customer deleted it. A lookup, and a paid search with nothing new, count as one.
    const leadsSince = async (since: Date) => {
      const kept = await this.data
        .getRepository(SalesCompany)
        .count({ where: { businessId, createdAt: MoreThanOrEqual(since) } });
      const entries = await this.data
        .getRepository(SalesActivity)
        .find({ where: { businessId, type: In(COUNTERS), createdAt: MoreThanOrEqual(since) } });
      const of = (type: string) => entries.filter(e => e.type === type);
      return kept + deletedSince(of(LEADS_DELETED), since) + usageSum(of(SEARCH_USAGE), 'leads');
    };
    if (metrics.includes('dailyLeads')) used.dailyLeads = await leadsSince(today);
    if (metrics.includes('cycleLeads')) used.cycleLeads = await leadsSince(cycleStart);
    if (metrics.includes('callMinutes')) {
      // By when the call was made: one queued in the last cycle and dialled in this one counts now.
      const seconds = await this.data.getRepository(AiCall).sum('durationSeconds', [
        { businessId, answeredAt: MoreThanOrEqual(cycleStart) },
        { businessId, answeredAt: IsNull(), createdAt: MoreThanOrEqual(cycleStart) },
      ]);
      used.callMinutes = Math.ceil(Number(seconds ?? 0) / 60);
    }
    for (const m of ['aiReplies', 'posts'] as const) {
      if (metrics.includes(m)) {
        used[m] = await this.data
          .getRepository(WorkforceUsage)
          .count({ where: { businessId, metric: m, createdAt: MoreThanOrEqual(cycleStart) } });
      }
    }
    return {
      caps,
      used,
      period: { today: today.toISOString(), cycleStart: cycleStart.toISOString(), cycleEnd: cycleEnd.toISOString() },
    };
  }

  /** This hire and every other one of the customer that has a cap in common with it. */
  private async relatedHires(hire: WorkforceHire): Promise<WorkforceHire[]> {
    const metrics = metricsOf(hire.agentId);
    const agentIds = CATALOG_AGENTS.map(a => a.id).filter(id => metricsOf(id).some(m => metrics.includes(m)));
    if (!agentIds.length) return [hire];
    const all = await this.hires.find({
      where: { customerBusinessId: hire.customerBusinessId, agentId: In(agentIds) },
    });
    return [...all.filter(h => h.id !== hire.id), hire];
  }

  /** A trial workspace has no hire, but its work costs the owner the same: it counts as the full team with small caps. */
  private async trialOf(businessId: string): Promise<WorkforceHire | null> {
    const business = await this.data.getRepository(Business).findOneBy({ id: businessId });
    const endsAt = trialEndOf(business);
    if (!business || !endsAt) return null;
    return this.hires.create({
      id: businessId,
      customerBusinessId: businessId,
      agentId: 'team',
      startsAt: business.createdAt,
      endsAt,
      adminLimits: TRIAL_CAPS,
    });
  }

  /** The hires of these agents that run now; null when the business was never sold one. */
  private async liveHires(businessId: string, agentIds: string[], now: Date): Promise<WorkforceHire[] | null> {
    const sold = await this.hires.find({
      where: { customerBusinessId: businessId, agentId: In([...agentIds, 'team']) },
    });
    if (!sold.length) {
      const trial = await this.trialOf(businessId);
      if (!trial) return null;
      sold.push(trial);
    }
    return sold.filter(h => !h.stoppedAt && h.endsAt.getTime() > now.getTime());
  }

  /** Whether this API key is the key of an agent that runs now (a hire has the id of its key). */
  async isRunningHireKey(keyId: string, now = new Date()): Promise<boolean> {
    const hire = await this.hires.findOne({ where: { id: keyId } });
    return !!hire && !hire.stoppedAt && hire.endsAt > now;
  }

  /**
   * The business had this agent and no longer has it. A used-up cap is not an ended plan. Background work asks this
   * itself, because no API key is checked there. Work that belongs to several agents goes on while one of them runs.
   */
  async planEnded(businessId: string, agentId: string | string[], now = new Date()): Promise<boolean> {
    return (await this.liveHires(businessId, [agentId].flat(), now))?.length === 0;
  }

  /** Whether `agentId`'s work may run for the business now, and how much is left under each cap. */
  async allowance(businessId: string, agentId: string, now = new Date()): Promise<Allowance> {
    const live = await this.liveHires(businessId, [agentId], now);
    if (!live) return { blocked: null, remaining: {} };
    const name = findAgent(agentId)?.name ?? agentId;
    if (!live.length) return { blocked: `${name}'s plan for this business has ended`, remaining: {} };

    let first: Allowance | null = null;
    // With both the agent and the full team running, whichever still has room counts.
    for (const hire of live) {
      const { caps, used, period } = await this.usageOf(hire, now, metricsOf(agentId));
      const out: Allowance = { blocked: null, remaining: {} };
      for (const m of metricsOf(agentId)) {
        const cap = caps[m];
        if (cap === undefined) continue;
        out.remaining[m] = Math.max(0, cap - (used[m] ?? 0));
        if (out.remaining[m] === 0 && !out.blocked) {
          const resets = m === 'dailyLeads' ? 'at midnight (IST)' : `on ${period.cycleEnd.slice(0, 10)}`;
          out.blocked = `${name}'s limit is used up: ${LIMIT_METRICS[m].label.toLowerCase()} is ${cap}. It resets ${resets}, or your provider can raise it.`;
        }
      }
      if (!out.blocked) return out;
      first ??= out;
    }
    return first!;
  }

  /** Why AI replies or posts must wait; null when there is room, no cap, or the plan has ended (see planEnded). */
  // shortcut: read before and counted after the work, so a few at the same moment can pass the cap; reserve a row first if that matters.
  async capUsed(businessId: string, metric: 'aiReplies' | 'posts', now = new Date()): Promise<string | null> {
    const { blocked, remaining } = await this.allowance(businessId, LIMIT_METRICS[metric].agentId, now);
    return remaining[metric] === 0 ? blocked : null;
  }

  /** Records one counted use when the business has a live hire of that agent (or the team). Never throws. */
  async count(businessId: string, metric: 'aiReplies' | 'posts', id: string = randomUUID()): Promise<void> {
    try {
      const live = await this.liveHires(businessId, [LIMIT_METRICS[metric].agentId], new Date());
      if (!live?.length) return;
      await this.data
        .getRepository(WorkforceUsage)
        .createQueryBuilder()
        .insert()
        // Our clock, not the database's: it is compared with the hire's start, to the millisecond.
        .values({ id, businessId, metric, createdAt: new Date() })
        .orIgnore()
        .execute();
    } catch (err) {
      this.logger.warn(
        `Could not count ${metric} for business ${businessId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
