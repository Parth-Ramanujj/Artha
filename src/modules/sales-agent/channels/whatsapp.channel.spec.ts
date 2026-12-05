import { WhatsAppSalesChannel } from './whatsapp.channel';
import type { MessageService } from '../../message/message.service';
import type { ConversationService } from '../../conversation/conversation.service';
import type { SalesAgentConfig } from '../entities/sales-agent.entity';
import { cleanTemplate, SalesAgentService } from '../sales-agent.service';

describe('WhatsApp sales channel on the official Cloud API', () => {
  const approved = [{ name: 'insurance_intro', language: 'en', category: 'MARKETING', body: 'Hi {{1}}' }];
  function setup(opts: { cloud: boolean; lastInboundAt?: Date | null }) {
    const messages = {
      approvedTemplates: jest.fn(() => Promise.resolve(opts.cloud ? approved : null)),
      sendText: jest.fn(() => Promise.resolve({ messageId: 'text-1' })),
      sendTemplate: jest.fn(() => Promise.resolve({ messageId: 'tpl-1' })),
    };
    const conversations = {
      getOrCreateConversation: jest.fn(() =>
        Promise.resolve({ id: 'c1', tags: ['sales-agent'], lastInboundAt: opts.lastInboundAt ?? null }),
      ),
      updateConversation: jest.fn(),
    };
    const channel = new WhatsAppSalesChannel(
      messages as unknown as MessageService,
      conversations as unknown as ConversationService,
    );
    return { channel, messages };
  }
  const config = (template: unknown) =>
    ({
      businessId: 'biz',
      whatsapp: { enabled: true, sessionId: 's1', template: cleanTemplate(template) },
    }) as unknown as SalesAgentConfig;
  const msg = { to: '919800000000@c.us', subject: '', body: 'Hello from Arjun', name: 'Ravi', first: true };

  it('sends the chosen template, with the lead name, to someone who has not written in 24 hours', async () => {
    const { channel, messages } = setup({ cloud: true });
    const res = await channel.send(
      config({ name: 'insurance_intro', language: 'en', params: ['{{name}}', 'Asha'] }),
      msg,
    );
    expect(res.messageId).toBe('tpl-1');
    expect(messages.sendText).not.toHaveBeenCalled();
    expect(messages.sendTemplate).toHaveBeenCalledWith('s1', {
      chatId: msg.to,
      templateName: 'insurance_intro',
      language: 'en',
      vars: { 1: 'Ravi', 2: 'Asha' },
    });
  });

  it('writes free text inside the 24-hour window and on WhatsApp Web numbers', async () => {
    const recent = setup({ cloud: true, lastInboundAt: new Date(Date.now() - 60_000) });
    await recent.channel.send(config({ name: 'insurance_intro' }), msg);
    expect(recent.messages.sendText).toHaveBeenCalled();
    const web = setup({ cloud: false });
    await web.channel.send(config(null), msg);
    expect(web.messages.sendText).toHaveBeenCalled();
  });

  it('says what is missing instead of letting Meta refuse the message', async () => {
    const { channel, messages } = setup({ cloud: true });
    await expect(channel.send(config(null), msg)).rejects.toThrow('Pick an approved template');
    await expect(channel.send(config({ name: 'insurance_intro' }), { ...msg, first: false })).rejects.toThrow(
      'has not written in 24 hours',
    );
    expect(messages.sendText).not.toHaveBeenCalled();
  });

  it('asks for text when an open-chat lead would get an empty message', async () => {
    const { channel } = setup({ cloud: false });
    await expect(channel.send(config(null), { ...msg, body: ' ' })).rejects.toThrow('write a message');
  });

  it('sends to chosen leads now and reports who could not be reached', async () => {
    const { channel } = setup({ cloud: true });
    const leads = [
      { id: 'a', name: 'Ravi', phone: '919800000000', status: 'new' },
      { id: 'b', name: 'Mina', phone: '', status: 'new' },
      { id: 'c', name: 'Om', phone: '919800000001', status: 'opted_out' },
    ];
    const prospects = { find: jest.fn(() => Promise.resolve(leads)), update: jest.fn() };
    const sender = { appendToThread: jest.fn() };
    const args: unknown[] = [[channel], null, null, null, sender, null, null, null, prospects];
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    jest.spyOn(service, 'getConfig').mockResolvedValue(config({ name: 'insurance_intro' }));
    const res = await service.sendNow('biz', ['a', 'b', 'c']);
    expect(res).toEqual({
      sent: 1,
      failed: [
        { name: 'Mina', error: 'no WhatsApp number' },
        { name: 'Om', error: 'asked not to be messaged' },
      ],
    });
    expect(prospects.update).toHaveBeenCalledWith('a', { status: 'contacted' });
    expect(sender.appendToThread).toHaveBeenCalledWith(
      expect.anything(),
      leads[0],
      channel,
      'Template: insurance_intro',
    );
  });

  it('keeps only template names Meta accepts', () => {
    expect(cleanTemplate({ name: 'Bad Name' })).toBeNull();
    expect(cleanTemplate({ name: 'ok_1', language: 'xx-??', params: ['', 'a'] })).toEqual({
      name: 'ok_1',
      language: 'en',
      params: ['-', 'a'],
    });
  });
});
