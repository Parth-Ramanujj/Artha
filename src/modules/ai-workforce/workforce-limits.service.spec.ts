import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SalesActivity, SalesCompany, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceLimitsService } from './workforce-limits.service';
import { cleanCaps, DEFAULT_CATALOG } from './workforce-catalog';

const DAY = 86_400_000;

describe('cleanCaps', () => {
  it("keeps only the agent's own metrics as whole numbers; blanks mean no cap", () => {
    expect(cleanCaps('sales', { dailyLeads: 25.4, cycleLeads: '' })).toEqual({ dailyLeads: 25 });
    expect(cleanCaps('team', { dailyLeads: 1, callMinutes: 300 })).toEqual({ dailyLeads: 1, callMinutes: 300 });
    expect(cleanCaps('sales', { dailyLeads: null })).toBeNull();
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
        AiWorkforceSetting,
        WorkforcePartner,
        WorkforceCustomer,
        WorkforceHire,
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
});
