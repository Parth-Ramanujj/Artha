import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { applyGlobalValidation } from '../../config/app-validation';
import { CloudApiAdapter } from '../../engine/adapters/cloud-api.adapter';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { HookManager } from '../../core/hooks';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { LidMappingStoreService } from '../../engine/identity/lid-mapping-store.service';
import { MessageProjector } from '../session/message-projector.service';
import { SessionService } from '../session/session.service';
import { TemplateService } from '../template/template.service';
import { BulkMessageService } from './bulk-message.service';
import { Message } from './entities/message.entity';
import { MessageController } from './message.controller';
import { MessageService, uploadKind } from './message.service';

const MB = 1024 * 1024;

jest.mock('./shrink-video', () => ({ shrinkVideo: jest.fn(() => Promise.resolve(Buffer.alloc(15 * 1024 * 1024))) }));

describe('uploadKind', () => {
  it('reads the type from the file', () => {
    expect(uploadKind('video/mp4')).toBe('video');
    expect(uploadKind('image/jpeg')).toBe('image');
    expect(uploadKind('audio/mpeg')).toBe('audio');
    expect(uploadKind('application/pdf')).toBe('document');
    expect(uploadKind('image/svg+xml')).toBe('document');
  });
});

describe('POST send-file', () => {
  let app: INestApplication<App>;
  const sent = { id: 'wamid.1', timestamp: 1 };
  const cloud = Object.create(CloudApiAdapter.prototype) as CloudApiAdapter;
  Object.assign(cloud, {
    sendVideoMessage: jest.fn().mockResolvedValue(sent),
    sendDocumentMessage: jest.fn().mockResolvedValue(sent),
    sendChatState: jest.fn().mockResolvedValue(undefined),
  });
  const saved: Array<Partial<Message>> = [];

  beforeAll(async () => {
    process.env.SIMULATE_TYPING = 'false';
    const engines = new EngineRegistry();
    engines.set('s1', cloud);
    const repo = {
      create: (m: Partial<Message>) => ({ id: 'm1', ...m }),
      save: (m: Partial<Message>) => (saved.push(m), Promise.resolve(m)),
      update: () => Promise.resolve({ affected: 1 }),
      findOne: () => Promise.resolve(null),
    };
    const mod = await Test.createTestingModule({
      controllers: [MessageController],
      providers: [
        MessageService,
        { provide: getRepositoryToken(Message, 'data'), useValue: repo },
        { provide: SessionService, useValue: { findOne: () => Promise.resolve({ id: 's1' }) } },
        { provide: EngineRegistry, useValue: engines },
        { provide: MessageProjector, useValue: {} },
        {
          provide: HookManager,
          useValue: { execute: (_e: string, data: unknown) => Promise.resolve({ continue: true, data }) },
        },
        { provide: TemplateService, useValue: {} },
        { provide: LidMappingStoreService, useValue: { lidsForPhone: () => [], getCached: () => undefined } },
        { provide: BulkMessageService, useValue: {} },
      ],
    })
      .overrideInterceptor(IdempotencyInterceptor)
      .useValue({ intercept: (_c: unknown, next: { handle: () => unknown }) => next.handle() })
      .compile();
    app = mod.createNestApplication();
    applyGlobalValidation(app);
    await app.init();
  });
  afterAll(async () => {
    delete process.env.SIMULATE_TYPING;
    await app.close();
  });

  const send = (bytes: number, type = 'video/mp4') =>
    request(app.getHttpServer())
      .post('/api/sessions/s1/messages/send-file')
      .field('chatId', '919800000001@c.us')
      .field('caption', 'Demo')
      .attach('file', Buffer.alloc(bytes), { filename: 'de"mo.mp4', contentType: type });

  it('makes a 40 MB video smaller on an official number and sends it as a video, without storing the bytes', async () => {
    const res = await send(40 * MB, 'video/quicktime').expect(201);
    expect(res.body).toMatchObject({ messageId: 'wamid.1', sentAs: 'video', shrunk: true });
    const [chatId, media] = (cloud.sendVideoMessage as jest.Mock).mock.calls[0] as [string, { data: Buffer }];
    expect(chatId).toBe('919800000001@c.us');
    expect(media).toMatchObject({ filename: 'de_mo.mp4', caption: 'Demo', mimetype: 'video/mp4' });
    expect(media.data.length).toBe(15 * MB);
    expect(JSON.stringify(saved)).not.toContain('AAAA');
  });

  it('refuses a photo over 5 MB on an official number with the reason', async () => {
    const res = await send(6 * MB, 'image/jpeg').expect(400);
    expect((res.body as { message: string }).message).toContain('photos up to 5 MB');
  });

  it('sends a small video as a video', async () => {
    (cloud.sendVideoMessage as jest.Mock).mockClear();
    const r = await send(2 * MB);
    expect(r.body).toEqual({ messageId: 'wamid.1', timestamp: 1, sentAs: 'video' });
    expect(((cloud.sendVideoMessage as jest.Mock).mock.calls[0] as [string, { data: Buffer }])[1].data.length).toBe(
      2 * MB,
    );
  });

  it('refuses a file over 100 MB and a request without a file', async () => {
    await send(100 * MB + 1).expect(413);
    await request(app.getHttpServer())
      .post('/api/sessions/s1/messages/send-file')
      .field('chatId', '919800000001@c.us')
      .expect(400);
  });
});

describe('POST send-file when WhatsApp refuses the file', () => {
  it('answers 400 with the reason instead of a bare 500', async () => {
    const engines = new EngineRegistry();
    engines.set('s1', {
      sendVideoMessage: () => Promise.reject(new Error('socket hang up')),
      sendChatState: () => Promise.resolve(),
    } as never);
    const repo = {
      create: (m: Partial<Message>) => ({ id: 'm1', ...m }),
      save: (m: Partial<Message>) => Promise.resolve(m),
      update: () => Promise.resolve({ affected: 1 }),
      findOne: () => Promise.resolve(null),
    };
    const mod = await Test.createTestingModule({
      controllers: [MessageController],
      providers: [
        MessageService,
        { provide: getRepositoryToken(Message, 'data'), useValue: repo },
        { provide: SessionService, useValue: { findOne: () => Promise.resolve({ id: 's1' }) } },
        { provide: EngineRegistry, useValue: engines },
        { provide: MessageProjector, useValue: {} },
        {
          provide: HookManager,
          useValue: { execute: (_e: string, data: unknown) => Promise.resolve({ continue: true, data }) },
        },
        { provide: TemplateService, useValue: {} },
        { provide: LidMappingStoreService, useValue: { lidsForPhone: () => [], getCached: () => undefined } },
        { provide: BulkMessageService, useValue: {} },
      ],
    })
      .overrideInterceptor(IdempotencyInterceptor)
      .useValue({ intercept: (_c: unknown, next: { handle: () => unknown }) => next.handle() })
      .compile();
    const app = mod.createNestApplication();
    applyGlobalValidation(app);
    await app.init();
    process.env.SIMULATE_TYPING = 'false';
    try {
      const res = await request(app.getHttpServer() as App)
        .post('/api/sessions/s1/messages/send-file')
        .field('chatId', '919800000001@c.us')
        .attach('file', Buffer.alloc(1024), { filename: 'a.mp4', contentType: 'video/mp4' })
        .expect(400);
      expect((res.body as { message: string }).message).toContain('socket hang up');
    } finally {
      delete process.env.SIMULATE_TYPING;
      await app.close();
    }
  });
});
