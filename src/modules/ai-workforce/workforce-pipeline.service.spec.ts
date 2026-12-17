import { randomUUID } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { AiCall, AiCallOutcome, AiCallStatus } from '../ai-calling/entities/ai-call.entity';
import { DealService } from '../conversation/deal.service';
import { Deal, DealStage } from '../conversation/entities/deal.entity';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
  ThreadEntry,
} from '../sales-agent/entities/sales-agent.entity';
import { defaultConfig, SalesAgentService } from '../sales-agent/sales-agent.service';
import { SalesWriterService } from '../sales-agent/writer.service';
import { SocialPost } from '../social-automation/entities/social-automation.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { cleanPipeline } from './pipeline-rules';
import { WorkforcePipelineService } from './workforce-pipeline.service';

const HOUR = 3_600_000;
const DAY = 86_400_000;
// 10:00 UTC: outside the default quiet hours (21:00 to 09:00) of a UTC business.
const now = new Date('2026-12-02T10:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('WorkforcePipelineService', () => {
  let ds: DataSource;
  let service: WorkforcePipelineService;
  let config: SalesAgentConfig;
  const business = randomUUID();

  const sales = {
    getConfig: jest.fn(() => ds.getRepository(SalesAgentConfig).findOneOrFail({ where: { businessId: business } })),
    overview: jest.fn(() =>
      Promise.resolve({
        quietNow: false,
        channels: [
          { name: 'whatsapp', ready: true, dailyCap: 20 },
          { name: 'email', ready: true, dailyCap: 30 },
        ],
        outbox: { pending_review: 2 },
        needsHuman: 0,
      }),
    ),
    discover: jest.fn(() => Promise.resolve({ running: true })),
    discoverStatus: jest.fn((): unknown => null),
    availableChannels: jest.fn(() => ['whatsapp', 'email']),
  };
  const calling = {
    queueCall: jest.fn((businessId: string, input: { phone: string }) =>
      ds
        .getRepository(AiCall)
        .save({ businessId, agentId: randomUUID(), phone: `+${input.phone}`, status: AiCallStatus.QUEUED }),
    ),
    cancelCall: jest.fn((_b: string, id: string) =>
      ds.getRepository(AiCall).update(id, { status: AiCallStatus.CANCELED }),
    ),
  };
  const writer = {
    write: jest.fn(() => Promise.resolve(true)),
    systemPrompt: jest.fn(() => 'You are Arjun.'),
  };
  const ai = {
    complete: jest.fn(() => Promise.resolve({ content: 'Did the price sheet reach you?' })),
    getConfig: jest.fn(() => Promise.resolve({ enabled: false })),
    updateConfig: jest.fn(() => Promise.resolve({ enabled: true })),
  };
  const dealRows = new Map<string, { id: string; stage: string }>();
  const deals = {
    create: jest.fn((_b: string, dto: { stage: string }) => {
      const deal = { id: randomUUID(), stage: dto.stage };
      dealRows.set(deal.id, deal);
      return Promise.resolve(deal);
    }),
    findOne: jest.fn((id: string) => Promise.resolve(dealRows.get(id))),
    update: jest.fn((id: string, _b: string, dto: { stage: string }) => {
      dealRows.get(id)!.stage = dto.stage;
      return Promise.resolve(dealRows.get(id));
    }),
  };
  const services = new Map<unknown, unknown>([
    [SalesAgentService, sales],
    [AiCallingService, calling],
    [SalesWriterService, writer],
    [AiService, ai],
    [DealService, deals],
  ]);
  const moduleRef = {
    get: (cls: unknown) => {
      if (!services.has(cls)) throw new Error('not in this build');
      return services.get(cls);
    },
  };

  const settings = (over: Record<string, unknown> = {}) =>
    cleanPipeline({ enabled: true, queries: ['dentist'], locations: ['Surat'], ...over });
  const run = (over: Record<string, unknown> = {}, at = now) => service.run(sales as never, config, settings(over), at);

  const prospect = (over: Partial<SalesProspect> = {}) =>
    ds.getRepository(SalesProspect).save({
      businessId: business,
      name: 'Asha',
      companyName: 'Asha Dental',
      phone: `9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
      email: 'asha@dental.in',
      channel: 'whatsapp',
      status: 'contacted',
      ...over,
    } as SalesProspect);
  const sent = (p: SalesProspect, at: Date, channel: 'whatsapp' | 'email' = 'whatsapp') =>
    ds.getRepository(SalesOutboxItem).save({
      businessId: business,
      prospectId: p.id,
      channel,
      body: 'hello',
      status: 'sent',
      sendAt: at,
      sentAt: at,
    } as SalesOutboxItem);
  const pending = (p: SalesProspect) =>
    ds.getRepository(SalesOutboxItem).save({
      businessId: business,
      prospectId: p.id,
      channel: 'whatsapp',
      body: 'follow up',
      status: 'approved',
      sendAt: new Date(now.getTime() + DAY),
    } as SalesOutboxItem);
  const conversation = (p: SalesProspect, thread: ThreadEntry[], over: Partial<SalesConversation> = {}) =>
    ds.getRepository(SalesConversation).save({
      businessId: business,
      prospectId: p.id,
      channel: 'whatsapp',
      thread,
      intent: 'interested',
      stage: 'engaged',
      status: 'open',
      ...over,
    } as SalesConversation);
  const said = (from: 'agent' | 'prospect', at: Date, text = 'hi'): ThreadEntry => ({
    from,
    text,
    at: at.toISOString(),
  });
  const call = (p: SalesProspect, over: Partial<AiCall> = {}) =>
    ds.getRepository(AiCall).save({
      businessId: business,
      agentId: randomUUID(),
      phone: `+${p.phone}`,
      status: AiCallStatus.COMPLETED,
      ...over,
    } as AiCall);
  const hire = (agentId: string, customer = business, extra: Partial<WorkforceHire> = {}) =>
    ds.getRepository(WorkforceHire).save({
      id: randomUUID(),
      partnerId: null,
      customerBusinessId: customer,
      agentId,
      keyPrefix: 'owa_x',
      days: 30,
      startsAt: ago(DAY),
      endsAt: new Date(Date.now() + 29 * DAY),
      stoppedAt: null,
      source: 'purchase',
      ...extra,
    } as WorkforceHire);
  const reload = (p: SalesProspect) => ds.getRepository(SalesProspect).findOneOrFail({ where: { id: p.id } });

  beforeEach(async () => {
    jest.clearAllMocks();
    dealRows.clear();
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        WorkforcePartner,
        WorkforceCustomer,
        WorkforceHire,
        SalesAgentConfig,
        SalesCompany,
        SalesProspect,
        SalesOutboxItem,
        SalesConversation,
        SalesActivity,
        AiCall,
        SocialPost,
        Session,
        Deal,
        FollowupAttempt,
      ],
      synchronize: true,
    });
    await ds.initialize();
    service = new WorkforcePipelineService(
      ds.getRepository(WorkforceHire),
      ds.getRepository(WorkforceCustomer),
      ds,
      moduleRef as never,
    );
    config = await ds.getRepository(SalesAgentConfig).save({
      ...defaultConfig(business),
      enabled: true,
      whatsapp: { ...defaultConfig(business).whatsapp!, enabled: true, sessionId: 'main' },
      email: { ...defaultConfig(business).email!, enabled: true, integrationId: randomUUID() },
      schedule: { heartbeatMinutes: 15, quietStart: '21:00', quietEnd: '09:00', timezone: 'UTC' },
    } as SalesAgentConfig);
  });

  afterEach(() => ds.destroy());

  describe('daily search', () => {
    it("starts today's search once, within the hire's daily allowance", async () => {
      await hire('sales', business, { limits: { dailyLeads: 10 } });
      const done = await run({ leadsPerDay: 50 });
      expect(sales.discover).toHaveBeenCalledWith(business, {
        source: 'all',
        expand: true,
        phoneOnly: true,
        query: 'dentist',
        location: 'Surat',
        limit: 10,
      });
      expect(done.search).toBe('dentist in Surat');

      const saved = cleanPipeline(null, (await sales.getConfig()).pipeline);
      expect(saved.lastDiscoveryDay).toBe('2026-12-02');
      await service.run(sales as never, config, { ...settings(), lastDiscoveryDay: saved.lastDiscoveryDay }, now);
      expect(sales.discover).toHaveBeenCalledTimes(1);
    });

    it('tries again on the next pass when the search could not start', async () => {
      sales.discover.mockRejectedValueOnce(new Error('A search is already running'));
      await run();
      expect(cleanPipeline(null, (await sales.getConfig()).pipeline).lastDiscoveryDay).toBe('');
    });

    it('does nothing for a partner customer whose sales hire ended', async () => {
      await hire('sales', business, { stoppedAt: ago(HOUR) });
      await run();
      expect(sales.discover).not.toHaveBeenCalled();
    });
  });

  describe('hand-offs', () => {
    it('rings a lead that ignored WhatsApp for the set hours, once', async () => {
      const silent = await prospect();
      await sent(silent, ago(30 * HOUR));
      const fresh = await prospect();
      await sent(fresh, ago(2 * HOUR));

      expect((await run()).calls).toBe(1);
      expect(calling.queueCall).toHaveBeenCalledTimes(1);
      expect(calling.queueCall.mock.calls[0][1]).toMatchObject({ phone: silent.phone, name: 'Asha' });
      expect((await run()).calls).toBe(0);
    });

    it('does not ring without the calling agent hired, or during quiet hours', async () => {
      const silent = await prospect();
      await sent(silent, ago(30 * HOUR));
      await hire('sales');
      expect((await run()).calls).toBe(0);
      await hire('calling');
      expect((await run({}, new Date('2026-12-02T22:00:00Z'))).calls).toBe(0);
      expect((await run()).calls).toBe(1);
    });

    it('moves a lead to email once its WhatsApp sequence ended unanswered', async () => {
      const done = await prospect();
      await sent(done, ago(3 * DAY));
      await call(done, { outcome: AiCallOutcome.NO_CONVERSATION });
      const waiting = await prospect();
      await sent(waiting, ago(3 * DAY));
      await pending(waiting);

      expect((await run()).emails).toBe(1);
      expect(writer.write).toHaveBeenCalledTimes(1);
      expect(writer.write.mock.calls[0]).toEqual([config, expect.objectContaining({ id: done.id }), 'email']);
    });

    it('stops a lead on every channel when a call ends in a no', async () => {
      const p = await prospect();
      await sent(p, ago(3 * DAY));
      const queued = await pending(p);
      await call(p, { outcome: AiCallOutcome.NOT_INTERESTED });

      const done = await run();
      expect(done).toMatchObject({ stopped: 1, emails: 0, calls: 0 });
      expect((await reload(p)).status).toBe('lost');
      expect((await ds.getRepository(SalesOutboxItem).findOneOrFail({ where: { id: queued.id } })).status).toBe(
        'cancelled',
      );
    });

    it('writes a follow-up to a hot lead that went quiet, held for approval', async () => {
      const p = await prospect({ status: 'replied' });
      await conversation(p, [said('prospect', ago(3 * DAY), 'send me the price'), said('agent', ago(2 * DAY))]);

      expect((await run()).followUps).toBe(1);
      const row = await ds.getRepository(SalesOutboxItem).findOneOrFail({ where: { prospectId: p.id } });
      expect(row).toMatchObject({ kind: 'reply', status: 'pending_review', body: 'Did the price sheet reach you?' });
      // The queued message is now pending, so the next pass writes nothing more.
      expect((await run()).followUps).toBe(0);
    });
  });

  it("never writes over a lead's own no, and takes a no on a call for every lead with that number", async () => {
    const refused = await prospect({ status: 'opted_out' });
    await service.stopLead(business, refused.id);
    expect((await reload(refused)).status).toBe('opted_out');

    const called = await prospect({ phone: '919811111111', email: 'one@x.in' });
    const twin = await prospect({ phone: '919811111111', email: 'two@x.in', status: 'queued' });
    const waiting = await pending(twin);
    await call(called, { outcome: AiCallOutcome.DO_NOT_CALL });
    await run();
    expect((await reload(twin)).status).toBe('opted_out');
    expect((await ds.getRepository(SalesOutboxItem).findOneByOrFail({ id: waiting.id })).status).toBe('cancelled');
  });

  it('drops a follow-up when the lead wrote while the AI was writing it', async () => {
    const p = await prospect({ status: 'replied' });
    await conversation(p, [said('prospect', ago(3 * DAY)), said('agent', ago(2 * DAY))]);
    ai.complete.mockImplementationOnce(async () => {
      await ds.getRepository(SalesProspect).update(p.id, { status: 'opted_out' });
      return { content: 'Did the price sheet reach you?' };
    });
    expect((await run()).followUps).toBe(0);
    expect(await ds.getRepository(SalesOutboxItem).count()).toBe(0);
  });

  describe('each agent on its own', () => {
    const saved = async () => cleanPipeline(null, (await sales.getConfig()).pipeline);

    it('keeps the other agents working when one of them fails', async () => {
      const toEmail = await prospect();
      await sent(toEmail, ago(3 * DAY));
      await call(toEmail, { outcome: AiCallOutcome.NO_CONVERSATION });
      const quiet = await prospect({ status: 'replied' });
      await conversation(quiet, [said('prospect', ago(3 * DAY), 'send me the price'), said('agent', ago(2 * DAY))]);
      writer.write.mockRejectedValueOnce(new Error('mail server down'));

      const done = await run();
      expect(done).toMatchObject({ emails: 0, followUps: 1, deals: 1 });
      expect(sales.discover).toHaveBeenCalled();
    });

    it('skips a switched-off agent and runs the rest', async () => {
      const silent = await prospect();
      await sent(silent, ago(30 * HOUR));
      await service.setAgent(business, 'calling', false);
      await service.setAgent(business, 'sales', false);
      expect((await saved()).paused).toEqual(['sales', 'calling']);

      const done = await run({ paused: (await saved()).paused });
      expect(done.calls).toBe(0);
      expect(sales.discover).not.toHaveBeenCalled();
      const view = await service.overview(business);
      expect(view.agents.find(a => a.id === 'calling')).toMatchObject({
        on: false,
        state: 'off',
        note: 'Switched off: makes no calls',
      });
      expect(view.agents.find(a => a.id === 'whatsapp')).toMatchObject({ on: true });

      await service.setAgent(business, 'calling', true);
      expect((await saved()).paused).toEqual(['sales']);
    });

    it('switches a channel off, and on only once it is connected', async () => {
      await service.setAgent(business, 'email', false);
      expect((await sales.getConfig()).email.enabled).toBe(false);
      await ds.getRepository(SalesAgentConfig).update(config.id, { whatsapp: { ...config.whatsapp, sessionId: '' } });
      await expect(service.setAgent(business, 'whatsapp', true)).rejects.toThrow('Connect a WhatsApp number first');
      await expect(service.setAgent(business, 'social', false)).rejects.toThrow('no on/off switch');
    });

    it('switches Saarthi alone through the WhatsApp auto-reply', async () => {
      await hire('whatsapp');
      await service.setAgent(business, 'whatsapp', true);
      expect(ai.updateConfig).toHaveBeenCalledWith(business, { enabled: true });
    });

    it("runs Arjun's search on demand with the saved query by default", async () => {
      await service.updateSettings(business, { queries: ['gym'], locations: ['Pune'] });
      await service.searchNow(business, {});
      expect(sales.discover).toHaveBeenCalledWith(business, {
        source: 'all',
        expand: true,
        phoneOnly: true,
        query: 'gym',
        location: 'Pune',
        limit: 25,
      });
      await service.searchNow(business, {
        query: 'agent',
        source: 'google',
        radiusKm: 25,
        grid: true,
        cellKm: 3,
        expand: false,
        areas: [' Vesu ', ''],
        pincodes: ['395007'],
      });
      expect(sales.discover).toHaveBeenLastCalledWith(business, {
        query: 'agent',
        location: 'Pune',
        source: 'google',
        radiusKm: 25,
        grid: true,
        cellKm: 3,
        expand: false,
        phoneOnly: true,
        areas: ['395007', 'Vesu'],
        limit: 25,
      });
      await hire('whatsapp');
      await expect(service.searchNow(business, { query: 'cafe' })).rejects.toThrow('Hire the sales agent');
    });
  });

  describe('when something fails', () => {
    const saved = async () => cleanPipeline(null, (await sales.getConfig()).pipeline);
    const enable = (id: string) => ds.getRepository(SalesAgentConfig).update(id, { pipeline: { ...settings() } });
    const silentLead = async () => {
      const p = await prospect();
      await sent(p, ago(30 * HOUR));
      return p;
    };

    it('shows the owner a failed step in plain words, and clears it once it works', async () => {
      await silentLead();
      await enable(config.id);
      calling.queueCall.mockRejectedValueOnce(new Error('Twilio 20003: auth token abc123 rejected'));

      await run();
      const failed = await saved();
      expect(failed.problems.calling?.text).toBe('A service it needs did not answer');
      const view = await service.overview(business, now);
      expect(view.agents.find(a => a.id === 'calling')?.state).toBe('blocked');
      const alert = view.alerts.find(a => a.text.startsWith('Calls:'));
      expect(alert?.text).toContain('tries again by itself');
      expect(JSON.stringify(view.alerts)).not.toContain('abc123');

      expect((await run()).calls).toBe(1);
      expect((await saved()).problems.calling).toBeUndefined();
    });

    it('skips one bad lead and keeps working the others', async () => {
      for (let i = 0; i < 2; i++) {
        const p = await prospect({ status: 'replied' });
        await conversation(p, [said('prospect', ago(HOUR), 'what is the price?')]);
      }
      deals.create.mockRejectedValueOnce(new Error('duplicate deal'));

      expect((await run()).deals).toBe(1);
      expect((await saved()).problems.crm).toBeUndefined();
    });

    it('records a pass that broke as a whole and still books the run', async () => {
      jest.spyOn(service as never, 'snapshot').mockRejectedValueOnce(new Error('database gone') as never);
      await run();
      const after = await saved();
      expect(after.problems.engine?.text).toBe('A service it needs did not answer');
      expect(after.lastRunAt).toBe(now.toISOString());
      await run();
      expect((await saved()).problems.engine).toBeUndefined();
    });

    it('waits for a search that is still going instead of failing', async () => {
      sales.discoverStatus.mockReturnValueOnce({ running: true });
      await run();
      expect(sales.discover).not.toHaveBeenCalled();
      expect((await saved()).problems.search).toBeUndefined();
    });

    it('tells the owner when the autopilot stopped running', async () => {
      await ds
        .getRepository(SalesAgentConfig)
        .update(config.id, { pipeline: { ...settings(), lastRunAt: ago(3 * HOUR).toISOString() } });
      const view = await service.overview(business, now);
      expect(view.alerts.some(a => a.level === 'error' && a.text.startsWith('Autopilot has not run for 3 h'))).toBe(
        true,
      );
    });

    it('a pass that hangs holds back only its own business, and starts again after an hour', async () => {
      const other = await ds.getRepository(SalesAgentConfig).save({
        ...defaultConfig(randomUUID()),
        enabled: true,
      } as SalesAgentConfig);
      await enable(config.id);
      await enable(other.id);
      const runs: string[] = [];
      jest.spyOn(service, 'run').mockImplementation((_s, c) => {
        runs.push(c.businessId);
        return c.id === config.id ? new Promise(() => undefined) : Promise.resolve({} as never);
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const first = service.tick(now);
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        await first;
        await service.tick(now);
        expect(runs.filter(b => b === business)).toHaveLength(1);
        const later = service.tick(new Date(now.getTime() + HOUR));
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        await later;
      } finally {
        jest.useRealTimers();
      }
      expect(runs.filter(b => b === business)).toHaveLength(2);
      expect(runs.filter(b => b === other.businessId)).toHaveLength(3);
    });
  });

  describe('CRM', () => {
    it('stops outreach to a lead whose deal the owner won, and lets a follow-up rule and us not nudge together', async () => {
      const quiet = [said('prospect', ago(3 * DAY), 'send me the price'), said('agent', ago(2 * DAY))];
      const deal = await ds.getRepository(Deal).save({
        businessId: business,
        title: 'Asha',
        contactName: 'Asha',
        contactPhone: '91',
        stage: DealStage.QUALIFIED,
      });
      const p = await prospect({ status: 'replied', dealId: deal.id });
      await conversation(p, quiet);
      await ds.getRepository(FollowupAttempt).save({
        businessId: business,
        ruleId: randomUUID(),
        conversationId: randomUUID(),
        sessionId: 'main',
        chatId: `${p.phone}@c.us`,
        sentAt: ago(HOUR),
      });
      expect((await run()).followUps).toBe(0); // the rule wrote an hour ago
      expect((await run({}, new Date(now.getTime() + DAY))).followUps).toBe(1);

      const outbox = ds.getRepository(SalesOutboxItem);
      const answer = await outbox.save({ ...(await pending(p)), inReplyTo: 'w1' });
      await ds.getRepository(Deal).update(deal.id, { stage: DealStage.WON });
      await run();
      const rows = await outbox.find({ where: { prospectId: p.id } });
      expect(rows.map(r => [r.id === answer.id, r.status]).sort()).toEqual([
        [false, 'cancelled'],
        [true, 'approved'],
      ]);
      await outbox.delete({ prospectId: p.id });
      expect((await run({}, new Date(now.getTime() + 2 * DAY))).followUps).toBe(0);
      expect((await reload(p)).status).toBe('replied'); // a customer, not a refusal
    });
    it('opens one deal for a hot lead and closes it when the lead says no', async () => {
      const p = await prospect({ status: 'replied' });
      await conversation(p, [said('agent', ago(2 * DAY)), said('prospect', ago(DAY), 'yes, interested')]);

      expect((await run()).deals).toBe(1);
      const dealId = (await reload(p)).dealId!;
      expect(deals.create.mock.calls[0][1]).toMatchObject({ contactPhone: p.phone, stage: 'qualified' });
      expect((await run()).deals).toBe(0);
      expect(deals.create).toHaveBeenCalledTimes(1);

      await ds.getRepository(SalesProspect).update(p.id, { status: 'lost' });
      await run();
      expect(dealRows.get(dealId)!.stage).toBe('lost');
    });
  });

  describe('overview', () => {
    it('rates every lead and says what happens next', async () => {
      const company = await ds.getRepository(SalesCompany).save({
        businessId: business,
        name: 'Asha Dental',
        industry: 'Dentist',
        signals: [] as SalesCompany['signals'],
      });
      const hot = await prospect({ status: 'replied', companyId: company.id });
      await conversation(hot, [said('agent', ago(2 * DAY)), said('prospect', ago(HOUR), 'yes, interested')]);
      const cold = await prospect();
      await sent(cold, ago(2 * HOUR));
      const gone = await prospect({ status: 'opted_out' });
      await ds.getRepository(SalesAgentConfig).update(config.id, { pipeline: { ...settings() } });

      const view = await service.overview(business, now);
      expect(view.autopilot).toBe(true);
      expect(view.temperature).toEqual({ hot: 1, warm: 0, cold: 1 });
      expect(view.funnel).toMatchObject({ found: 3, reached: 1, replied: 1, hot: 1, stopped: 1 });
      expect(view.today).toMatchObject({ whatsapp: 1, replies: 1 });
      expect(view.categories[0]).toMatchObject({ name: 'Dentist', hot: 1 });
      expect(view.leads.map(l => l.id)).toEqual([hot.id, cold.id, gone.id]);
      expect(view.leads[0]).toMatchObject({ temperature: 'hot', stage: 'qualified', category: 'Dentist' });
      expect(view.leads[1].next).toMatchObject({ action: 'AI call', at: new Date(now.getTime() + 22 * HOUR) });
      expect(view.leads[2]).toMatchObject({ stage: 'stopped', next: null });
      expect(view.alerts.map(a => a.text)).toContain('2 messages are waiting for approval.');
      expect(view.agents.map(a => a.id)).toEqual(['sales', 'whatsapp', 'email', 'calling', 'social', 'crm']);
    });

    it('a connected number that is switched off is "off", not "no number connected"', async () => {
      await service.setAgent(business, 'whatsapp', false);
      const view = await service.overview(business, now);
      expect(view.alerts.map(a => a.text)).not.toContain('No WhatsApp number is connected.');
      expect(view.agents.find(a => a.id === 'whatsapp')).toMatchObject({
        state: 'off',
        note: 'Switched off: sends nothing',
      });
    });

    it('links a connected number to the sales sender when the config has none', async () => {
      await ds
        .getRepository(SalesAgentConfig)
        .update(config.id, { whatsapp: { ...config.whatsapp, sessionId: '', enabled: false } });
      const session = await ds
        .getRepository(Session)
        .save({ name: 'shop', businessId: business, status: SessionStatus.READY } as Session);

      const view = await service.overview(business, now);

      expect(view.alerts.map(a => a.text)).not.toContain('No WhatsApp number is connected.');
      expect(view.agents.find(a => a.id === 'whatsapp')).not.toMatchObject({ state: 'blocked' });
      const saved = await ds.getRepository(SalesAgentConfig).findOneByOrFail({ id: config.id });
      expect(saved.whatsapp.sessionId).toBe(session.id);
      expect(saved.whatsapp.enabled).toBe(true); // first link turns Saarthi on
    });

    it("shows each agent's work: Arjun's exact searches with live progress, messages and calls", async () => {
      await ds.getRepository(SalesActivity).save({
        businessId: business,
        type: 'discover',
        details: {
          query: 'dentist in Surat',
          business: 'Dentist',
          place: 'Surat',
          radiusKm: 10,
          sources: [
            { source: 'osm', found: 12, added: 9 },
            { source: 'web', found: 0, added: 0, error: 'no key' },
          ],
          found: 12,
          added: 9,
          running: false,
        },
      });
      sales.discoverStatus.mockReturnValueOnce({
        running: true,
        progress: 'osm: area 1/1, word 1/1 "gym", cell 2/4',
        found: 5,
        added: 3,
        startedAt: now.toISOString(),
      });
      const p = await prospect({ name: 'Asha Dental' });
      await sent(p, ago(HOUR));
      await call(p, { status: AiCallStatus.COMPLETED, outcome: AiCallOutcome.INTERESTED, summary: 'Wants a quote' });
      await ds.getRepository(SalesAgentConfig).update(config.id, { pipeline: { ...settings() } });

      const view = await service.overview(business, now);
      expect(view.work.sales.live).toMatchObject({ progress: expect.stringContaining('cell 2/4') as string, added: 3 });
      expect(view.work.sales.searches[0]).toMatchObject({
        query: 'dentist in Surat',
        place: 'Surat',
        radiusKm: 10,
        found: 12,
        added: 9,
        sources: [
          { source: 'osm', found: 12, added: 9, failed: false },
          { source: 'web', found: 0, added: 0, failed: true },
        ],
      });
      expect(JSON.stringify(view.work)).not.toContain('no key'); // provider errors stay inside
      expect(view.work.whatsapp[0]).toMatchObject({ to: 'Asha Dental', kind: 'first message', status: 'sent' });
      expect(view.work.calling[0]).toMatchObject({
        to: 'Asha Dental',
        outcome: 'interested',
        summary: 'Wants a quote',
      });
      expect(view.plan).toMatchObject({ queries: ['dentist'], locations: ['Surat'] });
    });

    it('Saarthi alone answers chats and never hears about Arjun', async () => {
      await hire('whatsapp');
      let view = await service.overview(business, now);
      const saarthi = () => view.agents.find(a => a.id === 'whatsapp');
      const errors = () => view.alerts.filter(a => a.level === 'error').map(a => a.text);
      expect(errors()).toEqual(['No WhatsApp number is connected.']); // nothing about Arjun
      expect(saarthi()).toMatchObject({ hired: true, state: 'blocked', note: 'WhatsApp number not connected' });
      expect(view.agents.find(a => a.id === 'sales')).toMatchObject({ hired: false });

      await ds
        .getRepository(Session)
        .save({ name: 'shop', businessId: business, status: SessionStatus.READY } as Session);
      ai.getConfig.mockResolvedValue({ enabled: true });
      view = await service.overview(business, now);
      expect(errors()).toEqual([]);
      expect(saarthi()).toMatchObject({ state: 'working', note: 'Answers your WhatsApp chats' });
      ai.getConfig.mockResolvedValue({ enabled: false });
    });

    it('never shows a customer the error text of the calling provider', async () => {
      const p = await prospect();
      await call(p, { status: AiCallStatus.QUEUED, error: 'Waiting: Twilio refused the account (AC123 suspended)' });
      const view = await service.overview(business, now);
      const shown = JSON.stringify([view.alerts, view.agents]);
      expect(shown).not.toContain('Twilio');
      expect(shown).not.toContain('AC123');
      expect(view.agents.find(a => a.id === 'calling')).toMatchObject({ state: 'blocked' });
    });
  });

  describe('actions', () => {
    it('refuses to switch on with nothing to look for', async () => {
      await expect(service.updateSettings(business, { enabled: true })).rejects.toThrow('at least one');
      const saved = await service.updateSettings(business, { enabled: true, queries: ['gym'] });
      expect(saved).toMatchObject({ enabled: true, queries: ['gym'] });
      expect((await sales.getConfig()).pipeline).toMatchObject({ enabled: true, queries: ['gym'] });
    });

    it('switching autopilot on forgets the old run time, so no stale "has not run" warning', async () => {
      const old = new Date(now.getTime() - 9 * HOUR).toISOString();
      await ds
        .getRepository(SalesAgentConfig)
        .update(config.id, { pipeline: { ...settings({ enabled: false, queries: ['gym'] }), lastRunAt: old } });

      await service.updateSettings(business, { enabled: true, queries: ['gym'] });

      const saved = await ds.getRepository(SalesAgentConfig).findOneByOrFail({ id: config.id });
      expect(saved.pipeline?.lastRunAt).toBe('');
      const view = await service.overview(business, now);
      expect(view.alerts.some(a => a.text.includes('has not run'))).toBe(false);
    });

    it('stops a lead by hand: messages, queued call and deal', async () => {
      const p = await prospect({ dealId: 'deal-1' });
      dealRows.set('deal-1', { id: 'deal-1', stage: 'qualified' });
      const queued = await pending(p);
      const ringing = await call(p, { status: AiCallStatus.QUEUED });

      await service.stopLead(business, p.id);
      expect((await reload(p)).status).toBe('lost');
      expect((await ds.getRepository(SalesOutboxItem).findOneOrFail({ where: { id: queued.id } })).status).toBe(
        'cancelled',
      );
      expect(calling.cancelCall).toHaveBeenCalledWith(business, ringing.id);
      expect(dealRows.get('deal-1')!.stage).toBe('lost');
      await expect(service.stopLead(randomUUID(), p.id)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("keeps one partner out of another partner's customer", async () => {
      const mine = await ds
        .getRepository(WorkforcePartner)
        .save({ businessId: randomUUID(), name: 'A' } as WorkforcePartner);
      const other = await ds
        .getRepository(WorkforcePartner)
        .save({ businessId: randomUUID(), name: 'B' } as WorkforcePartner);
      await ds
        .getRepository(WorkforceCustomer)
        .save({ businessId: business, partnerId: mine.id, name: 'C' } as WorkforceCustomer);

      await expect(service.partnerOverview(other, business)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.partnerStopLead(other, business, randomUUID())).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.partnerUpdateSettings(other, business, {})).rejects.toBeInstanceOf(NotFoundException);
      expect((await service.partnerOverview(mine, business)).totalLeads).toBe(0);
    });
  });
});
