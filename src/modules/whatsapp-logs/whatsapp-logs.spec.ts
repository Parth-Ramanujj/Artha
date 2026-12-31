import { createHmac } from 'crypto';
import { DataSource } from 'typeorm';
import { describeWebhook, WhatsAppLogsService } from './whatsapp-logs.service';
import { throughputLevel, WhatsAppHealthService } from './whatsapp-health.service';
import { CloudApiAdapter, GraphApiError } from '../../engine/adapters/cloud-api.adapter';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { AddWhatsAppEvents1789100000000 } from '../../database/migrations/1789100000000-AddWhatsAppEvents';
import { WhatsAppEvent } from './entities/whatsapp-event.entity';
import { CloudApiWebhookService } from '../cloud-api-webhook/cloud-api-webhook.service';

const payload = (value: Record<string, unknown>, field = 'messages') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field, value: { metadata: { phone_number_id: 'PN1' }, ...value } }] }],
});

describe('describeWebhook', () => {
  it('turns status webhooks into delivered / failed lines with price and reason', () => {
    const events = describeWebhook(
      payload({
        statuses: [
          {
            id: 'wamid.1',
            status: 'delivered',
            recipient_id: '919999',
            pricing: { billable: true, category: 'marketing' },
          },
          {
            id: 'wamid.2',
            status: 'failed',
            recipient_id: '918888',
            errors: [{ code: 131049, title: 'Message failed to send', error_data: { details: 'healthy ecosystem' } }],
          },
        ],
      }),
    );
    expect(events).toMatchObject([
      { kind: 'status.delivered', level: 'success', waMessageId: 'wamid.1', phone: '919999', phoneNumberId: 'PN1' },
      { kind: 'status.failed', level: 'error', waMessageId: 'wamid.2' },
    ]);
    expect(events[0].summary).toContain('marketing · billable');
    expect(events[1].summary).toBe('Failed for 918888: (131049) Message failed to send — healthy ecosystem');
    expect((events[1].details?.explanation as { why: string }).why).toContain('marketing');
  });

  it('logs incoming messages and other webhook fields', () => {
    const [incoming] = describeWebhook(
      payload({ messages: [{ id: 'w3', from: '917777', type: 'button', button: { text: 'Know More' } }] }),
    );
    expect(incoming).toMatchObject({ kind: 'message.incoming', phone: '917777' });
    expect(incoming.summary).toContain('“Know More”');

    const [tpl] = describeWebhook(
      payload({ event: 'REJECTED', message_template_name: 'promo' }, 'message_template_status_update'),
    );
    expect(tpl).toMatchObject({ kind: 'webhook.message_template_status_update', level: 'warning' });
    expect(tpl.summary).toBe('Meta: message_template_status_update → REJECTED (promo)');
  });
});

describe('webhook signature reasons', () => {
  const make = (secret: string) =>
    new CloudApiWebhookService({ get: () => secret } as never, { entries: () => [] } as never);

  it('says exactly why a webhook was rejected', () => {
    const body = Buffer.from('{"a":1}');
    const good = `sha256=${createHmac('sha256', 'right').update(body).digest('hex')}`;
    expect(make('right').signatureProblem(body, good)).toBeNull();
    expect(make('wrong').signatureProblem(body, good)).toContain('different Meta app');
    expect(make('right').signatureProblem(body, undefined)).toContain('no X-Hub-Signature-256');
  });
});

