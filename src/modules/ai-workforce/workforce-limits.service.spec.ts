import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SalesActivity, SalesCompany, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { Business } from '../business/entities/business.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforceUsage } from './entities/workforce-usage.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceLimitsService } from './workforce-limits.service';
import { cleanCaps, DEFAULT_CATALOG, TRIAL_CAPS } from './workforce-catalog';

const DAY = 86_400_000;

describe('cleanCaps', () => {
  it("keeps only the agent's own metrics as whole numbers; blanks mean no cap", () => {
    expect(cleanCaps('sales', { dailyLeads: 25.4, cycleLeads: '' })).toEqual({ dailyLeads: 25 });
    expect(cleanCaps('whatsapp', { aiReplies: 5 })).toEqual({ aiReplies: 5 });
    expect(cleanCaps('social', { posts: 60 })).toEqual({ posts: 60 });
    expect(cleanCaps('team', { aiReplies: 100, posts: 10, dailyLeads: 1, callMinutes: 300 })).toEqual({
      aiReplies: 100,
      posts: 10,
      dailyLeads: 1,
      callMinutes: 300,
    });
    expect(cleanCaps('sales', { dailyLeads: null })).toBeNull();
    expect(() => cleanCaps('sales', { aiReplies: 5 })).toThrow('not a limit of the sales agent');
    expect(() => cleanCaps('sales', { callMinutes: 300 })).toThrow('not a limit of the sales agent');
    expect(() => cleanCaps('calling', { callMinutes: -1 })).toThrow('0 to 10,000,000');
    expect(() => cleanCaps('google', { dailyLeads: 5 })).toThrow('use none');
  });
});

