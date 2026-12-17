import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { Business } from '../business/entities/business.entity';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Message, MessageDirection, MessageStatus } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { GrowthGreetingLog, GrowthLink, GrowthSettings } from './entities/growth.entity';
import { GrowthPublicController } from './growth-public.controller';
import { GrowthController } from './growth.controller';
import { GrowthService } from './growth.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const me = { businessId: 'mine' } as ApiKey;
const other = { businessId: 'theirs' } as ApiKey;
const LINK = { name: ' Shop door ', phone: '+91 99999 99991', prefillText: 'Hello' };

/** What a handler answered through the Express response. */
function fakeRes() {
  const out = { type: '', body: '', redirect: '', headers: {} as Record<string, string> };
  const res = {
    req: { protocol: 'https', get: () => 'api.example' },
    type: (t: string) => ((out.type = t), res),
    set: (k: string, v: string) => ((out.headers[k] = v), res),
    send: (b: string) => ((out.body = b), res),
    redirect: (_code: number, url: string) => void (out.redirect = url),
  };
  return { out, res: res as never };
}

describe('growth settings and links stay inside their own business', () => {
  let ds: DataSource;
  let growth: GrowthController;
  let open: GrowthPublicController;
  let sendSummary: jest.Mock;
  let myNumber: string;
  let theirNumber: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Business,
        ContactConsent,
        Conversation,
        GrowthGreetingLog,
        GrowthLink,
        GrowthSettings,
        Message,
        Session,
      ],
      synchronize: true,
    });
    await ds.initialize();
    const number = async (businessId: string) =>
      (await ds.getRepository(Session).save({ name: `${businessId}-number`, businessId })).id;
    myNumber = await number('mine');
    theirNumber = await number('theirs');
    const service = new GrowthService(
      ds.getRepository(GrowthSettings),
      ds.getRepository(GrowthLink),
      ds.getRepository(GrowthGreetingLog),
      ds.getRepository(Session),
      ds.getRepository(Message),
      ds.getRepository(ContactConsent),
      ds.getRepository(Conversation),
    );
    sendSummary = jest.fn((s: GrowthSettings) => Promise.resolve({ text: s.businessId }));
    growth = new GrowthController(service, { sendSummary, composeSummary: sendSummary } as never, {} as never);
    open = new GrowthPublicController(service);
  });

  afterEach(() => ds.destroy());

  it("refuses another business's WhatsApp number for greetings and the summary", async () => {
    await expect(growth.updateSettings(me, { sessionId: theirNumber })).rejects.toThrow('one of your WhatsApp numbers');
    await expect(growth.updateSettings(me, { sessionId: theirNumber, greetingsEnabled: true })).rejects.toThrow(
      'one of your WhatsApp numbers',
    );
    expect(await growth.getSettings(me)).toMatchObject({ sessionId: null, greetingsEnabled: false });
    const saved = await growth.updateSettings(me, { sessionId: myNumber, greetingsEnabled: true });
    expect(saved.greetingsNextRunAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await growth.getSettings(other)).toMatchObject({ sessionId: null, greetingsEnabled: false });
  });

  it('turns nothing on without the number, owner phone or timezone it needs', async () => {
    await expect(growth.updateSettings(me, { greetingsEnabled: true })).rejects.toThrow('number to send from');
    await expect(growth.updateSettings(me, { sessionId: myNumber, summaryEnabled: true })).rejects.toThrow(
      'owner phone',
    );
    await expect(growth.updateSettings(me, { ownerPhone: '123' })).rejects.toThrow('country code');
    await expect(growth.updateSettings(me, { timezone: 'Mars/Base' })).rejects.toThrow('Unknown timezone');
    const on = { sessionId: myNumber, ownerPhone: '+91 99999 99991', summaryEnabled: true };
    expect(await growth.updateSettings(me, on)).toMatchObject({ ownerPhone: '919999999991' });
    expect(await growth.updateSettings(me, { summaryEnabled: false })).toMatchObject({ summaryNextRunAt: null });
  });

  it("the summary routes use the caller's own settings", async () => {
    expect(await growth.sendSummary(me)).toEqual({ text: 'mine' });
    expect(await growth.previewSummary(other)).toEqual({ text: 'theirs' });
  });

  it("a link id of another business is 'not found' on every route", async () => {
    const link = await growth.createLink(me, LINK);
    expect(link).toMatchObject({ name: 'Shop door', phone: '919999999991' });
    await expect(growth.updateLink(other, link.id, LINK)).rejects.toThrow('Link not found');
    await expect(growth.deleteLink(other, link.id)).rejects.toThrow('Link not found');
    await expect(growth.qr(other, link.id, undefined, fakeRes().res)).rejects.toThrow('Link not found');
    expect(await growth.listLinks(other)).toEqual([]);

    expect(await growth.updateLink(me, link.id, { ...LINK, name: 'Till' })).toMatchObject({
      name: 'Till',
      ref: link.ref,
    });
    await expect(growth.createLink(me, { ...LINK, phone: '12' })).rejects.toThrow('country code');
    const { out, res } = fakeRes();
    await growth.qr(me, link.id, 'javascript:alert(1)', res);
    expect(out.type).toBe('image/svg+xml');
    expect(out.body).toContain('<svg');
    expect(await growth.deleteLink(me, link.id)).toEqual({ deleted: true });
    expect(await growth.listLinks(me)).toEqual([]);
  });

  it('a scan is counted and only ever opens WhatsApp; an unknown code is not found', async () => {
    const { ref } = await growth.createLink(me, LINK);
    const { out, res } = fakeRes();
    await open.redirect(ref, res);
    expect(out.redirect).toBe(`https://wa.me/919999999991?text=${encodeURIComponent(`Hello [ref:${ref}]`)}`);
    expect((await growth.listLinks(me))[0]).toMatchObject({ scans: 1 });
    const widget = fakeRes();
    await open.widget(ref, widget.res);
    expect(widget.out.body).toContain(`https://api.example/api/g/${ref}`);
    for (const bad of ['deadbeef', "x' OR 1=1"]) {
      await expect(open.redirect(bad, res)).rejects.toThrow('Not Found');
      await expect(open.widget(bad, res)).rejects.toThrow('Not Found');
    }
  });

  it("the compliance page counts only the business's own messages, opt-outs and greetings", async () => {
    const message = (sessionId: string, status: MessageStatus) => ({
      sessionId,
      status,
      chatId: 'x@c.us',
      from: 'a',
      to: 'b',
      direction: MessageDirection.OUTGOING,
    });
    await ds
      .getRepository(Message)
      .save([
        message(myNumber, MessageStatus.SENT),
        message(myNumber, MessageStatus.FAILED),
        message(theirNumber, MessageStatus.FAILED),
      ]);
    const consent = (businessId: string) => ({
      businessId,
      waContactId: '919999999991',
      channel: 'whatsapp',
      status: ConsentStatus.OPTED_OUT,
      source: 'form',
      revokedAt: new Date(),
    });
    await ds.getRepository(ContactConsent).save([consent('mine'), consent('theirs')]);
    const chat = (businessId: string, sessionId: string) => ({
      businessId,
      sessionId,
      chatId: 'x@c.us',
      tags: ['dnd'],
    });
    await ds.getRepository(Conversation).save([chat('mine', myNumber), chat('theirs', theirNumber)]);
    await ds.getRepository(GrowthGreetingLog).save({
      businessId: 'theirs',
      chatId: 'x@c.us',
      kind: 'birthday',
      periodKey: '2026',
    });

    const page = await growth.compliance(me, 30);
    expect(page).toMatchObject({ sent: 2, failed: 1, optOuts: 1, dndChats: 1, peakPerHour: 2 });
    expect(page.sessions.map(s => s.sessionId)).toEqual([myNumber]);
    expect(page.proof).toHaveLength(1);
    expect(await growth.greetings(me)).toEqual([]);
    expect(await growth.greetings(other)).toHaveLength(1);
  });
});
