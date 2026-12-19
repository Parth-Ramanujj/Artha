import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AI_PER_DAY, CHAT_ANSWERS_PER_HOUR } from '../../common/utils/ai-daily-limit';
import { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';
import { AiAgentController } from './ai-agent.controller';
import { AiAgentService } from './ai-agent.service';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

describe('AI limits', () => {
  const msg = (chatId: string) => ({ id: 'm', chatId, body: 'hello' }) as IncomingMessage;
  let sendTextMessage: jest.Mock;
  let complete: jest.SpyInstance;
  let service: AiService;

  beforeEach(() => {
    sendTextMessage = jest.fn().mockResolvedValue({ id: 'out' });
    service = new AiService(
      {
        findOne: () =>
          Promise.resolve({ enabled: true, provider: 'groq', autoHandoff: true, fallbackMessage: 'Team will reply' }),
      } as never,
      {} as never,
      { find: () => Promise.resolve([]) } as never,
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'owner-biz' }) } as never,
      { get: () => ({ sendTextMessage }) } as never,
    );
    complete = jest.spyOn(service, 'complete').mockResolvedValue({ content: 'AI answer' });
  });

  it('stops one business at its daily limit, tells the customer once, and leaves the others alone', async () => {
    for (let i = 0; i < AI_PER_DAY.answer; i++) {
      expect(await service.autoReply('s', 'busy-biz', msg(`c${i}`))).toBe('replied');
    }
    sendTextMessage.mockClear();
    expect(await service.autoReply('s', 'busy-biz', msg('late'))).toBe('failed');
    expect(await service.autoReply('s', 'busy-biz', msg('late'))).toBe('failed');
    expect(sendTextMessage.mock.calls).toEqual([['late', 'Team will reply']]);
    expect(complete).toHaveBeenCalledTimes(AI_PER_DAY.answer);
    expect(await service.autoReply('s', 'other-biz', msg('x'))).toBe('replied');
  });

  it('does not limit the business of the server owner', async () => {
    for (let i = 0; i <= AI_PER_DAY.answer; i++) {
      expect(await service.autoReply('s', 'owner-biz', msg(`o${i}`))).toBe('replied');
    }
  });

  it('stops answering a chat that never stops writing, such as another bot', async () => {
    for (let i = 0; i < CHAT_ANSWERS_PER_HOUR; i++) await service.autoReply('s', 'loop-biz', msg('bot'));
    expect(await service.autoReply('s', 'loop-biz', msg('bot'))).toBe('failed');
    expect(await service.autoReply('s', 'loop-biz', msg('person'))).toBe('replied');
  });

  it('asks an AI agent the same question first, and cuts a long history', async () => {
    const agent = { id: 'a', businessId: 'b', name: 'A', role: 'R', model: 'm', temperature: 0.5 };
    const long = Array.from({ length: 12 }, (_, i) => ({
      body: 'x'.repeat(4000),
      direction: i % 2 ? 'outgoing' : 'incoming',
    }));
    const agents = new AiAgentService(
      { find: () => Promise.resolve([agent]), increment: jest.fn() } as never,
      {} as never,
      { find: () => Promise.resolve(long) } as never,
      service,
      { get: () => ({ sendTextMessage }) } as never,
      { findOne: () => Promise.resolve(null) } as never,
    );
    expect(await agents.autoReply('s', 'agent-biz', msg('a1'))).toBe('replied');
    expect(JSON.stringify(complete.mock.calls[0]).length).toBeLessThan(8000);
    jest.spyOn(service, 'mayAnswer').mockResolvedValue(false);
    expect(await agents.autoReply('s', 'agent-biz', msg('a1'))).toBe('failed');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('counts the AI answers of a workflow too, and hands over at the limit', async () => {
    const ask = () =>
      service.chat({ businessId: 'flow-biz', sessionId: 's', chatId: 'c', message: 'hi', countsAsAnswer: true });
    for (let i = 0; i < AI_PER_DAY.answer; i++) expect((await ask()).reply).toBe('AI answer');
    expect(await ask()).toMatchObject({ reply: 'Team will reply', handoff: true });
    expect(complete).toHaveBeenCalledTimes(AI_PER_DAY.answer);
    expect(await service.takeDailyAnswer('flow-biz')).toBe(false);
  });

  it.each([
    [AiController, 'chat'],
    [AiAgentController, 'build'],
    [AiAgentController, 'test'],
    [AiAgentController, 'voicePreview'],
    [AiAgentController, 'runCopilot'],
  ] as Array<[{ prototype: object }, string]>)('%p.%s has a daily limit', (controller, route) => {
    const handler = (controller.prototype as Record<string, object>)[route];
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toHaveLength(1);
  });
});
