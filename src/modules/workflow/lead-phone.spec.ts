import { DataSource, Repository } from 'typeorm';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import { Agent } from './entities/agent.entity';
import { Lead, LeadStatus } from './entities/lead.entity';
import { ActionType, type WorkflowAction } from './entities/workflow-definition.entity';
import { phoneOfChat } from './inbound-message-filter';
import { LeadService } from './lead.service';
import { WorkflowExecutor, type TriggerContext } from './workflow-executor.service';

const LID = '551234567890123@lid';

describe('phone numbers on leads', () => {
  let ds: DataSource;
  let leads: LeadService;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Lead, Agent, FollowupAttempt],
      synchronize: true,
    }).initialize();
    leads = new LeadService(ds.getRepository(Lead), ds.getRepository(Agent), ds.getRepository(FollowupAttempt));
  });
  afterEach(() => ds.destroy());

  const createLead = async (
    chatId: string,
    resolved: string | null,
    config: Record<string, unknown> = {},
    metadata = {},
  ) => {
    const engines = { get: () => ({ resolveContactPhone: () => Promise.resolve(resolved) }) };
    const executor = new WorkflowExecutor(
      {} as never,
      undefined,
      undefined,
      undefined,
      engines as never,
      undefined,
      leads,
    );
    const action = {
      type: ActionType.CREATE_LEAD,
      config: { customerPhone: '{{trigger.phone}}', mainService: 'insurance', ...config },
    } as unknown as WorkflowAction;
    type Run = (a: WorkflowAction, ctx: TriggerContext) => Promise<Record<string, unknown>>;
    return (executor as unknown as { runAction: Run }).runAction(action, {
      businessId: 'biz',
      sessionId: 's',
      chatId,
      metadata,
    });
  };
  const capture = (chatId: string, customerPhone?: string) =>
    leads.captureInboundLead({ businessId: 'biz', sessionId: 's', chatId, customerPhone });

  it('knows a phone chat from a privacy id and a social user', () => {
    expect(phoneOfChat('919876543210@c.us')).toBe('919876543210');
    expect(['ig:17841400000000000', 'fb:123456789', LID, '120363@g.us', '', undefined].map(phoneOfChat)).toEqual(
      Array(6).fill(''),
    );
  });

  it.each([LID, 'ig:17841400000000000'])(
    'updates the lead already captured from %s, without a number',
    async chatId => {
      await capture(chatId);
      await capture('ig:999999999'); // another lead without a phone must not be taken for this one
      await createLead(chatId, null);
      const all = await leads.listLeads('biz');
      expect(all).toHaveLength(2);
      expect(all.find(l => l.chatId === chatId)).toMatchObject({ customerPhone: '', mainService: 'insurance' });
    },
  );

  it('a test run or dry-run node neither creates nor changes a lead', async () => {
    const { lead } = await capture('919876543210@c.us', '919876543210');
    for (const result of [
      await createLead('919876543210@c.us', null, {}, { isTest: true }),
      await createLead('919800000000@c.us', null, { dryRun: true }),
    ]) {
      expect(result).toMatchObject({ leadCreated: true, simulated: true, branch: 'lead_created' });
    }
    expect(await leads.listLeads('biz')).toMatchObject([
      { id: lead.id, status: LeadStatus.NEW, mainService: 'general' },
    ]);
  });

  it('messages that arrive together make one lead', async () => {
    const chat = '919876543210@c.us';
    const [first, second] = await Promise.all([
      capture(chat, '919876543210'),
      leads.captureInboundLead({ businessId: 'biz', sessionId: 's2', chatId: chat, customerPhone: '919876543210' }),
      createLead(chat, null),
      capture('ig:1'),
      capture('ig:1'),
    ]);
    expect([first.created, second.created]).toEqual([true, false]);
    expect((await leads.listLeads('biz')).map(l => l.mainService).sort()).toEqual(['general', 'insurance']);
  });

  it('a lead another server process added in between is used, and two new leads of one chat are refused', async () => {
    const chat = '919876543210@c.us';
    const { lead } = await capture(chat, '919876543210');
    const repo = (leads as unknown as { leadRepo: Repository<Lead> }).leadRepo;
    jest.spyOn(repo, 'findOne').mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(await capture(chat, '919876543210')).toMatchObject({ created: false, lead: { id: lead.id } });

    await leads.updateLeadStatus(lead.id, LeadStatus.CONVERTED, 'biz');
    expect((await capture(chat, '919876543210')).created).toBe(true);
    await expect(leads.updateLeadStatus(lead.id, LeadStatus.NEW, 'biz')).rejects.toThrow('already has a new lead');
  });

  it('a failed lead write does not block the next one', async () => {
    const failed = leads.captureInboundLead({ businessId: 'biz', sessionId: 's', chatId: null as never });
    const next = capture('ig:2');
    await expect(failed).rejects.toThrow();
    await expect(next).resolves.toMatchObject({ created: true });
  });

  it('uses the real number when WhatsApp knows it', async () => {
    await capture(LID);
    await createLead(LID, '919876543210');
    expect(await leads.listLeads('biz')).toMatchObject([{ customerPhone: '919876543210', mainService: 'insurance' }]);
  });

  it('leaves a finished lead of the same chat alone', async () => {
    const { lead } = await capture(LID);
    await leads.updateLeadStatus(lead.id, LeadStatus.CONVERTED);
    await createLead(LID, null);
    expect((await leads.listLeads('biz')).map(l => l.status).sort()).toEqual(['converted', 'qualified']);
  });

  it.each([LeadStatus.CONVERTED, LeadStatus.LOST, LeadStatus.CONTACTED])(
    'a new enquiry from the same number leaves a %s lead alone and becomes a new lead',
    async status => {
      const { lead } = await capture('919876543210@c.us', '919876543210');
      await leads.updateLeadStatus(lead.id, status);
      await leads.createOrUpdateLead({
        businessId: 'biz',
        chatId: '919876543210@c.us',
        customerPhone: '919876543210',
        mainService: 'insurance',
        selectedService: 'buy_new',
        pincode: '',
        matchedAgent: { id: 'ag', name: 'Asha', phone: '919800000000' } as Agent,
      });
      const all = await leads.listLeads('biz');
      expect(all.map(l => l.status).sort()).toEqual([LeadStatus.ASSIGNED, status].sort());
      expect(all.find(l => l.id === lead.id)).toMatchObject({ status, mainService: 'general', matchedAgentId: null });
    },
  );

  it('repeating an enquiry within 10 minutes keeps a status a person already set', async () => {
    const enquiry = {
      businessId: 'biz',
      chatId: '919876543210@c.us',
      customerPhone: '919876543210',
      mainService: 'insurance',
      selectedService: 'buy_new',
      pincode: '',
      matchedAgent: { id: 'ag', name: 'Asha', phone: '919800000000' } as Agent,
    };
    const first = await leads.createOrUpdateLead(enquiry);
    await leads.updateLeadStatus(first.id, LeadStatus.CONVERTED);
    expect(await leads.createOrUpdateLead(enquiry)).toMatchObject({ id: first.id, status: LeadStatus.CONVERTED });
  });

  describe('a customer writes again (FUNC-05)', () => {
    const PHONE_CHAT = '919876543210@c.us';
    const write = (chatId: string) => capture(chatId, chatId === PHONE_CHAT ? '919876543210' : undefined);

    it.each(
      [PHONE_CHAT, LID, 'ig:17841400000000000'].flatMap(chat =>
        [LeadStatus.CONVERTED, LeadStatus.CLOSED, LeadStatus.LOST].map(status => [chat, status] as const),
      ),
    )('%s after a %s lead: one new lead, which the next messages reuse', async (chat, status) => {
      const { lead } = await write(chat);
      await ds.getRepository(Lead).update(lead.id, { customerName: 'Ravi', customerPhone: '919876543210' });
      await leads.updateLeadStatus(lead.id, status);
      const again = await Promise.all([write(chat), write(chat)]);
      expect(again.map(r => r.created)).toEqual([true, false]);
      expect(again[1].lead.id).toBe(again[0].lead.id);
      expect(again[0].lead).toMatchObject({
        status: LeadStatus.NEW,
        customerName: 'Ravi',
        customerPhone: '919876543210',
      });
      expect((await ds.getRepository(Lead).findOneByOrFail({ id: lead.id })).status).toBe(status);
    });

    it.each([
      LeadStatus.NEW,
      LeadStatus.QUALIFIED,
      LeadStatus.ASSIGNED,
      LeadStatus.UNASSIGNED,
      LeadStatus.CONTACTED,
      LeadStatus.IN_PROGRESS,
    ])('keeps a %s lead, also when a newer lead is finished', async status => {
      const { lead } = await write(PHONE_CHAT);
      await leads.updateLeadStatus(lead.id, status);
      const { id, ...copy } = await ds.getRepository(Lead).findOneByOrFail({ id: lead.id });
      const later = new Date(Date.now() + 60_000);
      await ds
        .getRepository(Lead)
        .save({ ...copy, leadNumber: 'LD-newer', status: LeadStatus.CONVERTED, createdAt: later });
      expect(await write(PHONE_CHAT)).toMatchObject({ created: false, lead: { id } });
    });

    it('is not linked to the open lead of another business', async () => {
      const { lead } = await write(PHONE_CHAT);
      await leads.updateLeadStatus(lead.id, LeadStatus.LOST);
      await leads.captureInboundLead({
        businessId: 'other',
        sessionId: 's',
        chatId: PHONE_CHAT,
        customerPhone: '919876543210',
      });
      expect((await write(PHONE_CHAT)).created).toBe(true);
    });
  });

  it('keeps a second lead for another number typed in the same phone chat', async () => {
    await capture('919876543210@c.us', '919876543210');
    await createLead('919876543210@c.us', null, { customerPhone: '919800000000' });
    expect((await leads.listLeads('biz')).map(l => l.customerPhone).sort()).toEqual(['919800000000', '919876543210']);
  });

  it('hides a privacy id saved earlier as a phone, and repairs it when the customer writes again', async () => {
    const { lead } = await capture(LID);
    await ds.getRepository(Lead).update(lead.id, { customerPhone: '551234567890123' });
    expect((await leads.listLeads('biz'))[0].customerPhone).toBe('');
    expect((await leads.updateLeadStatus(lead.id, LeadStatus.CONTACTED)).customerPhone).toBe('');
    await ds.getRepository(Lead).update(lead.id, { customerPhone: '551234567890123' });
    await capture(LID, '919876543210');
    expect((await ds.getRepository(Lead).findOneByOrFail({ id: lead.id })).customerPhone).toBe('919876543210');
  });
});