describe('WorkforceLimitsService', () => {
  let ds: DataSource;
  let workforce: AiWorkforceService;
  let limits: WorkforceLimitsService;
  let partner: WorkforcePartner;
  const biz = randomUUID();

  const hire = (agentId: string, extra: Partial<WorkforceHire> = {}) =>
    ds.getRepository(WorkforceHire).save({
      id: randomUUID(),
      partnerId: partner.id,
      customerBusinessId: biz,
      agentId,
      keyPrefix: 'owa_x',
      days: 30,
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 29 * DAY),
      stoppedAt: null,
      source: 'purchase',
      ...extra,
    } as WorkforceHire);
  const leads = (n: number) =>
    ds
      .getRepository(SalesCompany)
      .save(Array.from({ length: n }, (_, i) => ({ businessId: biz, name: `Lead ${i}`, signals: [] })));

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Business,
        AiWorkforceSetting,
        WorkforcePartner,
        WorkforceCustomer,
        WorkforceHire,
        WorkforceUsage,
        SalesCompany,
        SalesProspect,
        SalesActivity,
        AiCall,
      ],
      synchronize: true,
    });
    await ds.initialize();
    workforce = new AiWorkforceService(
      ds.getRepository(AiWorkforceSetting),
      ds.getRepository(WorkforcePartner),
      ds.getRepository(WorkforceCustomer),
      ds.getRepository(WorkforceHire),
      {} as never,
      {} as never,
      {} as never,
      { logInfo: jest.fn(() => Promise.resolve(null)) } as never,
    );
    limits = new WorkforceLimitsService(
      ds.getRepository(WorkforceHire),
      ds.getRepository(WorkforcePartner),
      ds,
      workforce,
    );
    partner = await ds.getRepository(WorkforcePartner).save({ businessId: randomUUID(), name: 'P', maxCustomers: 10 });
  });
  afterEach(() => ds.destroy());

  it('leaves a business that was never sold the agent alone', async () => {
    await hire('google');
    expect(await limits.allowance(biz, 'sales')).toEqual({ blocked: null, remaining: {} });
  });

  it('gives a trial workspace the small trial caps, and stops its work when the trial ends', async () => {
    const trialEndsAt = new Date(Date.now() + 60_000).toISOString();
    await ds
      .getRepository(Business)
      .save({ id: biz, name: 'Trial', slug: 'trial', plan: 'trial', settings: { trialEndsAt } });
    expect((await limits.allowance(biz, 'whatsapp')).remaining.aiReplies).toBe(TRIAL_CAPS.aiReplies);
    await limits.count(biz, 'aiReplies');
    expect((await limits.allowance(biz, 'whatsapp')).remaining.aiReplies).toBe(TRIAL_CAPS.aiReplies - 1);
    expect(await limits.planEnded(biz, 'sales')).toBe(false);
    expect(await limits.planEnded(biz, 'sales', new Date(Date.now() + 120_000))).toBe(true);
  });

  it('stops the agent once its plan has ended or was stopped', async () => {
    await hire('sales', { endsAt: new Date(Date.now() - 1000) });
    await hire('sales', { stoppedAt: new Date() });
    expect((await limits.allowance(biz, 'sales')).blocked).toMatch(/Arjun's plan for this business has ended/);
    expect(await limits.planEnded(biz, 'sales')).toBe(true);
    // Never sold, or only a cap used up, is not an ended plan.
    expect(await limits.planEnded(randomUUID(), 'sales')).toBe(false);
    await hire('sales', { adminLimits: { dailyLeads: 0 } });
    expect(await limits.planEnded(biz, 'sales')).toBe(false);
  });

  it('work that belongs to two agents goes on while one of them runs', async () => {
    const ended = { endsAt: new Date(Date.now() - 1000) };
    expect(await limits.planEnded(biz, ['sales', 'crm'])).toBe(false); // never sold
    await hire('sales', ended);
    expect(await limits.planEnded(biz, ['sales', 'crm'])).toBe(true);
    const crm = await hire('crm');
    expect(await limits.planEnded(biz, ['sales', 'crm'])).toBe(false);
    await ds.getRepository(WorkforceHire).update(crm.id, ended);
    await hire('team');
    expect(await limits.planEnded(biz, ['sales', 'crm'])).toBe(false);
  });

  it('knows the key of a running hire', async () => {
    expect(await limits.isRunningHireKey((await hire('sales')).id)).toBe(true);
    expect(await limits.isRunningHireKey((await hire('sales', { stoppedAt: new Date() })).id)).toBe(false);
    expect(await limits.isRunningHireKey((await hire('sales', { endsAt: new Date(Date.now() - 1000) })).id)).toBe(
      false,
    );
    expect(await limits.isRunningHireKey(randomUUID())).toBe(false);
  });

  it('takes the hire cap over the partner cap over the price list', async () => {
    await workforce.saveCatalog({
      ...DEFAULT_CATALOG,
      agents: [{ id: 'sales', monthlyPrice: 2999, limits: { dailyLeads: 100, cycleLeads: 1000 } }],
    });
    const h = await hire('sales');
    expect((await limits.usageOf(h)).caps).toEqual({ dailyLeads: 100, cycleLeads: 1000 });

    await workforce.updatePartner(partner.id, {
      agentLimits: { sales: { dailyLeads: 50 }, calling: { callMinutes: undefined } },
    });
    expect((await ds.getRepository(WorkforcePartner).findOneByOrFail({ id: partner.id })).agentLimits).toEqual({
      sales: { dailyLeads: 50 },
    });
    expect((await limits.usageOf(h)).caps).toEqual({ dailyLeads: 50, cycleLeads: 1000 });

    await workforce.editHire(h.id, { limits: { dailyLeads: 10 } });
    const fresh = await ds.getRepository(WorkforceHire).findOneByOrFail({ id: h.id });
    expect((await limits.usageOf(fresh)).caps).toEqual({ dailyLeads: 10, cycleLeads: 1000 });

    await workforce.editHire(h.id, { limits: null }); // back to the partner's cap
    const cleared = await ds.getRepository(WorkforceHire).findOneByOrFail({ id: h.id });
    expect((await limits.usageOf(cleared)).caps.dailyLeads).toBe(50);
  });

  it('enforces the partner’s own limit for a hire: the lower of it and the admin cap, changeable any time', async () => {
    const h = await hire('sales', { adminLimits: { dailyLeads: 10 }, limits: { dailyLeads: 4, cycleLeads: 50 } });
    expect((await limits.usageOf(h)).caps).toEqual({ dailyLeads: 4, cycleLeads: 50 });

    await expect(workforce.setHireLimits(h.id, partner, { dailyLeads: 2 })).resolves.toEqual({
      hireId: h.id,
      limits: { dailyLeads: 2 },
    });
    await leads(2);
    expect((await limits.allowance(biz, 'sales')).blocked).toMatch(/new leads per day is 2/);

    await workforce.setHireLimits(h.id, partner, { dailyLeads: 99 }); // cannot go above the admin's cap
    const raised = await ds.getRepository(WorkforceHire).findOneByOrFail({ id: h.id });
    expect((await limits.usageOf(raised)).caps).toEqual({ dailyLeads: 10 });

    await workforce.setHireLimits(h.id, partner, null);
    expect((await ds.getRepository(WorkforceHire).findOneByOrFail({ id: h.id })).limits).toBeNull();
    const other = await ds
      .getRepository(WorkforcePartner)
      .save({ businessId: randomUUID(), name: 'Q', maxCustomers: 1 });
    await expect(workforce.setHireLimits(h.id, other, { dailyLeads: 1 })).rejects.toThrow();
  });

  describe('30-day limits belong to the customer, not to the hire', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, 1) + day * DAY);
    const term = (from: number, to: number, extra: Partial<WorkforceHire> = {}) =>
      hire('calling', { startsAt: at(from), endsAt: at(to), adminLimits: { callMinutes: 300 }, ...extra });
    const talk = (day: number, minutes: number) =>
      ds.getRepository(AiCall).save({
        businessId: biz,
        phone: `+91${day}-${minutes}`,
        agentId: 'a',
        voiceAgentId: 'v',
        durationSeconds: minutes * 60,
        answeredAt: at(day),
        createdAt: at(day),
      } as Partial<AiCall>);
    const left = async (day: number) => (await limits.allowance(biz, 'calling', at(day))).remaining.callMinutes;

    it('a new short hire goes on with the running 30 days', async () => {
      await term(0, 1, { stoppedAt: at(0.8) });
      await talk(0.5, 300);
      await term(0.9, 1.9);
      const again = await limits.allowance(biz, 'calling', at(1));
      expect(again.remaining).toEqual({ callMinutes: 0 });
      expect(again.blocked).toMatch(/It resets on 2026-01-31/);
      await term(5, 35);
      expect(await left(6)).toBe(0);
      expect(await left(30.5)).toBe(300);
    });

    it('a plan shorter than 30 days gets its share of the 30-day limits by days', async () => {
      await workforce.updatePartner(partner.id, {
        agentLimits: { calling: { callMinutes: 300 }, sales: { dailyLeads: 25, cycleLeads: 1000 } },
      });
      const plain = { adminLimits: null };
      const day = await term(0, 1, plain);
      expect(await left(0.5)).toBe(10);
      await talk(0.5, 10);
      expect((await limits.allowance(biz, 'calling', at(0.6))).blocked).toMatch(/limit is used up/);

      await ds.getRepository(WorkforceHire).update(day.id, { endsAt: at(3) }); // renewed by two days
      expect(await left(0.6)).toBe(20);
      await term(4, 5, plain); // the days of every hire in the cycle count
      expect(await left(4.5)).toBe(30);

      const sales = await hire('sales', { startsAt: at(0), endsAt: at(3) });
      expect((await limits.usageOf(sales, at(1))).caps).toEqual({ dailyLeads: 25, cycleLeads: 100 });

      await term(100, 145, plain); // 45 days: a full cycle, then half of one
      expect(await left(101)).toBe(300);
      expect(await left(131)).toBe(150);

      await term(200, 201, { adminLimits: { callMinutes: 50 } }); // set for this hire: as typed
      expect(await left(200.5)).toBe(50);
    });

    it('a switch to the full team goes on with it too, another agent does not', async () => {
      await term(0, 30, { stoppedAt: at(10) });
      await talk(5, 200);
      await hire('sales', { startsAt: at(0), endsAt: at(60) });
      await term(10, 40, { agentId: 'team' });
      expect(await left(11)).toBe(100);
      const sales = await ds.getRepository(WorkforceHire).findOneByOrFail({ agentId: 'sales' });
      expect((await limits.usageOf(sales, at(11))).period.cycleStart).toBe(at(0).toISOString());
    });

    it('a renewal and a hire after the 30 days start full', async () => {
      await term(0, 60); // renewed once
      await talk(29, 300);
      expect(await left(29.5)).toBe(0);
      expect(await left(31)).toBe(300);
      await talk(59, 300);
      await term(60, 90);
      expect(await left(61)).toBe(300);
      await term(100, 130); // after a break: its own 30 days from day 100
      await talk(101, 50);
      expect(await left(125)).toBe(250);
      expect(await left(129.9)).toBe(250);
    });
  });

  it('gives what is left under the cap, then blocks until it resets', async () => {
    await hire('sales', { adminLimits: { dailyLeads: 3 } });
    await leads(2);
    expect(await limits.allowance(biz, 'sales')).toEqual({ blocked: null, remaining: { dailyLeads: 1 } });
    await leads(1);
    const used = await limits.allowance(biz, 'sales');
    expect(used.remaining).toEqual({ dailyLeads: 0 });
    expect(used.blocked).toMatch(/new leads per day is 3\. It resets at midnight \(IST\)/);
  });

  it('still counts leads after the customer deleted the search that found them', async () => {
    const h = await hire('sales', { adminLimits: { dailyLeads: 3, cycleLeads: 10 } });
    const search = await ds
      .getRepository(SalesActivity)
      .save({ businessId: biz, type: 'discover', details: { query: 'dentist' } });
    const at = [0, 0, 0, 2 * DAY].map(ago => new Date(Date.now() - ago));
    await ds
      .getRepository(SalesCompany)
      .save(at.map(createdAt => ({ businessId: biz, name: 'L', signals: [], searchId: search.id, createdAt })));
    const args: unknown[] = [[], null, { jobStatus: () => null }, null, null, null, null];
    args.push(ds.getRepository(SalesCompany), ds.getRepository(SalesProspect), null, null);
    args.push(ds.getRepository(SalesActivity), limits);
    const sales = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);

    jest.spyOn(sales, 'getConfig').mockResolvedValue({} as never);
    await expect(sales.deleteSearches(biz)).resolves.toMatchObject({ companies: 4 });
    // The oldest one was found before this hire began.
    expect((await limits.usageOf(h)).used).toEqual({ dailyLeads: 3, cycleLeads: 3 });
    await expect(sales.discover(biz, { query: 'dentist' })).rejects.toThrow('new leads per day is 3');
  });

  it('lets a running full-team hire carry on when the single agent is used up', async () => {
    await hire('sales', { adminLimits: { dailyLeads: 1 } });
    await hire('team');
    await leads(1);
    expect(await limits.allowance(biz, 'sales')).toEqual({ blocked: null, remaining: {} });
  });

  describe('aiReplies and posts usage caps', () => {
    it('counts only rows in the current cycle and shows them in usageOf', async () => {
      const h = await hire('whatsapp');
      const postsHire = await hire('social');
      await ds.getRepository(WorkforceUsage).save([
        { id: randomUUID(), businessId: biz, metric: 'aiReplies', createdAt: new Date(Date.now() - 40 * DAY) },
        { id: randomUUID(), businessId: biz, metric: 'aiReplies', createdAt: new Date() },
        { id: randomUUID(), businessId: biz, metric: 'posts', createdAt: new Date(Date.now() - 40 * DAY) },
        { id: randomUUID(), businessId: biz, metric: 'posts', createdAt: new Date() },
        { id: randomUUID(), businessId: biz, metric: 'posts', createdAt: new Date() },
      ]);
      expect((await limits.usageOf(h)).used).toEqual({ aiReplies: 1 });
      expect((await limits.usageOf(postsHire)).used).toEqual({ posts: 2 });
    });

    it('capUsed is null under the cap, without a cap, or when the plan ended, and a message at the cap', async () => {
      const h = await hire('whatsapp');
      expect(await limits.capUsed(biz, 'aiReplies')).toBeNull();

      await workforce.editHire(h.id, { limits: { aiReplies: 1 } });
      expect(await limits.capUsed(biz, 'aiReplies')).toBeNull();

      await limits.count(biz, 'aiReplies');
      expect(await limits.capUsed(biz, 'aiReplies')).toMatch(/ai replies per 30 days is 1/i);

      await ds.getRepository(WorkforceHire).update(h.id, { endsAt: new Date(Date.now() - 1000) });
      expect(await limits.capUsed(biz, 'aiReplies')).toBeNull();
    });

    it('count writes nothing for a business never sold the agent, and the same id counts once', async () => {
      const unsold = randomUUID();
      await limits.count(unsold, 'aiReplies');
      await limits.count(unsold, 'posts');
      expect(await ds.getRepository(WorkforceUsage).count()).toBe(0);

      const h = await hire('social', { startsAt: new Date() });
      await limits.count(biz, 'posts', 'post-1');
      await limits.count(biz, 'posts', 'post-1');
      expect((await limits.usageOf(h)).used).toEqual({ posts: 1 }); // also in the hire's first second
      expect(await ds.getRepository(WorkforceUsage).count({ where: { businessId: biz, metric: 'posts' } })).toBe(1);
    });

    it('team hire counts both aiReplies and posts', async () => {
      const h = await hire('team');
      await limits.count(biz, 'aiReplies');
      await limits.count(biz, 'posts');
      expect((await limits.usageOf(h)).used).toEqual({
        aiReplies: 1,
        posts: 1,
        dailyLeads: 0,
        cycleLeads: 0,
        callMinutes: 0,
      });
    });

    it('count does not throw when the database fails', async () => {
      await hire('whatsapp');
      const spy = jest.spyOn(ds, 'getRepository').mockImplementation(() => {
        throw new Error('db down');
      });
      try {
        await expect(limits.count(biz, 'aiReplies')).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    });
  });
});
