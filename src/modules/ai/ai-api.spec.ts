import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { BusinessService } from '../business/business.service';
import { Conversation } from '../conversation/entities/conversation.entity';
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
  let businessId: string; // '' = the super admin's key, which has none

  beforeEach(async () => {
    businessId = 'a';
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [AiConfig, AiAgent, KnowledgeDocument, Session, Message, Conversation],
      synchronize: true,
    }).initialize();
    const moduleRef = await Test.createTestingModule({
      controllers: [AiController, AiAgentController],
      providers: [
        AiService,
        AiAgentService,
        AiCopilotService,
        ...[AiConfig, AiAgent, KnowledgeDocument, Session, Message, Conversation].map(entity => ({
          provide: getRepositoryToken(entity, 'data'),
          useValue: ds.getRepository(entity),
        })),
        {
          provide: BusinessService,
          useValue: {
            nameOf: () => Promise.resolve('Shop'),
            getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default-id' }),
          },
        },
        { provide: EngineRegistry, useValue: { get: () => undefined } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use((req: { apiKey?: unknown }, _res: unknown, next: () => void) => {
      req.apiKey = { id: 'key', businessId: businessId || null, role: 'operator' };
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

  describe('a business with many documents', () => {
    const long = 'General shop text. '.repeat(2000);
    const save = (n: number) =>
      ds.getRepository(KnowledgeDocument).save(
        Array.from({ length: n }, (_, i) => ({
          businessId,
          title: `Doc ${i}`,
          fileType: 'faq',
          content: `${long}Item ${i} costs 100%_off`,
        })),
      );

    it('gets all of them in the list, without the full text', async () => {
      await save(60);
      const res = await call('get', '/knowledge?summary=true&limit=100').expect(200);
      const list = res.body as Array<Record<string, unknown>>;
      expect(list).toHaveLength(60);
      expect(list[0]).not.toHaveProperty('content');
      expect(list[0]).toMatchObject({ fileType: 'faq', status: 'ready', contentLength: expect.any(Number) as number });
      expect(list[0].contentLength).toBeGreaterThan(long.length);
      expect(String(list[0].excerpt)).toHaveLength(300);
      expect(res.text.length).toBeLessThan(60_000);
      // Callers that do not ask for the short list still get the text.
      expect((await call('get', '/knowledge?limit=1')).text).toContain('Item ');
    });

    it('can search the whole text, with % and _ as ordinary characters', async () => {
      await save(12);
      await ds.getRepository(KnowledgeDocument).save({ ...doc, title: 'Other shop', businessId: 'b', fileType: 'faq' });
      const titles = async (search: string) =>
        (
          (await call('get', `/knowledge?summary=true&limit=100&search=${encodeURIComponent(search)}`).expect(200))
            .body as Array<{ title: string }>
        ).map(d => d.title);
      expect(await titles('ITEM 7 costs')).toEqual(['Doc 7']);
      expect(await titles('100%_off')).toHaveLength(12);
      expect(await titles('100%off')).toEqual([]);
      expect(await titles('shoes')).toEqual([]);
    });

    it('reads the text once for many messages, and again after a change', async () => {
      const [first, second] = await save(2);
      const find = jest.spyOn(ds.getRepository(KnowledgeDocument), 'find');
      const textReads = () => find.mock.calls.filter(([o]) => o?.select?.content).length;
      const ask = (q: string) => app.get(AiService).retrieveRelevantKnowledge('a', q);
      expect(await ask('costs')).toContain('100%_off');
      expect(await ask('costs')).toContain('100%_off');
      expect(textReads()).toBe(1);
      await call('put', `/knowledge/${first.id}`, { content: 'Zephyr has 7 years' }).expect(200);
      expect(await ask('zephyr')).toContain('7 years');
      expect(textReads()).toBe(2);
      // Another server changed it: only the time of the change tells.
      await ds.getRepository(KnowledgeDocument).update(second.id, {
        content: 'Zephyr has 9 years',
        updatedAt: new Date(Date.now() + 60_000),
      });
      expect(await ask('zephyr')).toContain('9 years');
      await ds.getRepository(KnowledgeDocument).delete(second.id);
      expect(await ask('zephyr')).not.toContain('9 years');
    });
  });

  it('keeps the data of one business away from another', async () => {
    const docId = idOf(await call('post', '/knowledge', doc));
    const agentId = idOf(await call('post', '/agents', { name: 'Greeter', triggerKeywords: [' Hi ', 'hi'] }));
    expect((await call('get', '/agents')).body).toMatchObject([{ name: 'Greeter', triggerKeywords: ['hi'] }]);
    businessId = 'b';
    expect((await call('get', '/agents')).body).toEqual([]);
    expect((await call('get', '/knowledge')).body).toEqual([]);
    for (const [method, path, status] of [
      ['get', `/knowledge/${docId}`, 403],
      ['put', `/knowledge/${docId}`, 403],
      ['delete', `/knowledge/${docId}`, 403],
      ['put', `/agents/${agentId}`, 404],
      ['delete', `/agents/${agentId}`, 404],
      ['post', `/agents/${agentId}/ping`, 404],
    ] as const) {
      await call(method, path, method === 'put' ? {} : undefined).expect(status);
    }
    await call('post', `/agents/${agentId}/test`, { message: 'hi' }).expect(404);
    businessId = 'a';
    await call('delete', `/knowledge/${docId}`).expect(204);
    await call('delete', `/agents/${agentId}`).expect(204);
    await call('get', `/knowledge/${docId}`).expect(404);
    expect((await call('get', '/agents')).body).toEqual([]);
  });

  it('gives agents of the super admin to the default business, also those saved without one', async () => {
    const agents = ds.getRepository(AiAgent);
    const sessions = ds.getRepository(Session);
    await agents.save({ businessId: '', name: 'Old' });
    const [free, taken] = await sessions.save([{ name: 'free' }, { name: 'taken', businessId: 'a' }]);
    businessId = '';
    const id = idOf(await call('post', '/agents', { name: 'New', sessionId: free.id }).expect(201));
    expect((await call('get', '/agents')).body).toHaveLength(2);
    expect((await agents.find()).map(a => a.businessId)).toEqual(['default-id', 'default-id']);
    await call('put', `/agents/${id}`, { sessionId: taken.id }).expect(400);
    businessId = 'a';
    await call('post', '/agents', { name: 'Other', sessionId: free.id }).expect(400);
    expect((await call('get', '/agents')).body).toEqual([]);
  });

  it('has a highest number of agents per business', async () => {
    await ds.getRepository(AiAgent).save(Array.from({ length: 50 }, (_, i) => ({ businessId: 'a', name: `${i}` })));
    await call('post', '/agents', { name: 'One more' }).expect(400);
    businessId = 'b';
    await call('post', '/agents', { name: 'First' }).expect(201);
  });

  it('gives every request the settings when the first ones of a business arrive together', async () => {
    const ai = app.get(AiService);
    const all = await Promise.all(Array.from({ length: 10 }, () => ai.getConfig('new')));
    expect(new Set(all.map(c => c.id)).size).toBe(1);
  });

  describe('with an AI', () => {
    const KEYS = ['GROQ_API_KEY', 'GROQ_API_KEY_1', 'SARVAM_API_KEY'] as const;
    const saved = KEYS.map(k => process.env[k]);
    let fetchMock: jest.SpyInstance;
    const groq = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    const sent = (n = 0) => {
      const [, init] = fetchMock.mock.calls[n] as [string, { body: string; headers: Record<string, string> }];
      return { ...init, json: JSON.parse(init.body) as Record<string, unknown> };
    };

    beforeEach(() => {
      KEYS.forEach(k => (process.env[k] = `${k}-test`));
      fetchMock = jest.spyOn(global, 'fetch');
    });
    afterEach(() => {
      fetchMock.mockRestore();
      KEYS.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
    });

    it('answers a test question with the settings and documents of the business', async () => {
      await call('post', '/knowledge', doc);
      await call('put', '/config', { enabled: true, systemPrompt: 'You sell shoes', maxTokens: 300 }).expect(200);
      fetchMock.mockResolvedValue(groq('999 rupees'));
      const res = await call('post', '/chat', { message: 'shoes price?' }).expect(201);
      expect(res.body).toMatchObject({ reply: '999 rupees', sourceDocs: ['knowledge-base'] });
      expect(sent().json).toMatchObject({ max_tokens: 300 });
      expect(sent().body).toContain('You sell shoes');
      expect(sent().body).toContain('Shoes 999');
    });

    it('tries the next key when one is at its limit, but not when the request itself is wrong', async () => {
      const ai = app.get(AiService);
      fetchMock.mockResolvedValueOnce(new Response('', { status: 429 })).mockResolvedValueOnce(groq('ok'));
      expect(await ai.complete([{ role: 'user', content: 'x' }])).toMatchObject({ content: 'ok' });
      expect(sent(0).headers.Authorization).not.toBe(sent(1).headers.Authorization);
      fetchMock.mockClear().mockResolvedValue(new Response('too large', { status: 413 }));
      await expect(ai.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/413/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not show the text of the provider to a customer', async () => {
      const secret = 'limit in organization org_secret, TPM 8000';
      fetchMock.mockImplementation(() => Promise.resolve(new Response(secret, { status: 413 })));
      const id = idOf(await call('post', '/agents', { name: 'Greeter' }));
      const answers = [
        await call('post', `/agents/${id}/test`, { message: 'hi' }).expect(502),
        await call('post', '/copilot', { task: 'rewrite', text: 'ok' }).expect(502),
      ];
      fetchMock.mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ error: { message: secret } }), { status: 500 })),
      );
      const sample = { text: 'hello', language: 'en-IN', voice: 'priya' };
      answers.push(await call('post', '/voice/preview', sample).expect(502));
      for (const { text } of answers) expect(text).not.toMatch(/org_secret|TPM|Groq|Sarvam/);
      expect(answers[0].text).toContain('too long');
    });

    it('streams an answer, also when a line arrives in two parts', async () => {
      const chunks = [
        'data: {"choices":[{"delta":{"content":"Na"}}]}\n\ndata: {"choi',
        'ces":[{"delta":{"content":"maste"}}]}\n\n',
        'data: [DONE]\n\n',
      ];
      const body = new ReadableStream({
        start(c) {
          chunks.forEach(x => c.enqueue(new TextEncoder().encode(x)));
          c.close();
        },
      });
      fetchMock.mockResolvedValueOnce(new Response('', { status: 500 })).mockResolvedValueOnce(new Response(body));
      const parts: string[] = [];
      for await (const part of app.get(AiService).streamComplete([{ role: 'user', content: 'x' }])) parts.push(part);
      expect(parts).toEqual(['Na', 'maste']);
    });

    it('turns a voice note into text', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response('', { status: 429 }))
        .mockResolvedValueOnce(new Response('{"text":" hello "}'));
      expect(await app.get(AiService).transcribe(Buffer.from('x'), 'audio/ogg; codecs=opus')).toBe('hello');
      fetchMock.mockImplementation(() => Promise.resolve(new Response('down', { status: 500 })));
      await expect(app.get(AiService).transcribe(Buffer.from('x'), 'audio/mpeg')).rejects.toThrow(/500/);
    });

    it('drafts an agent that does not answer customers yet', async () => {
      const draft = { name: 'Sales', systemPrompt: 'Sell shoes', triggerKeywords: ['shoes', 5] };
      fetchMock.mockResolvedValueOnce(groq(`Here it is: ${JSON.stringify(draft)}`)).mockResolvedValueOnce(groq('no'));
      const res = await call('post', '/agents/build', { prompt: 'sells shoes in Surat' }).expect(201);
      expect(res.body).toMatchObject({ name: 'Sales', autonomous: false, triggerKeywords: ['shoes'] });
      await call('post', '/agents/build', { prompt: 'sells shoes in Surat' }).expect(502);
    });

    it('helps the team with a chat, and says so when the AI gives nothing usable', async () => {
      const messages = [{ role: 'customer', text: 'Where is my order?' }];
      const ask = (body: object, answer: string) => {
        fetchMock.mockClear().mockResolvedValue(groq(answer));
        return call('post', '/copilot', body);
      };
      const replies = { replies: [{ tag: '', text: 'On its way' }, { text: 5 }] };
      expect((await ask({ task: 'summary', messages }, '{"summary":"late order","sentiment":"angry"}')).body).toEqual({
        summary: 'late order',
        sentiment: 'neutral',
      });
      expect(sent().body).toContain('CUSTOMER: Where is my order?');
      expect((await ask({ task: 'replies', messages }, JSON.stringify(replies))).body).toEqual({
        replies: [{ tag: 'Suggested', text: 'On its way' }],
      });
      expect((await ask({ task: 'rewrite', text: 'ok', tone: 'short' }, '"Sure"')).body).toEqual({ text: 'Sure' });
      expect((await ask({ task: 'translate', text: 'ok', language: 'Gujarati' }, 'ભલે')).body).toEqual({ text: 'ભલે' });
      await ask({ task: 'summary', messages }, 'no json').expect(502);
      await ask({ task: 'replies', messages }, '{}').expect(502);
      for (const wrong of [{ task: 'summary' }, { task: 'rewrite' }, { task: 'translate', text: 'ok' }]) {
        await ask(wrong, 'x').expect(400);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });

    it('plays a voice sample', async () => {
      const sample = { text: 'hello', language: 'en-IN', voice: 'priya' };
      const voices = (await call('get', '/voices').expect(200)).body as { configured: boolean; languages: unknown[] };
      expect(voices.configured).toBe(true);
      expect(voices.languages).toHaveLength(3);
      fetchMock.mockResolvedValueOnce(new Response('{"audios":["UklG"]}'));
      expect((await call('post', '/voice/preview', sample).expect(201)).body).toMatchObject({ audio: 'UklG' });
      fetchMock.mockResolvedValueOnce(new Response('{"error":{"message":"no credits"}}', { status: 402 }));
      await call('post', '/voice/preview', sample).expect(502);
      fetchMock.mockRejectedValueOnce(new Error('offline'));
      await call('post', '/voice/preview', sample).expect(502);
      await call('post', '/voice/preview', { ...sample, voice: 'pooja_gu_customer' }).expect(400);
      delete process.env.SARVAM_API_KEY;
      await call('post', '/voice/preview', sample).expect(503);
    });
  });

  describe('an external agent', () => {
    const savedGuard = process.env.WEBHOOK_SSRF_PROTECT;
    let server: Server;
    let url: string;
    let got: { headers: IncomingHttpHeaders; body: Record<string, unknown> };
    let answer = { status: 200, body: '{"output":{"text":"from outside"}}' };

    beforeEach(async () => {
      server = createServer((req, res) => {
        let text = '';
        req.on('data', part => (text += String(part)));
        req.on('end', () => {
          got = { headers: req.headers, body: JSON.parse(text) as Record<string, unknown> };
          res.writeHead(answer.status).end(answer.body);
        });
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    });
    afterEach(async () => {
      if (savedGuard === undefined) delete process.env.WEBHOOK_SSRF_PROTECT;
      else process.env.WEBHOOK_SSRF_PROTECT = savedGuard;
      await new Promise(resolve => server.close(resolve));
    });

    const create = async (externalPlatform: string) =>
      idOf(
        await call('post', '/agents', {
          name: 'Ext',
          isExternal: true,
          externalPlatform,
          externalWebhookUrl: url,
          responseJsonPath: 'output.text',
        }).expect(201),
      );

    it('is not called at an internal address', async () => {
      const id = await create('custom');
      await call('post', `/agents/${id}/test`, { message: 'hi' }).expect(400);
    });

    it('gets the question in the form of its platform, with its login', async () => {
      process.env.WEBHOOK_SSRF_PROTECT = 'false';
      for (const [platform, field] of [
        ['dify', 'query'],
        ['flowise', 'question'],
        ['custom', 'message'],
      ]) {
        const id = await create(platform);
        await ds.getRepository(AiAgent).update(id, { externalAuthToken: 'X-Api-Key: fake' });
        const res = await call('post', `/agents/${id}/test`, {
          message: 'hi',
          history: [{ role: 'user', content: 'before' }],
        }).expect(201);
        expect(res.body).toMatchObject({ reply: 'from outside' });
        expect(got.body[field]).toBe('hi');
        expect(got.headers['x-api-key']).toBe('fake');
      }
    });

    it('shows whether the connection works', async () => {
      process.env.WEBHOOK_SSRF_PROTECT = 'false';
      const id = await create('custom');
      const ping = async () => (await call('post', `/agents/${id}/ping`).expect(201)).body as object;
      const status = async () => (await ds.getRepository(AiAgent).findOneByOrFail({ id })).externalStatus;
      expect(await ping()).toMatchObject({ ok: true, reply: 'from outside' });
      expect(await status()).toBe('connected');
      answer = { status: 500, body: '' };
      expect(await ping()).toMatchObject({ ok: false, error: expect.stringContaining('500') as string });
      answer = { status: 200, body: '{"other":1}' };
      expect(await ping()).toMatchObject({ ok: false, error: expect.stringContaining('output.text') as string });
      expect(await status()).toBe('error');
    });
  });
});
