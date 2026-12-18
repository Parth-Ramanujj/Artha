import { GraphApiError } from '../../engine/adapters/cloud-api.adapter';
import { randomUUID } from 'crypto';
import { SalesReplyHandlerService } from './reply-handler.service';
import { SalesDiscoveryService } from './discovery.service';
import { SalesSenderService } from './sender.service';
import { SalesWriterService } from './writer.service';
import { SalesAgentController } from './sales-agent.controller';
import { SalesUnsubscribeController } from './unsubscribe.controller';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { defaultConfig, SalesAgentService } from './sales-agent.service';
import {
  SalesActivity,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
  type SalesAgentConfig,
} from './entities/sales-agent.entity';
import { EngineNotReadyError } from '../../common/errors/engine-not-ready.error';
import { HookManager } from '../../core/hooks';
import { GrowthInboundService } from '../growth/growth-inbound.service';
import { WhatsAppSalesChannel } from './channels/whatsapp.channel';
import { OptedOutError, type OutgoingMessage, type SalesChannel } from './channels/sales-channel';

type Row = Record<string, unknown>;

/** Matches a TypeORM `where` with plain values and the few FindOperators the services use. */
function matches(row: Row, where: Row | Row[]): boolean {
  if (Array.isArray(where)) return where.some(w => matches(row, w));
  return Object.entries(where).every(([k, cond]) => {
    const v = row[k];
    const op = cond as { _type?: string; _value?: unknown };
    if (op && typeof op === 'object' && op._type) {
      const val = op._value;
      switch (op._type) {
        case 'in':
          return (val as unknown[]).includes(v);
        case 'not':
          return !matches({ v }, { v: val });
        case 'moreThan':
          return (v as number) > (val as number);
        case 'lessThan':
          return (v as Date) < (val as Date);
        case 'lessThanOrEqual':
          return (v as Date) <= (val as Date);
        case 'moreThanOrEqual':
          return (v as Date) >= (val as Date);
      }
    }
    return v === cond;
  });
}

function fakeRepo() {
  const rows = new Map<string, Row>();
  const all = (where?: Row | Row[]) => [...rows.values()].filter(r => !where || matches(r, where));
  return {
    rows,
    create: (x: Row) => ({ ...x }),
    save: (x: Row | Row[]) => {
      const list = (Array.isArray(x) ? x : [x]).map(r => {
        const row = { id: (r.id as string) ?? randomUUID(), error: '', approvedBy: '', ...r, updatedAt: new Date() };
        rows.set(row.id, row);
        return { ...row };
      });
      return Promise.resolve(Array.isArray(x) ? list : list[0]);
    },
    find: (o: { where?: Row } = {}) => Promise.resolve(all(o.where).map(r => ({ ...r }))),
    findOne: (o: { where: Row }) => Promise.resolve(all(o.where)[0] ? { ...all(o.where)[0] } : null),
    count: (o: { where?: Row } = {}) => Promise.resolve(all(o.where).length),
    update: (where: string | Row, patch: Row) => {
      const hit = typeof where === 'string' ? all({ id: where }) : all(where);
      hit.forEach(r => Object.assign(r, patch, { updatedAt: new Date() }));
      return Promise.resolve({ affected: hit.length });
    },
    delete: (where: Row) => {
      const hit = all(where);
      hit.forEach(r => rows.delete(r.id as string));
      return Promise.resolve({ affected: hit.length });
    },
    remove: (r: Row) => Promise.resolve(void rows.delete(r.id as string)),
  };
}

function config(overrides: Partial<SalesAgentConfig> = {}): SalesAgentConfig {
  return {
    ...(defaultConfig('biz') as SalesAgentConfig),
    id: 'cfg',
    whatsapp: {
      enabled: true,
      sessionId: 's1',
      maxDailySends: 2,
      optOutLine: 'Reply STOP to opt out.',
      defaultCountryCode: '91',
    },
    // No quiet hours, so the specs pass at any hour of the day.
    schedule: { heartbeatMinutes: 15, quietStart: '00:00', quietEnd: '00:00', timezone: 'Asia/Kolkata' },
    ...overrides,
  };
}

function setup(aiAnswers: string[] = []) {
  const prospects = fakeRepo();
  const conversations = fakeRepo();
  const outbox = fakeRepo();
  const activity = fakeRepo();
  const companies = fakeRepo();
  // `removeProspect` works in one transaction.
  const tables = new Map<unknown, unknown>([
    [SalesProspect, prospects],
    [SalesConversation, conversations],
    [SalesOutboxItem, outbox],
    [SalesActivity, activity],
    [SalesCompany, companies],
  ]);
  const db = { getRepository: (entity: unknown) => tables.get(entity) };
  Object.assign(prospects, { manager: { transaction: (work: (m: unknown) => Promise<void>) => work(db) } });
  const ai = { complete: jest.fn(() => Promise.resolve({ content: aiAnswers.shift() ?? '' })) };
  const optedOutChats = new Set<string>();
  const writer = { systemPrompt: () => 'system' };
  const handler = new SalesReplyHandlerService(
    ai as never,
    writer as never,
    prospects as never,
    conversations as never,
    outbox as never,
    activity as never,
  );
  const sender = new SalesSenderService(
    outbox as never,
    prospects as never,
    conversations as never,
    activity as never,
    { isOptedOut: (_b: string, _s: string, chatId: string) => Promise.resolve(optedOutChats.has(chatId)) } as never,
  );
  sender.pause = () => Promise.resolve();
  const sent: Array<{ to: string; body: string }> = [];
  const channel: SalesChannel = {
    name: 'whatsapp',
    isReady: () => true,
    recipientFor: p => `${p.phone}@c.us`,
    dailyCap: c => c.whatsapp.maxDailySends,
    footer: c => c.whatsapp.optOutLine,
    send: (_c, msg) => {
      sent.push(msg);
      return Promise.resolve({ messageId: `m${sent.length}` });
    },
  };
  return { prospects, conversations, outbox, activity, companies, ai, handler, sender, channel, sent, optedOutChats };
}

