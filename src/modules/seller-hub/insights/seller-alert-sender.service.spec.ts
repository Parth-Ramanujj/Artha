import { createHmac } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DataSource, IsNull } from 'typeorm';
import { SsrfBlockedError, withSafeFetch } from '../../../common/security/ssrf-guard';
import { telegramSendMessage } from '../../social-automation/services/telegram.api';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerSettings } from '../entities/seller-settings.entity';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { SellerTickService } from '../seller-tick.service';
import { SaveAlertSettingsDto } from './insights.dto';
import { SellerAlertSenderService } from './seller-alert-sender.service';

jest.mock('../../../common/security/ssrf-guard', () => ({
  ...jest.requireActual<object>('../../../common/security/ssrf-guard'),
  withSafeFetch: jest.fn(),
}));
jest.mock('../../social-automation/services/telegram.api', () => ({ telegramSendMessage: jest.fn() }));

const TOKEN = '123456789:AAExampleExampleExampleExample';
const HOOK = 'https://hooks.example.in/artha';
const telegram = jest.mocked(telegramSendMessage);
const webhook = jest.mocked(withSafeFetch) as unknown as jest.Mock<
  Promise<unknown>,
  [url: string, init: { headers: Record<string, string>; body: string }, use: (r: object) => unknown]
>;

