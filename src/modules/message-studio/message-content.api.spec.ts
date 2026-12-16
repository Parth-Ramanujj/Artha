import { CanActivate, ExecutionContext, INestApplication, RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { HookManager } from '../../core/hooks';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { ContactConsent } from '../campaign/entities/contact-consent.entity';
import { CannedResponseController } from '../conversation/canned-response.controller';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { MessageService } from '../message/message.service';
import { Session } from '../session/entities/session.entity';
import { TemplateController } from '../template/template.controller';
import { WhatsAppFormSubmission } from '../whatsapp-form/entities/whatsapp-form-submission.entity';
import { WhatsAppForm } from '../whatsapp-form/entities/whatsapp-form.entity';
import { WhatsAppFormController } from '../whatsapp-form/whatsapp-form.controller';
import { WhatsAppFormService } from '../whatsapp-form/whatsapp-form.service';
import { WorkflowDefinition } from '../workflow/entities/workflow-definition.entity';
import { StudioMessage } from './entities/studio-message.entity';
import { StudioProduct } from './entities/studio-product.entity';
import { StudioSetting } from './entities/studio-setting.entity';
import { MessageStudioController } from './message-studio.controller';
import { MessageStudioService } from './message-studio.service';
import { TemplateAdviceService } from './template-advice.service';
import { TemplateAutoTestService } from './template-auto-test.service';

const ENTITIES = [
  StudioMessage,
  StudioProduct,
  StudioSetting,
  Session,
  WorkflowDefinition,
  ContactConsent,
  Conversation,
  Message,
  WhatsAppForm,
  WhatsAppFormSubmission,
];

/** Stands in for the API key guard: x-biz is the key's business, x-sessions the numbers it may use. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    const allowed = req.headers['x-sessions'];
    req.apiKey = { id: 'key', businessId: req.headers['x-biz'] ?? null, allowedSessions: allowed?.split(',') ?? null };
    return true;
  },
};

describe('Message Content API', () => {
  it('asks for at least an operator key on every route that changes something', () => {
    const open: string[] = [];
    const controllers: Array<Type<unknown>> = [
      CannedResponseController,
      TemplateController,
      WhatsAppFormController,
      MessageStudioController,
    ];
    for (const { name, prototype } of controllers) {
      for (const [method, { value }] of Object.entries(Object.getOwnPropertyDescriptors(prototype as object))) {
        const verb = Reflect.getMetadata(METHOD_METADATA, value as object) as RequestMethod | undefined;
        if (verb === undefined || verb === RequestMethod.GET) continue;
        const role = Reflect.getMetadata(REQUIRED_ROLE_KEY, value as object) as ApiKeyRole | undefined;
        if (role !== ApiKeyRole.OPERATOR && role !== ApiKeyRole.ADMIN) open.push(`${name}.${method}`);
      }
    }
    // Only checks a draft; saves and sends nothing.
    expect(open).toEqual(['MessageStudioController.validate']);
  });

  describe('with two businesses (real SQLite)', () => {
    let app: INestApplication<App>;
    let ds: DataSource;
    let sessionOfA: Session;
    const engines = new Map<string, Record<string, jest.Mock>>();
    const sent = jest.fn(() => Promise.resolve({ messageId: 'wamid.1' }));

    beforeEach(async () => {
      ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
      await ds.initialize();
      engines.clear();
      sent.mockClear();
      const mod = await Test.createTestingModule({
        controllers: [MessageStudioController, WhatsAppFormController],
        providers: [
          MessageStudioService,
          WhatsAppFormService,
          TemplateAutoTestService,
          TemplateAdviceService,
          ...ENTITIES.map((e: EntityTarget<ObjectLiteral>) => ({
            provide: getRepositoryToken(e as Type<unknown>, 'data'),
            useValue: ds.getRepository(e),
          })),
          { provide: EngineRegistry, useValue: { get: (id: string) => engines.get(id) } },
          { provide: MessageService, useValue: { sendText: sent, sendInteractive: sent } },
          { provide: HookManager, useValue: { register: () => 'hook', unregister: () => undefined } },
          {
            provide: BusinessService,
            useValue: { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) },
          },
        ],
      }).compile();
      app = mod.createNestApplication();
      app.useGlobalGuards(asKey);
      applyGlobalValidation(app);
      await app.init();
      const sessions = ds.getRepository(Session);
      sessionOfA = await sessions.save(sessions.create({ name: 'a-phone', businessId: 'a' } as Partial<Session>));
      engines.set(sessionOfA.id, { sendTextMessage: jest.fn() });
    });

    afterEach(async () => {
      await app.close();
      await ds.destroy();
    });

    type Verb = 'get' | 'post' | 'put' | 'delete';
    const call = (biz: string, verb: Verb, path: string, body?: object, sessions?: string) => {
      const req = request(app.getHttpServer())[verb](`/api${path}`).set('x-biz', biz);
      if (sessions) void req.set('x-sessions', sessions);
      return body ? req.send(body) : req;
    };

    it('keeps Studio messages inside their business', async () => {
      const draft = { name: 'Hello', kind: 'text', content: { text: 'Hi' } };
      const { id } = (await call('a', 'post', '/message-studio/messages', draft).expect(201)).body as StudioMessage;
      const path = `/message-studio/messages/${id}`;
      expect((await call('a', 'get', '/message-studio/messages').expect(200)).body).toHaveLength(1);
      expect((await call('b', 'get', '/message-studio/messages').expect(200)).body).toEqual([]);
      await call('b', 'get', path).expect(404);
      await call('b', 'put', path, { name: 'Mine now' }).expect(404);
      for (const step of ['duplicate', 'unpublish', 'restore']) await call('b', 'post', `${path}/${step}`).expect(404);
      await call('b', 'post', `${path}/archive`, {}).expect(404);
      await call('a', 'get', '/message-studio/messages/not-a-uuid').expect(400);
    });

    it('sends a Studio test only when confirmed, from a number the key may use', async () => {
      const draft = { name: 'Hello', kind: 'text', content: { text: 'Hi' } };
      const { id } = (await call('a', 'post', '/message-studio/messages', draft).expect(201)).body as StudioMessage;
      const path = `/message-studio/messages/${id}/test`;
      const body = { sessionId: sessionOfA.id, phone: '919800000001', confirm: true };
      await call('a', 'post', path, { ...body, confirm: false }).expect(400);
      await call('b', 'post', path, body).expect(403);
      await call('a', 'post', path, body, 'some-other-number').expect(403);
      expect(sent).not.toHaveBeenCalled();
      await call('a', 'post', path, body).expect(200);
      expect(sent).toHaveBeenCalledTimes(1);
    });

    it('keeps forms and their answers inside their business', async () => {
      const form = { name: 'Lead', definition: { screens: [{ id: 's', title: 'A', components: [] }] } };
      await call('a', 'post', '/whatsapp-forms', { ...form, definition: {} }).expect(400);
      const { id } = (await call('a', 'post', '/whatsapp-forms', form).expect(201)).body as WhatsAppForm;
      const answers = ds.getRepository(WhatsAppFormSubmission);
      await answers.save(
        answers.create({
          businessId: 'a',
          formId: id,
          sessionId: sessionOfA.id,
          chatId: '919800000001@c.us',
          messageId: 'wamid.in',
          flowToken: `${id}.1`,
          answers: { name: 'Asha' },
        }),
      );
      const path = `/whatsapp-forms/${id}`;
      expect((await call('b', 'get', '/whatsapp-forms').expect(200)).body).toEqual([]);
      await call('b', 'get', path).expect(404);
      await call('b', 'get', `${path}/submissions`).expect(404);
      await call('b', 'put', path, { name: 'X' }).expect(404);
      await call('b', 'delete', path).expect(404);
      expect((await call('a', 'get', `${path}/submissions`).expect(200)).body).toHaveLength(1);
      const target = { sessionId: sessionOfA.id, phone: '919800000001' };
      await call('a', 'post', `${path}/send`, target, 'some-other-number').expect(403);
      await call('a', 'post', `${path}/send`, target).expect(400); // not published yet

      await call('a', 'delete', path).expect(204);
      expect(await answers.count()).toBe(0);
      expect(await ds.getRepository(WhatsAppForm).count()).toBe(0);
    });

    it('sends a template test once, as a free copy, after Meta approves it', async () => {
      const tests = app.get(TemplateAutoTestService);
      const template = {
        name: 'promo',
        language: 'en',
        status: 'PENDING',
        category: 'MARKETING',
        components: [{ type: 'BODY', text: 'Offer today' }],
      };
      const sendTextMessage = jest.fn().mockResolvedValue({});
      const sendTemplateMessage = jest.fn();
      engines.set(sessionOfA.id, {
        listMessageTemplates: jest.fn(() => Promise.resolve([template])),
        sendTextMessage,
        sendTemplateMessage,
      });
      const state = async () => (await tests.list('a')).autoTests[0].state;
      await tests.watch('a', sessionOfA.id, 'promo', 'en', '919800000001');
      await tests.tick();
      expect(await state()).toBe('waiting');

      template.status = 'APPROVED';
      await tests.tick();
      expect(await state()).toBe('not_sent'); // the customer window is closed, so it would cost money
      expect(sendTextMessage).not.toHaveBeenCalled();

      const messages = ds.getRepository(Message);
      await messages.save(
        messages.create({
          sessionId: sessionOfA.id,
          chatId: '919800000001@c.us',
          from: '919800000001@c.us',
          to: 'me',
          type: 'text',
          body: 'hi',
          direction: MessageDirection.INCOMING,
        } as Partial<Message>),
      );
      expect((await tests.retry('a', sessionOfA.id, 'promo', 'en'))?.state).toBe('sent');
      await tests.tick();
      expect(sendTextMessage).toHaveBeenCalledTimes(1);
      expect(sendTextMessage).toHaveBeenCalledWith('919800000001@c.us', expect.stringContaining('Offer today'));
      expect(sendTemplateMessage).not.toHaveBeenCalled();
      expect((await tests.list('b')).autoTests).toEqual([]);
    });
  });
});
