import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import type { Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';
import { Server as SocketIoServer } from 'socket.io';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DataSource } from 'typeorm';
import WebSocket from 'ws';
import { applyGlobalValidation } from '../../config/app-validation';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { DialerService } from '../ai-calling/dialer.service';
import { AiCall } from '../ai-calling/entities/ai-call.entity';
import { ApiKey } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { Contact } from '../conversation/entities/contact.entity';
import { LeadService } from '../workflow/lead.service';
import { DeviceGatewayService } from './device-gateway.service';
import { SimCall } from './entities/sim-call.entity';
import { SimMessage } from './entities/sim-message.entity';
import { SimPhone } from './entities/sim-phone.entity';
import { SimPhoneController } from './sim-phone.controller';
import { SimPhoneService } from './sim-phone.service';

jest.setTimeout(30_000);

/** Stands in for the API key guard: the x-biz header is the key's business. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = { id: '11111111-1111-4111-8111-111111111111', businessId: req.headers['x-biz'] ?? 'b1' };
    return true;
  },
};

type Msg = { type: string } & Record<string, unknown>;

/** Behaves like the Android app: keeps every message, and lets a test wait for the next of a kind. */
class FakePhone {
  private readonly inbox: Msg[] = [];
  private wake = () => {};
  readonly closed: Promise<number>;
  private readonly ws: WebSocket;