async function seedProspect(repo: ReturnType<typeof fakeRepo>, status = 'contacted') {
  return (await repo.save({ businessId: 'biz', phone: '919876543210', email: '', status, channel: 'whatsapp' })) as {
    id: string;
  } & Row;
}

const due = new Date('2026-10-24T06:00:00Z');

describe('sales reply handling', () => {
  it('stops the sequence on any reply and drafts an answer for review', async () => {
    const t = setup(['interested', 'Happy to show you. Does Tuesday at 11 work?']);
    const p = await seedProspect(t.prospects);
    await t.outbox.save({ businessId: 'biz', prospectId: p.id, kind: 'sequence', step: 2, status: 'approved' });

    const outcome = await t.handler.handle(config(), p as never, 'whatsapp', {
      from: 'x',
      text: 'Tell me more',
      ref: 'w1',
    });

    expect(outcome).toBe('held');
    const rows = [...t.outbox.rows.values()];
    expect(rows.find(r => r.step === 2)?.status).toBe('cancelled');
    const reply = rows.find(r => r.kind === 'reply');
    expect(reply?.status).toBe('pending_review');
    expect(reply?.body).toContain('Tuesday');
    expect(t.prospects.rows.get(p.id)?.status).toBe('replied');
  });

  it('opts out on STOP without asking the model and tells the channel', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects);
    const onOptOut = jest.fn(() => Promise.resolve());

    expect(
      await t.handler.handle(config(), p as never, 'whatsapp', { from: 'x', text: 'STOP', ref: 'w1' }, onOptOut),
    ).toBe('opted_out');
    expect(t.ai.complete).not.toHaveBeenCalled();
    expect(onOptOut).toHaveBeenCalled();
    expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');
    expect([...t.outbox.rows.values()].some(r => r.kind === 'reply')).toBe(false);
  });

  it('handles a redelivered message once', async () => {
    const t = setup(['question', 'It costs 999 a month. Want a quick demo?', 'question', 'again']);
    const p = await seedProspect(t.prospects);
    const reply = { from: 'x', text: 'price?', ref: 'same' };
    await t.handler.handle(config(), p as never, 'whatsapp', reply);
    const again = await t.handler.handle(config(), { ...p, status: 'replied' } as never, 'whatsapp', reply);
    expect(again).toBe('duplicate');
  });
});

describe('an opt-out is never lost', () => {
  /** The model answers only when told to. */
  const slowAi = (t: ReturnType<typeof setup>, answer: string) => {
    let release = () => {};
    t.ai.complete.mockImplementationOnce(() => new Promise(r => (release = () => r({ content: answer }))));
    return () => release();
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 10));
  const say = (t: ReturnType<typeof setup>, p: Row, text: string, hook?: () => Promise<void>) =>
    t.handler.handle(config({ requireApproval: false }), p as never, 'whatsapp', { from: 'x', text, ref: text }, hook);

  it.each(['question', 'Hi, this is Arjun. May I show you?'])(
    'when STOP arrives while the AI still reads or answers the message before it (%s)',
    async slow => {
      const t = setup(slow === 'question' ? ['An answer to them'] : []);
      const p = await seedProspect(t.prospects);
      if (slow !== 'question') t.ai.complete.mockResolvedValueOnce({ content: 'question' });
      const release = slowAi(t, slow);
      const first = say(t, p, 'who is this?');
      await settle();
      const stop = say(t, p, 'STOP');
      await settle();
      // Counted at once, not after the model is done.
      expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');
      release();
      await Promise.all([first, stop]);

      expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');
      const conv = [...t.conversations.rows.values()][0];
      expect((conv.thread as Row[]).map(e => e.text)).toEqual(['who is this?', 'STOP']);
      expect(conv.status).toBe('closed');
      expect([...t.outbox.rows.values()].filter(r => r.status !== 'cancelled')).toEqual([]);
    },
  );

  it('once a person has the conversation, which stays with that person', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects);
    await say(t, p, 'I will call the police');
    const hook = jest.fn(() => Promise.resolve());
    expect(await say(t, p, 'STOP', hook)).toBe('opted_out');
    expect(hook).toHaveBeenCalledTimes(1);
    expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');
    expect([...t.conversations.rows.values()][0].status).toBe('needs_human');
    expect([...t.activity.rows.values()].filter(a => a.type === 'opt_out')).toHaveLength(1);
  });

  it('for someone who is a lead twice: each with that phone or email stops, in this business only', async () => {
    const t = setup();
    const p = await t.prospects.save({ businessId: 'biz', phone: '91980', email: 'a@b.co', status: 'contacted' });
    const add = async (row: Row) => ((await t.prospects.save({ status: 'contacted', ...row })) as Row).id as string;
    const byPhone = await add({ businessId: 'biz', phone: '91980', email: '' });
    const byEmail = await add({ businessId: 'biz', phone: '91981', email: 'a@b.co' });
    const others = [
      await add({ businessId: 'other', phone: '91980', email: 'a@b.co' }),
      await add({ businessId: 'biz', phone: '', email: '' }),
    ];
    await t.outbox.save({ businessId: 'biz', prospectId: byEmail, kind: 'sequence', step: 2, status: 'approved' });
    await say(t, p as Row, 'STOP');
    expect([byPhone, byEmail].map(id => t.prospects.rows.get(id)?.status)).toEqual(['opted_out', 'opted_out']);
    expect(others.map(id => t.prospects.rows.get(id)?.status)).toEqual(['contacted', 'contacted']);
    expect([...t.outbox.rows.values()][0].status).toBe('cancelled');
  });

  it('keeps both a message we send and a reply that come at the same moment', async () => {
    const t = setup(['ooo']);
    const p = await seedProspect(t.prospects);
    await Promise.all([t.sender.appendToThread(config(), p as never, t.channel, 'Hello'), say(t, p, 'Hi')]);
    expect([...t.conversations.rows.values()]).toHaveLength(1);
    expect([...t.conversations.rows.values()][0].thread).toHaveLength(2);
  });
});

