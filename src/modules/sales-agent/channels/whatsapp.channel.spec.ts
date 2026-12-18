import { WhatsAppSalesChannel } from './whatsapp.channel';
import type { MessageService } from '../../message/message.service';
import type { ConversationService } from '../../conversation/conversation.service';
import type { CampaignService } from '../../campaign/campaign.service';
import type { EngineRegistry } from '../../../engine/engine-registry.service';
import type { SalesAgentConfig } from '../entities/sales-agent.entity';
import { cleanTemplate, SalesAgentService } from '../sales-agent.service';

describe('WhatsApp sales channel on the official Cloud API', () => {
  const tpl = { category: 'MARKETING', named: false, headerFormat: 'NONE', headerVar: '' };
  const approved = [
    { ...tpl, name: 'insurance_intro', language: 'en', body: 'Hi {{1}}, {{2}} here', vars: ['1', '2'] },
    {
      ...tpl,
      name: 'named_intro',
      language: 'en',
      body: 'Hi {{customer}}',
      named: true,
      vars: ['customer'],
      headerFormat: 'TEXT',
      headerVar: 'who',
    },
    { ...tpl, name: 'photo_intro', language: 'en', body: 'Hi', vars: [], headerFormat: 'IMAGE' },
  ];
  function setup(opts: { cloud: boolean; lastInboundAt?: Date | null; optedOut?: boolean }) {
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
      { isOptedOut: () => Promise.resolve(!!opts.optedOut) } as unknown as CampaignService,
      { get: () => undefined } as unknown as EngineRegistry,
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
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Ravi' },
            { type: 'text', text: 'Asha' },
          ],
        },
      ],
    });
  });

  it('names each value for a template with named variables, header included (Meta error 132012 otherwise)', async () => {
    const { channel, messages } = setup({ cloud: true });
    await channel.send(config({ name: 'named_intro', language: 'en', params: ['{{name}}'] }), msg);
    expect(messages.sendTemplate).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        components: [
          { type: 'header', parameters: [{ type: 'text', text: 'Ravi', parameter_name: 'who' }] },
          { type: 'body', parameters: [{ type: 'text', text: 'Ravi', parameter_name: 'customer' }] },
        ],
      }),
    );
  });

  it('says why a template cannot go out rather than letting Meta refuse it', async () => {
    const { channel, messages } = setup({ cloud: true });
    await expect(channel.send(config({ name: 'photo_intro', language: 'en' }), msg)).rejects.toThrow('image header');
    await expect(channel.send(config({ name: 'insurance_intro', language: 'en', params: ['x'] }), msg)).rejects.toThrow(
      'more blanks than saved values',
    );
    expect(messages.sendTemplate).not.toHaveBeenCalled();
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

  it('sends nothing to someone who opted out elsewhere in the app', async () => {
    const { channel, messages } = setup({ cloud: false, optedOut: true });
    await expect(channel.send(config(null), msg)).rejects.toThrow('asked not to be messaged');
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
    const prospects = {
      find: jest.fn((o: { where: { status?: string } }) =>
        Promise.resolve(o.where.status ? leads.filter(l => l.status === o.where.status) : leads),
      ),
      update: jest.fn(),
    };
    const activity = { find: () => Promise.resolve([]) };
    const sender = { appendToThread: jest.fn() };
    const outbox = {
      create: (x: unknown) => x,
      save: jest.fn(() => Promise.resolve()),
      count: () => Promise.resolve(0),
    };
    const chats = { findOne: () => Promise.resolve(null) };
    const args: unknown[] = [[channel], null, null, null, sender, null, null, null, prospects, outbox, chats, activity];
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    jest.spyOn(service, 'getConfig').mockResolvedValue({
      ...config({ name: 'insurance_intro', params: ['{{name}}', 'Asha'] }),
      schedule: { heartbeatMinutes: 15, quietStart: '00:00', quietEnd: '00:00', timezone: 'Asia/Kolkata' },
    });
    const res = await service.sendNow('biz', ['a', 'b', 'c']);
    expect(res).toEqual({
      sent: 1,
      failed: [
        { name: 'Mina', error: 'no WhatsApp number' },
        { name: 'Om', error: 'asked not to be messaged' },
      ],
    });
    expect(prospects.update).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), { status: 'contacted' });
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
