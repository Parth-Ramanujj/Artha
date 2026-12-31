import { DataSource } from 'typeorm';
import { AssistantLink } from './entities/customer-care.entity';
import { AssistantService } from './assistant.service';
import { takeAiUse } from '../../common/utils/ai-daily-limit';

describe('public assistant', () => {
  let ds: DataSource;
  let suspended: string[];
  let planEnded = false;
  let ai: { complete: jest.Mock; retrieveRelevantKnowledge: jest.Mock };
  let calling: Record<'getAgent' | 'createTestCall' | 'getPublicUrl' | 'isDoNotCall', jest.Mock>;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [AssistantLink], synchronize: true });
    await ds.initialize();
    suspended = [];
    ai = {
      complete: jest.fn(() => new Promise(resolve => setTimeout(() => resolve({ content: 'ok' }), 20))),
      retrieveRelevantKnowledge: jest.fn(() => Promise.resolve('')),
    };
    calling = {
      getAgent: jest.fn(() => Promise.resolve({ id: 'a', companyName: 'Artha' })),
      createTestCall: jest.fn(() => Promise.resolve({ id: 'call-1' })),
      getPublicUrl: jest.fn(() => Promise.resolve('https://a.test')),
      isDoNotCall: jest.fn(() => Promise.resolve(false)),
    };
    tags = [];
    sendText = jest.fn(() => Promise.resolve({}));
  });
  afterEach(() => ds.destroy());

  const link = (businessId: string) =>
    ds.getRepository(AssistantLink).save({
      token: `t-${businessId}`,
      businessId,
      sessionId: 's',
      chatId: 'c',
      phone: null,
      transcript: [],
      expiresAt: new Date(Date.now() + 60_000),
    });

  let tags: string[];
  let sendText: jest.Mock;
  let onMessage: (ctx: unknown) => Promise<unknown>;

  function service(): AssistantService {
    const none = { findOne: () => Promise.resolve(null), find: () => Promise.resolve([]) };
    const hooks = {
      register: (_: string, __: string, fn: typeof onMessage) => ((onMessage = fn), 'h'),
      unregister: jest.fn(),
    };
    const offers = [{ businessId: 'b', assistant: { enabled: true, message: 'Ask me', cooldownHours: 1 } }];
    const settings = { ownerName: 'Ramesh', assistant: { voiceGreeting: 'hi' }, missedCall: { voiceAgentId: '' } };
    return new AssistantService(
      ds.getRepository(AssistantLink),
      { find: () => Promise.resolve(offers) } as never,
      { findOne: () => Promise.resolve({ id: 's', businessId: 'b' }) } as never,
      none as never,
      { findOne: () => Promise.resolve({ tags }) } as never,
      none as never,
      none as never,
      hooks as never,
      { get: () => ({}) } as never,
      ai as never,
      calling as never,
      { sendText } as never,
      { getSettings: () => Promise.resolve(settings) } as never,
      { tokens: { issue: () => 'token' } } as never,
      { suspendedIds: () => Promise.resolve(suspended) } as never,
      { planEnded: () => Promise.resolve(planEnded) } as never,
    );
  }

  it('offers the assistant on a message, but never to someone who writes STOP or opted out', async () => {
    const assistant = service();
    assistant.onModuleInit();
    await assistant.refresh();
    const receive = async (body: string, chatId: string) => {
      const data = {
        id: chatId,
        chatId,
        from: chatId,
        body,
        type: 'text',
        kind: 'individual',
        fromMe: false,
        timestamp: Date.now() / 1000,
      };
      await onMessage({ sessionId: 's', data });
      await new Promise(resolve => setTimeout(resolve, 30));
    };
    await receive('STOP', '919876543210@c.us');
    await receive('please stop messaging me', '919876543210@c.us');
    tags = ['dnd'];
    await receive('hello', '1234567890123@lid'); // a hidden number is known by its chat only
    tags = [];
    calling.isDoNotCall.mockResolvedValue(true);
    await receive('hello', '919876543210@c.us');
    expect(sendText).not.toHaveBeenCalled();
    calling.isDoNotCall.mockResolvedValue(false);
    await receive('hello', '919876543210@c.us');
    expect(sendText).toHaveBeenCalledTimes(1);
    assistant.onModuleDestroy();
  });

  it('tells the assistant nothing a stranger with the link should not learn, and the link lasts a day', async () => {
    await ds.getRepository(AssistantLink).save({
      token: 't-private',
      businessId: 'b',
      sessionId: 's',
      chatId: '919876543210@c.us',
      phone: '+919876543210',
      transcript: [],
      expiresAt: new Date(Date.now() + 60_000),
    });
    tags = ['vip', 'unpaid'];
    await service().chat('t-private', 'what do you know about me?');
    const prompt = (ai.complete.mock.calls[0] as [Array<{ content: string }>])[0][0].content;
    expect(prompt).not.toMatch(/9876543210|vip|unpaid/);

    const assistant = service();
    assistant.onModuleInit();
    await assistant.refresh();
    const data = { id: 'x', chatId: '919876543299@c.us', from: 'x', body: 'hi', type: 'text', kind: 'individual' };
    await onMessage({ sessionId: 's', data: { ...data, fromMe: false, timestamp: Date.now() / 1000 } });
    await new Promise(resolve => setTimeout(resolve, 30));
    const offered = await ds.getRepository(AssistantLink).findOneByOrFail({ chatId: '919876543299@c.us' });
    expect(offered.expiresAt!.getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60_000);
    assistant.onModuleDestroy();
  });

  it('closes the link of a deactivated business, and opens it again after reactivation', async () => {
    await link('b-off');
    const assistant = service();
    suspended = ['b-off'];
    await expect(assistant.view('t-b-off')).rejects.toThrow(/expired/);
    await expect(assistant.chat('t-b-off', 'hello')).rejects.toThrow(/expired/);
    await expect(assistant.startVoice('t-b-off')).rejects.toThrow(/expired/);
    expect(ai.complete).not.toHaveBeenCalled();
    suspended = [];
    planEnded = true; // the calling agent's hire ran out
    await expect(assistant.view('t-b-off')).rejects.toThrow(/expired/);
    planEnded = false;
    expect((await assistant.chat('t-b-off', 'hello')).reply).toBe('ok');
  });

  it('keeps the chat limit and every turn when many messages arrive together', async () => {
    await link('b-many');
    const assistant = service();
    const send = (n: number) =>
      Promise.allSettled(Array.from({ length: n }, (_, i) => assistant.chat('t-b-many', `message ${i}`)));
    const first = await send(160);
    expect(first.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(ai.complete).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 40; i++) await send(4);
    const stored = await ds.getRepository(AssistantLink).findOneByOrFail({ token: 't-b-many' });
    expect(stored.transcript).toHaveLength(60);
    expect(ai.complete).toHaveBeenCalledTimes(30); // one AI request for each stored question and answer
  });

  it("stops at the business's daily limit, however many links it has", async () => {
    await link('b-day');
    const assistant = service();
    while (takeAiUse('b-day', 'chat'));
    const { reply, transcript } = await assistant.chat('t-b-day', 'hello');
    expect(reply).toMatch(/WhatsApp/);
    expect(transcript).toHaveLength(0);
    expect(ai.complete).not.toHaveBeenCalled();
  });

  it('does not show customers why voice is closed, and does not use up their voice calls', async () => {
    await link('b-voice');
    const assistant = service();
    calling.createTestCall.mockRejectedValue(new Error("Vani's limit is used up"));
    for (let i = 0; i < 6; i++) {
      await expect(assistant.startVoice('t-b-voice')).rejects.toThrow(/not available right now/);
    }
    calling.createTestCall.mockResolvedValue({ id: 'call-1' });
    await expect(assistant.startVoice('t-b-voice')).resolves.toMatchObject({ callId: 'call-1' });
  });
});