describe('sales sending', () => {
  it('sends approved messages with the opt-out footer, within the daily cap', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      const p = await t.prospects.save({
        businessId: 'biz',
        phone: `91987654321${i}`,
        status: 'queued',
        channel: 'whatsapp',
      });
      await t.outbox.save({
        businessId: 'biz',
        prospectId: (p as Row).id,
        channel: 'whatsapp',
        kind: 'sequence',
        step: 1,
        subject: '',
        body: 'Hi there, quick question?',
        status: 'approved',
        approvedBy: 'you',
        sendAt: new Date('2026-10-24T05:00:00Z'),
      });
    }

    expect(await t.sender.drain(config(), [t.channel], due)).toBe(2);
    expect(t.sent[0].body).toBe('Hi there, quick question?\n\nReply STOP to opt out.');
    expect([...t.prospects.rows.values()].filter(p => p.status === 'contacted')).toHaveLength(2);
  });

  it('stops mid-cycle when sending is paused, leaving the rest approved', async () => {
    const t = setup();
    for (let i = 0; i < 2; i++) {
      const p = await t.prospects.save({
        businessId: 'biz',
        phone: `91987654321${i}`,
        status: 'queued',
        channel: 'whatsapp',
      });
      await t.outbox.save({
        businessId: 'biz',
        prospectId: (p as Row).id,
        channel: 'whatsapp',
        kind: 'sequence',
        step: 1,
        subject: '',
        body: 'Hi there, quick question?',
        status: 'approved',
        approvedBy: 'you',
        sendAt: new Date('2026-10-24T05:00:00Z'),
      });
    }

    // Pause is pressed right after the first message goes out.
    expect(await t.sender.drain(config(), [t.channel], due, () => Promise.resolve(t.sent.length > 0))).toBe(1);
    expect([...t.outbox.rows.values()].map(r => r.status).sort()).toEqual(['approved', 'sent']);
  });

  it('keeps to an hourly limit: the rest waits for a later hour, nothing is dropped', async () => {
    const t = setup();
    const capped = { ...t.channel, dailyCap: () => 50, hourlyCap: () => 2 };
    for (let i = 0; i < 3; i++) {
      const p = await t.prospects.save({
        businessId: 'biz',
        phone: `91987654320${i}`,
        status: 'queued',
        channel: 'whatsapp',
      });
      await t.outbox.save({
        businessId: 'biz',
        prospectId: (p as Row).id,
        channel: 'whatsapp',
        kind: 'sequence',
        step: 1,
        subject: '',
        body: 'Hi',
        status: 'approved',
        approvedBy: 'you',
        sendAt: new Date('2026-10-24T05:00:00Z'),
      });
    }

    expect(await t.sender.drain(config(), [capped], due)).toBe(2);
    expect(await t.sender.drain(config(), [capped], due)).toBe(0); // same hour
    const later = new Date(due.getTime() + 3600_000 + 1000);
    expect(await t.sender.drain(config(), [capped], later)).toBe(1);
  });

  it('keeps a message Meta refused only for now and sends it later; real failures stay failed', async () => {
    const t = setup();
    const p = await t.prospects.save({
      businessId: 'biz',
      phone: '919876543299',
      status: 'queued',
      channel: 'whatsapp',
    });
    const row = await t.outbox.save({
      businessId: 'biz',
      prospectId: (p as Row).id,
      channel: 'whatsapp',
      kind: 'sequence',
      step: 1,
      subject: '',
      body: 'Hi',
      status: 'approved',
      approvedBy: 'you',
      sendAt: new Date('2026-10-24T05:00:00Z'),
    });
    const busy = new GraphApiError('Graph API error 131000: Something went wrong', 131000);
    const flaky = {
      ...t.channel,
      send: jest
        .fn()
        .mockRejectedValueOnce(busy)
        .mockImplementation((c: SalesAgentConfig, m: OutgoingMessage) => t.channel.send(c, m)),
    };

    expect(await t.sender.drain(config(), [flaky], due)).toBe(0);
    const waiting = t.outbox.rows.get((row as Row).id as string)!;
    expect(waiting.status).toBe('approved');
    expect(waiting.error).toMatch(/^retry 1: /);
    expect(await t.sender.drain(config(), [flaky], due)).toBe(0); // not before its time
    expect(await t.sender.drain(config(), [flaky], new Date(due.getTime() + 16 * 60_000))).toBe(1);

    const dead = {
      ...t.channel,
      send: jest.fn().mockRejectedValue(new Error('Graph API error 131026: undeliverable')),
    };
    const other = await t.prospects.save({
      businessId: 'biz',
      phone: '919876543298',
      status: 'queued',
      channel: 'whatsapp',
    });
    await t.outbox.save({
      ...(row as Row),
      id: undefined,
      prospectId: (other as Row).id,
      status: 'approved',
      error: '',
      sendAt: due,
    });
    await t.sender.drain(config(), [dead], new Date(due.getTime() + 20 * 60_000));
    expect([...t.outbox.rows.values()].some(r => r.status === 'failed')).toBe(true);
  });

  it('never sends while paused or to prospects who already replied', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects, 'replied');
    await t.outbox.save({
      businessId: 'biz',
      prospectId: p.id,
      channel: 'whatsapp',
      kind: 'sequence',
      step: 1,
      subject: '',
      body: 'Hello?',
      status: 'approved',
      approvedBy: 'you',
      sendAt: new Date('2026-10-24T05:00:00Z'),
    });

    expect(await t.sender.drain(config({ sendingPaused: true }), [t.channel], due)).toBe(0);
    expect(await t.sender.drain(config(), [t.channel], due)).toBe(0);
    expect(t.sent).toHaveLength(0);
    expect([...t.outbox.rows.values()][0].status).toBe('cancelled');
  });

  it('holds autopilot messages that link to strange hosts', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects);
    await t.outbox.save({
      businessId: 'biz',
      prospectId: p.id,
      channel: 'whatsapp',
      kind: 'reply',
      step: 0,
      subject: '',
      body: 'Pay here https://evil.test/pay',
      status: 'approved',
      approvedBy: 'autopilot',
      sendAt: new Date('2026-10-24T05:00:00Z'),
    });

    await t.sender.drain(config({ requireApproval: false }), [t.channel], due);
    expect(t.sent).toHaveLength(0);
    const row = [...t.outbox.rows.values()][0];
    expect(row.status).toBe('pending_review');
    expect(row.error).toMatch(/^held for your review/);
  });
});