describe('whatsapp events storage', () => {
  it('stores events and filters them by number and search', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [WhatsAppEvent] });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddWhatsAppEvents1789100000000().up(qr);
    await new AddWhatsAppEvents1789100000000().up(qr); // idempotent
    const logs = new WhatsAppLogsService(ds.getRepository(WhatsAppEvent));

    logs.record({ sessionId: 's1', kind: 'send.accepted', waMessageId: 'wamid.ABC', phone: '919999', summary: 'Sent' });
    logs.record({ sessionId: 's2', kind: 'send.accepted', summary: 'Other business' });
    logs.record({ kind: 'webhook.unmatched', level: 'error', summary: 'Unmatched' });
    await new Promise(r => setTimeout(r, 50)); // record() is fire-and-forget

    expect((await logs.list({ sessionIds: ['s1'], includeGlobal: false })).map(e => e.summary)).toEqual(['Sent']);
    expect(await logs.list({ sessionIds: ['s1'], includeGlobal: false, search: 'ABC' })).toHaveLength(1);
    expect(await logs.list({ sessionIds: ['s1'], includeGlobal: false, search: '919999' })).toHaveLength(1);
    expect(await logs.list({ sessionIds: ['s1'], includeGlobal: true })).toHaveLength(2);
    expect(await logs.list({ sessionIds: [], includeGlobal: false })).toEqual([]);
    expect((await logs.lastSeen(['s1'])).unmatched24h).toBe(1);

    logs.record({ kind: 'webhook.rejected', level: 'error', summary: 'Rejected' });
    await new Promise(r => setTimeout(r, 50));
    expect(await logs.lastSeen(['s1'])).toMatchObject({ rejected24h: true, accepted24h: true });
    await ds.getRepository(WhatsAppEvent).delete({ kind: 'webhook.unmatched' });
    expect(await logs.lastSeen(['s1'])).toMatchObject({ rejected24h: true, accepted24h: false });
    await ds.destroy();
  });
});

describe('WhatsAppLogsService totals and cleanup', () => {
  let ds: DataSource;
  let logs: WhatsAppLogsService;
  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [WhatsAppEvent] });
    await ds.initialize();
    await new AddWhatsAppEvents1789100000000().up(ds.createQueryRunner());
    logs = new WhatsAppLogsService(ds.getRepository(WhatsAppEvent));
  });
  afterEach(() => ds.destroy());
  const add = (kind: string, waMessageId: string | null, extra: Partial<WhatsAppEvent> = {}) =>
    ds.getRepository(WhatsAppEvent).save({ sessionId: 's1', kind, waMessageId, summary: kind, ...extra });

  it('counts each message once, however many events it has', async () => {
    for (const k of ['send.accepted', 'status.sent', 'status.delivered', 'status.read']) await add(k, 'm1');
    for (const k of ['send.accepted', 'status.delivered']) await add(k, 'm2');
    for (const k of ['send.accepted', 'status.failed']) await add(k, 'm3');
    await add('send.accepted', 'm4');
    await add('send.rejected', null);
    await add('message.incoming', 'in1');
    await add('send.accepted', 'x', { sessionId: 's2' });
    await add('send.accepted', 'old', { createdAt: new Date(Date.now() - 2 * 3_600_000) });

    expect(await logs.stats({ sessionIds: ['s1'], includeGlobal: false, sinceMinutes: 60 })).toEqual({
      total: 5,
      delivered: 2,
      read: 1,
      failed: 2,
      deliveryRate: 40,
    });
    expect(await logs.stats({ sessionIds: [], includeGlobal: false })).toMatchObject({ total: 0, deliveryRate: null });
  });

  it('returns only what is new when asked for events after a moment', async () => {
    await add('send.accepted', 'old', { createdAt: new Date(Date.now() - 60_000) });
    await add('send.accepted', 'new');
    const after = new Date(Date.now() - 30_000).toISOString();
    const rows = await logs.list({ sessionIds: ['s1'], includeGlobal: false, after });
    expect(rows.map(e => e.waMessageId)).toEqual(['new']);
  });

  it('deletes events older than 7 days at start, without waiting for new ones', async () => {
    await add('send.accepted', 'old', { createdAt: new Date(Date.now() - 8 * 86_400_000) });
    await add('send.accepted', 'new');
    logs.onApplicationBootstrap();
    await new Promise(r => setTimeout(r, 50));
    logs.onModuleDestroy();
    expect((await ds.getRepository(WhatsAppEvent).find()).map(e => e.waMessageId)).toEqual(['new']);
  });
});