describe('SellerAlertSenderService (SQLite)', () => {
  let ds: DataSource;
  let service: SellerAlertSenderService;
  let suspended: string[];
  let ended: string[];
  let mail: { id: string; type: string; enabled: boolean }[];
  const logInfo = jest.fn();
  const sendEmail = jest.fn();
  const env = { ...process.env };

  const alerts = () => ds.getRepository(SellerAlert);
  const add = async (text: string, over: Partial<SellerAlert> = {}) =>
    (
      await alerts().insert({
        businessId: 'biz-a',
        dedupeKey: `${text}:${Math.random()}`,
        level: 'info',
        text,
        createdAt: new Date(),
        ...over,
      })
    ).identifiers[0].id as string;
  const waiting = () => alerts().countBy({ sentAt: IsNull() });
  const texts = () => telegram.mock.calls.map(c => c[2]);
  const make = () =>
    new SellerAlertSenderService(
      ds.getRepository(SellerSettings),
      alerts(),
      new SellerSettingsService(ds.getRepository(SellerSettings), ds.getRepository(SellerPlatform), {} as never),
      { findAll: () => Promise.resolve(mail), sendEmail } as never,
      { logInfo } as never,
      { suspendedIds: () => Promise.resolve(suspended) } as never,
      new SellerTickService(),
      { planEnded: (id: string) => Promise.resolve(ended.includes(id)) } as never,
    );

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'a test key';
    process.env.DASHBOARD_URL = 'https://artha.example.in/';
    jest.resetAllMocks();
    webhook.mockImplementation((_url, _init, use) => Promise.resolve(use({ ok: true, status: 200 })));
    [suspended, ended, mail] = [[], [], []];
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerAlert, SellerPlatform, SellerSettings],
      synchronize: true,
    }).initialize();
    service = make();
  });
  afterEach(async () => {
    process.env = { ...env };
    await ds.destroy();
  });

  describe('settings', () => {
    it('stores the token and the secret encrypted, and answers only whether they are there', async () => {
      const answer = await service.save('biz-a', {
        telegramToken: TOKEN,
        telegramChatId: '-1001234567890',
        webhookUrl: HOOK,
        webhookSecret: 'very secret',
      });
      expect(answer).toEqual({
        hasTelegramToken: true,
        telegramChatId: '-1001234567890',
        webhookHost: new URL(HOOK).host,
        hasWebhookSecret: true,
        alertEmail: null,
        canEmail: false,
        canSaveSecrets: true,
      });
      const [row] = await ds.query<Record<string, string>[]>('SELECT * FROM seller_settings');
      expect(row.telegramToken).toMatch(/^v1\./);
      expect(row.webhookSecret).toMatch(/^v1\./);
      expect(row.webhookUrl).toMatch(/^v1\./);
      const log = JSON.stringify(logInfo.mock.calls);
      for (const secret of [TOKEN, 'very secret', HOOK, '-1001234567890']) expect(log).not.toContain(secret);
      expect(log).toContain('telegramToken');
      expect((await service.get('biz-b')).hasTelegramToken).toBe(false);
    });

    it('takes no secret while the server cannot encrypt, and says so', async () => {
      delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
      await expect(service.save('biz-a', { telegramToken: TOKEN, telegramChatId: '1' })).rejects.toThrow('safely');
      await expect(service.save('biz-a', { webhookUrl: HOOK })).rejects.toThrow('safely');
      expect(await ds.getRepository(SellerSettings).count()).toBe(0);
      expect((await service.get('biz-a')).canSaveSecrets).toBe(false);
    });

    it('needs the token and the chat together, and an email account for an email address', async () => {
      await expect(service.save('biz-a', { telegramToken: TOKEN })).rejects.toThrow('both');
      await expect(service.save('biz-a', { alertEmail: 'asha@example.in' })).rejects.toThrow('Integrations');
      await service.save('biz-a', { telegramToken: TOKEN, telegramChatId: '1' });
      await expect(service.save('biz-a', { telegramChatId: null })).rejects.toThrow('both');
      expect((await service.save('biz-a', { telegramToken: null, telegramChatId: null })).hasTelegramToken).toBe(false);
    });

    it('refuses a webhook without https, and a token that is none', () => {
      const wrong = (dto: object) => validateSync(plainToInstance(SaveAlertSettingsDto, dto)).map(e => e.property);
      expect(wrong({ webhookUrl: 'http://hooks.example.in' })).toEqual(['webhookUrl']);
      expect(wrong({ telegramToken: 'hello', telegramChatId: 'my chat' })).toEqual(['telegramToken', 'telegramChatId']);
      expect(wrong({ webhookUrl: HOOK, telegramToken: TOKEN, telegramChatId: '@my_shop', webhookSecret: '' })).toEqual(
        [],
      );
    });
  });

  describe('sending', () => {
    const connect = (businessId = 'biz-a') => service.save(businessId, { telegramToken: TOKEN, telegramChatId: '42' });

    it('starts with one message about what is open: 10 lines and the count, the urgent ones first', async () => {
      for (let i = 1; i <= 36; i++) await add(`Order ${i} came`, { link: `orders?q=${i}` });
      await add('Order 7 is late', {
        level: 'error',
        link: 'orders?q=7',
        createdAt: new Date(Date.now() - 5 * 86_400_000),
      });
      await add('Seen already', { readAt: new Date() });
      await connect();
      await service.sendAll();
      expect(telegram).toHaveBeenCalledTimes(1);
      expect(telegram.mock.calls[0].slice(0, 2)).toEqual([TOKEN, '42']);
      const parts = texts()[0].split('\n\n');
      expect(parts[0]).toBe('Seller Hub: 37 open alerts. The first 10:');
      expect(parts[1]).toBe('Urgent: Order 7 is late\nhttps://artha.example.in/seller-hub?tab=orders&q=7');
      expect(parts).toHaveLength(11);

      await service.sendAll();
      expect(telegram).toHaveBeenCalledTimes(1);
      await add('Order 99 came', { link: 'orders?q=99' });
      await service.sendAll();
      await service.sendAll();
      expect(texts().slice(1)).toEqual([
        'Seller Hub\n\nOrder 99 came\nhttps://artha.example.in/seller-hub?tab=orders&q=99',
      ]);
    });

    it('starts again for another chat, also when nothing was open the first time', async () => {
      await connect();
      await service.sendAll();
      expect(telegram).not.toHaveBeenCalled();
      await add('One');
      await service.sendAll();
      await service.save('biz-a', { telegramChatId: '43' });
      await service.sendAll();
      expect(telegram.mock.calls.map(c => c[1])).toEqual(['42', '43']);
    });

    it('signs the webhook: base64url of the HMAC-SHA256 of the body that was sent', async () => {
      await service.save('biz-a', { webhookUrl: HOOK, webhookSecret: 'very secret' });
      const at = new Date();
      const id = await add('SHIRT-L is out of stock', { level: 'warning', link: 'stock?q=SHIRT-L', createdAt: at });
      await service.sendAll();
      const [url, { headers, body }] = webhook.mock.calls[0];
      expect(url).toBe(HOOK);
      expect(JSON.parse(body)).toEqual({
        source: 'artha-seller-hub',
        alerts: [
          {
            id,
            at: at.toISOString(),
            level: 'warning',
            text: 'SHIRT-L is out of stock',
            url: 'https://artha.example.in/seller-hub?tab=stock&q=SHIRT-L',
          },
        ],
      });
      expect(headers['X-Signature']).toBe(createHmac('sha256', 'very secret').update(body).digest('base64url'));

      await service.save('biz-a', { webhookSecret: null });
      await add('Next');
      await service.sendAll();
      expect(webhook.mock.calls[1][1].headers).not.toHaveProperty('X-Signature');
    });

    it('tries a failing way again every minute for 24 hours, without repeating what the other way got', async () => {
      await connect();
      await service.save('biz-a', { webhookUrl: HOOK });
      await service.sendAll();
      webhook.mockImplementation((_url, _init, use) => Promise.resolve(use({ ok: false, status: 500 })));
      await add('One');
      await service.sendAll();
      await add('Two');
      await service.sendAll();
      expect(texts()).toEqual(
        ['Seller Hub\n\nOne', 'Seller Hub\n\nTwo'].map(t => expect.stringContaining(t) as string),
      );
      expect(webhook).toHaveBeenCalledTimes(2);
      expect(await waiting()).toBe(2);

      webhook.mockImplementation((_url, _init, use) => Promise.resolve(use({ ok: true, status: 200 })));
      await alerts().update({ text: 'One' }, { createdAt: new Date(Date.now() - 25 * 3_600_000) });
      await service.sendAll();
      expect(
        (JSON.parse(webhook.mock.calls[2][1].body) as { alerts: { text: string }[] }).alerts.map(a => a.text),
      ).toEqual(['Two']);
      expect(await waiting()).toBe(1);
      await service.sendAll();
      expect([webhook.mock.calls.length, telegram.mock.calls.length]).toEqual([3, 2]);
    });

    it('goes on with the other businesses when one fails, and leaves out suspended ones and ended plans', async () => {
      for (const id of ['biz-a', 'biz-b', 'biz-c', 'biz-d']) {
        await service.save(id, { telegramToken: TOKEN, telegramChatId: id.replace('biz-', '@shop_') });
        await add(`Alert of ${id}`, { businessId: id });
      }
      suspended = ['biz-c'];
      ended = ['biz-d'];
      telegram.mockImplementation((_token, chat) =>
        chat === '@shop_a' ? Promise.reject(new Error('Bad Request: chat not found')) : Promise.resolve('1'),
      );
      await service.sendAll();
      expect(telegram.mock.calls.map(c => c[1]).sort()).toEqual(['@shop_a', '@shop_b']);
      expect(await alerts().find({ order: { businessId: 'ASC' } })).toMatchObject([
        { businessId: 'biz-a', sentAt: null },
        { businessId: 'biz-b', sentAt: expect.any(Date) as Date },
        { businessId: 'biz-c', sentAt: null },
        { businessId: 'biz-d', sentAt: null },
      ]);
    });

    it('sends only warnings and errors by email, from the account of the business', async () => {
      mail = [{ id: 'int-1', type: 'email_smtp', enabled: true }];
      await service.save('biz-a', { alertEmail: 'asha@example.in' });
      await add('Order 1 came');
      await add('Order 2 is late', { level: 'error' });
      await service.sendAll();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail.mock.calls[0]).toMatchObject([
        'int-1',
        'biz-a',
        { to: 'asha@example.in', subject: 'Seller Hub: Order 2 is late' },
      ]);
      expect(await waiting()).toBe(0);
    });
  });

  it('tests each way and says in plain words what went wrong', async () => {
    await expect(service.test('biz-a')).rejects.toThrow('first');
    await service.save('biz-a', { telegramToken: TOKEN, telegramChatId: '42', webhookUrl: HOOK });
    telegram.mockRejectedValue(new Error('Bad Request: chat not found'));
    const results = async () => (await service.test('biz-a')).results.map(r => r.error);
    expect(await results()).toEqual(['Bad Request: chat not found', null]);
    webhook.mockImplementation((_url, _init, use) => Promise.resolve(use({ ok: false, status: 404 })));
    expect((await results())[1]).toBe('The webhook answered with the error 404');
    webhook.mockRejectedValue(new SsrfBlockedError('resolves to 10.0.0.5'));
    expect((await results())[1]).toBe('Destination address is not allowed');
    webhook.mockRejectedValue(new TypeError('fetch failed'));
    expect((await results())[1]).toBe('The address could not be reached');
    expect((await ds.getRepository(SellerSettings).findOneByOrFail({})).telegramStarted).toBe(false);
  });
});
