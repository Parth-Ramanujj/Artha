import { createHmac } from 'crypto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CloudApiAdapter } from '../../engine/adapters/cloud-api.adapter';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { CloudApiWebhookController } from './cloud-api-webhook.controller';
import { CloudApiWebhookService } from './cloud-api-webhook.service';

const config = (appSecret = '', verifyToken = '') =>
  ({ get: (key: string) => (key.endsWith('appSecret') ? appSecret : verifyToken) }) as never;

const messages = (phoneNumberId: string, text: string) => ({
  field: 'messages',
  value: {
    metadata: { phone_number_id: phoneNumberId },
    messages: [{ id: `wamid.${text}`, from: '919800000001', timestamp: '1', type: 'text', text: { body: text } }],
  },
});
const rejected = {
  field: 'message_template_status_update',
  value: { event: 'REJECTED', message_template_name: 'b_private_offer' },
};

describe('routing a Meta webhook', () => {
  const setup = (numbers: Array<[sessionId: string, phoneNumberId: string, wabaId: string]>) => {
    const engines = new EngineRegistry();
    const inbox: Record<string, string[]> = {};
    for (const [sessionId, phoneNumberId, wabaId] of numbers) {
      const engine = new CloudApiAdapter({ sessionId, accessToken: 't', phoneNumberId, wabaId });
      jest.spyOn(engine, 'sendChatState').mockResolvedValue(undefined);
      inbox[sessionId] = [];
      (engine as unknown as { callbacks: object }).callbacks = {
        onMessage: (m: { body: string }) => inbox[sessionId].push(m.body),
      };
      engines.set(sessionId, engine);
    }
    const logs = { record: jest.fn() };
    const tools = { onWebhook: jest.fn().mockResolvedValue(undefined) };
    const service = new CloudApiWebhookService(config(), engines, logs as never, tools as never);
    return { service, inbox, logs, tools };
  };
  const ab: Parameters<typeof setup>[0] = [
    ['A', '111', 'WABA-A'],
    ['B', '222', 'WABA-B'],
  ];

  it('delivers every entry to its own number', () => {
    const { service, inbox } = setup(ab);
    service.dispatchToAdapters({
      entry: [
        { id: 'WABA-A', changes: [messages('111', 'for A')] },
        { id: 'WABA-B', changes: [messages('222', 'for B')] },
      ],
    });
    expect(inbox).toEqual({ A: ['for A'], B: ['for B'] });
  });

  it('delivers every change of one entry to its own number', async () => {
    const { service, inbox, logs, tools } = setup(ab);
    service.dispatchToAdapters({
      entry: [{ id: 'WABA', changes: [messages('111', 'for A'), messages('222', 'for B')] }],
    });
    await new Promise(r => setImmediate(r));
    expect(inbox).toEqual({ A: ['for A'], B: ['for B'] });
    expect(logs.record.mock.calls.map(([e]: [{ sessionId: string }]) => e.sessionId)).toEqual(['A', 'B']);
    expect(tools.onWebhook.mock.calls.map(([, ids]: [unknown, string[]]) => ids)).toEqual([['A'], ['B']]);
  });

  it('sends account alerts only to the numbers of that WhatsApp account', () => {
    const { service, logs, tools } = setup([...ab, ['B2', '223', 'WABA-B']]);
    service.dispatchToAdapters({ entry: [{ id: 'WABA-B', changes: [rejected] }] });
    expect(tools.onWebhook).toHaveBeenCalledWith(expect.anything(), ['B', 'B2']);
    expect(logs.record).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'B' }));
  });

  it('shows an alert for an unknown account to no business', () => {
    const { service, logs, tools } = setup([...ab, ['no-waba', '333', '']]);
    service.dispatchToAdapters({ entry: [{ id: 'WABA-X', changes: [rejected] }] });
    service.dispatchToAdapters({ entry: [{ id: '', changes: [rejected] }] });
    expect(tools.onWebhook.mock.calls.every(([, ids]: [unknown, string[]]) => ids.length === 0)).toBe(true);
    expect(logs.record).toHaveBeenCalledWith(expect.objectContaining({ sessionId: null }));
  });

  it('trusts the account id Meta reports for a number over the configured one', () => {
    // B was saved without its own account id, so it inherited the server default (A's).
    const { service, tools } = setup([
      ['A', '111', 'WABA-A'],
      ['B', '222', 'WABA-A'],
    ]);
    service.dispatchToAdapters({ entry: [{ id: 'WABA-B', changes: [messages('222', 'hi')] }] });
    tools.onWebhook.mockClear();
    service.dispatchToAdapters({ entry: [{ id: 'WABA-A', changes: [rejected] }] });
    service.dispatchToAdapters({ entry: [{ id: 'WABA-B', changes: [rejected] }] });
    return new Promise(r => setImmediate(r)).then(() =>
      expect(tools.onWebhook.mock.calls.map(([, ids]: [unknown, string[]]) => ids)).toEqual([['A'], ['B']]),
    );
  });
});

