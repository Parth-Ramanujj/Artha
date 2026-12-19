import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SalesAgentService } from '../sales-agent/sales-agent.service';
import { IntegrationService } from '../integrations/integration.service';
import { AiService } from '../ai/ai.service';
import { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import { SocialAutomationService } from '../social-automation/social-automation.service';
import { NO_DASHBOARD } from '../../common/utils/connect-result-page';
import { SalesActivity, SalesCompany, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceInsightsService, partnerMoneyQuery } from './workforce-insights.service';
import { WorkforceLimitsService } from './workforce-limits.service';

const DAY = 86_400_000;

describe('WorkforceInsightsService', () => {
  let ds: DataSource;
  let workforce: AiWorkforceService;
  let insights: WorkforceInsightsService;
  let a: WorkforcePartner;
  let b: WorkforcePartner;
  const sessions = new Map<
    string,
    { id: string; name: string; status: string; businessId: string; phone: null; config?: Record<string, unknown> }
  >();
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
    create: jest.fn(({ name, config }: { name: string; config?: Record<string, unknown> }, businessId: string) => {
      const s = { id: randomUUID(), name, status: 'created', businessId, phone: null, config };
      sessions.set(s.id, s);
      return Promise.resolve(s);
    }),
    start: jest.fn((id: string) => {
      sessions.get(id)!.status = 'qr_ready';
      return Promise.resolve(sessions.get(id));
    }),
    delete: jest.fn((id: string) => Promise.resolve(void sessions.delete(id))),
    getQRCode: jest.fn(() => Promise.resolve({ qrCode: 'data:image/png;base64,QR', status: 'qr_ready' })),
  };
  const integrationService = {
    verifySmtp: jest.fn((c: { password: string }) =>
      Promise.resolve(
        c.password === 'right' ? { success: true } : { success: false, message: 'SMTP login failed: bad' },
      ),
    ),
    verifyBrevo: jest.fn((c: { apiKey: string }) =>
      Promise.resolve(
        c.apiKey.startsWith('xkeysib-good')
          ? { success: true }
          : { success: false, message: 'Brevo refused the key (HTTP 401)' },
      ),
    ),
    findAll: jest.fn((): Promise<Array<{ id: string; businessId: string }>> => Promise.resolve([])),
    create: jest.fn((businessId: string) => Promise.resolve({ id: 'int-1', businessId })),
    update: jest.fn((id: string, businessId: string) => Promise.resolve({ id, businessId })),
  };
  const aiConfig = { enabled: false, systemPrompt: 'default' as string | null };
  const aiService = {
    getConfig: jest.fn(() => Promise.resolve(aiConfig)),
    updateConfig: jest.fn((_b: string, dto: { enabled?: boolean; systemPrompt?: string }) =>
      Promise.resolve(Object.assign(aiConfig, dto)),
    ),
  };
  const google = { startAuth: jest.fn(() => ({ url: 'https://accounts.google.com/x' })) };
  const social = {
    instagramConnectUrl: jest.fn(() => ({ url: 'https://instagram.com/x' })),
    linkedinConnectUrl: jest.fn(() => ({ url: 'https://linkedin.com/x' })),
    listAccounts: jest.fn(() => Promise.resolve([] as unknown[])),
  };
  const services = new Map<unknown, unknown>([
    [SalesAgentService, salesAgent],
    [IntegrationService, integrationService],
    [AiService, aiService],
    [GoogleWorkspaceService, google],
    [SocialAutomationService, social],
  ]);
  const moduleRef = { get: (cls: unknown) => services.get(cls) ?? sessionService };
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
    usageOf: jest.fn(() => Promise.resolve([])),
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
        SalesActivity,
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
      new WorkforceLimitsService(ds.getRepository(WorkforceHire), ds.getRepository(WorkforcePartner), ds, workforce),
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
    // The partner's own limit is in force; a lower super-admin cap wins over it.
    expect(leads).toMatchObject({
      limits: { dailyLeads: 25 },
      caps: { dailyLeads: 25 },
      used: { dailyLeads: 2, cycleLeads: 2 },
    });
    await ds.getRepository(WorkforceHire).update(sales.id, { adminLimits: { dailyLeads: 10 } });
    expect((await insights.usage(sales.id, a)).caps).toEqual({ dailyLeads: 10 });
    expect((await insights.usage(calling.id, a)).used).toEqual({ callMinutes: 3 }); // 151 s → 3 min
    // Minutes belong to the cycle the call was made in, not the one it was queued in.
    const days = (n: number) => new Date(Date.now() + n * DAY);
    const at = (phone: string, createdAt: Date, answeredAt: Date) =>
      calls.save(
        calls.create({
          businessId: shop.businessId,
          phone,
          agentId: 'v1',
          durationSeconds: 120,
          createdAt,
          answeredAt,
        }),
      );
    await at('+913', days(-5), new Date());
    await at('+914', days(-5), days(-5));
    expect((await insights.usage(calling.id, a)).used).toEqual({ callMinutes: 5 });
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

  it('a scanned number becomes the sales agent sender when it has none', async () => {
    const shop = await customer(a, 'Shop');
    const number = await sessionService.create({ name: 'x' }, shop.businessId);
    sessions.get(number.id)!.status = 'ready';
    salesAgent.updateConfig.mockClear();

    await insights.whatsapp(a, shop.businessId); // not hired yet: config untouched
    expect(salesAgent.updateConfig).not.toHaveBeenCalled();

    await hire(a, shop.businessId, 'team');
    await insights.whatsapp(a, shop.businessId);
    expect(salesAgent.updateConfig).toHaveBeenCalledWith(shop.businessId, {
      whatsapp: { enabled: true, sessionId: number.id },
    });

    salesAgent.getConfig.mockResolvedValueOnce({
      businessId: shop.businessId,
      whatsapp: { sessionId: 'mine' },
    } as never);
    salesAgent.updateConfig.mockClear();
    await insights.whatsapp(a, shop.businessId); // keeps a number the admin picked
    expect(salesAgent.updateConfig).not.toHaveBeenCalled();
  });

  it('Saarthi alone switches the AI replies on the customer WhatsApp', async () => {
    const shop = await customer(a, 'Shop');
    const theirs = await customer(b, 'Theirs');
    await expect(insights.whatsappAssistant(a, theirs.businessId)).rejects.toThrow('Customer not found');
    await expect(insights.updateWhatsappAssistant(a, shop.businessId, { enabled: true })).rejects.toThrow('Hire');
    await hire(a, shop.businessId, 'social');
    await expect(insights.updateWhatsappAssistant(a, shop.businessId, { enabled: true })).rejects.toThrow('Hire'); // Meera alone does not answer WhatsApp

    await hire(a, shop.businessId, 'whatsapp');
    expect(
      await insights.updateWhatsappAssistant(a, shop.businessId, { enabled: true, instructions: '  Be kind.  ' }),
    ).toEqual({ enabled: true, instructions: 'Be kind.' });
    await insights.updateWhatsappAssistant(a, shop.businessId, { enabled: false, instructions: '' });
    expect(await insights.whatsappAssistant(a, shop.businessId)).toEqual({ enabled: false, instructions: 'Be kind.' });

    // After the hire ended it can still be switched off, not on.
    await insights.updateWhatsappAssistant(a, shop.businessId, { enabled: true });
    await ds.getRepository(WorkforceHire).update({ agentId: 'whatsapp' }, { stoppedAt: new Date() });
    await expect(insights.updateWhatsappAssistant(a, shop.businessId, { enabled: true })).rejects.toThrow('Hire');
    expect((await insights.updateWhatsappAssistant(a, shop.businessId, { enabled: false })).enabled).toBe(false);
  });

  it('connects a Cloud API number only when Meta accepts it, and makes it the sales sender', async () => {
    const shop = await customer(a, 'Shop');
    const theirs = await customer(b, 'Theirs');
    const meta = jest.spyOn(global, 'fetch');
    const dto = { accessToken: 'EAA'.padEnd(30, 'x'), phoneNumberId: '1234567890' };
    await expect(insights.connectCloudWhatsapp(a, theirs.businessId, dto)).rejects.toThrow('Customer not found');

    meta.mockResolvedValueOnce({ ok: false } as Response);
    await expect(insights.connectCloudWhatsapp(a, shop.businessId, dto)).rejects.toThrow('Meta did not accept');
    expect(sessionService.create).not.toHaveBeenCalledWith(expect.anything(), shop.businessId);

    await hire(a, shop.businessId, 'sales');
    meta.mockResolvedValue({ ok: true } as Response);
    const first = await insights.connectCloudWhatsapp(a, shop.businessId, dto);
    expect(sessions.get(first!.id)!.config).toEqual({ cloudApi: { ...dto, wabaId: undefined } });
    expect(JSON.stringify(first)).not.toContain(dto.accessToken);
    expect(salesAgent.updateConfig).toHaveBeenLastCalledWith(shop.businessId, {
      whatsapp: { enabled: true, sessionId: first!.id },
    });

    const again = await insights.connectCloudWhatsapp(a, shop.businessId, {
      ...dto,
      accessToken: 'EAA'.padEnd(30, 'y'),
    });
    expect(sessions.has(first!.id)).toBe(false); // a new token replaces the old one for the same number
    expect([...sessions.values()].filter(x => x.businessId === shop.businessId).map(x => x.id)).toEqual([again!.id]);
    meta.mockRestore();
  });

  it('connects a mailbox only after its login works, once, and switches email on', async () => {
    const shop = await customer(a, 'Shop');
    const box = { host: 'smtp.example.com', username: 'me', password: 'right', fromAddress: 'me@example.com' };
    await expect(insights.connectMailbox(a, shop.businessId, box)).rejects.toThrow('Hire the sales agent');
    await hire(a, shop.businessId, 'sales');
    await expect(insights.connectMailbox(a, shop.businessId, { ...box, password: 'wrong' })).rejects.toThrow(
      'SMTP login failed',
    );
    expect(integrationService.create).not.toHaveBeenCalled();

    salesAgent.updateConfig.mockClear();
    const res = await insights.connectMailbox(a, shop.businessId, box);
    expect(res).toEqual({ connected: true, fromAddress: 'me@example.com', host: 'smtp.example.com' });
    expect(JSON.stringify(res)).not.toContain('right');
    expect(salesAgent.updateConfig).toHaveBeenCalledWith(shop.businessId, {
      email: { enabled: true, integrationId: 'int-1', maxHourlySends: 0 },
    });

    integrationService.findAll.mockResolvedValueOnce([{ id: 'int-1', businessId: shop.businessId }]);
    await insights.connectMailbox(a, shop.businessId, box); // updates the same mailbox
    expect(integrationService.create).toHaveBeenCalledTimes(1);
    expect(integrationService.update).toHaveBeenCalledWith('int-1', shop.businessId, expect.anything());
  });

  it('sends sales emails through a Brevo key only after the key works, with replies to the customer', async () => {
    const shop = await customer(a, 'Brevo shop');
    await hire(a, shop.businessId, 'sales');
    const box = {
      apiKey: 'xkeysib-good'.padEnd(40, 'k'),
      fromAddress: 'noreply@partner.com',
      replyTo: 'me@example.com',
    };
    await expect(
      insights.connectBrevoMailbox(a, shop.businessId, { ...box, apiKey: 'xkeysib-bad'.padEnd(40, 'k') }),
    ).rejects.toThrow('Brevo refused the key');

    integrationService.create.mockClear();
    salesAgent.updateConfig.mockClear();
    const res = await insights.connectBrevoMailbox(a, shop.businessId, box);
    expect(res).toEqual({
      connected: true,
      fromAddress: 'noreply@partner.com',
      replyTo: 'me@example.com',
      maxPerHour: 5,
    });
    expect(JSON.stringify(res)).not.toContain('xkeysib');
    expect(integrationService.create).toHaveBeenCalledWith(
      shop.businessId,
      expect.objectContaining({ type: 'email_brevo', config: { ...box, fromName: '' } }),
    );
    expect(salesAgent.updateConfig).toHaveBeenCalledWith(shop.businessId, {
      email: { enabled: true, integrationId: 'int-1', maxHourlySends: 5 },
    });
  });

  it('gives a sign-in link only for its own customer with the right agent hired', async () => {
    const shop = await customer(a, 'Shop');
    const link = (p: WorkforcePartner, what: 'google_business' | 'youtube' | 'instagram') =>
      insights.connectLink(p, shop.businessId, what, 'https://artha.example.com');
    await expect(link(b, 'google_business')).rejects.toThrow('Customer not found');
    await expect(link(a, 'google_business')).rejects.toThrow('Hire Kirti');
    await hire(a, shop.businessId, 'google');
    expect(await link(a, 'google_business')).toEqual({ url: 'https://accounts.google.com/x' });
    expect(google.startAuth).toHaveBeenLastCalledWith(
      shop.businessId,
      { services: ['business'] },
      NO_DASHBOARD,
      'https://artha.example.com',
    );

    await expect(link(a, 'youtube')).rejects.toThrow('Hire Mira');
    await hire(a, shop.businessId, 'team');
    await link(a, 'youtube');
    expect(google.startAuth).toHaveBeenLastCalledWith(
      shop.businessId,
      { services: ['youtube'] },
      NO_DASHBOARD,
      'https://artha.example.com',
    );
    await link(a, 'instagram');
    expect(social.instagramConnectUrl).toHaveBeenCalledWith(shop.businessId, 'https://artha.example.com', NO_DASHBOARD);
  });

  it('lists the customer connections without any token', async () => {
    const shop = await customer(a, 'Shop');
    const at = new Date();
    integrationService.findAll.mockResolvedValueOnce([
      {
        id: 'g1',
        businessId: shop.businessId,
        type: 'google_business',
        name: 'G',
        status: 'connected',
        lastError: null,
        createdAt: at,
        config: { refreshToken: 'secret-g' },
      },
      {
        id: 'm1',
        businessId: shop.businessId,
        type: 'email_smtp',
        name: 'Mail',
        status: 'connected',
        lastError: null,
        createdAt: at,
      },
    ] as never);
    social.listAccounts.mockResolvedValueOnce([
      {
        id: 's1',
        platform: 'instagram',
        accountName: 'shop.ig',
        status: 'connected',
        accessToken: 'secret-ig',
        tokenExpiresAt: null,
        createdAt: at,
      },
    ]);
    await expect(insights.connections(b, shop.businessId)).rejects.toThrow('Customer not found');
    const res = await insights.connections(a, shop.businessId);
    expect(res.google.map(g => g.id)).toEqual(['g1']);
    expect(res.social).toEqual([expect.objectContaining({ id: 's1', platform: 'instagram', name: 'shop.ig' })]);
    expect(JSON.stringify(res)).not.toContain('secret');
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

  it('a correction is not money spent on hires, and a payment is a top-up', async () => {
    const entry = (type: string, reference: string, rupees: number, status = 'success') =>
      ds.getRepository(WalletTransaction).insert({
        businessId: a.businessId,
        type,
        status,
        amountPaise: rupees * 100,
        description: 'x',
        reference,
      } as never);
    await entry('adjustment', 'adj:1', 50_000);
    await entry('adjustment', 'adj:2', -45_000); // the first one was a typing mistake
    expect(await insights.overview(a.id, '7d')).toMatchObject({ spent: 0, credited: 5000 });

    await entry('recharge', 'order_1', 2000);
    await entry('recharge', 'order_2', 9000, 'pending');
    await entry('charge', 'workforce-hire:1', -1800);
    await entry('charge', 'workforce-renew:1', -600);
    await entry('adjustment', 'refund:workforce-renew:1', 600);
    await entry('charge', 'msg:s:1', -1);
    expect(await insights.overview(a.id, '7d')).toMatchObject({ spent: 1800, credited: 7000 });
  });

  it('finds a customer by the partner’s own id', async () => {
    await customer(a, 'Shop', 'padosi-agent-7');
    await customer(b, 'Shop B', 'padosi-agent-7');
    const found = await insights.listCustomers(a, { externalId: 'padosi-agent-7' });
    expect(found).toHaveLength(1);
    expect(found[0].partnerId).toBe(a.id);
  });
});

describe('partner money query on Postgres', () => {
  it('quotes camelCase columns (Postgres folds unquoted names to lowercase and fails)', async () => {
    const pg = new DataSource({ type: 'postgres', entities: [WalletTransaction] });
    // Builds the entity metadata without opening a connection.
    await (pg as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    const sql = partnerMoneyQuery(pg, 'b1', new Date()).getQuery();
    expect(sql).toContain('"t"."amountPaise"');
    expect(sql).toContain('"t"."businessId"');
    expect(sql).toContain('"t"."createdAt"');
    expect(sql).not.toMatch(/[^"]t\.amountPaise/);
  });

  it('quotes the call-minutes and lead-search columns too', async () => {
    const pg = new DataSource({ type: 'postgres', entities: [AiCall, WorkforceHire, WorkforceCustomer] });
    await (pg as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    const calls = pg
      .getRepository(AiCall)
      .createQueryBuilder('c')
      .select('COALESCE(SUM(c.durationSeconds), 0)', 'seconds')
      .where('c.businessId = :businessId AND c.createdAt >= :since')
      .getQuery();
    expect(calls).toContain('SUM("c"."durationSeconds")');
    expect(calls).toContain('"c"."businessId"');
    const hires = pg
      .getRepository(WorkforceHire)
      .createQueryBuilder('h')
      .where('h.stoppedAt IS NULL AND h.endsAt > :now')
      .andWhere('h.customerBusinessId IN (:...ids)', { ids: ['x'] })
      .getQuery();
    expect(hires).toContain('"h"."stoppedAt" IS NULL AND "h"."endsAt" > :now');
    expect(hires).toContain('"h"."customerBusinessId" IN');
  });
});
