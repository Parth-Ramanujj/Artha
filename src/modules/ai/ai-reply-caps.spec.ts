import { AiService } from './ai.service';
import { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';

describe('AiService reply caps', () => {
  const savedKey = process.env.GROQ_API_KEY_1;
  const originalFetch = global.fetch;

  let config: Record<string, unknown>;
  let sendTextMessage: jest.Mock;
  let fetchMock: jest.Mock;
  let noteMock: jest.Mock;
  let limits: { capUsed: jest.Mock; count: jest.Mock };
  let service: AiService;

  const msg = (body: string, chatId: string) => ({ id: 'm1', chatId, body }) as IncomingMessage;
  const groqReply = (content: string) => ({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ choices: [{ message: { content } }] }),
  });

  beforeEach(() => {
    process.env.GROQ_API_KEY_1 = 'test-key-1';
    config = {
      enabled: true,
      provider: 'groq',
      model: 'test-model',
      systemPrompt: 'Be helpful',
      maxContextMessages: 10,
      useKnowledgeBase: false,
      handoffKeywords: 'agent, human',
      fallbackMessage: null,
      sessionScopes: null,
    };
    sendTextMessage = jest.fn().mockResolvedValue({ id: 'out' });
    fetchMock = jest.fn().mockResolvedValue(groqReply('Hello!'));
    noteMock = jest.fn();
    limits = {
      capUsed: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(undefined),
    };
    global.fetch = fetchMock as never;

    service = new AiService(
      { findOne: jest.fn(() => Promise.resolve(config)) } as never,
      {} as never,
      { find: jest.fn(() => Promise.resolve([])) } as never,
      { getOrCreateDefaultBusiness: jest.fn(() => Promise.resolve({ id: 'default-biz' })) } as never,
      { get: () => ({ sendTextMessage }) } as never,
      { record: noteMock } as never,
      limits as never,
    );
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (savedKey === undefined) delete process.env.GROQ_API_KEY_1;
    else process.env.GROQ_API_KEY_1 = savedKey;
  });

  it('stops replying, apologises once, skips the AI and counts nothing when the cap is used up', async () => {
    limits.capUsed.mockResolvedValue("Saarthi's limit is used up: ai replies per 30 days is 10.");

    await expect(service.autoReply('sess-cap', 'biz-cap', msg('hi', '919000000001@c.us'))).resolves.toBe('failed');
    await expect(service.autoReply('sess-cap', 'biz-cap', msg('again', '919000000001@c.us'))).resolves.toBe('failed');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(limits.count).not.toHaveBeenCalled();
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(String((sendTextMessage.mock.calls as unknown[][])[0][1])).toMatch(/team will get back/);
    expect((noteMock.mock.calls as [{ summary: string }][])[0][0].summary).not.toContain('..');
  });

  it('counts once after a successful send when below the cap', async () => {
    await expect(service.autoReply('sess-ok', 'biz-ok', msg('hi', '919000000002@c.us'))).resolves.toBe('replied');
    expect(limits.capUsed).toHaveBeenCalledWith('biz-ok', 'aiReplies');
    expect(limits.count).toHaveBeenCalledTimes(1);
    expect(limits.count).toHaveBeenCalledWith('biz-ok', 'aiReplies');
  });

  it('does not count when sending the reply fails', async () => {
    sendTextMessage.mockRejectedValueOnce(new Error('network down'));
    await expect(service.autoReply('sess-fail', 'biz-fail', msg('hi', '919000000003@c.us'))).resolves.toBe('failed');
    expect(limits.count).not.toHaveBeenCalled();
  });

  it('neither checks nor counts social chat ids in chat({ countsAsAnswer: true })', async () => {
    const res = await service.chat({
      businessId: 'biz-social',
      sessionId: 'sess-s',
      chatId: 'ig:user-1',
      message: 'price?',
      countsAsAnswer: true,
    });
    expect(res.answered).toBe(true);
    expect(limits.capUsed).not.toHaveBeenCalled();
    await service.countReply('biz-social', 'ig:user-1');
    await service.countReply('biz-social', 'fb:user-2');
    await service.countReply('biz-social', 'tg:user-3');
    expect(limits.count).not.toHaveBeenCalled();
  });

  it('returns the fallback without answered when the cap is used up in chat()', async () => {
    limits.capUsed.mockResolvedValue("Saarthi's limit is used up: ai replies per 30 days is 10.");
    const res = await service.chat({
      businessId: 'biz-chat-cap',
      sessionId: 'sess-c',
      chatId: '919000000004@c.us',
      message: 'hello',
      countsAsAnswer: true,
    });
    expect(res.answered).toBeUndefined();
    expect(res.confidence).toBe('low');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
