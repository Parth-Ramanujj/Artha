import { DataSource } from 'typeorm';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from './entities/sales-agent.entity';
import { defaultConfig, type Paged, SalesAgentService } from './sales-agent.service';
import { inQuietHours, phoneToChatId } from './sales-rules';
import { SalesSenderService } from './sender.service';
import { NotSentError, type SalesChannel } from './channels/sales-channel';

/** The service on a real database: what the in-memory fakes of sales-flow.spec cannot show. */
describe('SalesAgentService on SQLite', () => {
  let ds: DataSource;
  let service: SalesAgentService;
  let sender: SalesSenderService;

  beforeEach(async () => {
    const entities = [SalesAgentConfig, SalesCompany, SalesProspect, SalesOutboxItem, SalesConversation, SalesActivity];
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, synchronize: true });
    await ds.initialize();
    await ds.getRepository(SalesAgentConfig).save(defaultConfig('biz'));
    const repos = [SalesOutboxItem, SalesProspect, SalesConversation, SalesActivity].map(e => ds.getRepository(e));
    const campaigns = { isOptedOut: () => Promise.resolve(false) };
    sender = new (SalesSenderService as unknown as new (...a: unknown[]) => SalesSenderService)(...repos, campaigns);
    sender.pause = () => Promise.resolve();
    const args: unknown[] = [[], null, null, null, sender, null, ...entities.map(e => ds.getRepository(e))];
    service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
  });
  afterEach(() => ds.destroy());

  const prospect = (over: Partial<SalesProspect> = {}) =>
    ds.getRepository(SalesProspect).save({ businessId: 'biz', phone: '919876543210', status: 'contacted', ...over });
  const message = (p: SalesProspect, over: Partial<SalesOutboxItem> = {}) =>
    ds.getRepository(SalesOutboxItem).save({
      businessId: 'biz',
      prospectId: p.id,
      channel: 'whatsapp',
      body: 'Hi Asha',
      status: 'sent',
      sendAt: new Date(),
      ...over,
    } as SalesOutboxItem);

  it('refuses messages sent by hand in quiet hours, before anything is sent or saved, but not while paused', async () => {
    const send = jest.fn(() => Promise.resolve({ messageId: 'm' }));
    const channel = { name: 'whatsapp', isReady: () => true, recipientFor: () => 'x', send };
    Object.assign(service, { channels: [channel] });
    await service.setPaused('biz', true);
    const p = await prospect();
    const conv = await ds
      .getRepository(SalesConversation)
      .save({ businessId: 'biz', prospectId: p.id, channel: 'whatsapp', thread: [] });
    const reply = () => service.replyInConversation('biz', conv.id, 'Sure');
    const toList = () => service.sendNow('biz', [p.id], 'Hello');
    const at = (iso: string) => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'], now: new Date(iso) });
    };
    try {
      at('2026-12-17T16:30:00Z'); // 22:00 in India
      const why = 'Not sent: these are quiet hours. You can send again after 09:00 (Asia/Kolkata time)';
      await expect(reply()).rejects.toThrow(why);
      await expect(toList()).rejects.toThrow(why);
      expect(send).not.toHaveBeenCalled();
      expect(await ds.getRepository(SalesOutboxItem).count()).toBe(0);
      expect((await ds.getRepository(SalesConversation).findOneByOrFail({ id: conv.id })).thread).toEqual([]);

      at('2026-12-17T06:30:00Z'); // noon in India
      await expect(reply()).resolves.toMatchObject({ status: 'open' });
      await expect(toList()).resolves.toEqual({ sent: 1, failed: [] });

      // 20:59, and the first message takes more than a minute: the rest of the list waits.
      at('2026-12-17T15:29:30Z');
      const second = await prospect({ phone: '919876543211' });
      const third = await prospect({ phone: '919876543212' });
      send.mockImplementationOnce(() => {
        jest.setSystemTime(new Date('2026-12-17T15:31:00Z'));
        return Promise.resolve({ messageId: 'm' });
      });
      const late = await service.sendNow('biz', [second.id, third.id], 'Good evening');
      expect([late.sent, late.failed.map(f => f.error)]).toEqual([1, [why]]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('writes to leads it can reach although older ones cannot be, and takes no new unreachable ones', async () => {
    const channel = {
      name: 'whatsapp',
      isReady: () => true,
      recipientFor: (p: SalesProspect) => phoneToChatId(p.phone),
    };
    const write = jest.fn(() => Promise.resolve(true));
    Object.assign(service, { channels: [channel], writer: { write } });
    const old = new Date(Date.now() - 60_000);
    for (let i = 0; i < 20; i++) await prospect({ phone: `12${i}`, status: 'new', createdAt: old });
    await prospect({ phone: '', email: 'a@b.co', status: 'new', createdAt: old });
    await prospect({ status: 'new' });
    const config = await service.getConfig('biz');
    const cycle = () =>
      (service as unknown as { writePending(c: SalesAgentConfig): Promise<number> }).writePending(config);
    await cycle();
    await cycle();
    expect(write).toHaveBeenCalledWith(config, expect.objectContaining({ phone: '919876543210' }), 'whatsapp', false);
    // The lead with only an email waits for email to be switched on.
    expect(await ds.getRepository(SalesProspect).countBy({ status: 'new' })).toBe(2);

    const rows = [{ phone: '12' }, { email: 'not an email' }, { phone: '98765 43211', email: 'nope' }];
    await expect(service.addProspects('biz', rows)).resolves.toEqual({ added: 1, skipped: 2, invalid: 2 });
  });

  it('keeps nights in India quiet by default, and takes only timezones that exist', async () => {
    const schedule = (await service.getConfig('biz')).schedule;
    expect(inQuietHours(schedule, new Date('2026-12-17T16:30:00Z'))).toBe(true); // 22:00 in India
    expect(inQuietHours({ ...schedule, timezone: 'India' }, new Date('2026-12-17T16:30:00Z'))).toBe(true);
    await expect(service.updateConfig('biz', { schedule: { timezone: 'India' } })).rejects.toThrow('not a timezone');
    const saved = await service.updateConfig('biz', { schedule: { timezone: 'Asia/Dubai' } });
    expect(saved.schedule.timezone).toBe('Asia/Dubai');
  });

  it('rejecting a follow-up keeps the approved first message; rejecting the first cancels the rest', async () => {
    const p = await prospect({ status: 'queued' });
    const step1 = await message(p, { step: 1, status: 'approved' });
    const step2 = await message(p, { step: 2, status: 'pending_review' });
    const step3 = await message(p, { step: 3, status: 'pending_review' });
    const status = async (m: SalesOutboxItem) =>
      (await ds.getRepository(SalesOutboxItem).findOneByOrFail({ id: m.id })).status;

    await service.reject('biz', step2.id);
    expect(await Promise.all([step1, step2, step3].map(status))).toEqual(['approved', 'rejected', 'cancelled']);

    const other = await prospect({ phone: '919876500002', status: 'queued' });
    const first = await message(other, { step: 1, status: 'pending_review' });
    const next = await message(other, { step: 2, status: 'approved' });
    await service.reject('biz', first.id);
    expect(await Promise.all([first, next].map(status))).toEqual(['rejected', 'cancelled']);
    // Back in the owner's hands, not stuck as queued.
    expect((await ds.getRepository(SalesProspect).findOneByOrFail({ id: other.id })).status).toBe('found');
  });

  it('an old unsubscribe link of a merged prospect still works, also after the person was erased', async () => {
    const activity = ds.getRepository(SalesActivity);
    const merged = (id: string, prospectId: string) =>
      activity.save({ id, businessId: 'biz', type: 'prospect_merged', details: { prospectId, row: { name: 'Asha' } } });
    const [kept, erased] = [await prospect(), await prospect({ phone: '919876500009', email: 'a@b.co' })];
    await merged('00000000-0000-4000-8000-000000000001', kept.id);
    await merged('00000000-0000-4000-8000-000000000002', erased.id);
    await message(erased, { channel: 'email' });
    await service.removeProspect('biz', erased.id);
    expect(JSON.stringify(await activity.findOneBy({ id: '00000000-0000-4000-8000-000000000002' }))).not.toContain(
      'Asha',
    );

    await service.unsubscribe('00000000-0000-4000-8000-000000000001');
    await service.unsubscribe('00000000-0000-4000-8000-000000000002');
    expect((await ds.getRepository(SalesProspect).findOneByOrFail({ id: kept.id })).status).toBe('opted_out');
    await expect(service.addProspects('biz', [{ email: 'a@b.co' }])).resolves.toMatchObject({ added: 0 });
    expect(await service.listActivity('biz')).not.toContainEqual(expect.objectContaining({ type: 'prospect_merged' }));
  });

  it('skips a person who was added elsewhere a moment ago', async () => {
    await prospect();
    jest.spyOn(ds.getRepository(SalesProspect), 'findOne').mockResolvedValueOnce(null);
    await expect(service.addProspects('biz', [{ phone: '919876543210' }])).resolves.toMatchObject({ skipped: 1 });
  });

  it('takes back an approved message, but not one that is being sent', async () => {
    const p = await prospect({ status: 'queued' });
    const row = await message(p, { status: 'approved' });
    await service.reject('biz', row.id);
    await ds.getRepository(SalesOutboxItem).update(row.id, { status: 'sending' });
    await expect(service.reject('biz', row.id)).rejects.toThrow('This message is sending');
  });

  it('a lead whose first message may have arrived cannot be sent a second one', async () => {
    const soon = { approvedBy: 'you' as const, status: 'approved' as const, step: 1 };
    const unsure = await prospect({ status: 'queued' });
    await message(unsure, soon);
    const cut = await prospect({ phone: '919876500003', status: 'queued' });
    await message(cut, { ...soon, status: 'sending', updatedAt: new Date(Date.now() - 3_600_000) });
    const channel = {
      name: 'whatsapp',
      isReady: () => true,
      recipientFor: () => 'x',
      dailyCap: () => 9,
      footer: () => '',
      send: () => Promise.reject(new Error('timed out')),
    } as unknown as SalesChannel;
    await sender.drain(await service.getConfig('biz'), [channel], new Date(Date.now() + 1000));
    const prospects = ds.getRepository(SalesProspect);
    expect((await prospects.find()).map(p => p.status)).toEqual(['contacted', 'contacted']);

    const moved = await prospect({ phone: '919876500004', status: 'write_failed' }); // its email could not be written
    await message(moved);
    await expect(service.startOutreach('biz', [unsure.id, cut.id, moved.id])).resolves.toEqual({ started: 0 });
  });

  it('waits with a follow-up while a mailbox could not be read yet, and drops it when it never can be', async () => {
    const env = { BASE_URL: process.env.BASE_URL, RENDER_EXTERNAL_URL: process.env.RENDER_EXTERNAL_URL };
    for (const k of Object.keys(env)) delete process.env[k];
    const p = await prospect({ email: 'a@b.co' });
    const row = { channel: 'email' as const, subject: 'Hello', approvedBy: 'you' as const };
    const old = new Date(Date.now() - 3 * 86_400_000);
    await message(p, { ...row, step: 1, sentAt: old, createdAt: old });
    const next = await message(p, { ...row, step: 2, status: 'approved' });
    let may = true;
    const channel = {
      name: 'email',
      isReady: () => true,
      recipientFor: () => 'a@b.co',
      dailyCap: () => 9,
      footer: () => '',
      readsReplies: () => Promise.resolve(false),
      mayReadReplies: () => Promise.resolve(may),
    } as unknown as SalesChannel;
    const outbox = ds.getRepository(SalesOutboxItem);
    const config = await service.getConfig('biz');
    await sender.drain(config, [channel], new Date(Date.now() + 1000));
    expect((await outbox.findOneByOrFail({ id: next.id })).status).toBe('approved');
    may = false;
    await sender.drain(config, [channel], new Date(Date.now() + 86_400_000));
    expect((await outbox.findOneByOrFail({ id: next.id })).status).toBe('cancelled');
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  });

  it('a lead whose first message failed can be started again and then gets every step', async () => {
    const p = await prospect({ status: 'queued' });
    const soon = { approvedBy: 'you' as const, status: 'approved' as const };
    await message(p, { ...soon, step: 1, createdAt: new Date(Date.now() - 60_000) });
    const old2 = await message(p, { ...soon, step: 2, createdAt: new Date(Date.now() - 60_000) });
    const send = jest
      .fn()
      .mockRejectedValueOnce(new NotSentError('not on WhatsApp'))
      .mockResolvedValue({ messageId: 'm' });
    const channel = {
      name: 'whatsapp',
      isReady: () => true,
      recipientFor: () => 'x',
      dailyCap: () => 9,
      footer: () => '',
      send,
    } as unknown as SalesChannel;
    const config = await service.getConfig('biz');
    const prospects = ds.getRepository(SalesProspect);
    const now = new Date(Date.now() + 1000);
    expect(await sender.drain(config, [channel], now)).toBe(0);
    expect((await prospects.findOneByOrFail({ id: p.id })).status).toBe('write_failed');
    expect((await ds.getRepository(SalesOutboxItem).findOneByOrFail({ id: old2.id })).status).toBe('cancelled');

    await expect(service.startOutreach('biz', [p.id])).resolves.toEqual({ started: 1 });
    await prospects.update(p.id, { status: 'queued' }); // written again
    await message(p, { ...soon, step: 1 });
    await message(p, { ...soon, step: 2 });
    expect(await sender.drain(config, [channel], now)).toBe(1);
    expect(await sender.drain(config, [channel], new Date(now.getTime() + 2 * 86_400_000))).toBe(1);
  });

  it('on a number that needs a template, keeps what really went out and no impossible follow-up', async () => {
    const channel = {
      name: 'whatsapp',
      isReady: () => true,
      recipientFor: () => 'x',
      dailyCap: () => 9,
      footer: () => 'Reply STOP',
      firstTemplate: () => 'intro',
      send: (_c: unknown, msg: { first?: boolean }) =>
        msg.first
          ? Promise.resolve({ messageId: 'm', template: 'intro' })
          : Promise.reject(new NotSentError('only an approved template now')),
    } as unknown as SalesChannel;
    const write = jest.fn(() => Promise.resolve(true));
    Object.assign(service, { channels: [channel], writer: { write } });
    const config = await service.getConfig('biz');
    await prospect({ phone: '919876500003', status: 'new' });
    await (service as unknown as { writePending(c: SalesAgentConfig): Promise<number> }).writePending(config);
    expect(write).toHaveBeenCalledWith(config, expect.anything(), 'whatsapp', true);

    const p = await prospect({ status: 'queued' });
    const step1 = await message(p, { step: 1, status: 'approved', approvedBy: 'you' });
    const step2 = await message(p, { step: 2, status: 'approved', approvedBy: 'you' }); // written before this fix
    // Both have the same send time, so the list order between them is not fixed: compare by step.
    const list = ((await service.listOutbox('biz', 'approved')) as SalesOutboxItem[]).sort((a, b) => a.step - b.step);
    expect(list.map(r => ('template' in r ? r.template : null))).toEqual(['intro', null]);
    const now = new Date(Date.now() + 1000);
    await sender.drain(config, [channel], now);
    await sender.drain(config, [channel], new Date(now.getTime() + 2 * 86_400_000));
    const rows = ds.getRepository(SalesOutboxItem);
    expect(await rows.findOneByOrFail({ id: step1.id })).toMatchObject({ status: 'sent', body: 'Template: intro' });
    expect(await rows.findOneByOrFail({ id: step2.id })).toMatchObject({
      status: 'cancelled',
      error: 'not sent: only an approved template now',
    });
    const [conv] = await ds.getRepository(SalesConversation).find();
    expect(conv.thread.map(e => e.text)).toEqual(['Template: intro']);
  });

  it('shows the newest sent message and finds the oldest prospect, however many there are', async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i));
    const oldest = await prospect({ name: 'Asha Shah', phone: '919800011122', createdAt: at(0) });
    const many = Array.from({ length: 600 }, (_, i) => i + 1);
    await ds
      .getRepository(SalesProspect)
      .save(many.map(i => ({ businessId: 'biz', name: `Lead ${i}`, phone: `9170000${10_000 + i}`, createdAt: at(i) })));
    await ds.getRepository(SalesOutboxItem).save(
      many.map(i => ({
        businessId: 'biz',
        prospectId: oldest.id,
        channel: 'whatsapp' as const,
        body: `${i}`,
        status: 'sent' as const,
        sendAt: at(i),
        sentAt: at(i),
      })),
    );
    const sent = (await service.listOutbox('biz', 'sent', 1)) as Paged<SalesOutboxItem>;
    expect([sent.total, sent.items.length, sent.items[0].body]).toEqual([600, 500, '600']);
    const rest = (await service.listOutbox('biz', 'sent', 2)) as Paged<SalesOutboxItem>;
    expect([rest.items.length, rest.items.at(-1)?.body]).toEqual([100, '1']);

    for (const q of ['asha', '+91 98000 11122']) {
      const hit = (await service.listProspects('biz', { q, page: 1 })) as Paged<SalesProspect>;
      expect([hit.total, hit.items[0].id]).toEqual([1, oldest.id]);
    }
    // Without a page: the plain list the partner site reads.
    expect(await service.listProspects('biz')).toHaveLength(500);

    const chat = (p: SalesProspect, status: 'open' | 'needs_human', updatedAt: Date) =>
      ds
        .getRepository(SalesConversation)
        .save({ businessId: 'biz', prospectId: p.id, channel: 'whatsapp', thread: [], status, updatedAt });
    await chat(oldest, 'needs_human', at(0));
    await chat(await prospect(), 'open', at(9));
    const chats = (await service.listConversations('biz', 1)) as Paged<SalesConversation>;
    expect([chats.total, chats.items[0].status]).toEqual([2, 'needs_human']);
  });

  it('deletes a prospect with their chat and texts, and refuses them from then on if they said stop', async () => {
    const company = await ds
      .getRepository(SalesCompany)
      .save({ businessId: 'biz', name: 'Asha Dental', phone: '919876543210', signals: [] });
    const p = await prospect({ status: 'opted_out', companyId: company.id });
    await message(p);
    await message(p, { status: 'failed' });
    const stop = { from: 'prospect' as const, text: 'STOP', at: '' };
    await ds
      .getRepository(SalesConversation)
      .save({ businessId: 'biz', prospectId: p.id, channel: 'whatsapp', thread: [stop] });

    await service.removeProspect('biz', p.id);

    expect(await ds.getRepository(SalesConversation).count()).toBe(0);
    expect(await ds.getRepository(SalesOutboxItem).find()).toEqual([expect.objectContaining({ body: '' })]);
    expect((await ds.getRepository(SalesCompany).findOneByOrFail({ id: company.id })).phone).toBe('');
    await expect(service.addProspects('biz', [{ phone: '+919876543210' }])).resolves.toMatchObject({ added: 0 });
    await expect(service.removeProspect('biz', p.id)).rejects.toThrow('Prospect not found');
  });
});
