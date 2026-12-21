import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { OWN_BUSINESS_KEY, REQUIRED_ROLE_KEY, UNSCOPED_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { AdvisorAlertController } from './advisor-alert.controller';
import { AdvisorAlertService } from './advisor-alert.service';
import { AdvisorAlertConfig } from './entities/advisor-alert-config.entity';
import { Feedback } from './entities/feedback.entity';
import { NotificationType } from './entities/notification.entity';
import { SlaEvent } from './entities/sla-event.entity';
import { SlaPolicy } from './entities/sla-policy.entity';
import { SlaTicket } from './entities/sla-ticket.entity';
import { Conversation } from './entities/conversation.entity';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { NotificationService } from './notification.service';
import { SlaController } from './sla.controller';
import { SlaService } from './sla.service';

const ENTITIES = [AdvisorAlertConfig, Feedback, SlaPolicy, SlaEvent, SlaTicket, Conversation];
const SESSIONS: Record<string, string> = { a1: 'A', a2: 'A', b1: 'B' };

/** Stands in for the API key guard: the x-key header is the key it would put on the request. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = JSON.parse(req.headers['x-key']);
    return true;
  },
};

const keyA = { businessId: 'A', allowedSessions: ['a1', 'a2'], numberLimit: null };
const limitedA = { businessId: 'A', allowedSessions: ['a1'], numberLimit: ['a1'] };
const keyB = { businessId: 'B', allowedSessions: ['b1'], numberLimit: null };

describe('Support & Quality access', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const engines = { get: jest.fn() };

  beforeEach(async () => {
    engines.get.mockReset();
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    // The real ownership rule, on a fixed list of numbers.
    const businesses = new BusinessService(
      { findOne: () => Promise.resolve({ id: 'def', slug: 'default' }) } as never,
      {} as never,
      {} as never,
      {
        findOne: ({ where }: { where: { id: string } }) =>
          Promise.resolve(where.id in SESSIONS ? { id: where.id, businessId: SESSIONS[where.id] } : null),
      } as never,
    );
    const mod = await Test.createTestingModule({
      controllers: [AdvisorAlertController, FeedbackController, SlaController],
      providers: [
        AdvisorAlertService,
        FeedbackService,
        SlaService,
        ...ENTITIES.map(e => ({ provide: getRepositoryToken(e, 'data'), useValue: ds.getRepository<object>(e) })),
        { provide: BusinessService, useValue: businesses },
        { provide: NotificationService, useValue: { notify: jest.fn() } },
        { provide: EngineRegistry, useValue: engines },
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

  const call = async (key: object, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => {
    const res = await request(app.getHttpServer())[method](`/api/${path}`).set('x-key', JSON.stringify(key)).send(body);
    return { status: res.status, body: res.body as Record<string, any> };
  };

  describe('the WhatsApp number in the request', () => {
    const advisor = { advisorChatId: '919876543210@c.us' };
    const rating = { conversationId: 'c1', rating: 5 };
    const ask = { conversationId: 'c1', chatId: '919876543210@c.us' };

    it.each(['b1', 'unknown'])("refuses %s, which is not the caller's", async sessionId => {
      expect((await call(keyA, 'post', 'advisor-alerts', { ...advisor, sessionId })).status).toBe(403);
      expect((await call(keyA, 'post', 'feedback', { ...rating, sessionId })).status).toBe(403);
      expect((await call(keyA, 'post', 'feedback/request-via-whatsapp', { ...ask, sessionId })).status).toBe(403);
      expect(engines.get).not.toHaveBeenCalled();
      expect(await ds.getRepository(AdvisorAlertConfig).count()).toBe(0);
      expect(await ds.getRepository(Feedback).count()).toBe(0);
    });

    it("accepts the caller's own number", async () => {
      expect((await call(keyA, 'post', 'advisor-alerts', { ...advisor, sessionId: 'a1' })).status).toBe(201);
      expect((await call(keyA, 'post', 'feedback', { ...rating, sessionId: 'a1' })).status).toBe(201);
      const sent = await call(keyA, 'post', 'feedback/request-via-whatsapp', { ...ask, sessionId: 'a1' });
      expect(sent).toEqual({ status: 201, body: { success: false, reason: 'Session not connected' } });
    });

    it('lets only a key for all numbers leave the number out of feedback', async () => {
      expect((await call(keyA, 'post', 'feedback', rating)).status).toBe(201);
      expect((await call(limitedA, 'post', 'feedback', rating)).status).toBe(403);
      expect((await call(limitedA, 'post', 'feedback', { ...rating, sessionId: 'a2' })).status).toBe(403);
      expect((await call(limitedA, 'post', 'feedback', { ...rating, sessionId: 'a1' })).status).toBe(201);
    });

    it.each([
      ['a customer, only from its own number', 'A', ['a1']],
      ['the platform admin, from any number', '', ['b1', 'a1']],
    ])('sends alerts of %s', async (_who, businessId, expected) => {
      const used: string[] = [];
      engines.get.mockImplementation((id: string) => ({ sendTextMessage: () => Promise.resolve(used.push(id)) }));
      await ds.getRepository(AdvisorAlertConfig).insert([
        { businessId, sessionId: 'b1', advisorChatId: '1@c.us' },
        { businessId, sessionId: 'a1', advisorChatId: '2@c.us' },
      ]);
      const results = await app.get(AdvisorAlertService).sendAlert(businessId, NotificationType.SYSTEM, 'Hi', 'There');
      expect(used.sort()).toEqual([...expected].sort());
      const reported = results.filter(r => r.sent).map(r => r.sessionId);
      expect(reported.sort()).toEqual([...expected].sort());
    });

    it('the test alert says who was not reached and why, and still reaches the others', async () => {
      const test = async () => (await call(keyA, 'post', 'advisor-alerts/test')).body;
      expect(await test()).toEqual({ success: false, advisorCount: 0, results: [] });

      const advisors = ds.getRepository(AdvisorAlertConfig);
      await advisors.insert([
        { businessId: 'A', sessionId: 'a1', advisorChatId: '1@c.us', advisorName: 'Asha' },
        { businessId: 'A', sessionId: 'a2', advisorChatId: '2@c.us' },
        { businessId: 'A', sessionId: 'a1', advisorChatId: '3@c.us' },
      ]);
      const sendTextMessage = jest.fn((to: string) =>
        to === '1@c.us' ? Promise.reject(new Error('Not on WhatsApp')) : Promise.resolve({}),
      );
      engines.get.mockImplementation((id: string) => (id === 'a1' ? { sendTextMessage } : undefined));
      const mixed = await test();
      expect(mixed).toMatchObject({ success: false, advisorCount: 3 });
      const byChat = Object.fromEntries((mixed.results as { advisorChatId: string }[]).map(r => [r.advisorChatId, r]));
      expect(byChat['1@c.us']).toMatchObject({ advisorName: 'Asha', sent: false, reason: 'Not on WhatsApp' });
      expect(byChat['2@c.us']).toMatchObject({
        sent: false,
        reason: expect.stringContaining('not connected') as unknown,
      });
      expect(byChat['3@c.us']).toEqual({ sessionId: 'a1', advisorChatId: '3@c.us', sent: true });

      await advisors.delete({ advisorChatId: '1@c.us' });
      await advisors.delete({ advisorChatId: '2@c.us' });
      expect(await test()).toMatchObject({ success: true, advisorCount: 1 });
    });
  });

  // ApiKeyGuard acts on these markers (api-key.guard.spec.ts).
  describe('who may write', () => {
    const marker = (key: string, controller: { prototype: object }, name: string): unknown =>
      Reflect.getMetadata(key, Object.getOwnPropertyDescriptor(controller.prototype, name)?.value as object);

    it.each([
      [SlaController, 'createPolicy'],
      [SlaController, 'updatePolicy'],
      [SlaController, 'removePolicy'],
      [AdvisorAlertController, 'register'],
      [AdvisorAlertController, 'unregister'],
      [AdvisorAlertController, 'testAlert'],
      [FeedbackController, 'remove'],
    ])('a customer changes its own records: %p %s', (controller, name) => {
      expect(marker(REQUIRED_ROLE_KEY, controller, name)).toBe(ApiKeyRole.ADMIN);
      expect(marker(OWN_BUSINESS_KEY, controller, name)).toBe(true);
    });

    it('a key limited to some numbers changes no policy and reaches no advisor route', () => {
      for (const name of ['createPolicy', 'updatePolicy', 'removePolicy']) {
        expect(marker(UNSCOPED_KEY, SlaController, name)).toBe(true);
      }
      expect(Reflect.getMetadata(UNSCOPED_KEY, AdvisorAlertController)).toBe(true);
    });

    it('a viewer does not create feedback', () => {
      expect(marker(REQUIRED_ROLE_KEY, FeedbackController, 'create')).toBe(ApiKeyRole.OPERATOR);
    });

    it("never another business's records", async () => {
      const policy = await ds.getRepository(SlaPolicy).save({ businessId: 'B', name: 'B policy' });
      const entry = await ds.getRepository(Feedback).save({ businessId: 'B', conversationId: 'c', rating: 4 });
      expect((await call(keyA, 'put', `sla/policies/${policy.id}`, { name: 'X' })).status).toBe(404);
      expect((await call(keyA, 'delete', `sla/policies/${policy.id}`)).status).toBe(404);
      expect((await call(keyA, 'delete', `feedback/${entry.id}`)).status).toBe(404);
      expect((await call(keyB, 'delete', `feedback/${entry.id}`)).status).toBe(204);
      expect((await call(keyB, 'delete', `sla/policies/${policy.id}`)).status).toBe(204);
    });
  });

  describe('feedback of a key limited to some numbers', () => {
    const save = (sessionId: string | null, rating: number) =>
      ds.getRepository(Feedback).save({ businessId: 'A', conversationId: 'c', sessionId, rating });

    it('shows, counts and deletes only the feedback of its numbers', async () => {
      const own = await save('a1', 5);
      const others = [await save('a2', 1), await save(null, 1)];

      const list = (await call(limitedA, 'get', 'feedback')).body as Feedback[];
      expect(list.map(f => f.id)).toEqual([own.id]);
      expect((await call(limitedA, 'get', 'feedback/stats')).body).toMatchObject({ total: 1, averageRating: 5 });
      for (const { id } of others) {
        expect((await call(limitedA, 'get', `feedback/${id}`)).status).toBe(404);
        expect((await call(limitedA, 'delete', `feedback/${id}`)).status).toBe(404);
      }
      expect((await call(limitedA, 'delete', `feedback/${own.id}`)).status).toBe(204);
      expect(await ds.getRepository(Feedback).count()).toBe(2);
    });

    it('shows the platform admin the default business and older rows, not a customer', async () => {
      const add = (businessId: string) =>
        ds.getRepository(Feedback).save({ businessId, conversationId: 'c', rating: 3 });
      const [own, old] = [await add('def'), await add('')];
      const other = await add('A');
      const admin = { businessId: null, allowedSessions: null };
      const list = (await call(admin, 'get', 'feedback')).body as Feedback[];
      expect(list.map(f => f.id).sort()).toEqual([own.id, old.id].sort());
      expect((await call(admin, 'get', 'feedback/stats')).body).toMatchObject({ total: 2 });
      expect((await call(admin, 'delete', `feedback/${other.id}`)).status).toBe(404);
      const made = await call(admin, 'post', 'feedback', { conversationId: 'c', rating: 4 });
      expect(made.body.businessId).toBe('def');
    });

    it('keeps the feedback of a removed number visible to a key for all numbers', async () => {
      const removed = await save('a2', 4);
      await save('a1', 5);
      await save(null, 3);
      const key = { ...keyA, allowedSessions: ['a1'] };
      expect((await call(key, 'get', 'feedback')).body).toHaveLength(3);
      expect((await call(key, 'get', 'feedback/stats')).body).toMatchObject({ total: 3 });
      expect((await call(key, 'get', `feedback/${removed.id}`)).status).toBe(200);
    });
  });
});