  constructor(port: number, token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/sim-phone/device`, {
      headers: { authorization: `Bearer ${token}` },
    });
    this.ws.on('error', () => undefined);
    this.ws.on('message', (raw: Buffer) => {
      this.inbox.push(JSON.parse(raw.toString()) as Msg);
      this.wake();
    });
    this.closed = new Promise(resolve => this.ws.once('close', resolve));
  }

  send(msg: object | string): void {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  async next(type: string): Promise<Msg> {
    for (;;) {
      const i = this.inbox.findIndex(m => m.type === type);
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      await new Promise<void>(resolve => (this.wake = resolve));
    }
  }

  private count = 0;
  /** Sends a call event and waits until the server says it is stored. */
  async event(state: string, more: object = {}): Promise<void> {
    const eventId = `e${++this.count}`;
    const base = { type: 'call', eventId, deviceCallId: 'c1', direction: 'out', number: '+919876543210' };
    this.send({ ...base, state, at: Date.now(), ...more });
    expect(await this.next('ack')).toEqual({ type: 'ack', eventId });
  }

  close(): void {
    this.ws.close();
  }
}

describe('SIM phone over real HTTP and websocket', () => {
  let app: INestApplication<App>;
  let io: SocketIoServer;
  let port: number;
  const phones: FakePhone[] = [];
  const api = () => request(app.getHttpServer());

  beforeEach(async () => {
    const entities = [SimPhone, SimCall, SimMessage, Contact, AiCall];
    const module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          name: 'data',
          type: 'better-sqlite3',
          database: ':memory:',
          synchronize: true,
          entities,
        }),
        TypeOrmModule.forFeature(entities, 'data'),
      ],
      controllers: [SimPhoneController],
      providers: [
        DeviceGatewayService,
        SimPhoneService,
        {
          provide: AiCallingService,
          useValue: { isDoNotCall: () => Promise.resolve(false), listAgents: () => Promise.resolve([]) },
        },
        { provide: DialerService, useValue: {} },
        {
          provide: getRepositoryToken(ApiKey, 'main'),
          useValue: { findOneBy: () => Promise.resolve({ isActive: true, expiresAt: null, allowedFeatures: null }) },
        },
        {
          provide: LeadService,
          useValue: {
            createOrUpdateLead: () => Promise.resolve({ id: 'lead-1' }),
            applyAutoClassification: () => undefined,
          },
        },
        { provide: BusinessService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => [] } },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalGuards(asKey);
    applyGlobalValidation(app);
    // The product's live updates run on the same server; Socket.IO ends foreign websockets that stay silent for 1 s.
    const server = app.getHttpServer() as unknown as HttpServer;
    io = new SocketIoServer(server);
    await app.listen(0, '127.0.0.1');
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const phone of phones.splice(0)) phone.close();
    await io.close();
    await app.close();
  });

  const connect = (token: string) => {
    const phone = new FakePhone(port, token);
    phones.push(phone);
    return phone;
  };
  const hello = async (phone: FakePhone, openCalls: string[] = []) => {
    phone.send({
      type: 'hello',
      appVersion: '1.0',
      androidVersion: '15',
      model: 'Pixel',
      sims: [{ slot: 0, label: 'Jio' }],
      canControlCalls: true,
      canSendSms: true,
      openCalls,
      at: Date.now(),
    });
    await until(async () => (await live()).phones[0].online);
  };
  const pair = async () => {
    const created = await api().post('/api/sim-phone/pair-codes').expect(201);
    const { code } = created.body as { code: string };
    const res = await api().post('/api/sim-phone/pair').send({ code, name: 'Shop phone' }).expect(200);
    return res.body as { phoneId: string; token: string; socketPath: string };
  };
  const online = async () => {
    const paired = await pair();
    const phone = connect(paired.token);
    expect(await phone.next('ready')).toEqual({ type: 'ready', v: 1 });
    await hello(phone);
    return { ...paired, phone };
  };
  const live = async () =>
    (await api().get('/api/sim-phone/live').expect(200)).body as {
      phones: { id: string; online: boolean; sims: unknown[] }[];
      calls: { id: string; status: string; muted: boolean }[];
    };
  const history = async () => ((await api().get('/api/sim-phone/calls').expect(200)).body as { items: Msg[] }).items;
  const until = async (done: () => Promise<boolean>) => {
    while (!(await done())) await new Promise(resolve => setTimeout(resolve, 10));
  };

  it('pairs, connects and calls from start to end', async () => {
    const { phoneId, phone, socketPath } = await online();
    expect(socketPath).toBe('/api/sim-phone/device');
    expect((await live()).phones).toMatchObject([{ id: phoneId, online: true, sims: [{ slot: 0, label: 'Jio' }] }]);

    const body = { phoneId, number: '98765 43210' };
    const call = (await api().post('/api/sim-phone/calls').send(body).expect(201)).body as { id: string };
    const command = await phone.next('dial');
    expect(command).toMatchObject({ commandId: call.id, number: '+919876543210' });

    const { commandId } = command;
    const start = Date.now();
    await phone.event('dialing', { commandId, at: start });
    await phone.event('active', { commandId, at: start + 2000, muted: true });
    expect((await live()).calls).toMatchObject([{ id: call.id, status: 'active', muted: true }]);
    await api().post(`/api/sim-phone/calls/${call.id}/action`).send({ action: 'dtmf', value: '5' }).expect(200);
    expect(await phone.next('call-action')).toMatchObject({ deviceCallId: 'c1', action: 'dtmf', value: '5' });
    await phone.event('ended', { commandId, at: start + 62_000, endReason: 'remote' });
    expect((await live()).calls).toEqual([]);
    expect(await history()).toMatchObject([{ id: call.id, outcome: 'answered', durationSeconds: 60 }]);

    const note = (value: object, biz = 'b1') =>
      api().patch(`/api/sim-phone/calls/${call.id}`).set('x-biz', biz).send(value);
    await note({ reply: 'maybe' }).expect(400);
    await note({ reply: 'interested', note: 'x'.repeat(1001) }).expect(400);
    await note({ reply: 'interested' }, 'b2').expect(404);
    await note({ reply: 'interested', note: 'Send the price list' }).expect(204);
    const leads = await api().get('/api/sim-phone/calls?only=lead&days=7').expect(200);
    expect(leads.body).toMatchObject({ total: 1, items: [{ summary: 'Send the price list', leadId: 'lead-1' }] });
    const report = await api().get('/api/sim-phone/report?days=1').expect(200);
    expect(report.body).toEqual({ calls: 1, answered: 1, talkSeconds: 60, positive: 1, leads: 1 });
    await api().get('/api/sim-phone/report?days=2').expect(400);
  });

  it('answers an incoming call, and records one nobody answered', async () => {
    const { phone } = await online();
    await phone.event('ringing', { direction: 'in' });
    const [{ id }] = (await live()).calls;
    await api().post(`/api/sim-phone/calls/${id}/action`).send({ action: 'answer' }).expect(200);
    expect(await phone.next('call-action')).toMatchObject({ action: 'answer', deviceCallId: 'c1' });
    await phone.event('ended', { direction: 'in', endReason: 'missed' });
    expect(await history()).toMatchObject([{ direction: 'in', outcome: 'missed' }]);
  });

  it('sends an SMS and stores what became of it', async () => {
    const { phoneId, phone } = await online();
    const body = { phoneId, number: '98765 43210', body: 'Your order is ready' };
    await api().post('/api/sim-phone/sms').send(body).expect(201);
    const { commandId } = await phone.next('send-sms');
    phone.send({ type: 'sms', eventId: 's1', commandId, state: 'sent' });
    await phone.next('ack');
    const list = await api().get('/api/sim-phone/sms').expect(200);
    expect(list.body).toMatchObject({ total: 1, items: [{ id: commandId, status: 'sent' }] });
  });

  it('draws a QR code for an address the phone can use, and refuses anything else', async () => {
    const ask = (server: string) => api().post('/api/sim-phone/pair-codes').send({ server });
    const good = await ask('https://artha.example.com').expect(201);
    expect((good.body as { qr: string }).qr).toMatch(/^data:image\/png;base64,/);
    await ask('javascript:alert(1)').expect(400);
  });

  it('checks what the page sends', async () => {
    const { phoneId } = await online();
    const post = (path: string, body: object) => api().post(`/api/sim-phone/${path}`).send(body);
    await post('calls', { phoneId: 'x', number: '98765 43210' }).expect(400);
    await post('calls', { phoneId, number: '98765 43210', extra: 1 }).expect(400);
    await post('calls', { phoneId, number: '98765 43210', simSlot: '' }).expect(400);
    await post('sms', { phoneId, number: '98765 43210', body: '   ' }).expect(400);
    await post('calls', { phoneId, number: '98765 43210' }).set('x-biz', 'b2').expect(404);
  });

  it('turns away a wrong token and a removed phone', async () => {
    const stranger = connect('owp_wrong');
    await stranger.next('unpaired');
    expect(await stranger.closed).toBe(4401);

    const { phoneId, phone } = await online();
    await api().delete(`/api/sim-phone/phones/${phoneId}`).expect(204);
    await phone.next('unpaired');
    expect(await phone.closed).toBe(4401);
    expect((await live()).phones).toEqual([]);
  });

  it('stays online with the newer connection when the older one closes', async () => {
    const { phone, token } = await online();
    const second = connect(token);
    await second.next('ready');
    await phone.closed;
    await hello(second);
    await second.event('ringing', { direction: 'in' });
    expect((await live()).phones).toMatchObject([{ online: true }]);
  });

  it('is not cut off by Socket.IO while a slow database checks the token', async () => {
    const { token } = await pair();
    const gateway = app.get(DeviceGatewayService);
    const { handler } = gateway;
    gateway.handler = {
      authenticate: async t => {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return handler!.authenticate(t);
      },
      onMessage: (id, msg) => handler!.onMessage(id, msg),
    };
    const phone = connect(token);
    expect(await phone.next('ready')).toEqual({ type: 'ready', v: 1 });
  });

  it('answers nonsense and goes on, and leaves an event it could not store with the phone', async () => {
    const { phone } = await online();
    phone.send('not json');
    expect(await phone.next('invalid')).toEqual({ type: 'invalid' });
    phone.send({ type: 'call', eventId: 'bad' });
    expect(await phone.next('invalid')).toEqual({ type: 'invalid', eventId: 'bad' });

    const calls = app.get<DataSource>(getDataSourceToken('data')).getRepository(SimCall);
    const save = jest.spyOn(calls, 'save').mockRejectedValueOnce(new Error('disk full'));
    const lost = { type: 'call', eventId: 'lost', deviceCallId: 'c9', direction: 'in', number: '', at: Date.now() };
    phone.send({ ...lost, state: 'ringing' });
    await phone.event('ringing', { direction: 'in' }); // acknowledged next, so 'lost' was not
    expect(save).toHaveBeenCalledTimes(2);
  });
});
