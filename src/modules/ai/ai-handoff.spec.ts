import { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';
import { AiAgentService } from './ai-agent.service';
import { AiService } from './ai.service';

describe('asking for a person', () => {
  const msg = (body: string) => ({ id: 'm', chatId: `c-${body}`, body }) as IncomingMessage;
  let config: Record<string, unknown>;
  let sendTextMessage: jest.Mock;
  let complete: jest.SpyInstance;
  let service: AiService;
  let agents: AiAgentService;

  beforeEach(() => {
    config = { enabled: true, provider: 'groq', autoHandoff: true, handoffKeywords: 'agent, human, call, માણસ' };
    sendTextMessage = jest.fn().mockResolvedValue({ id: 'out' });
    const engines = { get: () => ({ sendTextMessage }) } as never;
    const messages = { find: () => Promise.resolve([]) } as never;
    service = new AiService(
      { findOne: () => Promise.resolve(config) } as never,
      {} as never,
      messages,
      {} as never,
      engines,
    );
    complete = jest.spyOn(service, 'complete').mockResolvedValue({ content: 'AI answer' });
    const agent = { id: 'a', businessId: 'b', name: 'A', role: 'R', model: 'm', temperature: 0.5 };
    const repo = { find: () => Promise.resolve([agent]), increment: jest.fn() };
    const chats = { findOne: () => Promise.resolve(null) } as never;
    agents = new AiAgentService(repo as never, {} as never, messages, service, engines, chats);
  });

  it('works with an AI agent too', async () => {
    expect(await agents.autoReply('s', 'b', msg('hi, I want a human'))).toBe('handoff');
    expect(sendTextMessage).toHaveBeenCalledWith('c-hi, I want a human', expect.stringContaining('human agent'));
    expect(complete).not.toHaveBeenCalled();
  });

  it.each(['Please call me', 'Any agents there?', 'CALL!', 'મારે માણસને મળવું છે'])('hears "%s"', async body => {
    expect(await service.autoReply('s', 'b', msg(body))).toBe('handoff');
  });

  it('does not find a keyword inside another word', async () => {
    expect(await service.autoReply('s', 'b', msg('Please recall my order, is it locally made?'))).toBe('replied');
  });

  it('respects the handoff switch', async () => {
    config.autoHandoff = false;
    expect(await service.autoReply('s', 'b', msg('human please'))).toBe('replied');
    expect(await agents.autoReply('s', 'b', msg('human please'))).toBe('replied');
  });

  it('still hands over when the "please wait" message cannot be sent', async () => {
    sendTextMessage.mockRejectedValue(new Error('offline'));
    expect(await service.autoReply('s', 'b', msg('human please'))).toBe('handoff');
  });
});
