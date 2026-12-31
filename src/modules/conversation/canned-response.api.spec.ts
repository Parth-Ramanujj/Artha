import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { applyGlobalValidation } from '../../config/app-validation';
import { BusinessService } from '../business/business.service';
import { CannedResponseController } from './canned-response.controller';
import { CannedResponseService } from './canned-response.service';
import { CannedResponse } from './entities/canned-response.entity';

/** Stands in for the API key guard: the x-biz header is the key's business, none means the super admin. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = { id: 'key', businessId: req.headers['x-biz'] ?? null };
    return true;
  },
};

describe('canned responses API (real SQLite)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const reply = { title: 'Welcome', shortcut: '/welcome', content: 'Hi {{name}}' };

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [CannedResponse],
      synchronize: true,
    });
    await ds.initialize();
    const mod = await Test.createTestingModule({
      controllers: [CannedResponseController],
      providers: [
        CannedResponseService,
        { provide: getRepositoryToken(CannedResponse, 'data'), useValue: ds.getRepository(CannedResponse) },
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
  });

  afterEach(async () => {
    await app.close();
    await ds.destroy();
  });

  const http = () => request(app.getHttpServer());
  const post = (body: object, biz?: string) => {
    const req = http().post('/api/canned-responses');
    return (biz ? req.set('x-biz', biz) : req).send(body);
  };
  const titles = async (biz?: string, query = '') => {
    const req = http().get(`/api/canned-responses${query}`);
    const res = await (biz ? req.set('x-biz', biz) : req).expect(200);
    return (res.body as CannedResponse[]).map(r => r.title);
  };

  it('keeps each business to its own replies, the super admin included', async () => {
    const mine = (await post({ ...reply, title: 'A' }, 'a').expect(201)).body as CannedResponse;
    await post({ ...reply, title: 'Admin' }).expect(201);
    // Saved by an older version, when a key without a business stored ''.
    const old = await ds
      .getRepository(CannedResponse)
      .save({ ...reply, title: 'Old admin', shortcut: '/old', businessId: '', category: null, createdBy: null });

    expect(await titles('a')).toEqual(['A']);
    expect(await titles('b')).toEqual([]);
    expect(await titles()).toEqual(['Admin', 'Old admin']);
    await http().get(`/api/canned-responses/${mine.id}`).set('x-biz', 'b').expect(403);
    await http().put(`/api/canned-responses/${mine.id}`).set('x-biz', 'b').send({ title: 'X' }).expect(403);
    await http().delete(`/api/canned-responses/${mine.id}`).set('x-biz', 'b').expect(403);
    await http().put(`/api/canned-responses/${old.id}`).send({ title: 'Still mine' }).expect(200);
    await http().delete(`/api/canned-responses/${mine.id}`).set('x-biz', 'a').expect(204);
    expect(await titles('a')).toEqual([]);
  });

  it('lists up to 500 replies and survives a bad limit', async () => {
    await ds
      .getRepository(CannedResponse)
      .insert(
        Array.from({ length: 60 }, (_, i) => ({ ...reply, title: `T${i}`, shortcut: `/s${i}`, businessId: 'a' })),
      );
    expect(await titles('a')).toHaveLength(60);
    expect(await titles('a', '?limit=abc&offset=x')).toHaveLength(60);
    expect(await titles('a', '?limit=-1')).toHaveLength(60);
    expect(await titles('a', '?limit=5&offset=58')).toHaveLength(2);
  });

  it('refuses blank fields', async () => {
    for (const bad of [{ title: ' ' }, { shortcut: '/' }, { shortcut: '  ' }, { content: '\n' }]) {
      await post({ ...reply, ...bad }, 'a').expect(400);
    }
    const saved = (await post({ ...reply, title: '  Welcome ' }, 'a').expect(201)).body as CannedResponse;
    expect(saved.title).toBe('Welcome');
    await http().put(`/api/canned-responses/${saved.id}`).set('x-biz', 'a').send({ content: ' ' }).expect(400);
  });

  it('refuses a shortcut the business already uses, with or without the slash', async () => {
    await post(reply, 'a').expect(201);
    await post({ ...reply, shortcut: 'Welcome' }, 'a').expect(409);
    await post(reply, 'b').expect(201);
    const other = (await post({ ...reply, shortcut: '/bye' }, 'a').expect(201)).body as CannedResponse;
    const put = (body: object) => http().put(`/api/canned-responses/${other.id}`).set('x-biz', 'a').send(body);
    await put({ shortcut: 'welcome' }).expect(409);
    await put({ shortcut: '/bye', title: 'Goodbye' }).expect(200);
  });
});
