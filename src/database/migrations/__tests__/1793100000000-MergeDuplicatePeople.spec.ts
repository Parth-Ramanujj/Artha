import { DataSource, type DataSourceOptions } from 'typeorm';
import { AiCall } from '../../../modules/ai-calling/entities/ai-call.entity';
import {
  SalesActivity,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from '../../../modules/sales-agent/entities/sales-agent.entity';
import { Lead, LeadClassifiedBy, LeadStatus, LeadTemperature } from '../../../modules/workflow/entities/lead.entity';
import { MergeDuplicatePeople1793100000000 } from '../1793100000000-MergeDuplicatePeople';

const postgres = process.env.DATABASE_TYPE === 'postgres';
const SCHEMA = 'merge_duplicate_people_spec';
const connection: DataSourceOptions = postgres
  ? {
      type: 'postgres',
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT ?? 5432),
      username: process.env.DATABASE_USERNAME,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
      schema: SCHEMA,
      extra: { options: `-c search_path=${SCHEMA},public` },
    }
  : { type: 'better-sqlite3', database: ':memory:' };

describe(`MergeDuplicatePeople (${connection.type})`, () => {
  let ds: DataSource;
  const migration = new MergeDuplicatePeople1793100000000();
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
  const migrate = async (way: 'up' | 'down') => {
    const runner = ds.createQueryRunner();
    await migration[way](runner);
    await runner.release();
  };

  beforeEach(async () => {
    if (postgres) {
      const admin = await new DataSource({ ...connection, schema: undefined } as DataSourceOptions).initialize();
      await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await admin.query(`CREATE SCHEMA ${SCHEMA}`);
      await admin.destroy();
    }
    const entities = [Lead, AiCall, SalesProspect, SalesOutboxItem, SalesConversation, SalesActivity];
    ds = new DataSource({ ...connection, entities, synchronize: true });
    await ds.initialize();
    await migrate('down'); // the state before: duplicates are possible
  });
  afterEach(async () => {
    if (postgres) await ds.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await ds.destroy();
  });

  let n = 0;
  const lead = (over: Partial<Lead> = {}) => {
    const base = { chatId: '919800000001@c.us', customerPhone: '', mainService: 'general', selectedService: 'x' };
    const repo = ds.getRepository(Lead);
    return repo.save(
      repo.create({ businessId: 'b', leadNumber: `L${n++}`, pincode: '', status: LeadStatus.NEW, ...base, ...over }),
    );
  };
  const prospect = (over: Partial<SalesProspect>) => {
    const repo = ds.getRepository(SalesProspect);
    return repo.save(repo.create({ businessId: 'b', status: 'found', ...over }));
  };
  const message = (p: SalesProspect, over: Partial<SalesOutboxItem>) => {
    const repo = ds.getRepository(SalesOutboxItem);
    const base = { businessId: 'b', channel: 'whatsapp' as const, body: 'Hi', sendAt: at(0) };
    return repo.save(repo.create({ ...base, prospectId: p.id, status: 'approved', ...over }));
  };
  const statusOf = async (m: SalesOutboxItem) =>
    (await ds.getRepository(SalesOutboxItem).findOneByOrFail({ id: m.id })).status;

  it('makes one fresh lead per chat, with what each knew, and leaves every other lead alone', async () => {
    const first = await lead({ createdAt: at(1), metadata: { source: 'whatsapp_inbound' } });
    const second = await lead({
      createdAt: at(2),
      customerPhone: '919800000001',
      customerName: 'Asha',
      temperature: LeadTemperature.HOT,
      classifiedBy: LeadClassifiedBy.MANUAL,
    });
    const others = [
      await lead({ businessId: 'other' }),
      await lead({ mainService: 'insurance' }),
      await lead({ mainService: 'insurance' }),
      await lead({ status: LeadStatus.CONVERTED }),
      await lead({ chatId: '5@lid' }),
    ];
    const calls = ds.getRepository(AiCall);
    const call = await calls.save(
      calls.create({ businessId: 'b', agentId: 'a', phone: '1', status: 'completed' as never, leadId: second.id }),
    );

    await migrate('up');
    await migrate('up'); // safe to run again

    const left = await ds.getRepository(Lead).find();
    expect(left.map(l => l.id).sort()).toEqual([first, ...others].map(l => l.id).sort());
    const kept = left.find(l => l.id === first.id)!;
    expect(kept).toMatchObject({ customerName: 'Asha', customerPhone: '919800000001', temperature: 'hot' });
    expect(kept.metadata).toMatchObject({ source: 'whatsapp_inbound', merged: [{ id: second.id }] });
    expect((await calls.findOneByOrFail({ id: call.id })).leadId).toBe(first.id);
    await expect(lead()).rejects.toThrow(/unique/i);
  });

  it('a stop wins over every duplicate, and nothing waiting goes out', async () => {
    const found = await prospect({ phone: '91', email: 'b@x.co', name: 'Asha', createdAt: at(1) });
    const stopped = await prospect({ phone: '91', email: 'a@x.co', status: 'opted_out', createdAt: at(2) });
    const mailOnly = await prospect({ phone: '', email: 'a@x.co', status: 'queued', createdAt: at(3) });
    const waiting = [await message(found, {}), await message(mailOnly, {}), await message(stopped, {})];
    const activity = ds.getRepository(SalesActivity);
    await activity.save({ businessId: 'b', type: 'escalation', details: { prospectId: found.id, why: 'x' } });

    await migrate('up');
    await migrate('up');

    const left = await ds.getRepository(SalesProspect).find();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ id: stopped.id, status: 'opted_out', name: 'Asha', email: 'a@x.co' });
    expect(left[0].notes).toContain('Also: b@x.co');
    expect(await Promise.all(waiting.map(statusOf))).toEqual(['cancelled', 'cancelled', 'cancelled']);
    // Old unsubscribe links, moved notes, and the stop of the email that is no longer on the prospect.
    expect(await activity.findOneByOrFail({ id: found.id })).toMatchObject({
      type: 'prospect_merged',
      details: { prospectId: stopped.id, row: { email: 'b@x.co' } },
    });
    const details = (await activity.findOneByOrFail({ type: 'escalation' })).details;
    expect(details).toEqual({ prospectId: stopped.id, why: 'x' });
    expect(await activity.countBy({ type: 'do_not_contact' })).toBe(1);
    await expect(prospect({ phone: '91' })).rejects.toThrow(/unique/i);
  });

  it('does not write a first message to someone a duplicate already wrote to', async () => {
    const queued = await prospect({ phone: '91', status: 'queued', createdAt: at(1) });
    const failed = await prospect({ phone: '91', status: 'write_failed', createdAt: at(2) });
    const next = await message(queued, {});
    const sent = await message(failed, { status: 'sent', sentAt: at(5) });

    await migrate('up');

    expect(await ds.getRepository(SalesProspect).find()).toEqual([
      expect.objectContaining({ id: queued.id, status: 'contacted' }),
    ]);
    expect(await statusOf(next)).toBe('cancelled');
    expect(await ds.getRepository(SalesOutboxItem).findOneByOrFail({ id: sent.id })).toMatchObject({
      prospectId: queued.id,
      status: 'sent',
    });
  });

  it('joins two chats in order, keeps the follow-ups of the kept lead, and keeps branches with one email apart', async () => {
    const a = await prospect({ phone: '91', email: 'info@x.co', status: 'replied', createdAt: at(1) });
    const b = await prospect({ phone: '91', status: 'contacted', createdAt: at(2) });
    const branch = await prospect({ phone: '92', email: 'info@x.co', createdAt: at(3) });
    const foreign = await prospect({ businessId: 'other', phone: '91' });
    const nobody = [await prospect({ phone: '', email: '' }), await prospect({ phone: '', email: '' })];
    const own = await message(a, { kind: 'reply' });
    const doubled = await message(b, { step: 2 });
    const chats = ds.getRepository(SalesConversation);
    const say = (text: string, minute: number) => ({ from: 'agent' as const, text, at: at(minute).toISOString() });
    const chat = (p: SalesProspect, status: 'open' | 'needs_human', thread: ReturnType<typeof say>[]) =>
      chats.save(chats.create({ businessId: 'b', prospectId: p.id, channel: 'whatsapp', status, thread }));
    await chat(a, 'open', [say('one', 1), say('three', 3)]);
    await chat(b, 'needs_human', [say('two', 2)]);

    await migrate('up');

    const ids = (await ds.getRepository(SalesProspect).find()).map(p => p.id).sort();
    expect(ids).toEqual([a, branch, foreign, ...nobody].map(p => p.id).sort());
    const [chatLeft, ...more] = await chats.find();
    expect(more).toEqual([]);
    expect(chatLeft).toMatchObject({ prospectId: a.id, status: 'needs_human' });
    expect(chatLeft.thread.map(t => t.text)).toEqual(['one', 'two', 'three']);
    expect(await Promise.all([own, doubled].map(statusOf))).toEqual(['approved', 'cancelled']);
  });

  it('merges chats whose stored thread is empty text instead of stopping the migration', async () => {
    const a = await prospect({ phone: '93', createdAt: at(1) });
    const b = await prospect({ phone: '93', createdAt: at(2) });
    const chats = ds.getRepository(SalesConversation);
    const say = { from: 'agent' as const, text: 'kept', at: at(1).toISOString() };
    await chats.save(
      chats.create({ businessId: 'b', prospectId: a.id, channel: 'whatsapp', status: 'open', thread: [say] }),
    );
    const empty = await chats.save(
      chats.create({ businessId: 'b', prospectId: b.id, channel: 'whatsapp', status: 'open', thread: [] }),
    );
    await ds.query(
      `UPDATE "sales_agent_conversations" SET "thread" = '' WHERE "id" = $1`.replace('$1', postgres ? '$1' : '?'),
      [empty.id],
    );

    await migrate('up');

    const [left, ...more] = await chats.find();
    expect(more).toEqual([]);
    expect(left.thread.map(t => t.text)).toEqual(['kept']);
  });
});
