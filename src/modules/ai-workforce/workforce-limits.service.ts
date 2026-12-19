import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, MoreThanOrEqual, Repository } from 'typeorm';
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
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { capsFor, findAgent, LIMIT_METRICS, metricsOf, type Caps, type LimitMetric } from './workforce-catalog';

const DAY_MS = 86_400_000;
const CYCLE_DAYS = 30;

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
  constructor(
    @InjectRepository(WorkforceHire, 'data') private readonly hires: Repository<WorkforceHire>,
    @InjectRepository(WorkforcePartner, 'data') private readonly partners: Repository<WorkforcePartner>,
    @InjectDataSource('data') private readonly data: DataSource,
    private readonly workforce: AiWorkforceService,
  ) {}

  /** The caps in force for one hire and what it used: today (IST) and this 30-day cycle from its start. */
  async usageOf(hire: WorkforceHire, now = new Date()): Promise<HireUsage> {
    const partner = hire.partnerId ? await this.partners.findOne({ where: { id: hire.partnerId } }) : null;
    const caps = capsFor(await this.workforce.catalog(), hire.agentId, partner, hire);
    const elapsed = Math.max(0, now.getTime() - hire.startsAt.getTime());
    const cycleStart = new Date(
      hire.startsAt.getTime() + Math.floor(elapsed / (CYCLE_DAYS * DAY_MS)) * CYCLE_DAYS * DAY_MS,
    );
    const cycleEnd = new Date(Math.min(cycleStart.getTime() + CYCLE_DAYS * DAY_MS, hire.endsAt.getTime()));
    const today = startOfIstDay(now);
    const businessId = hire.customerBusinessId;
    const metrics = metricsOf(hire.agentId);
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
    return {
      caps,
      used,
      period: { today: today.toISOString(), cycleStart: cycleStart.toISOString(), cycleEnd: cycleEnd.toISOString() },
    };
  }

  /** The hires of this agent that run now; null when the business was never sold it. */
  private async liveHires(businessId: string, agentId: string, now: Date): Promise<WorkforceHire[] | null> {
    const sold = await this.hires.find({ where: { customerBusinessId: businessId, agentId: In([agentId, 'team']) } });
    return sold.length ? sold.filter(h => !h.stoppedAt && h.endsAt.getTime() > now.getTime()) : null;
  }

  /** Whether this API key is the key of an agent that runs now (a hire has the id of its key). */
  async isRunningHireKey(keyId: string, now = new Date()): Promise<boolean> {
    const hire = await this.hires.findOne({ where: { id: keyId } });
    return !!hire && !hire.stoppedAt && hire.endsAt > now;
  }

  /** The business had this agent and no longer has it. A used-up cap is not an ended plan. */
  async planEnded(businessId: string, agentId: string, now = new Date()): Promise<boolean> {
    return (await this.liveHires(businessId, agentId, now))?.length === 0;
  }

  /** Whether `agentId`'s work may run for the business now, and how much is left under each cap. */
  async allowance(businessId: string, agentId: string, now = new Date()): Promise<Allowance> {
    const live = await this.liveHires(businessId, agentId, now);
    if (!live) return { blocked: null, remaining: {} };
    const name = findAgent(agentId)?.name ?? agentId;
    if (!live.length) return { blocked: `${name}'s plan for this business has ended`, remaining: {} };

    let first: Allowance | null = null;
    // With both the agent and the full team running, whichever still has room counts.
    for (const hire of live) {
      const { caps, used, period } = await this.usageOf(hire, now);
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
}
