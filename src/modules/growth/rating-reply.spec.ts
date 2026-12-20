import { DataSource } from 'typeorm';
import { HookManager } from '../../core/hooks';
import { ConversationService, isHeldForPerson } from '../conversation/conversation.service';
import { ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { RATING_QUESTION } from '../conversation/rating';
import { Message, MessageDirection, MessageStatus } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { RatingReplyService } from './rating-reply.service';

const CHAT = '919999999991@c.us';
const LID = '12345678901@lid';
const DAY_MS = 86_400_000;

/** Real hooks and a real SQLite store; only the notification and the privacy-id lookup are fakes. */
describe('a reply to the rating question', () => {
  let ds: DataSource;
  let hooks: HookManager;
  let service: RatingReplyService;
  let session: string;
  let notify: jest.Mock;
  let bot: jest.Mock;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Contact, ContactConsent, Conversation, Feedback, Message, Session],
      synchronize: true,
    });
    await ds.initialize();
    session = (await ds.getRepository(Session).save({ name: 'n', businessId: 'mine' })).id;
    hooks = new HookManager();
    notify = jest.fn().mockResolvedValue({});
    bot = jest.fn().mockResolvedValue({ continue: true });
    const businesses = { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) } as never;
    service = new RatingReplyService(
      hooks,
      ds.getRepository(Session),
      ds.getRepository(Message),
      ds.getRepository(Feedback),
      businesses,
      new ConversationService(
        ds.getRepository(Conversation),
        ds.getRepository(Contact),
        businesses,
        {} as never,
        {} as never,
      ),
      { notify } as never,
      { idsOf: (_s: string, chatId: string) => Promise.resolve(chatId === LID ? [LID, CHAT] : [chatId]) } as never,
    );
    service.onModuleInit();
    hooks.register('bot', 'message:received', bot, 900);
  });

  afterEach(async () => {
    service.onModuleDestroy();
    await ds.destroy();
  });

  const sent = (body: string, secondsAgo: number, extra: Partial<Message> = {}) =>
    ds.getRepository(Message).save({
      sessionId: session,
      chatId: CHAT,
      from: 'me',
      to: CHAT,
      body,
      type: 'text',
      direction: MessageDirection.OUTGOING,
      status: MessageStatus.SENT,
      createdAt: new Date(Math.floor(Date.now() / 1000 - secondsAgo) * 1000),
      ...extra,
    });

  /** True when the bots got the message too. */
  const receive = async (body: string, extra: object = {}): Promise<boolean> => {
    bot.mockClear();
    const msg = { id: 'm', chatId: CHAT, from: CHAT, body, type: 'text', kind: 'individual', fromMe: false, ...extra };
    await hooks.execute('message:received', msg, { sessionId: session, source: 'test' });
    return bot.mock.calls.length > 0;
  };
  const saved = () => ds.getRepository(Feedback).find({ order: { createdAt: 'ASC' } });
  const chat = () => ds.getRepository(Conversation).findOneByOrFail({ chatId: CHAT });

  it('is saved with who it is from and about, and no bot sees it', async () => {
    const question = await sent(RATING_QUESTION, 60);
    const conv = await ds.getRepository(Conversation).save({
      businessId: 'mine',
      sessionId: session,
      chatId: CHAT,
      chatName: 'Ravi',
      assignedTo: 'asha',
      assignedName: 'Asha',
      status: ConversationStatus.CLOSED,
    });
    expect(await receive('5 Great service!')).toBe(false);
    expect(await saved()).toEqual([
      expect.objectContaining({
        businessId: 'mine',
        conversationId: conv.id,
        sessionId: session,
        chatId: CHAT,
        customerName: 'Ravi',
        agentName: 'Asha',
        rating: 5,
        comment: 'Great service!',
        ratingRequestId: question.id,
      }),
    ]);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<unknown>]>([
    ['nothing was asked', () => Promise.resolve()],
    ['the question is 8 days old', () => sent(RATING_QUESTION, (8 * DAY_MS) / 1000)],
    ['the question failed', () => sent(RATING_QUESTION, 60, { status: MessageStatus.FAILED })],
    ['the question went to someone else', () => sent(RATING_QUESTION, 60, { chatId: '918888888888@c.us' })],
    ['the question went from another number', () => sent(RATING_QUESTION, 60, { sessionId: 'other' })],
    [
      'we wrote something after it',
      async () => {
        await sent(RATING_QUESTION, 60);
        await sent('How many people?', 30);
      },
    ],
  ])('is an ordinary message when %s', async (_why, before) => {
    await before();
    expect(await receive('5')).toBe(true);
    expect(await saved()).toEqual([]);
  });

  it('still counts when our goodbye has the same second, or a later message failed', async () => {
    await sent(RATING_QUESTION, 60);
    await sent('Bye!', 60);
    await sent('Lost', 10, { status: MessageStatus.FAILED });
    expect(await receive('4')).toBe(false);
    expect(await saved()).toHaveLength(1);
  });

  it('is found when the question went to the phone number and the answer has a privacy id', async () => {
    await sent(RATING_QUESTION, 60);
    expect(await receive('5', { chatId: LID, from: LID })).toBe(false);
    expect(await saved()).toHaveLength(1);
  });

  it('counts once per question', async () => {
    await sent(RATING_QUESTION, 600);
    expect(await receive('5 Great')).toBe(false);
    expect(await receive('5 Great')).toBe(false);
    expect(await receive('4')).toBe(false);
    expect(await receive('2 what about my order')).toBe(true);
    expect((await saved()).map(f => f.rating)).toEqual([5]);
    expect(notify).not.toHaveBeenCalled();

    await sent(RATING_QUESTION, 10);
    expect(await receive('3')).toBe(false);
    expect((await saved()).map(f => f.rating).sort()).toEqual([3, 5]);
  });

  it('counts once when the same reply is handled twice at the same time', async () => {
    await sent(RATING_QUESTION, 60);
    await ds.getRepository(Conversation).save({ businessId: 'mine', sessionId: session, chatId: CHAT });
    expect(await Promise.all([receive('1'), receive('1')])).toEqual([false, false]);
    expect(await saved()).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('of 1 or 2 hands the chat to the team, 3 does not', async () => {
    await sent(RATING_QUESTION, 600);
    expect(await receive('1 rude')).toBe(false);
    const conv = await chat();
    expect(conv.status).toBe(ConversationStatus.PENDING);
    expect(isHeldForPerson(conv)).toBe(true);
    expect(notify.mock.calls).toEqual([
      [
        'mine',
        'system',
        'Low rating: 1 of 5',
        `${CHAT} rated the chat 1 of 5: "rude"`,
        { conversationId: conv.id, sessionId: session },
      ],
    ]);

    await sent(RATING_QUESTION, 10);
    await receive('3');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('stays saved when the team cannot be told', async () => {
    notify.mockRejectedValue(new Error('down'));
    await sent(RATING_QUESTION, 60);
    expect(await receive('2')).toBe(false);
    expect(await saved()).toHaveLength(1);
    expect((await chat()).status).toBe(ConversationStatus.PENDING);
  });

  it('goes to the default business when the number has none', async () => {
    await ds.getRepository(Session).update(session, { businessId: null });
    await sent(RATING_QUESTION, 60);
    await receive('5');
    expect(await saved()).toEqual([expect.objectContaining({ businessId: 'default' })]);
  });

  it('is not read from a group, our own message, or other text', async () => {
    await sent(RATING_QUESTION, 60);
    expect(await receive('5', { isGroup: true, kind: 'group' })).toBe(true);
    expect(await receive('5', { fromMe: true })).toBe(true);
    expect(await receive('STOP')).toBe(true);
    expect(await receive('hello')).toBe(true);
    expect(await saved()).toEqual([]);
  });

  it('never blocks an answer when the database fails', async () => {
    await sent(RATING_QUESTION, 60);
    jest.spyOn(ds.getRepository(Message), 'findOne').mockRejectedValueOnce(new Error('down'));
    expect(await receive('5')).toBe(true);
  });
});