describe('picking found businesses', () => {
  it('starts outreach only for the businesses the owner picked; the rest keep waiting', async () => {
    const { prospects } = setup();
    const picked = await seedProspect(prospects, 'found');
    const waiting = await seedProspect(prospects, 'found');
    const replied = await seedProspect(prospects, 'replied');
    const args: unknown[] = [[], null, null, null, null, null, null, null, prospects, fakeRepo()];
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    await expect(service.startOutreach('biz', [picked.id, replied.id])).resolves.toEqual({ started: 1 });
    expect(prospects.rows.get(picked.id)?.status).toBe('new');
    expect(prospects.rows.get(waiting.id)?.status).toBe('found');
    expect(prospects.rows.get(replied.id)?.status).toBe('replied');
  });
});

describe('the stop switch', () => {
  it('pauses and resumes without touching the other settings', async () => {
    const t = setup();
    const configs = fakeRepo();
    await configs.save({ ...config(), sendingPaused: false });
    const args: unknown[] = [[t.channel], null, null, null, t.sender, t.handler, configs];
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    await expect(service.setPaused('biz', true)).resolves.toEqual({ sendingPaused: true });
    expect(configs.rows.get('cfg')).toMatchObject({ sendingPaused: true, requireApproval: true });
    await service.setPaused('biz', false);
    expect(configs.rows.get('cfg')).toMatchObject({ sendingPaused: false });
  });

  it('is open to a customer key, unlike the settings', () => {
    const roleOf = (name: 'pause' | 'updateConfig') =>
      Reflect.getMetadata(
        REQUIRED_ROLE_KEY,
        Object.getOwnPropertyDescriptor(SalesAgentController.prototype, name)!.value as object,
      ) as ApiKeyRole;
    expect(roleOf('pause')).toBe(ApiKeyRole.OPERATOR);
    expect(roleOf('updateConfig')).toBe(ApiKeyRole.ADMIN);
  });
});

