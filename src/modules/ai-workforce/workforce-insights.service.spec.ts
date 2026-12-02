import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import { SalesCompany, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceInsightsService } from './workforce-insights.service';

const DAY = 86_400_000;

describe('WorkforceInsightsService', () => {
  let ds: DataSource;
  let workforce: AiWorkforceService;
  let insights: WorkforceInsightsService;
  let a: WorkforcePartner;
  let b: WorkforcePartner;
  const sessions = new Map<string, { id: string; name: string; status: string; businessId: string; phone: null }>();
  const salesAgent = {
    getConfig: jest.fn((businessId: string) => Promise.resolve({ businessId })),
    updateConfig: jest.fn((businessId: string, dto: unknown) => Promise.resolve({ businessId, dto })),
    availableChannels: jest.fn(() => ['whatsapp']),
  };
  const sessionService = {
    findAll: jest.fn((_s: unknown, _o: unknown, businessId: string) =>
      Promise.resolve([...sessions.values()].filter(s => s.businessId === businessId)),
    ),
    findOne: jest.fn((id: string) => Promise.resolve(sessions.get(id) ?? Promise.reject(new Error('nope')))),
    create: jest.fn(({ name }: { name: string }, businessId: string) => {
      const s = { id: randomUUID(), name, status: 'created', businessId, phone: null };
      sessions.set(s.id, s);
      return Promise.resolve(s);
    }),
    start: jest.fn((id: string) => {
      sessions.get(id)!.status = 'qr_ready';
      return Promise.resolve(sessions.get(id));
    }),
    getQRCode: jest.fn(() => Promise.resolve({ qrCode: 'data:image/png;base64,QR', status: 'qr_ready' })),
  };
  const moduleRef = { get: (cls: unknown) => (cls === SalesAgentService ? salesAgent : sessionService) };
  const audit = {
    logInfo: jest.fn(() => Promise.resolve(null)),
    findAll: jest.fn(() => Promise.resolve({ data: [], total: 0 })),
    countByKeys: jest.fn(() => Promise.resolve({ requests: 3, errors: 1 })),
  };
  const partnerKeys = new Map<string, string>(); // businessId -> key id
  const auth = {
    findByBusinessIds: jest.fn((ids: string[]) =>
      Promise.resolve(ids.filter(id => partnerKeys.has(id)).map(id => ({ id: partnerKeys.get(id) }))),
    ),
    findAll: jest.fn(() => Promise.resolve([])),
  };
  const wallet = {
    getWallet: jest.fn(() => Promise.resolve({ balancePaise: 12_300 })),
    transactions: jest.fn(() => Promise.resolve({ items: [], total: 0 })),
  };

  const hire = (
    partner: WorkforcePartner | null,
    customer: string,
    agentId: string,
    extra: Partial<WorkforceHire> = {},
  ) =>
    ds.getRepository(WorkforceHire).save({
      id: randomUUID(),
      partnerId: partner?.id ?? null,
      customerBusinessId: customer,
      agentId,
      keyPrefix: 'owa_x',
      days: 30,
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 29 * DAY),
      stoppedAt: null,
      source: 'purchase',
      ...extra,
    } as WorkforceHire);

  beforeEach(async () => {
    sessions.clear();
    jest.clearAllMocks();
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
        AiCall,
        WalletTransaction,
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
      wallet as never,
      { findByIds: jest.fn(() => Promise.resolve([])) } as never,
      audit as never,
    );
    insights = new WorkforceInsightsService(
      ds.getRepository(WorkforcePartner),
      ds.getRepository(WorkforceCustomer),
      ds.getRepository(WorkforceHire),
      ds,
      workforce,
      auth as never,
      audit as never,
      wallet as never,
      moduleRef as never,
    );
    a = await ds.getRepository(WorkforcePartner).save({ businessId: randomUUID(), name: 'A', maxCustomers: 10 });
    b = await ds.getRepository(WorkforcePartner).save({ businessId: randomUUID(), name: 'B', maxCustomers: 10 });
    partnerKeys.set(a.businessId, 'key-a');
  });
  afterEach(() => ds.destroy());

  const customer = (p: WorkforcePartner, name: string, externalId?: string) =>
    ds
      .getRepository(WorkforceCustomer)
      .save({ businessId: randomUUID(), partnerId: p.id, name, externalId: externalId ?? null });

  it('pages and filters hires by status, agent and customer name, only within the partner', async () => {
    const shop = await customer(a, 'Shree Ganesh Traders');
    const cafe = await customer(a, 'Blue Cafe');
    await hire(a, shop.businessId, 'sales');
    await hire(a, shop.businessId, 'google', { endsAt: new Date(Date.now() - DAY) }); // expired
    await hire(a, cafe.businessId, 'crm', { stoppedAt: new Date() });
    await hire(b, (await customer(b, 'Other')).businessId, 'sales');

    expect((await insights.queryHires({ partnerId: a.id })).total).toBe(3);
    expect((await insights.queryHires({ partnerId: a.id, status: 'active' })).items.map(h => h.agentId)).toEqual([
      'sales',
    ]);
    expect((await insights.queryHires({ partnerId: a.id, status: 'expired' })).items.map(h => h.agentId)).toEqual([
      'google',
    ]);
    expect((await insights.queryHires({ partnerId: a.id, status: 'stopped' })).items.map(h => h.agentId)).toEqual([
      'crm',
    ]);
    const byName = await insights.queryHires({ partnerId: a.id, q: 'ganesh' });
    expect(byName.total).toBe(2);
    expect(byName.items[0].customerName).toBe('Shree Ganesh Traders');
    expect((await insights.queryHires({ partnerId: a.id, q: 'other' })).total).toBe(0); // B's customer
    const page1 = await insights.queryHires({ partnerId: a.id, limit: 2, offset: 0 });
    const page2 = await insights.queryHires({ partnerId: a.id, limit: 2, offset: 2 });
    expect([page1.items.length, page2.items.length, page1.total]).toEqual([2, 1, 3]);
    expect((await insights.queryHires({ partnerId: a.id, updatedSince: new Date(Date.now() + DAY) })).total).toBe(0);
    expect((await insights.queryHires({})).total).toBe(4); // super admin: everything
  });

  it('counts usage next to the plan limits', async () => {
    const shop = await customer(a, 'Shop');
    const sales = await hire(a, shop.businessId, 'sales', { limits: { dailyLeads: 25 } });
    const calling = await hire(a, shop.businessId, 'calling', { limits: { callMinutes: 300 } });
    const repoCo = ds.getRepository(SalesCompany);
    await repoCo.save([
      repoCo.create({ businessId: shop.businessId, name: 'Lead 1', signals: [] } as Partial<SalesCompany>),
      repoCo.create({ businessId: shop.businessId, name: 'Lead 2', signals: [] } as Partial<SalesCompany>),
      repoCo.create({ businessId: randomUUID(), name: 'Someone else', signals: [] } as Partial<SalesCompany>),
    ]);
    const calls = ds.getRepository(AiCall);
    await calls.save([
      calls.create({
        businessId: shop.businessId,
        phone: '+911',
        agentId: 'v1',
        durationSeconds: 90,
      } as Partial<AiCall>),
      calls.create({
        businessId: shop.businessId,
        phone: '+912',
        agentId: 'v1',
        durationSeconds: 61,
      } as Partial<AiCall>),
    ]);

    const leads = await insights.usage(sales.id, a);
    expect(leads).toMatchObject({ limits: { dailyLeads: 25 }, used: { dailyLeads: 2, cycleLeads: 2 } });
    expect((await insights.usage(calling.id, a)).used).toEqual({ callMinutes: 3 }); // 151 s → 3 min
    await expect(insights.usage(sales.id, b)).rejects.toThrow('Hire not found');
  });

  it('sets up the sales agent only for its own customer, once hired, from its own WhatsApp number', async () => {
    const shop = await customer(a, 'Shop');
    const theirs = await customer(b, 'Theirs');
    await expect(insights.updateSalesConfig(a, theirs.businessId, {})).rejects.toThrow('Customer not found');
    await expect(insights.updateSalesConfig(a, shop.businessId, {})).rejects.toThrow('Hire the sales agent');

    await hire(a, shop.businessId, 'sales');
    const otherNumber = await sessionService.create({ name: 'x' }, theirs.businessId);
    await expect(
      insights.updateSalesConfig(a, shop.businessId, { whatsapp: { sessionId: otherNumber.id } }),
    ).rejects.toThrow('whatsapp.sessionId');

    const own = await insights.connectWhatsapp(a, shop.businessId);
    expect(own).toMatchObject({ status: 'qr_ready', qrCode: 'data:image/png;base64,QR' });
    await insights.updateSalesConfig(a, shop.businessId, { enabled: true, whatsapp: { sessionId: own!.id } });
    expect(salesAgent.updateConfig).toHaveBeenCalledWith(shop.businessId, expect.objectContaining({ enabled: true }));

    await insights.connectWhatsapp(a, shop.businessId); // reuses the same number
    expect(sessionService.create).toHaveBeenCalledTimes(2); // otherNumber + the first connect only
  });

  it('logs cover the partner key and every agent key it hired; overview adds it up', async () => {
    const shop = await customer(a, 'Shop');
    const h = await hire(a, shop.businessId, 'sales');
    await insights.activity(a, { severity: undefined, limit: 20 });
    expect(audit.findAll).toHaveBeenCalledWith(expect.objectContaining({ apiKeyIds: ['key-a', h.id], limit: 20 }));

    const o = await insights.overview(a.id, '7d');
    expect(o).toMatchObject({
      customers: 1,
      hires: { active: 1, expired: 0, stopped: 0, new: 1 },
      activeByAgent: [{ agentId: 'sales', hires: 1 }],
      walletBalance: 123,
      requests: 3,
      errors: 1,
    });
    expect(o.hiresPerDay).toHaveLength(7);
    expect(o.hiresPerDay.reduce((s, d) => s + d.hires, 0)).toBe(1);
  });

  it('finds a customer by the partner’s own id', async () => {
    await customer(a, 'Shop', 'padosi-agent-7');
    await customer(b, 'Shop B', 'padosi-agent-7');
    const found = await insights.listCustomers(a, { externalId: 'padosi-agent-7' });
    expect(found).toHaveLength(1);
    expect(found[0].partnerId).toBe(a.id);
  });
});
