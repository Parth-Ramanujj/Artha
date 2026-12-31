import { createHmac } from 'node:crypto';
import { SocialWebhookController } from './controllers/social-webhook.controller';

const PAYLOAD = {
  object: 'instagram',
  entry: [{ id: '178', changes: [{ field: 'comments', value: { id: 'c1', text: 'price?', from: { id: 'u1' } } }] }],
};
const RAW = Buffer.from(JSON.stringify(PAYLOAD));
const sign = (secret: string, raw = RAW) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

function setup(config: Record<string, string>) {
  const accept = jest.fn().mockResolvedValue(undefined);
  const noteWebhookRejected = jest.fn();
  const social = {
    noteWebhookRejected,
    noteWebhookDelivery: jest.fn(),
    isKnownVerifyToken: (t: string) => Promise.resolve(t === 'known'),
    isTelegramWebhookValid: (_id: string, secret?: string) => Promise.resolve(secret === 'tg-secret'),
    telegramBotId: () => Promise.resolve('bot1'),
  };
  const controller = new SocialWebhookController(
    social as never,
    {} as never,
    { accept } as never,
    { get: (k: string) => config[k] } as never,
    {} as never,
    {} as never,
  );
  const receive = (signature?: string, rawBody: Buffer | undefined = RAW) =>
    controller.receive(PAYLOAD, { headers: { 'x-hub-signature-256': signature }, rawBody } as never);
  return { controller, accept, noteWebhookRejected, receive };
}

describe('Meta webhook signature', () => {
  const config = { META_APP_SECRET: 'app', INSTAGRAM_APP_SECRET: 'insta' };
  const env = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = env;
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['made with another secret', sign('wrong')],
    ['of another body', sign('app', Buffer.from('{}'))],
    ['without its sha256= prefix', sign('app').slice(7)],
  ])('refuses a delivery when the signature is %s', async (_name, signature) => {
    const { receive, accept, noteWebhookRejected } = setup(config);
    await expect(receive(signature)).rejects.toThrow('Invalid webhook signature');
    expect(accept).not.toHaveBeenCalled();
    expect(noteWebhookRejected).toHaveBeenCalledWith('signature');
  });

  it('refuses a signed delivery whose raw body is not available', async () => {
    const { controller, accept } = setup(config);
    const req = { headers: { 'x-hub-signature-256': sign('app') } };
    await expect(controller.receive(PAYLOAD, req as never)).rejects.toThrow('Invalid webhook signature');
    expect(accept).not.toHaveBeenCalled();
  });

  it.each(['app', 'insta'])('takes a delivery signed with the %s secret', async secret => {
    const { receive, accept } = setup(config);
    expect(await receive(sign(secret))).toBe('EVENT_RECEIVED');
    expect(accept).toHaveBeenCalledWith([expect.objectContaining({ commentId: 'c1', commentText: 'price?' })], []);
  });

  it('a live server without the app secret refuses everything', async () => {
    process.env.NODE_ENV = 'production';
    const { receive, accept, noteWebhookRejected } = setup({});
    await expect(receive(sign(''))).rejects.toThrow('Invalid webhook signature');
    expect(accept).not.toHaveBeenCalled();
    expect(noteWebhookRejected).toHaveBeenCalledWith('no-secret');
  });

  it('Telegram deliveries need the secret of that account', async () => {
    const { controller, accept } = setup(config);
    const update = { message: { message_id: 1, chat: { id: 5, type: 'private' }, from: { id: 5 }, text: 'hi' } };
    for (const secret of [undefined, 'wrong']) {
      await expect(controller.receiveTelegram('acc', update, secret)).rejects.toThrow('Invalid webhook secret');
    }
    expect(accept).not.toHaveBeenCalled();
    expect(await controller.receiveTelegram('acc', update, 'tg-secret')).toBe('OK');
    expect(accept).toHaveBeenCalledWith([], [expect.objectContaining({ senderId: '5', text: 'hi' })]);
  });

  it('answers the set-up check only for a known token, and never echoes HTML', async () => {
    const { controller } = setup(config);
    const ask = async (mode: string, token: string, challenge: string) => {
      const out = { status: 0, body: '' };
      const res = {
        setHeader: () => res,
        status: (s: number) => ((out.status = s), res),
        send: (b: string) => ((out.body = b), res),
      };
      await controller.verify(mode, token, challenge, res as never);
      return out;
    };
    expect(await ask('subscribe', 'known', '1234')).toEqual({ status: 200, body: '1234' });
    expect((await ask('subscribe', 'guess', '1234')).status).toBe(403);
    expect((await ask('unsubscribe', 'known', '1234')).status).toBe(403);
    expect((await ask('subscribe', 'known', '<script>')).status).toBe(403);
  });
});