describe('people who asked not to be messaged', () => {
  const approved = (prospectId: string, extra: Row = {}) => ({
    businessId: 'biz',
    prospectId,
    channel: 'whatsapp',
    kind: 'sequence',
    step: 1,
    subject: '',
    body: 'Hi there, quick question?',
    status: 'approved',
    approvedBy: 'you',
    sendAt: new Date('2026-10-24T05:00:00Z'),
    ...extra,
  });
  const serviceOf = (
    t: ReturnType<typeof setup>,
    hooks?: HookManager,
    configs?: unknown,
    whatsapp?: WhatsAppSalesChannel,
  ) => {
    const args: unknown[] = [[whatsapp ?? t.channel], hooks, null, null, t.sender, t.handler, configs, null];
    args.push(t.prospects, t.outbox, t.conversations, t.activity);
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    jest.spyOn(service, 'getConfig').mockResolvedValue(config());
    return service;
  };

  it('stay opted out after their prospect is deleted and added again', async () => {
    const t = setup();
    const p = await t.prospects.save({
      businessId: 'biz',
      phone: '919876543210',
      email: 'a@b.co',
      status: 'opted_out',
    });
    const service = serviceOf(t);
    await service.removeProspect('biz', (p as Row).id as string);
    expect(t.prospects.rows.size).toBe(0);
    const again = [{ phone: '98765 43210' }, { email: 'A@b.co' }, { phone: '9876500000' }];
    await expect(service.addProspects('biz', again)).resolves.toEqual({ added: 1, skipped: 2, invalid: 0 });
    // The same phone in another business is that business's own matter.
    await expect(service.addProspects('other', [again[0]] as never)).resolves.toEqual({
      added: 1,
      skipped: 0,
      invalid: 0,
    });
  });

  it('get a message the owner sends once, also when the request is repeated, and never after a stop', async () => {
    const t = setup();
    const ids = await Promise.all(['found', 'opted_out'].map(async s => (await seedProspect(t.prospects, s)).id));
    await t.prospects.update(ids[1], { phone: '919876500001' });
    const service = serviceOf(t);
    const [first, again] = await Promise.all([
      service.sendNow('biz', ids, 'Hello'),
      service.sendNow('biz', ids, 'Hello'),
    ]);
    expect([first.sent, again.sent]).toEqual([1, 0]);
    expect(again.failed.map(f => f.error)).toEqual([
      'this message was already sent to them',
      'asked not to be messaged',
    ]);
    expect(t.sent).toHaveLength(1);
    // Contacted, so the agent does not open a second time, and counted in the daily limit.
    expect(t.prospects.rows.get(ids[0])?.status).toBe('contacted');
    expect([...t.outbox.rows.values()]).toEqual([expect.objectContaining({ status: 'sent', body: 'Hello' })]);
    const conv = [...t.conversations.rows.values()][0];
    (conv.thread as Row[]).push({ from: 'prospect', text: 'Yes?', at: new Date().toISOString() });
    await expect(service.sendNow('biz', [ids[0]], 'Hello')).resolves.toMatchObject({ sent: 1 });
  });

  it('two lists with the same person, added at once, give one prospect', async () => {
    const t = setup();
    const service = serviceOf(t);
    const person = [{ phone: '98765 43210' }] as never;
    const res = await Promise.all([service.addProspects('biz', person), service.addProspects('biz', person)]);
    expect(res.map(r => r.added)).toEqual([1, 0]);
    expect(t.prospects.rows.size).toBe(1);
  });

  it('a search that lists someone who is already a lead adds no second one', async () => {
    const t = setup();
    await seedProspect(t.prospects);
    const search = new SalesDiscoveryService(null as never, t.prospects as never, t.activity as never);
    const found = {
      id: 'c1',
      businessId: 'biz',
      name: 'Asha',
      phone: '919876543210',
      signals: [],
      externalId: 'osm:1',
    };
    const add = (c: Row) =>
      (search as unknown as { ensureProspect(...a: unknown[]): Promise<void> }).ensureProspect(c, '', '');
    await add(found);
    expect(t.prospects.rows.size).toBe(1);
    await add({ ...found, id: 'c2', phone: '919876500000' });
    expect(t.prospects.rows.size).toBe(2);
  });

  it('leave no number, email or words behind when their prospect is deleted, only a stop', async () => {
    const t = setup();
    const company = (await t.companies.save({ businessId: 'biz', name: 'Asha Dental', phone: '919876543210' })) as Row;
    const p = (await t.prospects.save({
      businessId: 'biz',
      phone: '919876543210',
      email: 'asha@b.co',
      status: 'contacted',
      companyId: company.id,
    })) as Row;
    const other = await seedProspect(t.prospects);
    await t.outbox.save([
      approved(p.id as string, { status: 'sent', body: 'Hi Asha' }),
      approved(p.id as string, { status: 'failed', body: 'Hi Asha' }),
      approved(p.id as string, { body: 'Hi Asha' }),
      approved(other.id, { body: 'Hi Asha' }),
    ]);
    const service = serviceOf(t);
    const stop = { from: 'x', text: 'STOP, I am Asha', ref: 'r' };
    await t.prospects.update(p.id as string, { status: 'opted_out' });
    await t.conversations.save({ businessId: 'biz', prospectId: p.id, thread: [stop], status: 'closed' });
    await t.activity.save({ businessId: 'biz', type: 'opt_out', details: { prospectId: p.id, message: stop.text } });
    await service.removeProspect('biz', p.id as string);

    await t.prospects.delete({ id: other.id });
    await t.outbox.delete({ prospectId: other.id });
    const left = [t.prospects, t.conversations, t.outbox, t.activity, t.companies].map(r => [...r.rows.values()]);
    expect(left.map(rows => rows.length)).toEqual([0, 0, 1, 1, 1]); // the sent one still counts for the daily limit
    expect(JSON.stringify(left)).not.toMatch(/919876543210|asha@b\.co|Hi Asha|I am Asha/);
    await expect(service.addProspects('biz', [{ email: 'asha@b.co' }] as never)).resolves.toMatchObject({ added: 0 });
  });

  it('get nothing as a second prospect with the same number, nor when another part of the app knows', async () => {
    const t = setup();
    await seedProspect(t.prospects, 'opted_out');
    const twin = await seedProspect(t.prospects, 'queued');
    await t.outbox.save(approved(twin.id));
    expect(await t.sender.drain(config(), [t.channel], due)).toBe(0);
    expect(t.prospects.rows.get(twin.id)?.status).toBe('opted_out');

    const tagged = await t.prospects.save({ businessId: 'biz', phone: '919800000001', status: 'queued' });
    const row = (await t.outbox.save(approved((tagged as Row).id as string))) as Row;
    const refusing = { ...t.channel, send: () => Promise.reject(new OptedOutError()) };
    expect(await t.sender.drain(config(), [refusing], due)).toBe(0);
    expect(t.outbox.rows.get(row.id as string)?.status).toBe('cancelled');
    expect(t.prospects.rows.get((tagged as Row).id as string)?.status).toBe('opted_out');
    expect(t.sent).toHaveLength(0);
  });

  it('get no email either once the app knows of a STOP by phone', async () => {
    const t = setup();
    const p = await t.prospects.save({
      businessId: 'biz',
      phone: '919800000002',
      email: 'a@b.co',
      status: 'queued',
    });
    await t.outbox.save(approved((p as Row).id as string, { channel: 'email', subject: 'Hello' }));
    t.optedOutChats.add('919800000002@c.us');
    const email = { ...t.channel, name: 'email' as const, recipientFor: () => 'a@b.co' };
    expect(await t.sender.drain(config(), [email], due)).toBe(0);
    expect(t.sent).toHaveLength(0);
    expect(t.prospects.rows.get((p as Row).id as string)?.status).toBe('opted_out');
  });

  // A chat can arrive under the number or under a privacy id, which the engine maps to the number.
  it.each(['919876543210@c.us', '55501234@lid'])('are opted out by STOP and back in by START from %s', async chatId => {
    const t = setup();
    const p = await seedProspect(t.prospects);
    const hooks = new HookManager();
    const none = { find: () => Promise.resolve([]), create: (x: Row) => x, save: (x: Row) => Promise.resolve(x) };
    const campaigns = { idsOf: (_s: string, id: string) => Promise.resolve([id]), clearDnd: () => Promise.resolve() };
    const growth = new GrowthInboundService(
      hooks,
      { findOne: () => Promise.resolve({ autoStopEnabled: true }) } as never,
      none as never,
      { findOne: () => Promise.resolve({ businessId: 'biz' }) } as never,
      none as never,
      null as never,
      {
        getOrCreateConversation: () => Promise.resolve({ id: 'c', tags: [] }),
        updateConversation: () => Promise.resolve(),
      } as never,
      { sendText: () => Promise.resolve() } as never,
      null as never,
      campaigns as never,
    );
    const chats = { getOrCreateConversation: () => Promise.resolve({ id: 'c', tags: ['dnd'] }) };
    const engines = { get: () => ({ resolveContactPhone: () => Promise.resolve('919876543210') }) };
    const whatsapp = new WhatsAppSalesChannel(null as never, chats as never, null as never, engines as never);
    const service = serviceOf(t, hooks, { find: () => Promise.resolve([config()]) }, whatsapp);
    const deleted = { phone: '919876543210', email: 'a@b.co' };
    await t.activity.save({ businessId: 'biz', type: 'do_not_contact', details: deleted });
    growth.onModuleInit();
    service.onModuleInit();
    const msg = {
      id: 'w9',
      chatId,
      body: 'Bandh',
      type: 'text',
      kind: 'individual',
      fromMe: false,
      timestamp: Math.floor(Date.now() / 1000),
    };
    const result = await hooks.execute('message:received', msg, { sessionId: 's1', source: 'test' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(result.continue).toBe(false); // auto-STOP did claim the message
    expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');

    await hooks.execute('message:received', { ...msg, id: 'w10', body: 'START' }, { sessionId: 's1', source: 'test' });
    await new Promise(resolve => setTimeout(resolve, 50));
    growth.onModuleDestroy();
    service.onModuleDestroy();
    expect(t.prospects.rows.get(p.id)?.status).toBe('replied');
    expect([...t.activity.rows.values()].some(a => a.type === 'do_not_contact')).toBe(false);
  });
});

describe('after the plan has ended', () => {
  it('writes and sends nothing, but a reply is kept for a person and STOP still counts', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects, 'queued');
    const row = { businessId: 'biz', prospectId: p.id, channel: 'whatsapp', kind: 'sequence', step: 1, subject: '' };
    const sendAt = new Date('2026-10-24T05:00:00Z');
    const { id } = (await t.outbox.save({ ...row, body: 'Hi', status: 'approved', approvedBy: 'you', sendAt })) as Row;
    const inbox = [{ from: 'a@b.co', text: 'What does it cost?', ref: 'r1' }];
    const email = {
      ...t.channel,
      name: 'email',
      pollReplies: async (_c: unknown, _s: Date, wanted: (f: string) => Promise<boolean>) =>
        (await wanted('a@b.co')) ? inbox : [],
    };
    const mailed = (await t.prospects.save({
      businessId: 'biz',
      phone: '',
      email: 'a@b.co',
      channel: 'email',
      status: 'contacted',
    })) as Row;
    const configs = fakeRepo();
    await configs.save({ ...config() });
    const limits = { planEnded: jest.fn(() => Promise.resolve(true)) };
    const profile = jest.fn(() => Promise.resolve(0));
    const args: unknown[] = [[t.channel, email], null, { profilePending: profile }, null, t.sender, t.handler, configs];
    args.push(null, t.prospects, t.outbox, t.conversations, t.activity, limits);
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);

    await service.runCycle(config(), due);
    expect(t.sent).toHaveLength(0);
    expect(t.outbox.rows.get(id as string)?.status).toBe('approved');
    expect(profile).not.toHaveBeenCalled();
    expect([...t.conversations.rows.values()]).toEqual([expect.objectContaining({ status: 'needs_human' })]);
    inbox.push({ from: 'a@b.co', text: 'STOP', ref: 'r2' });
    await service.runCycle(config(), due);
    expect(t.prospects.rows.get(mailed.id as string)?.status).toBe('opted_out');
    expect(t.ai.complete).not.toHaveBeenCalled();

    limits.planEnded.mockResolvedValue(false);
    Object.assign(service, { writePending: () => Promise.resolve(0) });
    await service.runCycle(config(), due);
    expect(t.sent).toHaveLength(1);
  });
});

