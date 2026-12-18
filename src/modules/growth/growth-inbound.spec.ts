import { DataSource } from 'typeorm';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { ConversationService } from '../conversation/conversation.service';
import type { HookResult } from '../../core/hooks';
import { Session } from '../session/entities/session.entity';
import { GrowthLink, GrowthSettings } from './entities/growth.entity';
import { GrowthInboundService } from './growth-inbound.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const CHAT = '919999999991@c.us';
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); // work the hooks leave running
};

/** The real conversation store on SQLite; only the AI and the WhatsApp send are fakes. */
describe('what Growth does with an incoming message', () => {
  let ds: DataSource;
  let service: GrowthInboundService;
  let hooks: Map<string, (ctx: object) => Promise<HookResult>>;
  let session: string;
  let sendText: jest.Mock;
  let suspended: string[];
  let ai: { transcribe: jest.Mock; complete: jest.Mock };

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Contact, ContactConsent, Conversation, GrowthLink, GrowthSettings, Session],
      synchronize: true,
    });
    await ds.initialize();
    session = (await ds.getRepository(Session).save({ name: 'n', businessId: 'mine' })).id;
    hooks = new Map();
    suspended = [];
    sendText = jest.fn().mockResolvedValue({});
    ai = {
      transcribe: jest.fn().mockResolvedValue('The cake was broken'),
      complete: jest.fn().mockResolvedValue({ content: '{"intent":"complaint"}' }),
    };
    service = new GrowthInboundService(
      {
        register: (id: string, _event: string, fn: (ctx: object) => Promise<HookResult>) => (hooks.set(id, fn), id),
        unregister: (id: string) => hooks.delete(id),
      } as never,
      ds.getRepository(GrowthSettings),
      ds.getRepository(GrowthLink),
      ds.getRepository(Session),
      ds.getRepository(ContactConsent),
      { suspendedIds: () => Promise.resolve(suspended) } as never,
      new ConversationService(
        ds.getRepository(Conversation),
        ds.getRepository(Contact),
        {} as never,
        {} as never,
        {} as never,
      ),
      { sendText } as never,
      ai as never,
      {
        idsOf: (_session: string, chatId: string) => Promise.resolve([chatId]),
        clearDnd: () => Promise.resolve(),
      } as never,
    );
    service.onModuleInit();
  });

  afterEach(async () => {
    await settle();
    service.onModuleDestroy();
    expect(hooks.size).toBe(0);
    await ds.destroy();
  });

  const receive = async (hook: 'growth-voice' | 'growth-stop' | 'growth-ref', over: object) => {
    const data = {
      id: 'm',
      chatId: CHAT,
      from: CHAT,
      type: 'text',
      kind: 'individual',
      timestamp: Math.floor(Date.now() / 1000),
      ...over,
    };
    const result = await hooks.get(hook)!({ sessionId: session, data });
    await settle();
    return result;
  };
  const chat = () => ds.getRepository(Conversation).findOneBy({ chatId: CHAT });
  const consent = () => ds.getRepository(ContactConsent).findOneBy({ businessId: 'mine' });

  describe('STOP and START', () => {
    it('STOP opts the customer out once, answers, and keeps other bots quiet; START undoes it', async () => {
      expect(await receive('growth-stop', { body: 'STOP' })).toEqual({ continue: false });
      expect(await receive('growth-stop', { body: 'stop.' })).toEqual({ continue: false });
      expect(await ds.getRepository(ContactConsent).count()).toBe(1);
      expect(await consent()).toMatchObject({ waContactId: CHAT, status: ConsentStatus.OPTED_OUT });
      expect((await chat())?.tags).toEqual(['dnd']);
      expect(sendText).toHaveBeenCalledWith(session, {
        chatId: CHAT,
        text: expect.stringContaining('START') as string,
      });

      expect(await receive('growth-stop', { body: 'START' })).toEqual({ continue: true });
      expect(await consent()).toMatchObject({ status: ConsentStatus.OPTED_IN, revokedAt: null });
    });

    it('is recorded also when the answer cannot be sent', async () => {
      sendText.mockRejectedValue(new Error('offline'));
      expect(await receive('growth-stop', { body: 'stop' })).toEqual({ continue: false });
      expect(await consent()).toMatchObject({ status: ConsentStatus.OPTED_OUT });
    });

    it.each([
      ['a sentence with the word in it', { body: 'please stop by the shop' }],
      ['our own message', { body: 'stop', fromMe: true }],
      ['a group', { body: 'stop', kind: 'group', isGroup: true }],
      ['a message replayed from yesterday', { body: 'stop', timestamp: Math.floor(Date.now() / 1000) - 86_400 }],
    ])('ignores %s', async (_name, over) => {
      expect(await receive('growth-stop', over)).toEqual({ continue: true });
      expect(await consent()).toBeNull();
      expect(sendText).not.toHaveBeenCalled();
    });
  });

  describe('QR and link source', () => {
    const link = (businessId: string, ref: string) =>
      ds.getRepository(GrowthLink).save({ businessId, name: 'Shop door', ref, phone: '919999999990' });

    it('tags the chat and counts it one time', async () => {
      const { id } = await link('mine', 'abc123');
      await receive('growth-ref', { body: 'Hello [ref:abc123]' });
      await receive('growth-ref', { body: 'Hello [ref:abc123]' });
      expect((await chat())?.tags).toEqual(['src:Shop door']);
      expect(await ds.getRepository(GrowthLink).findOneBy({ id })).toMatchObject({ chats: 1 });
    });

    it("does nothing for another business's link", async () => {
      const { id } = await link('theirs', 'abc123');
      await receive('growth-ref', { body: 'Hello [ref:abc123]' });
      expect(await chat()).toBeNull();
      expect(await ds.getRepository(GrowthLink).findOneBy({ id })).toMatchObject({ chats: 0 });
    });
  });

  describe('voice notes', () => {
    const voice = {
      type: 'voice',
      body: '',
      media: { data: Buffer.from('ogg').toString('base64'), mimetype: 'audio/ogg' },
    };
    const switchOn = () => ds.getRepository(GrowthSettings).save({ businessId: 'mine', voiceActionsEnabled: true });

    it('gives the words to every later bot and leaves a complaint for a person', async () => {
      await switchOn();
      expect(await receive('growth-voice', voice)).toMatchObject({
        continue: true,
        data: { body: 'The cake was broken', chatId: CHAT },
      });
      expect(ai.transcribe).toHaveBeenCalledWith(Buffer.from('ogg'), 'audio/ogg');
      expect(await chat()).toMatchObject({ status: 'pending', tags: ['voice', 'complaint'] });
    });

    it('uses no AI while it is switched off, or for a text message', async () => {
      expect(await receive('growth-voice', voice)).toEqual({ continue: true });
      await switchOn();
      expect(await receive('growth-voice', { body: 'hello' })).toEqual({ continue: true });
      expect(ai.transcribe).not.toHaveBeenCalled();
    });

    it('uses no AI for a deactivated business', async () => {
      await switchOn();
      suspended = ['mine'];
      expect(await receive('growth-voice', voice)).toEqual({ continue: true });
      expect(ai.transcribe).not.toHaveBeenCalled();
      expect(ai.complete).not.toHaveBeenCalled();
    });

    it('lets the message through unchanged when the AI is down', async () => {
      await switchOn();
      ai.transcribe.mockRejectedValue(new Error('down'));
      expect(await receive('growth-voice', voice)).toEqual({ continue: true });
    });
  });
});
