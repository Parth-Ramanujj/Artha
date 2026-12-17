import { DataSource } from 'typeorm';
import { AssistantLink } from './entities/customer-care.entity';
import { AssistantService } from './assistant.service';

describe('public assistant', () => {
  let ds: DataSource;
  let suspended: string[];
  let ai: { complete: jest.Mock; retrieveRelevantKnowledge: jest.Mock };
  let calling: { getAgent: jest.Mock; createTestCall: jest.Mock };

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
    };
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

  function service(): AssistantService {
    const none = { findOne: () => Promise.resolve(null), find: () => Promise.resolve([]) };
    const settings = { ownerName: 'Ramesh', assistant: { voiceGreeting: 'hi' }, missedCall: { voiceAgentId: '' } };
    return new AssistantService(
      ds.getRepository(AssistantLink),
      none as never,
      none as never,
      none as never,
      none as never,
      none as never,
      none as never,
      {} as never,
      {} as never,
      ai as never,
      calling as never,
      {} as never,
      { getSettings: () => Promise.resolve(settings) } as never,
      { tokens: { issue: () => 'token' } } as never,
      { suspendedIds: () => Promise.resolve(suspended) } as never,
    );
  }

  it('closes the link of a deactivated business, and opens it again after reactivation', async () => {
    await link('b-off');
    const assistant = service();
    suspended = ['b-off'];
    await expect(assistant.view('t-b-off')).rejects.toThrow(/expired/);
    await expect(assistant.chat('t-b-off', 'hello')).rejects.toThrow(/expired/);
    await expect(assistant.startVoice('t-b-off')).rejects.toThrow(/expired/);
    expect(ai.complete).not.toHaveBeenCalled();
    suspended = [];
    expect((await assistant.chat('t-b-off', 'hello')).reply).toBe('ok');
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