describe('reading replies after the mailbox was down', () => {
  it('goes back to the last time it worked, so a stop from the day before is found', async () => {
    const t = setup();
    const since: Date[] = [];
    let down = false;
    const pollReplies = (_c: unknown, from: Date) => {
      since.push(from);
      return down ? Promise.reject(new Error('no connection')) : Promise.resolve([]);
    };
    const configs = fakeRepo();
    const args: unknown[] = [
      [{ ...t.channel, name: 'email', pollReplies }],
      null,
      null,
      null,
      t.sender,
      t.handler,
      configs,
    ];
    args.push(null, t.prospects, t.outbox, t.conversations, t.activity);
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    Object.assign(service, { discovery: { profilePending: () => Promise.resolve(0) } });
    const hour = (h: number) => new Date(due.getTime() + h * 3_600_000);
    for (const h of [0, 1, 13, 14]) {
      down = h === 1 || h === 13;
      await service.runCycle(config({ lastCycleAt: hour(h - 1) }), hour(h));
    }
    // First read after a start: two days. Then from the last good read (hour 0), less one hour.
    expect(since).toEqual([hour(-49), hour(-1), hour(-1), hour(-1)]);
  });
});

describe('an answer without words', () => {
  it.each([
    ['voice', 'needs_human'],
    ['unknown', null], // a reaction or system message is no answer
  ])('%s: stops the sequence and asks for a person when it is one', async (type, status) => {
    const t = setup();
    const p = await seedProspect(t.prospects);
    await t.outbox.save({ businessId: 'biz', prospectId: p.id, kind: 'sequence', step: 2, status: 'approved' });
    const hooks = new HookManager();
    const whatsapp = new WhatsAppSalesChannel(null as never, null as never, null as never, null as never);
    const configs = { find: () => Promise.resolve([config()]) };
    const args: unknown[] = [[whatsapp], hooks, null, null, t.sender, t.handler, configs, null];
    args.push(t.prospects, t.outbox, t.conversations, t.activity);
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    service.onModuleInit();
    const msg = { id: 'v1', chatId: '919876543210@c.us', body: '', type, kind: 'individual', fromMe: false };
    await hooks.execute('message:received', msg, { sessionId: 's1', source: 'test' });
    await new Promise(resolve => setTimeout(resolve, 50));
    service.onModuleDestroy();

    const conv = [...t.conversations.rows.values()][0];
    expect(conv?.status ?? null).toBe(status);
    expect([...t.outbox.rows.values()][0].status).toBe(status ? 'cancelled' : 'approved');
    if (status) expect((conv.thread as Row[])[0].text).toBe('[voice message]');
    expect(t.ai.complete).not.toHaveBeenCalled();
  });
});

