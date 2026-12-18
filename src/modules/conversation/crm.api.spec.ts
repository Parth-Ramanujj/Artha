import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { BusinessService } from '../business/business.service';
import { ContactSegmentController } from './contact-segment.controller';
import { ContactSegmentService } from './contact-segment.service';
import { DealController } from './deal.controller';
import { DealService } from './deal.service';
import { ContactSegment } from './entities/contact-segment.entity';
import { Contact } from './entities/contact.entity';
import { Conversation } from './entities/conversation.entity';
import { Deal } from './entities/deal.entity';
import { Reminder } from './entities/reminder.entity';
import { NotificationService } from './notification.service';
import { ReminderController } from './reminder.controller';
import { ReminderService } from './reminder.service';

/** Stands in for the API key guard: the x-biz header is the key's business, none means the platform admin. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = { id: 'key', businessId: req.headers['x-biz'] ?? null };
    return true;
  },
};

const ENTITIES = [Deal, Contact, Conversation, Reminder, ContactSegment];

describe('deals, reminders and segments API (real SQLite)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const deal = { title: 'Order', contactName: 'Ravi', contactPhone: '919876543210' };

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    const mod = await Test.createTestingModule({
      controllers: [DealController, ReminderController, ContactSegmentController],
      providers: [
        DealService,
        ReminderService,
        ContactSegmentService,
        ...ENTITIES.map(e => ({ provide: getRepositoryToken(e, 'data'), useValue: ds.getRepository<object>(e) })),
        { provide: NotificationService, useValue: { notify: jest.fn() } },
        {
          provide: BusinessService,
          useValue: { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default-biz' }) },
        },
      ],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalGuards(asKey);
    applyGlobalValidation(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    await ds.destroy();
  });

  const call = async (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, biz = 'biz') => {
    const req = request(app.getHttpServer())[method](`/api/${path}`);
    const res = await (biz ? req.set('x-biz', biz) : req).send(body);
    return { status: res.status, body: res.body as Record<string, any> };
  };

  it('changes only the sent fields of a deal and answers with the whole deal', async () => {
    const contacts = ds.getRepository(Contact);
    const contact = await contacts.save(contacts.create({ businessId: 'biz', waContactId: '919876543210@c.us' }));
    const full = { ...deal, contactId: contact.id, stage: 'qualified', notes: 'call back' };
    const { id } = (await call('post', 'deals', full)).body;
    const stageChangedAt = '2026-01-01T00:00:00.000Z';
    await ds.getRepository(Deal).update(id, { stageChangedAt: new Date(stageChangedAt) });

    const { body } = await call('put', `deals/${id}`, { amount: 7500 });

    expect(body).toMatchObject({ ...full, amount: 7500, stageChangedAt });
    expect((await call('get', `deals/${id}`)).body).toMatchObject({ ...full, amount: 7500, stageChangedAt });
  });

  it('keeps the company and the expected close day, finds deals by company, and clears both with null', async () => {
    const extra = { company: 'Shree Traders', expectedCloseDate: '2027-01-31' };
    const { id, ...created } = (await call('post', 'deals', { ...deal, ...extra })).body;
    expect(created).toMatchObject(extra);
    const plain = (await call('post', 'deals', deal)).body;
    expect(plain).toMatchObject({ company: null, expectedCloseDate: null });

    const found = (await call('get', 'deals?search=shree')).body as Deal[];
    expect(found.map(d => [d.id, d.expectedCloseDate])).toEqual([[id, '2027-01-31']]);

    expect((await call('put', `deals/${id}`, { amount: 5 })).body).toMatchObject(extra);
    const cleared = { company: null, expectedCloseDate: null };
    expect((await call('put', `deals/${id}`, cleared)).body).toMatchObject(cleared);
    expect((await call('get', `deals/${id}`)).body).toMatchObject(cleared);
  });

  describe('a key without a business works on the default business', () => {
    const admin = '';

    it('saves and lists there, and still sees rows saved before that', async () => {
      const repo = ds.getRepository(Deal);
      const old = await repo.save(repo.create({ ...deal, businessId: '' }));
      await call('post', 'deals', { ...deal, title: 'A customer deal' }, 'biz');

      const created = (await call('post', 'deals', deal, admin)).body;
      expect(created.businessId).toBe('default-biz');
      const listed = (await call('get', 'deals', undefined, admin)).body as Deal[];
      expect(listed.map(d => d.id).sort()).toEqual([old.id, created.id].sort());
      expect((await call('get', 'deals/metrics', undefined, admin)).body.activeCount).toBe(2);
      expect((await call('put', `deals/${old.id}`, { amount: 5 }, admin)).status).toBe(200);

      const reminder = { title: 'Call', dueAt: '2030-01-01T10:00:00.000Z', dealId: old.id };
      const made = (await call('post', 'reminders', reminder, admin)).body;
      expect(made.businessId).toBe('default-biz');
      expect((await call('get', 'reminders', undefined, admin)).body).toHaveLength(1);
      expect((await call('put', `reminders/${made.id}`, { status: 'done' }, admin)).status).toBe(200);
    });

    it("never links a customer's contact or chat", async () => {
      const contacts = ds.getRepository(Contact);
      const theirs = await contacts.save(contacts.create({ businessId: 'biz', waContactId: '1@c.us', name: 'A' }));
      const chats = ds.getRepository(Conversation);
      await chats.save(chats.create({ businessId: 'biz', sessionId: 's', chatId: '919876543210@c.us' }));

      expect((await call('post', 'deals', { ...deal, contactId: theirs.id }, admin)).status).toBe(400);
      expect((await call('post', 'deals', deal, admin)).body.conversationId).toBeNull();
    });
  });

  it('deleting a deal answers 204 and takes its reminders along', async () => {
    const { id } = (await call('post', 'deals', deal)).body as Deal;
    const reminder = { title: 'Call', dueAt: '2030-01-01T10:00:00.000Z' };
    await call('post', 'reminders', { ...reminder, dealId: id });
    const other = (await call('post', 'reminders', reminder)).body;

    expect((await call('delete', `deals/${id}`)).status).toBe(204);
    const left = (await call('get', 'reminders')).body as Reminder[];
    expect(left.map(r => r.id)).toEqual([other.id]);
    expect((await call('delete', `reminders/${other.id}`)).status).toBe(204);
  });

  it("deleting another business's deal or segment is refused and keeps it", async () => {
    const { id } = (await call('post', 'deals', deal)).body;
    const segment = (await call('post', 'contact-segments', { name: 'VIP', filters: { tags: ['vip'] } })).body;

    expect((await call('delete', `deals/${id}`, undefined, 'other')).status).toBe(404);
    expect((await call('delete', `contact-segments/${segment.id}`, undefined, 'other')).status).toBe(403);
    expect((await call('get', 'deals')).body).toHaveLength(1);

    expect((await call('delete', `contact-segments/${segment.id}`)).status).toBe(204);
    expect((await call('get', 'contact-segments')).body).toHaveLength(0);
  });

  describe('input is checked', () => {
    it.each([
      [{ amount: -5 }],
      [{ title: 'x'.repeat(256) }],
      [{ contactName: 'x'.repeat(256) }],
      [{ contactPhone: '9'.repeat(51) }],
      [{ assignedTo: 'x'.repeat(101) }],
      [{ tags: [{ a: 1 }] }],
      [{ tags: 'vip' }],
      [{ priority: null }],
      [{ company: 'x'.repeat(256) }],
      [{ expectedCloseDate: '2027-02-30' }],
      [{ expectedCloseDate: '31/01/2027' }],
      [{ expectedCloseDate: '2027-01-31T20:00:00.000Z' }],
    ])('refuses a new deal with %j', async bad => {
      expect((await call('post', 'deals', { ...deal, ...bad })).status).toBe(400);
    });

    it('refuses empty or null values a deal cannot have, and takes null for the links, notes and tags', async () => {
      const { id } = (await call('post', 'deals', deal)).body;
      for (const bad of [
        { title: null },
        { title: '' },
        { contactName: null },
        { contactPhone: null },
        { amount: null },
        { amount: -1 },
        { stage: null },
        { priority: null },
        { assignedTo: null },
      ]) {
        expect([bad, (await call('put', `deals/${id}`, bad)).status]).toEqual([bad, 400]);
      }
      const cleared = { contactId: null, conversationId: null, notes: null, tags: null };
      expect(await call('put', `deals/${id}`, cleared)).toMatchObject({ status: 200, body: cleared });
    });

    it('refuses empty or null values a reminder cannot have', async () => {
      const dueAt = '2030-01-01T10:00:00.000Z';
      expect((await call('post', 'reminders', { title: '', dueAt })).status).toBe(400);
      const { id } = (await call('post', 'reminders', { title: 'Call', dueAt })).body;
      for (const bad of [{ dueAt: null }, { title: null }, { title: '' }, { assignedTo: null }, { status: null }]) {
        expect([bad, (await call('put', `reminders/${id}`, bad)).status]).toEqual([bad, 400]);
      }
      expect((await call('get', `reminders/${id}`)).body.dueAt).toBe(dueAt);
    });

    it('refuses segment filters it does not understand, which used to match every contact', async () => {
      const segment = (filters: unknown) => call('post', 'contact-segments', { name: 'VIP', filters });
      for (const bad of [
        { tags: 'vip' },
        { tags: [{ a: 1 }] },
        { tag: ['vip'] },
        { tags: ['vip', ' '] },
        { nameContains: ' ' },
        { hasEmail: 'maybe' },
        'vip',
        ['vip'],
      ]) {
        expect([bad, (await segment(bad)).status]).toEqual([bad, 400]);
      }
      const good = { tags: ['vip'], hasEmail: true, nameContains: 'Ra' };
      const { status, body } = await segment(good);
      expect([status, body.filters]).toEqual([201, good]);
      expect((await call('put', `contact-segments/${body.id}`, { name: null })).status).toBe(400);
      expect((await call('put', `contact-segments/${body.id}`, { filters: null })).status).toBe(200);
    });

    it('refuses a hand-picked list too long to look up, so the segment list keeps loading', async () => {
      const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
      const list = (n: number) => ({ name: 'Big', type: 'static', staticContactIds: ids(n) });
      expect((await call('post', 'contact-segments', list(10_001))).status).toBe(400);
      const { status, body } = await call('post', 'contact-segments', list(10_000));
      expect(status).toBe(201);
      const longer = { staticContactIds: ids(10_001) };
      expect((await call('put', `contact-segments/${body.id}`, longer)).status).toBe(400);
      expect((await call('get', 'contact-segments')).body).toHaveLength(1);
    });
  });
});
