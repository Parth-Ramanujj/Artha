import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { BusinessService } from '../business/business.service';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { AiAgentController } from './ai-agent.controller';
import { AiAgentService } from './ai-agent.service';
import { AiCopilotService } from './ai-copilot.service';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiAgent } from './entities/ai-agent.entity';
import { AiConfig } from './entities/ai-config.entity';
import { KnowledgeDocument } from './entities/knowledge-document.entity';

describe('AI routes', () => {
  let ds: DataSource;
  let app: INestApplication;
  let businessId: string;

  beforeEach(async () => {
    businessId = 'a';
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [AiConfig, AiAgent, KnowledgeDocument, Session, Message],
      synchronize: true,
    }).initialize();
    const moduleRef = await Test.createTestingModule({
      controllers: [AiController, AiAgentController],
      providers: [
        AiService,
        AiAgentService,
        AiCopilotService,
        ...[AiConfig, AiAgent, KnowledgeDocument, Session, Message].map(entity => ({
          provide: getRepositoryToken(entity, 'data'),
          useValue: ds.getRepository(entity),
        })),
        { provide: BusinessService, useValue: { nameOf: () => Promise.resolve('Shop') } },
        { provide: EngineRegistry, useValue: { get: () => undefined } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use((req: { apiKey?: unknown }, _res: unknown, next: () => void) => {
      req.apiKey = { id: 'key', businessId, role: 'operator' };
      next();
    });
    applyGlobalValidation(app);
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    await ds.destroy();
  });

  const call = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) =>
    request(app.getHttpServer() as Parameters<typeof request>[0])
      [method](`/api/ai${path}`)
      .send(body);
  const idOf = (res: { body: unknown }) => (res.body as { id: string }).id;
  const doc = { title: 'Prices', content: 'Shoes 999', type: 'faq' };

  describe('wrong input gets a 400', () => {
    it.each(['name', 'role', 'model', 'status', 'temperature', 'autonomous', 'triggerKeywords', 'isExternal'])(
      'null as the %s of an agent',
      async field => {
        const id = idOf(await call('post', '/agents', { name: 'Greeter' }).expect(201));
        await call('put', `/agents/${id}`, { [field]: null }).expect(400);
      },
    );

    it.each(['enabled', 'provider', 'maxTokens', 'maxContextMessages', 'useKnowledgeBase', 'autoHandoff'])(
      'null as the setting %s',
      async field => {
        await call('put', '/config', { [field]: null }).expect(400);
      },
    );

    it.each(['limit=abc', 'limit=0', 'limit=-1', 'offset=-1', 'offset=x'])('a document list with %s', async query => {
      await call('get', `/knowledge?${query}`).expect(400);
    });

    it('a document without text, or of an unknown type', async () => {
      await call('post', '/knowledge', { ...doc, title: ' ' }).expect(400);
      await call('post', '/knowledge', { ...doc, content: '' }).expect(400);
      const id = idOf(await call('post', '/knowledge', doc).expect(201));
      for (const change of [{ title: '' }, { content: ' \n' }, { title: null }, { content: null }, { type: 'exe' }]) {
        await call('put', `/knowledge/${id}`, change).expect(400);
      }
      await call('get', `/knowledge/${id}`)
        .expect(200)
        .expect(/Shoes 999/);
    });
  });

  it('still accepts null where it clears a setting, and an old document type that does not change', async () => {
    await call('put', '/config', { model: null, apiEndpoint: null, handoffKeywords: null, sessionScopes: null }).expect(
      200,
    );
    const id = idOf(await call('post', '/agents', { name: 'Greeter', description: 'x' }));
    await call('put', `/agents/${id}`, { description: null, systemPrompt: null, sessionId: null }).expect(200);
    const old = await ds.getRepository(KnowledgeDocument).save({ ...doc, businessId, fileType: 'pdf' });
    await call('put', `/knowledge/${old.id}`, { content: 'new text', type: 'pdf' }).expect(200);
  });
});