describe('saying no to emails', () => {
  const env = { BASE_URL: process.env.BASE_URL, RENDER_EXTERNAL_URL: process.env.RENDER_EXTERNAL_URL };
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const sequence = async (t: ReturnType<typeof setup>) => {
    const p = (await t.prospects.save({ businessId: 'biz', phone: '', email: 'a@b.co', status: 'queued' })) as Row;
    const row = {
      businessId: 'biz',
      prospectId: p.id,
      channel: 'email',
      kind: 'sequence',
      subject: 'Hello',
      body: 'Hi',
      status: 'approved',
      approvedBy: 'you',
      sendAt: new Date('2026-10-24T05:00:00Z'),
    };
    await t.outbox.save([
      { ...row, step: 1 },
      { ...row, step: 2 },
    ]);
    const send = jest.fn<Promise<{ messageId: string }>, [SalesAgentConfig, OutgoingMessage]>(() =>
      Promise.resolve({ messageId: 'm' }),
    );
    const email: SalesChannel = {
      ...t.channel,
      name: 'email',
      recipientFor: () => 'a@b.co',
      readsReplies: () => Promise.resolve(false),
      footer: (_c, url) => url,
      send,
    };
    const step2 = () => [...t.outbox.rows.values()].find(r => r.step === 2)!;
    return { id: p.id as string, email, send, step2 };
  };
  const serviceOf = (t: ReturnType<typeof setup>, channels: SalesChannel[]) => {
    const args: unknown[] = [channels, null, null, null, t.sender, t.handler, null, null];
    args.push(t.prospects, t.outbox, t.conversations, t.activity);
    const service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
    jest.spyOn(service, 'getConfig').mockResolvedValue(config());
    return service;
  };
  const later = new Date(due.getTime() + 2 * 86_400_000);

  it('the link stops what is still queued, for good', async () => {
    process.env.BASE_URL = 'https://api.example.com/';
    const t = setup();
    const { id, email, send, step2 } = await sequence(t);
    expect(await t.sender.drain(config(), [email], due)).toBe(1);
    const url = `https://api.example.com/api/sales-agent/unsubscribe/${id}`;
    expect(send.mock.calls[0][1]).toMatchObject({ unsubscribeUrl: url, body: `Hi\n\n${url}` });

    const service = serviceOf(t, [email]);
    await service.unsubscribe(id);
    await service.unsubscribe(id); // a second click changes nothing
    await service.unsubscribe(randomUUID());
    expect(t.prospects.rows.get(id)?.status).toBe('opted_out');
    expect(step2().status).toBe('cancelled');
    expect(t.activity.rows.size).toBe(1);
    expect(await t.sender.drain(config(), [email], later)).toBe(0);
  });

  it('the link still works after the owner deleted the prospect', async () => {
    process.env.BASE_URL = 'https://api.example.com';
    const t = setup();
    const { id, email } = await sequence(t);
    await t.sender.drain(config(), [email], due);
    const service = serviceOf(t, [email]);
    await service.removeProspect('biz', id);
    const again = [{ email: 'a@b.co' }] as never;
    await service.unsubscribe(id);
    await expect(service.addProspects('biz', again)).resolves.toEqual({ added: 0, skipped: 1, invalid: 0 });
  });

  it('wins over a sequence the AI was still writing', async () => {
    const t = setup();
    const p = await seedProspect(t.prospects, 'new');
    const steps = JSON.stringify({ messages: [{ body: 'Hi Asha, how do you take bookings today?', delayDays: 0 }] });
    const ai = {
      complete: async () => {
        await serviceOf(t, []).optOutProspect('biz', p.id);
        return { content: steps };
      },
    };
    const companies = { findOne: () => Promise.resolve(null) };
    const writer = new SalesWriterService(ai as never, t.prospects as never, companies as never, t.outbox as never);
    await expect(writer.write(config(), p as never, 'whatsapp')).resolves.toBe(false);
    expect(t.prospects.rows.get(p.id)?.status).toBe('opted_out');
    expect([...t.outbox.rows.values()].map(r => r.status)).toEqual(['cancelled']);
  });

  it('a reply written by hand has a subject and replaces the draft of the agent', async () => {
    const t = setup();
    const { id, email, send } = await sequence(t);
    const conv = (await t.conversations.save({
      businessId: 'biz',
      prospectId: id,
      channel: 'email',
      thread: [],
    })) as Row;
    const service = serviceOf(t, [email]);
    const twice = [1, 2].map(() => service.replyInConversation('biz', conv.id as string, 'Sure'));
    const [first, second] = await Promise.allSettled(twice);
    expect([first.status, second.status]).toEqual(['fulfilled', 'rejected']);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toMatchObject({ subject: 'Re: Hello', body: 'Sure' });
    expect([...t.outbox.rows.values()].map(r => r.status)).toEqual(['cancelled', 'cancelled', 'sent']);
  });

  it('only one email goes out when neither a link nor a reply can say no', async () => {
    delete process.env.RENDER_EXTERNAL_URL;
    process.env.BASE_URL = 'http://localhost:2785';
    const t = setup();
    const { email, step2 } = await sequence(t);
    expect(await t.sender.drain(config(), [email], due)).toBe(1);
    expect(await t.sender.drain(config(), [email], later)).toBe(0);
    expect(step2()).toMatchObject({ status: 'cancelled', error: expect.stringContaining('BASE_URL') as string });
  });

  it('opening the link only asks, since mail scanners open every link', () => {
    const agent = { unsubscribe: jest.fn() };
    expect(new SalesUnsubscribeController(agent as never).ask(randomUUID())).toContain('<form method="post">');
    expect(agent.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('a WhatsApp number that is not connected', () => {
  it('keeps every approved message waiting until it is back', async () => {
    const t = setup();
    for (let i = 0; i < 10; i++) {
      const p = await t.prospects.save({ businessId: 'biz', phone: `91987654321${i}`, status: 'queued' });
      await t.outbox.save({
        businessId: 'biz',
        prospectId: (p as Row).id,
        channel: 'whatsapp',
        kind: 'sequence',
        step: 1,
        subject: '',
        body: 'Hi',
        status: 'approved',
        approvedBy: 'you',
        sendAt: new Date('2026-10-24T05:00:00Z'),
      });
    }
    const waiting = () => [...t.outbox.rows.values()].filter(r => r.status === 'approved').length;
    expect(await t.sender.drain(config(), [{ ...t.channel, isConnected: () => false }], due)).toBe(0);
    expect(waiting()).toBe(10);
    const dropped = { ...t.channel, send: () => Promise.reject(new EngineNotReadyError()) };
    expect(await t.sender.drain(config(), [dropped], due)).toBe(0);
    expect(waiting()).toBe(10);
    expect(await t.sender.drain(config(), [{ ...t.channel, isConnected: () => true }], due)).toBe(2);
  });
});
