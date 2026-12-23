import { CanActivate, ExecutionContext, INestApplication, NotFoundException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { applyGlobalValidation } from '../../config/app-validation';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { AiCallingController, AiCallingTwilioController, AiCallingVoiceController } from './ai-calling.controller';
import { AiCallingLogService } from './ai-calling-log.service';
import { AiCallingService } from './ai-calling.service';
import { CallOutcomeService } from './call-outcome.service';
import { CallRunnerService } from './call-runner.service';
import { DialerService } from './dialer.service';
import { DEFAULT_PROVIDERS, SECRET_NAMES } from './provider-settings';
import { ProviderSettingsService } from './provider-settings.service';
import { CallTokens } from './transports';
import { twilioSignature } from './twilio.client';
import { TwilioGatherService } from './twilio-gather.service';

const PUBLIC_URL = 'https://calls.test';
const TOKEN = 'twilio-token';
const ID = '3f2b8a52-6f0f-4a44-9c39-0f3c5f3f7a10';

/** Stands in for the API key guard: the x-biz header is the key's business. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = { id: 'key', businessId: req.headers['x-biz'] ?? null };
    return true;
  },
};

describe('AI calling API', () => {
  let app: INestApplication<App>;
  const tokens = new CallTokens();
  const fake = () => jest.fn(() => Promise.resolve<unknown>({}));
  const calling = {
    dashboard: fake(),
    twilioConfig: fake(),
    getPublicUrl: fake(),
    queueCall: fake(),
    createBatch: fake(),
    deleteCall: fake(),
    deleteCallsOfNumber: fake(),
    updateAgent: fake(),
    listCalls: fake(),
  };
  const dialer = {
    answerXml: fake(),
    onTwilioStatus: fake(),
    onStreamEvent: fake(),
    onProviderStatus: fake(),
    endCall: fake(),
    stopBatch: fake(),
    resolveTwilioMode: jest.fn(() => Promise.resolve('gather')),
  };
  const providerSettings = {
    config: jest.fn(() => Promise.resolve({ ...DEFAULT_PROVIDERS, telephony: 'twilio' })),
    secretStatus: jest.fn(() => Promise.resolve(Object.fromEntries(SECRET_NAMES.map(n => [n, 'saved'])))),
    telephony: jest.fn(() => Promise.resolve({ twilio: { authToken: 'sk_test_secret_value' }, active: 'twilio' })),
    // The platform token follows calling.twilioConfig, so the existing signature cases keep their meaning.
    twilioSignatureTokens: jest.fn(async (): Promise<Array<{ businessId: string | null; authToken: string }>> => {
      const twilio = (await calling.twilioConfig()) as { authToken: string } | null;
      return twilio ? [{ businessId: null, authToken: twilio.authToken }] : [];
    }),
  };
  const gather = { handleTurn: fake(), getAudioClip: jest.fn() };

  beforeAll(async () => {
    const use = (provide: unknown, useValue: unknown) => ({ provide: provide as never, useValue });
    const mod = await Test.createTestingModule({
      controllers: [AiCallingController, AiCallingTwilioController, AiCallingVoiceController],
      providers: [
        use(AiCallingService, calling),
        use(DialerService, dialer),
        use(TwilioGatherService, gather),
        use(CallRunnerService, { tokens }),
        use(CallOutcomeService, {}),
        use(ProviderSettingsService, providerSettings),
        use(AiCallingLogService, {}),
        use(BusinessService, {
          getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }),
          findOne: (id: string) =>
            id === ID ? Promise.resolve({ id }) : Promise.reject(new NotFoundException('Business not found')),
        }),
      ],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalGuards(asKey);
    applyGlobalValidation(app);
    await app.init();
  });
  afterAll(() => app.close());

  beforeEach(() => {
    jest.clearAllMocks();
    calling.twilioConfig.mockResolvedValue({ authToken: TOKEN });
    calling.getPublicUrl.mockResolvedValue(PUBLIC_URL);
    dialer.answerXml.mockResolvedValue('<Response/>');
    gather.handleTurn.mockResolvedValue('<Response/>');
  });

  const http = () => request(app.getHttpServer());
  const twilio = (path: string, body: Record<string, string>, signature?: string) =>
    http()
      .post(`/api/ai-calling/twilio/${path}`)
      .set(
        'x-twilio-signature',
        signature ?? twilioSignature(TOKEN, `${PUBLIC_URL}/api/ai-calling/twilio/${path}`, body),
      )
      .type('form')
      .send(body);

  describe('callbacks of the phone companies', () => {
    const body = { CallSid: 'CA1', CallStatus: 'completed' };

    it('takes a status only with the signature of exactly that request', async () => {
      await twilio('status', body).expect(204);
      expect(dialer.onTwilioStatus).toHaveBeenCalledWith(body, null);
      dialer.onTwilioStatus.mockClear();
      await twilio('status', body, 'forged').expect(403);
      const forOther = twilioSignature(TOKEN, `${PUBLIC_URL}/api/ai-calling/twilio/status`, { CallSid: 'CA2' });
      await twilio('status', body, forOther).expect(403);
      await http().post('/api/ai-calling/twilio/status').send(body).expect(403);
      calling.getPublicUrl.mockResolvedValue(null);
      await twilio('status', body).expect(403);
      calling.getPublicUrl.mockResolvedValue(PUBLIC_URL);
      calling.twilioConfig.mockResolvedValue(null);
      await twilio('status', body).expect(403);
      expect(dialer.onTwilioStatus).not.toHaveBeenCalled();
    });

    it.each(['twiml', 'gather', 'stream-status'])(
      "%s takes the call's own key, not that of another call",
      async path => {
        const url = (key: string) => `/api/ai-calling/twilio/${path}?callId=${ID}&key=${key}`;
        const ok = await http()
          .post(url(tokens.callKey(ID)))
          .send({});
        expect(ok.status).toBeLessThan(300);
        jest.clearAllMocks();
        await http()
          .post(url(tokens.callKey('other')))
          .send({})
          .expect(403);
        await http().post(`/api/ai-calling/twilio/${path}?callId=${ID}`).send({}).expect(403);
        for (const fn of [dialer.answerXml, dialer.onStreamEvent, gather.handleTurn]) expect(fn).not.toHaveBeenCalled();
      },
    );

    it('serves a voice clip only with its key', async () => {
      gather.getAudioClip.mockReturnValue({ contentType: 'audio/wav', data: Buffer.from('RIFF') });
      await http().get('/api/ai-calling/twilio/audio/clip1?key=no').expect(403);
      const res = await http()
        .get(`/api/ai-calling/twilio/audio/clip1?key=${tokens.callKey('clip1')}`)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      gather.getAudioClip.mockReturnValue(undefined);
      await http()
        .get(`/api/ai-calling/twilio/audio/clip1?key=${tokens.callKey('clip1')}`)
        .expect(404);
    });

    it('refuses Plivo and Exotel requests without the key of the call', async () => {
      const key = tokens.callKey(ID);
      for (const path of ['plivo/answer', 'plivo/status', 'exotel/status']) {
        await http().post(`/api/ai-calling/voice/${path}?callId=${ID}&key=bad`).send({}).expect(403);
        await http().post(`/api/ai-calling/voice/${path}?key=${key}`).send({}).expect(403);
      }
      expect(dialer.onProviderStatus).not.toHaveBeenCalled();
      await http().post(`/api/ai-calling/voice/exotel/status?callId=${ID}&key=${key}`).send({}).expect(204);
      await http().post(`/api/ai-calling/voice/other/status?callId=${ID}&key=${key}`).send({}).expect(404);
    });
  });

  it("works on the key's own business and checks what it is sent", async () => {
    const post = (path: string, body: object) => http().post(`/api/ai-calling/${path}`).set('x-biz', 'b1').send(body);
    await post('calls', { phone: '9876543210' }).expect(201);
    expect(calling.queueCall).toHaveBeenCalledWith('b1', { phone: '9876543210' });
    await post('calls', { phone: '9876543210', businessId: 'b2' }).expect(400);
    await post('calls', {}).expect(400);
    await post('batches', { name: 'L', contacts: [{ phone: '9876543210' }] }).expect(400); // no consent
    await post('calls/delete-number', { phone: '9876543210' }).expect(201);
    expect(calling.deleteCallsOfNumber).toHaveBeenCalledWith('b1', '9876543210');
    await http().delete(`/api/ai-calling/calls/${ID}`).set('x-biz', 'b1').expect(204);
    expect(calling.deleteCall).toHaveBeenCalledWith('b1', ID);
    await http().delete('/api/ai-calling/calls/not-an-id').expect(400);
    await http().post(`/api/ai-calling/calls/${ID}/cancel`).expect(201);
    expect(dialer.endCall).toHaveBeenCalledWith('default', ID);
  });

  it("sums up only the key's own business, for 1, 7 or 30 days", async () => {
    const get = (query: string) => http().get(`/api/ai-calling/dashboard${query}`).set('x-biz', 'b1');
    for (const bad of ['?days=2', '?days=abc', '?days=7.5', '?days=']) await get(bad).expect(400);
    expect(calling.dashboard).not.toHaveBeenCalled();
    await get('').expect(200);
    expect(calling.dashboard).toHaveBeenLastCalledWith('b1', 7);
    await get('?days=30').expect(200);
    expect(calling.dashboard).toHaveBeenLastCalledWith('b1', 30);
  });

  it('refuses a page size or start that is not a whole number', async () => {
    const list = (query: string) => http().get(`/api/ai-calling/calls${query}`).set('x-biz', 'b1');
    for (const bad of ['?limit=1.5', '?limit=abc', '?offset=0.5']) await list(bad).expect(400);
    await http().get('/api/ai-calling/logs?limit=1.5').expect(400);
    expect(calling.listCalls).not.toHaveBeenCalled();
    await list('').expect(200);
    await list('?limit=20&offset=40').expect(200);
    expect(calling.listCalls).toHaveBeenLastCalledWith('b1', expect.objectContaining({ limit: 20, offset: 40 }));
  });

  it("accepts a status signed with a business's own Twilio token, and says whose it was", async () => {
    providerSettings.twilioSignatureTokens.mockResolvedValueOnce([
      { businessId: null, authToken: TOKEN },
      { businessId: ID, authToken: 'business-token' },
    ]);
    const body = { CallSid: 'CA9', CallStatus: 'completed', AccountSid: 'AC9' };
    const signed = twilioSignature('business-token', `${PUBLIC_URL}/api/ai-calling/twilio/status`, body);
    await twilio('status', body, signed).expect(204);
    expect(providerSettings.twilioSignatureTokens).toHaveBeenCalledWith('AC9');
    expect(dialer.onTwilioStatus).toHaveBeenCalledWith(body, ID);
  });

  it('reads and saves one business setup with ?businessId, refuses an unknown or malformed one', async () => {
    await http().get(`/api/ai-calling/providers?businessId=${ID}`).expect(200);
    expect(providerSettings.secretStatus).toHaveBeenLastCalledWith(ID);
    expect(dialer.resolveTwilioMode).toHaveBeenLastCalledWith(ID);
    await http().get('/api/ai-calling/providers').expect(200);
    expect(providerSettings.secretStatus).toHaveBeenLastCalledWith(null);
    await http().get('/api/ai-calling/providers?businessId=4a1b8a52-6f0f-4a44-9c39-0f3c5f3f7a10').expect(404);
    await http().get('/api/ai-calling/providers?businessId=nope').expect(400);
  });

  it('says what the next call really uses, without any key value', async () => {
    const res = await http().get('/api/ai-calling/providers').expect(200);
    const body = res.body as {
      effective: { overrideOn: boolean; telephony: { engine: string }; stt: { engine: string } };
    };
    expect(body.effective.overrideOn).toBe(true);
    expect(body.effective.telephony.engine).toBe('Twilio');
    expect(body.effective.stt.engine).toBe('Twilio speech recognition');
    expect(JSON.stringify(res.body)).not.toContain('sk_test_secret_value');
  });

  it('asks for at least the operator role on everything that changes something, and admin on server settings', () => {
    const proto = AiCallingController.prototype as unknown as Record<string, object>;
    const role = (name: string) => Reflect.getMetadata(REQUIRED_ROLE_KEY, proto[name]) as ApiKeyRole | undefined;
    const changing = Object.getOwnPropertyNames(proto).filter(name => {
      const method = Reflect.getMetadata(METHOD_METADATA, proto[name]) as RequestMethod | undefined;
      return method !== undefined && method !== RequestMethod.GET;
    });
    expect(changing.length).toBeGreaterThan(10);
    expect(changing.filter(name => !role(name))).toEqual([]);
    for (const name of ['setPublicUrl', 'providers', 'saveProviders', 'elevenLabsVoices'])
      expect([name, role(name)]).toEqual([name, ApiKeyRole.ADMIN]);
  });
});