describe('who may call the webhook', () => {
  const env = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = env;
  });
  const controller = (appSecret: string, verifyToken = '') => {
    const service = new CloudApiWebhookService(config(appSecret), new EngineRegistry());
    const dispatch = jest.spyOn(service, 'dispatchToAdapters');
    return { dispatch, controller: new CloudApiWebhookController(config('', verifyToken), service) };
  };
  const raw = Buffer.from('{"entry":[]}');
  const signed = (secret: string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const request = (signature?: string, rawBody: Buffer | undefined = raw) =>
    ({ headers: { 'x-hub-signature-256': signature }, rawBody }) as never;

  it('refuses everything in production when the app secret is missing', () => {
    process.env.NODE_ENV = 'production';
    const { controller: c, dispatch } = controller('');
    expect(() => c.receive({ entry: [] }, request())).toThrow(ForbiddenException);
    expect(() => c.receive(undefined as never, { headers: {} } as never)).toThrow(ForbiddenException);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('accepts only a correct signature when the secret is set', () => {
    const { controller: c } = controller('secret');
    expect(c.receive({ entry: [] }, request(signed('secret')))).toBe('OK');
    expect(() => c.receive({ entry: [] }, request(signed('other')))).toThrow(ForbiddenException);
    expect(() => c.receive({ entry: [] }, request())).toThrow(ForbiddenException);
    expect(() => c.receive({ entry: [] }, { headers: {} } as never)).toThrow(ForbiddenException);
  });

  it('answers 400 to a body that is not a WhatsApp webhook', () => {
    const { controller: c, dispatch } = controller('secret');
    for (const body of [undefined, 'text', [], {}, { entry: 'x' }])
      expect(() => c.receive(body as never, request(signed('secret')))).toThrow(BadRequestException);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('is skipped by every rate limiter the app configures', () => {
    const skipped = ['short', 'medium', 'long'].map(
      name => Reflect.getMetadata(`THROTTLER:SKIP${name}`, CloudApiWebhookController) as boolean,
    );
    expect(skipped).toEqual([true, true, true]);
  });

  it('logs a flood of refused requests once an hour per reason', () => {
    jest.useFakeTimers();
    try {
      const logs = { record: jest.fn() };
      const service = new CloudApiWebhookService(config('secret'), new EngineRegistry(), logs as never);
      for (let i = 0; i < 100; i++) service.recordRejected('no header', {});
      service.recordRejected('wrong secret', {});
      expect(logs.record).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(60 * 60_000);
      service.recordRejected('no header', {});
      expect(logs.record).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never verifies a callback while no verify token is configured', () => {
    const status = (verifyToken: string, token: string) => {
      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      controller('', verifyToken).controller.verify('subscribe', token, '42', res as never);
      return (res.status.mock.calls as number[][])[0][0];
    };
    expect(status('', '')).toBe(403);
    expect(status('mine', 'wrong')).toBe(403);
    expect(status('mine', 'mine')).toBe(200);
  });
});