describe('health check and other accounts', () => {
  it('does not tell a customer the ids of another account’s numbers', async () => {
    const engines = new EngineRegistry();
    for (const sessionId of ['mine', 'theirs']) {
      const engine = new CloudApiAdapter({ sessionId, accessToken: 't', phoneNumberId: '111', wabaId: 'W' });
      jest.spyOn(engine, 'getPhoneNumberStatus').mockResolvedValue({});
      jest.spyOn(engine, 'getSubscribedApps').mockResolvedValue([]);
      engines.set(sessionId, engine);
    }
    const seen = {
      lastWebhookAt: null,
      rejected24h: false,
      accepted24h: false,
      unmatched24h: 4,
      lastUnmatched: { details: { phoneNumberId: '999' } },
    };
    const health = new WhatsAppHealthService(
      engines,
      { lastSeen: () => Promise.resolve(seen) } as never,
      { get: () => 'secret' } as never,
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'A' }) } as never,
      { findOne: () => Promise.resolve(null) } as never,
      { findOne: () => Promise.resolve(null), find: () => Promise.resolve([]) } as never,
    );
    const customer = await health.check('mine', { visible: ['mine'], platformAdmin: false });
    expect(customer.find(c => c.id === 'twin')?.detail).toContain('Another account');
    expect(JSON.stringify(customer)).not.toMatch(/theirs|999/);
    const admin = await health.check('mine', { visible: ['mine', 'theirs'], platformAdmin: true });
    expect(admin.find(c => c.id === 'twin')?.detail).toContain('theirs');
    expect(JSON.stringify(admin)).toContain('999');
  });
});

describe('register number from the health check', () => {
  const healthWith = (engine: CloudApiAdapter, record = jest.fn()) => {
    const engines = new EngineRegistry();
    engines.set('s1', engine);
    return new WhatsAppHealthService(engines, { record } as never, {} as never, {} as never, {} as never, {} as never);
  };

  it('offers “Register number” when Meta says the number is not connected', async () => {
    const engine = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: '111', wabaId: 'W' });
    jest.spyOn(engine, 'getPhoneNumberStatus').mockResolvedValue({ status: 'PENDING' });
    jest.spyOn(engine, 'getSubscribedApps').mockResolvedValue([]);
    const engines = new EngineRegistry();
    engines.set('s1', engine);
    const health = new WhatsAppHealthService(
      engines,
      { lastSeen: () => Promise.resolve({}) } as never,
      { get: () => 'x' } as never,
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'A' }) } as never,
      { findOne: () => Promise.resolve(null) } as never,
      { findOne: () => Promise.resolve(null) } as never,
    );
    const checks = await health.check('s1', { visible: ['s1'], platformAdmin: false });
    expect(checks.find(c => c.id === 'phone')?.action).toBe('register_number');
  });

  it('does not offer Register for a WhatsApp Business app number, and says what to do instead', async () => {
    const engine = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: '111', wabaId: 'W' });
    jest.spyOn(engine, 'getPhoneNumberStatus').mockResolvedValue({ status: 'DISCONNECTED' });
    jest.spyOn(engine, 'isOnBizApp').mockResolvedValue(true);
    jest.spyOn(engine, 'getSubscribedApps').mockResolvedValue([]);
    const engines = new EngineRegistry();
    engines.set('s1', engine);
    const health = new WhatsAppHealthService(
      engines,
      { lastSeen: () => Promise.resolve({}) } as never,
      { get: () => 'x' } as never,
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'A' }) } as never,
      { findOne: () => Promise.resolve(null) } as never,
      { findOne: () => Promise.resolve(null) } as never,
    );
    const phone = (await health.check('s1', { visible: ['s1'], platformAdmin: false })).find(c => c.id === 'phone');
    expect(phone?.action).toBeUndefined();
    expect(phone?.fix).toContain('WhatsApp Business app');
  });

  it('explains Meta’s refusal to register a WhatsApp Business app number', async () => {
    const engine = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: '111', wabaId: 'W' });
    jest
      .spyOn(engine, 'registerNumber')
      .mockRejectedValue(
        new GraphApiError('Graph API error 100: Register endpoint is not available for SMB businesses', 100),
      );
    const r = await healthWith(engine).registerNumber('s1', '654321');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('WhatsApp Business app');
  });

  it('registers with the PIN and keeps the PIN out of the log', async () => {
    const engine = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: '111', wabaId: 'W' });
    const register = jest.spyOn(engine, 'registerNumber').mockResolvedValue(true);
    const record = jest.fn();
    const r = await healthWith(engine, record).registerNumber('s1', '654321');
    expect(register).toHaveBeenCalledWith('654321');
    expect(r.ok).toBe(true);
    expect(JSON.stringify(record.mock.calls)).not.toContain('654321');
  });
});

describe('throughputLevel', () => {
  it("reads Meta's throughput level and ignores anything else", () => {
    expect(throughputLevel({ level: 'STANDARD' })).toBe('STANDARD');
    expect(throughputLevel(undefined)).toBe('');
    expect(throughputLevel('HIGH')).toBe('');
  });
});
