import { DataSource, Repository } from 'typeorm';
import { BusinessService } from '../business/business.service';
import { AdvisorAlertService } from './advisor-alert.service';
import { Conversation, ConversationStatus } from './entities/conversation.entity';
import { SlaEvent, SlaEventType } from './entities/sla-event.entity';
import { SlaPolicy } from './entities/sla-policy.entity';
import { SlaTicket } from './entities/sla-ticket.entity';
import { SlaService } from './sla.service';

const MIN = 60_000;

describe('SLA tracking', () => {
  let ds: DataSource;
  let sla: SlaService;
  let policies: Repository<SlaPolicy>;
  let events: Repository<SlaEvent>;
  let tickets: Repository<SlaTicket>;
  let conversations: Repository<Conversation>;
  let suspended: string[];
  const alertSlaBreach = jest.fn().mockResolvedValue(undefined);
  const t0 = new Date(Date.now() - 30 * MIN);
  const at = (minutes: number) => new Date(t0.getTime() + minutes * MIN);

  const chat = (over: Partial<Conversation> = {}) =>
    conversations.save(
      conversations.create({
        businessId: 'A',
        sessionId: 'a1',
        chatId: '919800000001@c.us',
        chatName: 'Ravi',
        status: ConversationStatus.OPEN,
        ...over,
      }),
    );
  const types = async () => (await events.find({ order: { createdAt: 'ASC' } })).map(e => [e.type, e.actualMinutes]);

  beforeEach(async () => {
    alertSlaBreach.mockClear();
    suspended = [];
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SlaPolicy, SlaEvent, SlaTicket, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    policies = ds.getRepository(SlaPolicy);
    events = ds.getRepository(SlaEvent);
    tickets = ds.getRepository(SlaTicket);
    conversations = ds.getRepository(Conversation);
    const businesses = {
      getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'def' }),
      suspendedIds: () => Promise.resolve(suspended),
    } as unknown as BusinessService;
    sla = new SlaService(policies, events, tickets, conversations, businesses, {
      alertSlaBreach,
    } as unknown as AdvisorAlertService);
    await policies.save(
      policies.create({ businessId: 'A', name: 'Gold', firstResponseMinutes: 15, resolutionMinutes: 60 }),
    );
  });

  afterEach(() => ds.destroy());

  it('records a reply in time and a close in time, and starts a new ticket after a close', async () => {
    const c = await chat();
    await sla.onMessage(c, false, at(0));
    await sla.onMessage(c, false, at(1));
    await sla.onMessage(c, true, at(5));
    await sla.onMessage(c, true, at(6));
    await sla.onClosed(c, at(20));
    expect(await types()).toEqual([
      [SlaEventType.FIRST_RESPONSE_MET, 5],
      [SlaEventType.RESOLUTION_MET, 20],
    ]);
    const [ticket] = await tickets.find();
    expect(ticket).toMatchObject({ openKey: null, policyName: 'Gold', sessionId: 'a1' });

    await sla.onMessage(c, false, at(25));
    expect(await tickets.count()).toBe(2);
  });

  it('records a late reply and a late close as breached', async () => {
    const c = await chat();
    await sla.onMessage(c, false, at(-75));
    await sla.onMessage(c, true, at(-55));
    await sla.onClosed(c, at(25));
    expect(await types()).toEqual([
      [SlaEventType.FIRST_RESPONSE_BREACHED, 20],
      [SlaEventType.RESOLUTION_BREACHED, 100],
    ]);
  });

  it('alerts a breach once, then fills in the real minutes when the reply comes', async () => {
    const c = await chat();
    await sla.onMessage(c, false, at(0));
    expect(await sla.checkDue(at(10))).toBe(0);
    expect(await sla.checkDue(at(20))).toBe(1);
    expect(await sla.checkDue(at(21))).toBe(0);
    expect(alertSlaBreach).toHaveBeenCalledTimes(1);
    expect(alertSlaBreach).toHaveBeenCalledWith(
      'A',
      { conversationId: c.id, sessionId: 'a1', name: 'Ravi' },
      'Gold',
      'first response',
      5,
    );
    expect(await types()).toEqual([[SlaEventType.FIRST_RESPONSE_BREACHED, null]]);

    await sla.onMessage(c, true, at(25));
    expect(await types()).toEqual([[SlaEventType.FIRST_RESPONSE_BREACHED, 25]]);

    expect(await sla.checkDue(at(61))).toBe(1);
    await sla.onClosed(c, at(70));
    expect(await types()).toEqual([
      [SlaEventType.FIRST_RESPONSE_BREACHED, 25],
      [SlaEventType.RESOLUTION_BREACHED, 70],
    ]);
    expect(await sla.checkDue(at(200))).toBe(0);
  });

  it('two checks at once alert once', async () => {
    await sla.onMessage(await chat(), false, at(0));
    const results = await Promise.all([sla.checkDue(at(20)), sla.checkDue(at(20))]);
    expect(results.reduce((a, b) => a + b)).toBe(1);
    expect(alertSlaBreach).toHaveBeenCalledTimes(1);
  });

  it('two customer messages at the same moment open one ticket', async () => {
    const c = await chat();
    await Promise.all([sla.onMessage(c, false, at(0)), sla.onMessage(c, false, at(0))]);
    expect(await tickets.count()).toBe(1);
  });

  it('does not alert a deactivated business', async () => {
    await sla.onMessage(await chat(), false, at(0));
    suspended = ['A'];
    expect(await sla.checkDue(at(20))).toBe(0);
  });

  it.each([
    ['no policy', { businessId: 'B' }, at(0)],
    ['a group', { chatId: '1203@g.us' }, at(0)],
    ['a closed chat (a rating reply)', { status: ConversationStatus.CLOSED }, at(0)],
    ['history older than 2 hours', {}, new Date(Date.now() - 3 * 60 * MIN)],
  ])('opens no ticket for %s', async (_name, over, when) => {
    await sla.onMessage(await chat(over), false, when);
    expect(await tickets.count()).toBe(0);
  });

  it('ignores a disabled policy and takes the lowest priority first', async () => {
    await policies.update({ name: 'Gold' }, { enabled: false });
    await policies.save([
      policies.create({ businessId: 'A', name: 'Low', priority: 5, firstResponseMinutes: 30, resolutionMinutes: 90 }),
      policies.create({ businessId: 'A', name: 'Top', priority: 1, firstResponseMinutes: 10, resolutionMinutes: 40 }),
    ]);
    await sla.onMessage(await chat(), false, at(0));
    expect(await tickets.findOneByOrFail({})).toMatchObject({ policyName: 'Top', firstResponseMinutes: 10 });
  });

  it('keeps the minutes of a running ticket when the policy is edited', async () => {
    const c = await chat();
    await sla.onMessage(c, false, at(0));
    await policies.update({ name: 'Gold' }, { firstResponseMinutes: 1 });
    await sla.onMessage(c, true, at(10));
    expect(await types()).toEqual([[SlaEventType.FIRST_RESPONSE_MET, 10]]);
  });

  it("uses the platform admin's policy for the default business's chats", async () => {
    await policies.clear();
    await policies.save(
      policies.create({ businessId: '', name: 'Admin', firstResponseMinutes: 15, resolutionMinutes: 60 }),
    );
    await sla.onMessage(await chat({ businessId: 'def' }), false, at(0));
    expect(await tickets.findOneByOrFail({})).toMatchObject({ businessId: 'def', policyName: 'Admin' });
  });

  it('counts only measured events, and limits them to the numbers of the key', async () => {
    expect(await sla.getBreachStats('A')).toEqual({ total: 0, breaches: 0, met: 0, complianceRate: null });
    const c1 = await chat();
    const c2 = await chat({ sessionId: 'a2', chatId: '919800000002@c.us' });
    for (const c of [c1, c2]) await sla.onMessage(c, false, at(0));
    await sla.onMessage(c1, true, at(5));
    await sla.onMessage(c2, true, at(20));
    expect(await sla.getBreachStats('A')).toEqual({ total: 2, breaches: 1, met: 1, complianceRate: 50 });
    expect(await sla.getBreachStats('A', ['a1'])).toMatchObject({ total: 1, met: 1 });
    expect(await sla.getBreachStats('A', [])).toMatchObject({ total: 0 });
    expect(await sla.getEvents('A', {}, ['a2'])).toHaveLength(1);
    expect(await sla.getEvents('B')).toHaveLength(0);
  });
});
