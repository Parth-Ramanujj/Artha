import { DataSource } from 'typeorm';
import { SocialAccount } from './entities/social-automation.entity';
import { SocialAlertService } from './social-alert.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

/** Telegram is faked at fetch, e-mail at the integration. */
describe('alerts that something needs a person', () => {
  let ds: DataSource;
  let service: SocialAlertService;
  let sendEmail: jest.Mock;
  let telegram: jest.SpyInstance;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [SocialAccount], synchronize: true });
    await ds.initialize();
    sendEmail = jest.fn().mockResolvedValue(undefined);
    telegram = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } })));
    service = new SocialAlertService(ds.getRepository(SocialAccount), {
      findAll: () =>
        Promise.resolve([
          { id: 'other', type: 'webhook' },
          { id: 'mail', type: 'email_smtp' },
        ]),
      sendEmail,
    } as never);
  });
  afterEach(async () => {
    telegram.mockRestore();
    await ds.destroy();
  });

  const bot = (businessId: string, accessToken: string) =>
    ds.getRepository(SocialAccount).save({
      businessId,
      platform: 'telegram',
      accountName: 'bot',
      accountId: accessToken,
      accessToken,
      status: 'connected',
      metadata: '{}',
    });
  const alert = (reportSettings: object) =>
    service.alert(
      { businessId: 'mine', accountName: 'Cakes', reportSettings: JSON.stringify(reportSettings) },
      'Complaint',
      'Bad cake',
    );

  it("goes through this business's own Telegram bot, and then not by e-mail too", async () => {
    await bot('theirs', 'THEIRS');
    await bot('mine', 'MINE');
    expect(await alert({ telegramChatId: '42', emails: ['a@b.co'] })).toEqual(['telegram']);
    expect(telegram).toHaveBeenCalledTimes(1);
    const [url, init] = telegram.mock.calls[0] as [string, { body: string }];
    expect(url).toContain('/botMINE/sendMessage');
    expect(JSON.parse(init.body)).toMatchObject({ chat_id: '42', text: 'Complaint (Cakes)\n\nBad cake' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("goes by e-mail to valid addresses when the business has no bot, never through another's", async () => {
    await bot('theirs', 'THEIRS');
    expect(await alert({ telegramChatId: '42', emails: ['a@b.co', 'not an address'] })).toEqual(['email:a@b.co']);
    expect(telegram).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledWith('mail', 'mine', {
      to: 'a@b.co',
      subject: 'Complaint: Cakes',
      text: 'Complaint (Cakes)\n\nBad cake',
    });
  });

  it('never fails the caller', async () => {
    sendEmail.mockRejectedValue(new Error('smtp down'));
    expect(await alert({ emails: ['a@b.co'] })).toEqual([]);
    expect(await alert({})).toEqual([]);
  });
});
