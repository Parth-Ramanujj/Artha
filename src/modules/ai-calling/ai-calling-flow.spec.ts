import { ProviderSettingsService } from './provider-settings.service';
import { CallListContact } from './entities/call-list-contact.entity';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { EventEmitter } from 'events';
import { DataSource } from 'typeorm';
import WebSocket from 'ws';
import { VoiceAgent } from './entities/voice-agent.entity';
import { AiCall, AiCallOutcome, AiCallStatus } from './entities/ai-call.entity';
import { AiCallBatch, AiCallBatchStatus } from './entities/ai-call-batch.entity';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import { AiCallingBusinessSetting } from './entities/ai-calling-business-setting.entity';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { ContactConsent, ConsentStatus } from '../campaign/entities/contact-consent.entity';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { Lead } from '../workflow/entities/lead.entity';
import { Agent } from '../workflow/entities/agent.entity';
import { LeadService } from '../workflow/lead.service';
import { AiCallingService } from './ai-calling.service';
import { CallOutcomeService } from './call-outcome.service';
import { CallRunnerService } from './call-runner.service';
import { DialerService } from './dialer.service';
import { aiCallingLog } from './ai-calling-log.service';
import { MediaGatewayService, BROWSER_STREAM_PATH } from './media-gateway.service';
import { SpeechFactory, SttStream, TtsStream, wsText } from './sarvam';
import { twilioSignature } from './twilio.client';
import { VoiceAgentDto } from './dto/ai-calling.dto';
import { STOCK_PHRASES } from './call-brain';
import { DEFAULT_PROVIDERS } from './provider-settings';

class FakeStt extends EventEmitter implements SttStream {
  send(): void {}
  close(): void {}
}
class FakeTts extends EventEmitter implements TtsStream {
  say(text: string): void {
    setImmediate(() => {
      this.emit('audio', Buffer.from(text));
      this.emit('spoken');
    });
  }
  setStyle(): void {}
  reset(): void {}
  close(): void {}
}

describe('AI calling flow (SQLite)', () => {
  let ds: DataSource;
  let calling: AiCallingService;
  let outcome: CallOutcomeService;
  let runner: CallRunnerService;
  let dialer: DialerService;
  let ai: { complete: jest.Mock; streamComplete: jest.Mock };
  let messages: { sendText: jest.Mock };
  let fetchMock: jest.SpyInstance;
  let stt: FakeStt;
  const env = { ...process.env };
  const BIZ = 'biz-1';
  // Tomorrow 12:00 IST: always after the calls were queued, and inside calling hours.
  const tomorrowUtc = (h: number, m: number) => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, h, m));
  };
  const NOON_IST = tomorrowUtc(6, 30);

  beforeEach(async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC1';
    process.env.TWILIO_AUTH_TOKEN = 'secret';
    process.env.TWILIO_PHONE_NUMBER = '+15550001111';
    process.env.SARVAM_API_KEY = 'sk_test';
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        VoiceAgent,
        AiCall,
        AiCallBatch,
        AiCallingSetting,
        AiCallingBusinessSetting,
        Conversation,
        ContactConsent,
        Session,
        Lead,
        Agent,
        CallListContact,
      ],
      synchronize: true,
    });
    await ds.initialize();
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    calling = new AiCallingService(
      repo(VoiceAgent),
      repo(AiCall),
      repo(AiCallBatch),
      repo(AiCallingSetting),
      repo(Conversation),
      repo(ContactConsent),
      new ProviderSettingsService(repo(AiCallingSetting), repo(AiCallingBusinessSetting)),
    );
    ai = {
      complete: jest.fn().mockResolvedValue({
        content:
          '{"summary":"Wants family health cover.","sentiment":"positive","outcome":"interested","isVerifiedLead":true,"temperature":"hot","extracted":{"name":"Ramesh","interest":"insurance","need":"family health cover","pincode":"380015","callbackTime":"tomorrow 5pm"}}',
      }),
      // eslint-disable-next-line @typescript-eslint/require-await
      streamComplete: jest.fn(async function* () {
        yield 'જી, આભાર! આવજો. [[END_CALL]]';
      }),
    };
    messages = { sendText: jest.fn().mockResolvedValue({ id: 'm1' }) };
    const leads = new LeadService(repo(Lead), repo(Agent));
    outcome = new CallOutcomeService(
      repo(AiCall),
      repo(AiCallBatch),
      repo(VoiceAgent),
      repo(Session),
      repo(Conversation),
      calling,
      ai as never,
      leads,
      messages as never,
      undefined,
      { get: () => ({}) } as never,
    );
    runner = new CallRunnerService(repo(AiCall), repo(VoiceAgent), outcome, ai as never);
    stt = new FakeStt();
    const speech: SpeechFactory = { stt: () => stt, tts: () => new FakeTts() };
    runner.useSpeech(speech);
    dialer = new DialerService(repo(AiCall), repo(AiCallBatch), repo(VoiceAgent), calling, runner, outcome);
    await calling.setPublicUrl('https://abc.trycloudflare.com');

    let sid = 0;
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation((input: string | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/Notifications.json')) {
        return Promise.resolve(new Response(JSON.stringify({ notifications: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ sid: `CA${++sid}`, status: 'queued' }), { status: 201 }));
    });
  });

  afterEach(async () => {
    fetchMock.mockRestore();
    process.env = { ...env };
    await ds.destroy();
  });

  const calls = () => ds.getRepository(AiCall).find({ order: { createdAt: 'ASC' } });

  it('creates the default insurance agent on first use', async () => {
    const agents = await calling.listAgents(BIZ);
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ isDefault: true, personaName: 'પૂજા', defaultLanguage: 'gu-IN' });
  });

  it('skips numbers that opted out, on WhatsApp or on an earlier call', async () => {
    await ds
      .getRepository(ContactConsent)
      .save({ businessId: BIZ, waContactId: '919000000001', status: ConsentStatus.OPTED_OUT, channel: 'whatsapp' });
    await ds.getRepository(Conversation).save({
      businessId: BIZ,
      sessionId: 's1',
      chatId: '919000000002@c.us',
      status: ConversationStatus.OPEN,
      tags: ['dnd'],
    });
    const a = await calling.queueCall(BIZ, { phone: '9000000001' });
    const b = await calling.queueCall(BIZ, { phone: '9000000002' });
    const c = await calling.queueCall(BIZ, { phone: '9000000003' });
    expect([a.status, b.status, c.status]).toEqual([AiCallStatus.SKIPPED, AiCallStatus.SKIPPED, AiCallStatus.QUEUED]);
    await expect(calling.queueCall(BIZ, { phone: '9000000003' })).rejects.toThrow(/already has a call/);
    await expect(calling.queueCall(BIZ, { phone: '123' })).rejects.toThrow(/valid mobile/);
  });

  it('dials within calling hours, one at a time, with the stream TwiML and a status callback', async () => {
    const batch = await calling.createBatch(BIZ, {
      name: 'Diwali leads',
      contacts: [
        { phone: '9876543210', name: 'Ramesh' },
        { phone: '+91 98765 43210', name: 'dup' },
        { phone: '9123456789', name: 'Sima' },
      ],
    });
    expect(batch).toMatchObject({ totalContacts: 2, queued: 2, skipped: 0 });

    expect(await dialer.tick(tomorrowUtc(2, 0))).toBe(0); // 07:30 IST: too early
    expect(await dialer.tick(NOON_IST)).toBe(1); // concurrency 1
    const [first, second] = await calls();
    expect(first).toMatchObject({
      status: AiCallStatus.DIALING,
      attempts: 1,
      providerCallSid: 'CA1',
      telephonyProvider: 'twilio',
    });
    expect(second.status).toBe(AiCallStatus.QUEUED);

    const body = (fetchMock.mock.calls[0] as [string, RequestInit & { body: URLSearchParams }])[1].body;
    expect(body.get('To')).toBe('+919876543210');
    expect(body.get('From')).toBe('+15550001111');
    // The phone company ends the call itself should this server ever fail to: 300 s limit plus a minute.
    expect(body.get('TimeLimit')).toBe('360');
    // Trial accounts reject inline TwiML, so the call points Twilio at our TwiML URL instead.
    expect(body.get('Twiml')).toBeNull();
    const twimlUrl = new URL((body.get('Url') as string | null) ?? '');
    expect(`${twimlUrl.origin}${twimlUrl.pathname}`).toBe('https://abc.trycloudflare.com/api/ai-calling/twilio/twiml');
    expect(twimlUrl.searchParams.get('callId')).toBe(first.id);
    // The URL carries a key only this server can make for this call, and only for this call.
    expect(runner.tokens.isCallKey(first.id, twimlUrl.searchParams.get('key') ?? undefined)).toBe(true);
    expect(runner.tokens.isCallKey(second.id, twimlUrl.searchParams.get('key') ?? undefined)).toBe(false);
    expect(body.get('StatusCallback')).toBe('https://abc.trycloudflare.com/api/ai-calling/twilio/status');

    // That URL connects the answered call to the media stream with a token only this call can use.
    const xml = await dialer.answerXml('twilio', first.id);
    expect(xml).toContain(
      '<Connect><Stream url="wss://abc.trycloudflare.com/api/ai-calling/stream" statusCallback="https://abc.trycloudflare.com/api/ai-calling/twilio/stream-status?callId=',
    );
    const token = /name="token" value="([^"]+)"/.exec(xml)?.[1];
    expect(runner.tokens.verify(token)).toBe(first.id);
    // A call that is not being placed (or an unknown id) is hung up.
    expect(await dialer.answerXml('twilio', second.id)).toContain('<Hangup/>');
    expect(await dialer.answerXml('twilio', 'nope')).toContain('<Hangup/>');
    expect(await dialer.answerXml('twilio', undefined)).toContain('<Hangup/>');
  });

  it('dials through Plivo once its keys are saved, even with Twilio keys set, and follows its callbacks', async () => {
    process.env.PLIVO_AUTH_ID = 'MAXXXXXXXXXXXXXXXXXX';
    process.env.PLIVO_AUTH_TOKEN = 'plivo-secret';
    process.env.PLIVO_PHONE_NUMBER = '+918069000000';
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ message: 'call fired', request_uuid: 'REQ1' }), { status: 201 })),
    );
    await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await dialer.tick(NOON_IST)).toBe(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.plivo.com/v1/Account/MAXXXXXXXXXXXXXXXXXX/Call/');
    const body = JSON.parse(init.body as string) as Record<string, string>;
    expect(body).toMatchObject({ from: '918069000000', to: '919876543210', answer_method: 'POST' });
    let [call] = await calls();
    expect(call).toMatchObject({ status: AiCallStatus.DIALING, telephonyProvider: 'plivo', providerCallSid: 'REQ1' });
    const answer = new URL(body.answer_url);
    expect(answer.pathname).toBe('/api/ai-calling/voice/plivo/answer');
    expect(runner.tokens.isCallKey(call.id, answer.searchParams.get('key') ?? undefined)).toBe(true);

    // Answered: Plivo names the real call id; the XML streams mu-law to the Plivo audio path with a call token.
    const xml = await dialer.answerXml('plivo', call.id, 'CALL-UUID-1');
    expect(xml).toContain(
      '<Stream bidirectional="true" keepCallAlive="true" audioTrack="inbound" contentType="audio/x-mulaw;rate=8000">',
    );
    const stream = new URL(/>(wss:[^<]+)</.exec(xml)![1].replace(/&amp;/g, '&'));
    expect(`${stream.host}${stream.pathname}`).toBe('abc.trycloudflare.com/api/ai-calling/stream/plivo');
    expect(runner.tokens.verify(stream.searchParams.get('token') ?? undefined)).toBe(call.id);
    [call] = await calls();
    expect(call.providerCallSid).toBe('CALL-UUID-1');
    // A Twilio answer request for a Plivo call hangs up instead of streaming.
    expect(await dialer.answerXml('twilio', call.id)).toContain('<Hangup/>');

    // Busy: the hang-up callback queues a retry; a callback for another provider is ignored.
    await dialer.onProviderStatus('exotel', call.id, { Status: 'completed' });
    await dialer.onProviderStatus('plivo', call.id, { CallUUID: 'CALL-UUID-1', CallStatus: 'busy' });
    [call] = await calls();
    expect(call).toMatchObject({ status: AiCallStatus.QUEUED, providerCallSid: null, error: 'Busy — will retry' });
  });

  it('dials through Exotel straight into the audio stream', async () => {
    process.env.EXOTEL_ACCOUNT_SID = 'acme1';
    process.env.EXOTEL_API_KEY = 'key';
    process.env.EXOTEL_API_TOKEN = 'token';
    process.env.EXOTEL_CALLER_ID = '08047000000';
    await new ProviderSettingsService(
      ds.getRepository(AiCallingSetting),
      ds.getRepository(AiCallingBusinessSetting),
    ).saveConfig({ telephony: 'exotel' });
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ Call: { Sid: 'EXO1', Status: 'in-progress' } }), { status: 200 })),
    );
    await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await dialer.tick(NOON_IST)).toBe(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { body: URLSearchParams }];
    expect(url).toBe('https://api.in.exotel.com/v1/Accounts/acme1/Calls/connect.json');
    expect(init.body.get('From')).toBe('+919876543210');
    expect(init.body.get('CallerId')).toBe('08047000000');
    expect(init.body.get('StreamType')).toBe('bidirectional');
    expect(init.body.getAll('StatusCallbackEvents[]')).toEqual(['ringing', 'terminal']);
    let [call] = await calls();
    expect(call).toMatchObject({ telephonyProvider: 'exotel', providerCallSid: 'EXO1' });
    const stream = new URL(init.body.get('StreamUrl') as string);
    expect(stream.pathname).toBe('/api/ai-calling/stream/exotel');
    expect(runner.tokens.verify(stream.searchParams.get('token') ?? undefined)).toBe(call.id);

    await dialer.onProviderStatus('exotel', call.id, { CallSid: 'EXO1', EventType: 'ringing', Status: 'ringing' });
    [call] = await calls();
    expect(call.status).toBe(AiCallStatus.RINGING);
    await dialer.onProviderStatus('exotel', call.id, { CallSid: 'EXO1', EventType: 'terminal', Status: 'failed' });
    [call] = await calls();
    expect(call).toMatchObject({ status: AiCallStatus.FAILED, error: 'Exotel could not connect the call' });
  });

  it("sums up the dashboard from this business's phone calls in the period only", async () => {
    const repo = ds.getRepository(AiCall);
    const agent = await calling.getAgent(BIZ);
    const at = (iso: string, extra: Partial<AiCall> = {}) =>
      repo.save(
        repo.create({
          businessId: BIZ,
          agentId: agent.id,
          phone: `+9198${Math.floor(Math.random() * 1e8)}`,
          channel: 'phone',
          status: AiCallStatus.COMPLETED,
          ...extra,
          createdAt: new Date(iso),
        }),
      );
    await at('2026-12-23T03:00:00Z', {
      answeredAt: new Date('2026-12-23T03:00:05Z'),
      durationSeconds: 90,
      isVerifiedLead: true,
      outcome: AiCallOutcome.INTERESTED,
    });
    await at('2026-12-16T18:00:00Z'); // 23:30 on the 16th in India: one day too early for 7 days
    await at('2026-12-22T10:00:00Z', { channel: 'browser' });
    await at('2026-12-22T10:00:00Z', { businessId: 'other-biz' });
    const summary = await calling.dashboard(BIZ, 7, new Date('2026-12-23T04:30:00Z'));
    expect(summary.totals).toMatchObject({ calls: 1, connected: 1, verified: 1, talkSeconds: 90 });
    expect(summary.outcomes.interested).toBe(1);
    expect((await calling.dashboard(BIZ, 30, new Date('2026-12-23T04:30:00Z'))).totals.calls).toBe(2);
  });

  it('does not dial a paused list, and cancelling it cancels its queue', async () => {
    const batch = await calling.createBatch(BIZ, { name: 'x', contacts: [{ phone: '9876543210', name: null }] });
    await calling.setBatchStatus(BIZ, batch.id, 'pause');
    expect(await dialer.tick(NOON_IST)).toBe(0);
    await calling.setBatchStatus(BIZ, batch.id, 'cancel');
    expect((await calls())[0].status).toBe(AiCallStatus.CANCELED);
  });

  it('retries an unanswered call later, then gives up', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'no-answer' });
    let [call] = await calls();
    expect(call.status).toBe(AiCallStatus.QUEUED);
    expect(call.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 25 * 60 * 1000);

    await ds.getRepository(AiCall).update(call.id, { nextAttemptAt: new Date(0) });
    await dialer.tick(NOON_IST);
    await dialer.onTwilioStatus({ CallSid: 'CA2', CallStatus: 'no-answer' });
    [call] = await calls();
    expect(call).toMatchObject({ status: AiCallStatus.NO_ANSWER, attempts: 2 });
  });

  it('hangs up on an answering machine and tries again later, only when that is switched on', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    const sent = () => (fetchMock.mock.lastCall as [string, RequestInit & { body: URLSearchParams }])[1].body;
    expect(sent().get('MachineDetection')).toBeNull();
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'no-answer' });

    process.env.AI_CALLING_MACHINE_DETECTION = 'true';
    let [call] = await calls();
    await ds.getRepository(AiCall).update(call.id, { attempts: 0, nextAttemptAt: new Date(0) });
    await dialer.tick(NOON_IST);
    expect(sent().get('MachineDetection')).toBe('Enable');
    expect(await dialer.answerXml('twilio', call.id, 'CA2', 'machine_start')).toContain('<Hangup/>');
    await dialer.onTwilioStatus({ CallSid: 'CA2', To: call.phone, CallStatus: 'completed', CallDuration: '4' });
    [call] = await calls();
    expect(call).toMatchObject({
      status: AiCallStatus.QUEUED,
      error: 'An answering machine picked up — will retry',
    });

    await ds.getRepository(AiCall).update(call.id, { nextAttemptAt: new Date(0) });
    await dialer.tick(NOON_IST);
    expect(await dialer.answerXml('twilio', call.id, 'CA3', 'human')).toContain('<Stream');
  });

  it('asks the phone company about the setup once a minute, or when told to or after a change', async () => {
    fetchMock.mockClear();
    const [first] = await Promise.all([calling.setupStatus(), calling.setupStatus()]);
    const once = fetchMock.mock.calls.length;
    expect(once).toBeGreaterThan(0);
    expect(await calling.setupStatus()).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(once);
    await calling.setupStatus(true);
    expect(fetchMock).toHaveBeenCalledTimes(2 * once);
    await calling.setPublicUrl('https://other.trycloudflare.com');
    expect(await calling.setupStatus()).toMatchObject({ publicUrl: 'https://other.trycloudflare.com' });
    expect(fetchMock).toHaveBeenCalledTimes(3 * once);
  });

  it('closes calls a crashed process left "in progress"', async () => {
    const agent = await calling.getDefaultAgent(BIZ);
    await ds.getRepository(AiCall).save({
      businessId: BIZ,
      agentId: agent.id,
      phone: '+919876543210',
      status: AiCallStatus.IN_PROGRESS,
      startedAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    expect(await dialer.recoverStale()).toBe(1);
    expect((await calls())[0]).toMatchObject({
      status: AiCallStatus.FAILED,
      error: 'The call was left unfinished (server restart)',
    });
  });

  it('is not held up by an abandoned browser test call, and closes it', async () => {
    const test = await calling.createTestCall(BIZ); // the microphone link never opened
    await ds.getRepository(AiCall).update(test.id, { startedAt: new Date(NOON_IST.getTime() - 5 * 60 * 1000) });
    await calling.queueCall(BIZ, { phone: '9876543210' });

    expect(await dialer.tick(NOON_IST)).toBe(1);
    const repo = ds.getRepository(AiCall);
    expect(await repo.findOneByOrFail({ id: test.id })).toMatchObject({
      status: AiCallStatus.FAILED,
      error: 'The browser test call never connected',
    });
    expect(await repo.findOneByOrFail({ channel: 'phone' })).toMatchObject({ status: AiCallStatus.DIALING });
  });

  it('asks Twilio about a call whose final status callback was lost, freeing the line', async () => {
    const repo = ds.getRepository(AiCall);
    const first = await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall(BIZ, { phone: '9123456789' });
    expect(await dialer.tick(NOON_IST)).toBe(1);
    // The "completed" callback never arrived; the call went quiet two minutes ago.
    await repo.update(first.id, { updatedAt: new Date(NOON_IST.getTime() - 2 * 60 * 1000) });
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(url).endsWith('/Calls/CA1.json')
              ? { status: 'completed', duration: '7' }
              : { sid: 'CA2', status: 'queued' },
          ),
          { status: 200 },
        ),
      ),
    );

    expect(await dialer.tick(NOON_IST)).toBe(1);
    expect(await repo.findOneByOrFail({ id: first.id })).toMatchObject({
      status: AiCallStatus.COMPLETED,
      durationSeconds: 7,
    });
    expect(await repo.findOneByOrFail({ phone: '+919123456789' })).toMatchObject({ status: AiCallStatus.DIALING });
  });

  it('says on a queued call why it is waiting', async () => {
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await dialer.tick(tomorrowUtc(2, 0))).toBe(0); // 07:30 IST
    expect((await ds.getRepository(AiCall).findOneByOrFail({ id: call.id })).error).toMatch(
      /^Waiting: outside calling hours \(09:00–21:00/,
    );
    await dialer.tick(NOON_IST);
    expect(await ds.getRepository(AiCall).findOneByOrFail({ id: call.id })).toMatchObject({
      status: AiCallStatus.DIALING,
      error: null,
    });
  });

  it('turns a verified call into a hot lead and sends the WhatsApp follow-up', async () => {
    await ds.getRepository(Session).save({ id: 'wa-1', name: 'main', businessId: BIZ, status: SessionStatus.READY });
    const batch = await calling.createBatch(BIZ, {
      name: 'x',
      sendWhatsapp: true,
      contacts: [{ phone: '9876543210', name: 'Ramesh' }],
    });
    const [call] = await calls();
    await ds.getRepository(AiCall).update(call.id, {
      status: AiCallStatus.COMPLETED,
      transcript: [{ role: 'customer', text: 'મારે હેલ્થ ઇન્શ્યોરન્સ જોઈએ છે', at: new Date().toISOString() }],
    });
    await outcome.process(call.id, true);

    const saved = (await calls())[0];
    expect(saved).toMatchObject({
      isVerifiedLead: true,
      outcome: 'interested',
      sentiment: 'positive',
      leadTemperature: 'hot',
    });
    expect(saved.whatsappSentAt).toBeInstanceOf(Date);
    const lead = await ds.getRepository(Lead).findOneByOrFail({ id: saved.leadId! });
    expect(lead).toMatchObject({
      customerPhone: '919876543210',
      customerName: 'Ramesh',
      pincode: '380015',
      temperature: 'hot',
    });
    expect(messages.sendText).toHaveBeenCalledWith('wa-1', expect.objectContaining({ chatId: '919876543210@c.us' }));
    expect(String((messages.sendText.mock.calls[0] as [string, { text: string }])[1].text)).toContain('Ramesh');
    expect(batch.sendWhatsapp).toBe(true);
  });

  it('marks "do not call" on WhatsApp too and never messages them', async () => {
    await ds.getRepository(Session).save({ id: 'wa-1', name: 'main', businessId: BIZ, status: SessionStatus.READY });
    ai.complete.mockResolvedValue({
      content: '{"outcome":"do_not_call","isVerifiedLead":false,"sentiment":"negative"}',
    });
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    await ds.getRepository(AiCall).update(call.id, { status: AiCallStatus.COMPLETED });
    await outcome.process(call.id, true);
    const chats = await ds.getRepository(Conversation).find();
    expect(chats).toHaveLength(0); // no conversation service in this test, so nothing to tag
    expect(await calling.isDoNotCall(BIZ, '+919876543210')).toBe(true);
    expect(messages.sendText).not.toHaveBeenCalled();
    await expect(calling.queueCall(BIZ, { phone: '9876543210' })).resolves.toMatchObject({
      status: AiCallStatus.SKIPPED,
    });
    expect((await calls())[0].outcome).toBe(AiCallOutcome.DO_NOT_CALL);
    // Campaigns read consent, so the refusal reaches them even with no chat to tag.
    const consent = await ds.getRepository(ContactConsent).findOneByOrFail({ waContactId: '919876543210@c.us' });
    expect(consent).toMatchObject({ businessId: BIZ, status: ConsentStatus.OPTED_OUT, source: 'ai_call' });
  });

  it('writes the summary with the configured AI when that is not Groq', async () => {
    const providers = {
      resolve: () =>
        Promise.resolve({
          config: { ...DEFAULT_PROVIDERS, llm: 'openai-compatible', llmBaseUrl: 'https://ai.test/v1', llmModel: 'm1' },
          secrets: { LLM_API_KEY: 'k' },
        }),
    };
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    const other = new CallOutcomeService(
      repo(AiCall),
      repo(AiCallBatch),
      repo(VoiceAgent),
      repo(Session),
      repo(Conversation),
      calling,
      ai as never,
      undefined,
      undefined,
      undefined,
      undefined,
      providers as never,
    );
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    await ds.getRepository(AiCall).update(call.id, { status: AiCallStatus.COMPLETED, endedAt: new Date() });
    const piece = JSON.stringify({ choices: [{ delta: { content: '{"summary":"Later","outcome":"callback"}' } }] });
    fetchMock.mockResolvedValueOnce(new Response(`data: ${piece}\n\ndata: [DONE]\n\n`));
    await other.process(call.id, true);
    expect(fetchMock).toHaveBeenCalledWith('https://ai.test/v1/chat/completions', expect.anything());
    expect(ai.complete).not.toHaveBeenCalled();
    expect((await calls())[0]).toMatchObject({ outcome: AiCallOutcome.CALLBACK, summary: 'Later' });
  });

  describe('when the summary AI is down', () => {
    const finished = async (text: string) => {
      const call = await calling.queueCall(BIZ, { phone: '9876543210' });
      await ds.getRepository(AiCall).update(call.id, {
        status: AiCallStatus.COMPLETED,
        endedAt: new Date(),
        transcript: [{ role: 'customer', text, at: new Date().toISOString() }],
      });
      await outcome.process(call.id, true);
      return ds.getRepository(AiCall).findOneByOrFail({ id: call.id });
    };

    it('still obeys "do not call me"', async () => {
      ai.complete.mockRejectedValue(new Error('rate limited'));
      expect(await finished('મને ફોન ના કરો')).toMatchObject({ outcome: AiCallOutcome.DO_NOT_CALL });
      expect((await calling.queueCall(BIZ, { phone: '9876543210' })).status).toBe(AiCallStatus.SKIPPED);
      expect(await ds.getRepository(ContactConsent).findOneByOrFail({ businessId: BIZ })).toMatchObject({
        status: ConsentStatus.OPTED_OUT,
      });
    });

    it.each(['an error', 'an answer without a result'])('does not lose a good lead; retries after %s', async why => {
      if (why === 'an error') ai.complete.mockRejectedValueOnce(new Error('rate limited'));
      else ai.complete.mockResolvedValueOnce({ content: 'Sorry, I cannot help with that.' });
      const call = await finished('મારે હેલ્થ ઇન્શ્યોરન્સ જોઈએ છે');
      expect(call).toMatchObject({ outcome: null, isVerifiedLead: false });

      await outcome.retryPending(new Date(Date.now() + 60_000)); // too soon
      expect(ai.complete).toHaveBeenCalledTimes(1);
      await outcome.retryPending(new Date(Date.now() + 10 * 60_000));
      const saved = await ds.getRepository(AiCall).findOneByOrFail({ id: call.id });
      expect(saved).toMatchObject({ outcome: AiCallOutcome.INTERESTED, isVerifiedLead: true });
      expect(saved.leadId).toBeTruthy();
      await outcome.retryPending(new Date(Date.now() + 20 * 60_000));
      expect(ai.complete).toHaveBeenCalledTimes(2);
    });
  });

  it('a paused list does not hold up calls queued after it', async () => {
    const paused = await calling.createBatch(BIZ, {
      name: 'big',
      contacts: Array.from({ length: 5 }, (_, i) => ({ phone: `98765000${10 + i}`, name: null })),
    });
    await calling.setBatchStatus(BIZ, paused.id, 'pause');
    await calling.queueCall(BIZ, { phone: '9123456789' });
    expect(await dialer.tick(NOON_IST)).toBe(1);
    const dialled = (await calls()).filter(c => c.status === AiCallStatus.DIALING);
    expect(dialled.map(c => c.phone)).toEqual(['+919123456789']);
  });

  it('does not re-queue an unanswered call whose list was cancelled meanwhile', async () => {
    const batch = await calling.createBatch(BIZ, { name: 'x', contacts: [{ phone: '9876543210', name: null }] });
    await dialer.tick(NOON_IST);
    await calling.setBatchStatus(BIZ, batch.id, 'cancel');
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'no-answer' });
    expect((await calls())[0]).toMatchObject({ status: AiCallStatus.CANCELED, error: 'List cancelled' });
    await expect(calling.queueCall(BIZ, { phone: '9876543210' })).resolves.toMatchObject({
      status: AiCallStatus.QUEUED,
    });
  });

  it('keeps and analyses a conversation that a server restart cut off', async () => {
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    await ds.getRepository(AiCall).update(call.id, {
      status: AiCallStatus.IN_PROGRESS,
      answeredAt: new Date(Date.now() - 60_000),
      transcript: [{ role: 'customer', text: 'મારે હેલ્થ ઇન્શ્યોરન્સ જોઈએ છે', at: new Date().toISOString() }],
    });
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'completed', CallDuration: '61' });
    const saved = (await calls())[0];
    expect(saved).toMatchObject({ status: AiCallStatus.COMPLETED, isVerifiedLead: true });
    expect(saved.leadId).toBeTruthy();
  });

  it('holds a hired agent queue while its plan has ended or its call minutes are used up', async () => {
    const reason = { blocked: "Vani's limit is used up: call minutes per 30 days is 300." as string | null };
    const limits = { allowance: jest.fn(() => Promise.resolve({ blocked: reason.blocked, remaining: {} })) };
    const held = new DialerService(
      ds.getRepository(AiCall),
      ds.getRepository(AiCallBatch),
      ds.getRepository(VoiceAgent),
      calling,
      runner,
      outcome,
      undefined,
      undefined,
      limits as never,
    );
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await held.tick(NOON_IST)).toBe(0);
    expect(limits.allowance).toHaveBeenCalledWith(BIZ, 'calling', NOON_IST);
    expect(await ds.getRepository(AiCall).findOneByOrFail({ id: call.id })).toMatchObject({
      status: AiCallStatus.QUEUED,
      error: `Waiting: ${reason.blocked}`,
    });
    reason.blocked = null; // renewed, or the cap raised: the queue carries on by itself
    expect(await held.tick(NOON_IST)).toBe(1);
  });

  it('does not dial for a deactivated business, and carries on once it is active again', async () => {
    const off = ['biz-1'];
    const guarded = new DialerService(
      ds.getRepository(AiCall),
      ds.getRepository(AiCallBatch),
      ds.getRepository(VoiceAgent),
      calling,
      runner,
      outcome,
      undefined,
      undefined,
      undefined,
      { suspendedIds: () => Promise.resolve(off) } as never,
    );
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall('biz-2', { phone: '9876543211' });
    expect(await guarded.tick(NOON_IST)).toBe(1);
    const byBusiness = async () => Object.fromEntries((await calls()).map(c => [c.businessId, c.status]));
    expect(await byBusiness()).toEqual({ 'biz-1': AiCallStatus.QUEUED, 'biz-2': AiCallStatus.DIALING });
    off.length = 0;
    expect(await guarded.tick(NOON_IST)).toBe(1);
  });

  it('holds the whole queue when Twilio refuses the account, instead of failing every call', async () => {
    const expired = () =>
      Promise.resolve(
        new Response(JSON.stringify({ message: 'Your Trial account has expired.', code: 20003 }), { status: 401 }),
      );
    fetchMock.mockImplementationOnce(expired);
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall(BIZ, { phone: '9876543211' });
    await dialer.tick(NOON_IST);
    const held = await calls();
    expect(held.map(c => c.status)).toEqual([AiCallStatus.QUEUED, AiCallStatus.QUEUED]);
    expect(held.map(c => c.attempts)).toEqual([0, 0]);
    for (const call of held) expect(call.error).toMatch(/Twilio refused the account \(Your Trial account has expired/);
    expect(fetchMock).toHaveBeenCalledTimes(1); // the second number was never tried

    // Still refused a minute later: Twilio is not asked again until the hold is over.
    await dialer.tick(new Date(NOON_IST.getTime() + 60_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Account fixed: the same calls go out by themselves.
    await dialer.tick(new Date(NOON_IST.getTime() + 6 * 60_000));
    expect((await calls())[0]).toMatchObject({ status: AiCallStatus.DIALING, attempts: 1, error: null });
  });

  it("dials each business through its own phone account, and one account's refusal holds only that business", async () => {
    const OWN = '9a1b8a52-6f0f-4a44-9c39-0f3c5f3f7a10';
    const OWN_SID = `AC${'b'.repeat(32)}`;
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
    const settings = new ProviderSettingsService(
      ds.getRepository(AiCallingSetting),
      ds.getRepository(AiCallingBusinessSetting),
    );
    await settings.saveSecret('TWILIO_ACCOUNT_SID', OWN_SID, OWN);
    await settings.saveSecret('TWILIO_AUTH_TOKEN', 'own-token', OWN);
    await settings.saveSecret('TWILIO_PHONE_NUMBER', '+15550002222', OWN);
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall(OWN, { phone: '9876543211' });

    expect(await dialer.tick(NOON_IST)).toBe(2);
    const sent = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      from: (init as { body: URLSearchParams }).body.get('From'),
    }));
    expect(sent).toEqual(
      expect.arrayContaining([
        { url: expect.stringContaining('/Accounts/AC1/') as string, from: '+15550001111' },
        { url: expect.stringContaining(`/Accounts/${OWN_SID}/`) as string, from: '+15550002222' },
      ]),
    );

    // The business's own account refuses: its next call waits, the platform's business still dials.
    fetchMock.mockImplementation((input: string | URL) =>
      Promise.resolve(
        String(input).includes(OWN_SID)
          ? new Response(JSON.stringify({ message: 'Your Trial account has expired.', code: 20003 }), { status: 401 })
          : new Response(JSON.stringify({ sid: `CA${Math.random()}`, status: 'queued' }), { status: 201 }),
      ),
    );
    await ds.getRepository(AiCall).update({ status: AiCallStatus.DIALING }, { status: AiCallStatus.COMPLETED });
    await calling.queueCall(BIZ, { phone: '9876543212' });
    await calling.queueCall(OWN, { phone: '9876543213' });
    await dialer.tick(new Date(NOON_IST.getTime() + 60_000));
    const waiting = await ds.getRepository(AiCall).findOneByOrFail({ phone: '+919876543213' });
    expect(waiting.status).toBe(AiCallStatus.QUEUED);
    expect(waiting.error).toMatch(/refused the account/);
    expect((await ds.getRepository(AiCall).findOneByOrFail({ phone: '+919876543212' })).status).toBe(
      AiCallStatus.DIALING,
    );
  });

  const refuse = (status: number, code: number | undefined, message: string) => () =>
    Promise.resolve(new Response(JSON.stringify({ message, code }), { status }));

  it.each([
    [400, 21212, 'The source phone number provided is not valid'],
    [402, undefined, 'Payment required'],
  ])('keeps the list queued when the account setup is wrong (HTTP %i, code %s)', async (status, code, message) => {
    const batch = await calling.createBatch(BIZ, {
      name: 'List',
      contacts: [{ phone: '9876543210' }, { phone: '9876543211' }, { phone: '9876543212' }] as never,
    });
    fetchMock.mockImplementation(refuse(status, code, message));
    await dialer.tick(NOON_IST);
    for (const call of await calls()) {
      expect(call).toMatchObject({ status: AiCallStatus.QUEUED, attempts: 0 });
      expect(call.error).toContain(message);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await ds.getRepository(AiCallBatch).findOneByOrFail({ id: batch.id })).toMatchObject({
      status: AiCallBatchStatus.RUNNING,
    });
  });

  it('slows a list down when every number fails for the same unknown reason, but still fails a bad number alone', async () => {
    const phones = Array.from({ length: 10 }, (_, i) => ({ phone: `987654321${i}` }));
    await calling.createBatch(BIZ, { name: 'List', contacts: phones as never });
    fetchMock.mockImplementationOnce(refuse(400, 21211, "The 'To' number is not valid"));
    await dialer.tick(NOON_IST);
    const count = async (status: AiCallStatus) => (await calls()).filter(c => c.status === status).length;
    expect([await count(AiCallStatus.FAILED), await count(AiCallStatus.DIALING)]).toEqual([1, 1]);

    await ds.getRepository(AiCall).update({ status: AiCallStatus.DIALING }, { status: AiCallStatus.COMPLETED });
    fetchMock.mockImplementation(refuse(400, 99999, 'Something is set up wrong'));
    await dialer.tick(NOON_IST);
    expect([await count(AiCallStatus.FAILED), await count(AiCallStatus.QUEUED)]).toEqual([4, 5]);
    expect((await calls()).filter(c => c.error?.startsWith('Waiting:'))).toHaveLength(5);
    // Later it tries one more, so a list of really bad numbers still comes to an end.
    await dialer.tick(new Date(NOON_IST.getTime() + 6 * 60_000));
    expect([await count(AiCallStatus.FAILED), await count(AiCallStatus.QUEUED)]).toEqual([5, 4]);
  });

  it('does not call twice when the reply to the dial request is lost', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    await dialer.tick(new Date(NOON_IST.getTime() + 64_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Twilio did place it: its callback names the number, and from then on it is an ordinary call.
    await dialer.onTwilioStatus({ CallSid: 'CA77', CallStatus: 'ringing', To: '+919876543210' });
    expect((await calls())[0]).toMatchObject({ status: AiCallStatus.RINGING, providerCallSid: 'CA77', attempts: 1 });
  });

  it('retries after a lost reply only as often as the agent allows', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    await calling.queueCall(BIZ, { phone: '9876543210' });
    for (let m = 0; m < 180; m += 5) await dialer.tick(new Date(NOON_IST.getTime() + m * 60_000));
    expect(fetchMock).toHaveBeenCalledTimes(2); // maxAttempts of the default agent
    expect((await calls())[0]).toMatchObject({ status: AiCallStatus.FAILED, attempts: 2 });
  });

  it('keeps retrying when the phone company could not be reached at all', async () => {
    const unreachable = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    fetchMock.mockImplementationOnce(() => Promise.reject(unreachable));
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    expect((await calls())[0]).toMatchObject({ status: AiCallStatus.QUEUED, attempts: 0 });
  });

  it('retries a call Twilio could not take right now instead of failing it', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ message: 'Too many requests', code: 20429 }), { status: 429 })),
    );
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    const [call] = await calls();
    expect(call).toMatchObject({ status: AiCallStatus.QUEUED, attempts: 0 });
    expect(call.error).toMatch(/trying again in a minute/);
  });

  it('sends the WhatsApp follow-up once even when asked twice at the same time', async () => {
    await ds.getRepository(Session).save({ id: 'wa-1', name: 'main', businessId: BIZ, status: SessionStatus.READY });
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    await ds.getRepository(AiCall).update(call.id, { status: AiCallStatus.COMPLETED });
    const results = await Promise.allSettled([outcome.sendWhatsapp(BIZ, call.id), outcome.sendWhatsapp(BIZ, call.id)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(messages.sendText).toHaveBeenCalledTimes(1);
  });

  it("never sends from another business's WhatsApp number", async () => {
    await ds
      .getRepository(Session)
      .save({ id: 'wa-other', name: 'x', businessId: 'biz-2', status: SessionStatus.READY });
    await ds.getRepository(Session).save({ id: 'wa-1', name: 'main', businessId: BIZ, status: SessionStatus.READY });
    const agent = await calling.getDefaultAgent(BIZ);
    await calling.updateAgent(BIZ, agent.id, { whatsappSessionId: 'wa-other' });
    const call = await calling.queueCall(BIZ, { phone: '9876543210' });
    await ds.getRepository(AiCall).update(call.id, { status: AiCallStatus.COMPLETED });
    await outcome.sendWhatsapp(BIZ, call.id);
    expect(messages.sendText).toHaveBeenCalledWith('wa-1', expect.anything());
  });

  it('holds browser calls to the plan and to a few at a time', async () => {
    const limits = {
      allowance: jest.fn((): Promise<{ blocked: string | null }> => Promise.resolve({ blocked: 'minutes used up' })),
    };
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    const limited = new AiCallingService(
      repo(VoiceAgent),
      repo(AiCall),
      repo(AiCallBatch),
      repo(AiCallingSetting),
      repo(Conversation),
      repo(ContactConsent),
      new ProviderSettingsService(repo(AiCallingSetting), repo(AiCallingBusinessSetting)),
      limits as never,
    );
    await expect(limited.createTestCall(BIZ)).rejects.toThrow(/minutes used up/);
    expect(await calls()).toHaveLength(0);

    limits.allowance.mockResolvedValue({ blocked: null });
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await limited.createTestCall(BIZ).catch((e: Error) => e.message));
    expect(results.filter(r => typeof r !== 'string')).toHaveLength(3);
    expect(results[4]).toMatch(/3 browser calls/);
    await expect(limited.createTestCall('biz-2')).resolves.toMatchObject({ channel: 'browser' }); // others are not affected
    // Asked all at once, the limit holds too.
    await ds.getRepository(AiCall).clear();
    await Promise.allSettled(Array.from({ length: 20 }, () => limited.createTestCall(BIZ)));
    expect((await calls()).length).toBeLessThanOrEqual(3);
    // A call that never connected, or that ended, frees its place.
    await ds
      .getRepository(AiCall)
      .update({ businessId: BIZ }, { status: AiCallStatus.DIALING, startedAt: new Date(Date.now() - 61_000) });
    await expect(limited.createTestCall(BIZ)).resolves.toMatchObject({ channel: 'browser' });
  });

  describe('ending a live call', () => {
    const transport = () =>
      Object.assign(new EventEmitter(), {
        playAudio: jest.fn(),
        clearAudio: jest.fn(),
        mark: jest.fn(),
        hangup: jest.fn(),
      });
    const dial = async (batchId?: string) => {
      const call = batchId ? (await calls())[0] : await calling.queueCall(BIZ, { phone: '9876543210' });
      await dialer.tick(NOON_IST);
      return call;
    };
    const hangups = () =>
      (fetchMock.mock.calls as [string, { body?: URLSearchParams }][]).filter(
        ([, init]) => init?.body?.get?.('Status') === 'completed',
      );

    it('stops a conversation and keeps what was said', async () => {
      const call = await dial();
      const line = transport();
      await runner.attach(runner.tokens.issue(call.id), line, 'phone');
      await dialer.endCall(BIZ, call.id);
      expect(line.hangup).toHaveBeenCalled();
      await new Promise(resolve => setTimeout(resolve, 50));
      const [saved] = await calls();
      expect(saved).toMatchObject({ status: AiCallStatus.COMPLETED, error: 'Ended by a team member' });
      expect(saved.transcript?.length).toBeGreaterThan(0);
      await expect(dialer.endCall(BIZ, call.id)).rejects.toThrow(/already over/);
    });

    it("stops a call that is still ringing, and a queued one; never another business's", async () => {
      const call = await dial();
      await expect(dialer.endCall('biz-2', call.id)).rejects.toThrow(/not found/);
      expect(await dialer.endCall(BIZ, call.id)).toMatchObject({ status: AiCallStatus.CANCELED });
      expect(hangups()).toHaveLength(1);
      // Twilio's late "completed" does not bring it back, and answering it now only hangs up.
      await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'completed' });
      expect((await calls())[0].status).toBe(AiCallStatus.CANCELED);
      const queued = await calling.queueCall(BIZ, { phone: '9876543211' });
      expect(await dialer.endCall(BIZ, queued.id)).toMatchObject({ status: AiCallStatus.CANCELED });
    });

    it('can end the live calls of a list together with the list', async () => {
      const contacts = [{ phone: '9876543210' }, { phone: '9876543211' }] as never;
      const batch = await calling.createBatch(BIZ, { name: 'List', contacts });
      await dial(batch.id);
      await dialer.stopBatch(BIZ, batch.id);
      expect((await calls()).map(c => c.status)).toEqual([AiCallStatus.CANCELED, AiCallStatus.CANCELED]);
      expect(hangups()).toHaveLength(1);
    });
  });

  describe('when the server stops or the voice engine fails', () => {
    const line = () =>
      Object.assign(new EventEmitter(), {
        playAudio: jest.fn(),
        clearAudio: jest.fn(),
        mark: jest.fn(),
        hangup: jest.fn(),
      });
    const live = async (phone: string) => {
      const call = await calling.queueCall(BIZ, { phone });
      await dialer.tick(NOON_IST);
      await runner.attach(runner.tokens.issue(call.id), line(), 'phone');
      return call.id;
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 60));
    const byId = async (id: string) => ds.getRepository(AiCall).findOneByOrFail({ id });

    it('lets calls finish for a while, then keeps a conversation and dials again one that had none', async () => {
      await calling.updateAgent(BIZ, (await calling.getDefaultAgent(BIZ)).id, { concurrency: 3 });
      const talked = await live('9876543210');
      stt.emit('final', { text: 'હા, બોલો', language: 'gu-IN', confidence: 0.9 });
      await settle();
      const silent = await live('9876543211');
      const ending = await live('9876543212');
      const drained = runner.drain(400);
      await calling.queueCall(BIZ, { phone: '9876543213' });
      expect(await dialer.tick(NOON_IST)).toBe(0); // nothing new once stopping
      runner.end(ending, 'Finished'); // a call that ends during the wait is saved as usual
      await drained;
      await settle();
      expect(await byId(ending)).toMatchObject({ status: AiCallStatus.COMPLETED, error: 'Finished' });
      expect(await byId(talked)).toMatchObject({
        status: AiCallStatus.COMPLETED,
        error: 'The server restarted during the call',
      });
      expect(await byId(silent)).toMatchObject({ status: AiCallStatus.QUEUED, attempts: 0 });
    });

    it('dials again later a call the voice engine failed before anyone spoke, and pauses after three in a row', async () => {
      const failed = [];
      for (const phone of ['9876543210', '9876543211', '9876543212']) {
        const id = await live(phone);
        stt.emit('error', new Error('engine down'));
        await settle();
        failed.push(await byId(id));
      }
      for (const call of failed) {
        expect(call).toMatchObject({ status: AiCallStatus.QUEUED, attempts: 1 });
        expect(call.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 60_000);
      }
      const next = await calling.queueCall(BIZ, { phone: '9876543219' });
      expect(await dialer.tick(NOON_IST)).toBe(0);
      expect((await byId(next.id)).error).toMatch(/voice engine failed on the last 3 calls/);
    });
  });

  it("does not tie a call to another business's lead", async () => {
    const lead = await ds.getRepository(Lead).save({
      leadNumber: 'L-1',
      businessId: 'biz-other',
      chatId: '919876543299@c.us',
      customerPhone: '+919876543299',
      mainService: 'insurance',
      selectedService: 'buy_new',
      pincode: '380015',
    } as Lead);
    await expect(calling.queueCall(BIZ, { phone: '9876543210', leadId: lead.id })).rejects.toThrow(/Lead not found/);
    await expect(calling.queueCall('biz-other', { phone: '9876543210', leadId: lead.id })).resolves.toMatchObject({
      leadId: lead.id,
    });
  });

  it('lists calls without their conversation, which the call itself still has', async () => {
    const call = await calling.queueCall(BIZ, { phone: '9876543210', name: 'Asha' });
    const transcript = [{ role: 'customer' as const, text: 'hello', at: new Date().toISOString() }];
    await ds.getRepository(AiCall).update(call.id, { transcript });
    const { items, total } = await calling.listCalls(BIZ, {});
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({ id: call.id, contactName: 'Asha', status: AiCallStatus.QUEUED });
    expect(items[0].transcript).toBeUndefined();
    expect((await calling.getCall(BIZ, call.id)).transcript).toEqual(transcript);
  });

  it('keeps to one total of calls for the whole server, shared between customers', async () => {
    process.env.AI_CALLING_MAX_CALLS = '2';
    const busy = await calling.getDefaultAgent(BIZ);
    await calling.updateAgent(BIZ, busy.id, { concurrency: 10 });
    for (const phone of ['9876543210', '9876543211', '9876543212']) await calling.queueCall(BIZ, { phone });
    expect(await dialer.tick(NOON_IST)).toBe(2);
    expect((await calls())[2]).toMatchObject({
      status: AiCallStatus.QUEUED,
      error: expect.stringContaining('2 call(s)') as unknown,
    });
    // The next free line goes to the customer with no call yet, not to the one with the long list.
    await calling.queueCall('biz-other', { phone: '9876543299' });
    await ds.getRepository(AiCall).update((await calls())[0].id, { status: AiCallStatus.COMPLETED });
    expect(await dialer.tick(NOON_IST)).toBe(1);
    expect((await calls()).map(c => c.status)).toEqual([
      AiCallStatus.COMPLETED,
      AiCallStatus.DIALING,
      AiCallStatus.QUEUED,
      AiCallStatus.DIALING,
    ]);
  });

  describe('deleting call data', () => {
    const spoken = { contactName: 'Asha', summary: 'Wants cover', transcript: [], durationSeconds: 90 };
    const done = async (phone: string, extra: object = {}) => {
      const { id } = await calling.queueCall(BIZ, { phone });
      await ds.getRepository(AiCall).update(id, { status: AiCallStatus.COMPLETED, ...spoken, ...extra });
      return id;
    };

    it('removes what is known about the person, keeps the minutes and the opt-out', async () => {
      const id = await done('9876543210', { outcome: AiCallOutcome.DO_NOT_CALL });
      await expect(calling.deleteCall('biz-other', id)).rejects.toThrow(/not found/);
      await calling.deleteCall(BIZ, id);
      await expect(calling.getCall(BIZ, id)).rejects.toThrow(/not found/);
      expect((await calling.listCalls(BIZ, {})).total).toBe(0);
      expect((await calls())[0]).toMatchObject({ phone: '', contactName: null, summary: null, transcript: null });
      expect((await calls())[0].durationSeconds).toBe(90); // the plan's minutes were used
      expect(await calling.isDoNotCall(BIZ, '+919876543210')).toBe(true);
    });

    it("removes every call with a number, cancels its queued one, and leaves others' alone", async () => {
      await done('9876543210');
      await calling.queueCall(BIZ, { phone: '9876543210' });
      await calling.queueCall('biz-other', { phone: '9876543210' });
      await done('9876543211');
      expect(await calling.deleteCallsOfNumber(BIZ, '98765 43210')).toBe(2);
      expect((await calling.listCalls(BIZ, {})).items.map(c => c.phone)).toEqual(['+919876543211']);
      expect((await calling.listCalls('biz-other', {})).total).toBe(1);
      expect(await dialer.tick(NOON_IST)).toBe(1); // only the other business's
    });

    it('stays deleted when its summary arrives later', async () => {
      const id = await done('9876543210');
      ai.complete.mockImplementationOnce(async () => {
        await calling.deleteCall(BIZ, id);
        return { content: '{"summary":"Wants cover","outcome":"interested","extracted":{"name":"Asha"}}' };
      });
      await outcome.process(id, true);
      expect((await calls())[0]).toMatchObject({ phone: '', contactName: null, summary: null });
    });

    it('does not delete a call that is going on', async () => {
      const id = await done('9876543210', { status: AiCallStatus.IN_PROGRESS });
      await expect(calling.deleteCall(BIZ, id)).rejects.toThrow(/End this call first/);
      await expect(calling.deleteCallsOfNumber(BIZ, '9876543210')).rejects.toThrow(/End this call first/);
      expect((await calling.getCall(BIZ, id)).contactName).toBe('Asha');
    });

    it('deletes old calls by itself only when a number of days is set', async () => {
      const old = new Date(Date.now() - 200 * 24 * 60 * 60_000);
      await done('9876543210', { createdAt: old, outcome: AiCallOutcome.DO_NOT_CALL });
      await done('9876543211');
      expect(await calling.deleteOldCalls()).toBe(0);
      process.env.AI_CALLING_RETENTION_DAYS = '180';
      expect(await calling.deleteOldCalls()).toBe(1);
      expect((await calls()).map(c => c.phone)).toEqual(['', '+919876543211']);
      expect(await calling.isDoNotCall(BIZ, '+919876543210')).toBe(true);
    });
  });

  it('saves only the agent fields that were sent, and refuses empty ones', async () => {
    const agent = await calling.getDefaultAgent(BIZ);
    const dto = Object.assign(new VoiceAgentDto(), { name: 'Asha' }); // a class instance carries every other field as undefined
    const saved = await calling.updateAgent(BIZ, agent.id, { ...dto, greeting: undefined, callingStart: undefined });
    expect(saved).toMatchObject({ name: 'Asha', greeting: agent.greeting, callingStart: '09:00' });
    for (const bad of [{ name: null }, { greeting: '' }, { script: '  ' }, { model: null }, { maxCallSeconds: null }]) {
      await expect(calling.updateAgent(BIZ, agent.id, bad as never)).rejects.toThrow(/cannot be empty/);
    }
    await expect(calling.updateAgent(BIZ, agent.id, { whatsappMessage: null })).resolves.toMatchObject({
      whatsappMessage: null,
    });
    await expect(calling.createAgent(BIZ, { name: 'Second', script: undefined })).resolves.toMatchObject({
      name: 'Second',
      callingEnd: '21:00',
    });
  });

  it('only accepts and uses calling hours inside 09:00 to 21:00', async () => {
    const agent = await calling.getDefaultAgent(BIZ);
    await expect(calling.updateAgent(BIZ, agent.id, { callingStart: '00:00', callingEnd: '23:59' })).rejects.toThrow(
      /between 09:00 and 21:00/,
    );
    await expect(calling.updateAgent(BIZ, agent.id, { callingStart: '20:00', callingEnd: '10:00' })).rejects.toThrow(
      /between 09:00 and 21:00/,
    );
    // Hours saved before this rule do not let a call out at night either.
    await ds.getRepository(VoiceAgent).update(agent.id, { callingStart: '00:00', callingEnd: '23:59' });
    await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await dialer.tick(tomorrowUtc(17, 0))).toBe(0); // 22:30 IST
    expect((await calls())[0].error).toMatch(/09:00 and 21:00/);
    expect(await dialer.tick(NOON_IST)).toBe(1);
  });

  it('says first that it is an AI and that the call is written down', async () => {
    const said: string[] = [];
    runner.useSpeech({
      stt: () => stt,
      tts: () => Object.assign(new FakeTts(), { say: (text: string) => void said.push(text) }),
    });
    const call = await calling.queueCall(BIZ, { phone: '9876543210', greeting: 'નમસ્તે, અમે ઓફિસથી બોલીએ છીએ.' });
    await dialer.tick(NOON_IST);
    const line = Object.assign(new EventEmitter(), { playAudio() {}, clearAudio() {}, mark() {}, hangup() {} });
    await runner.attach(runner.tokens.issue(call.id), line, 'phone');
    expect(said.join(' ')).toContain(STOCK_PHRASES['gu-IN'].notice);
    runner.end(call.id, 'test over');
  });

  it('refuses calling hours that start and end at the same time', async () => {
    const agent = await calling.getDefaultAgent(BIZ);
    await expect(calling.updateAgent(BIZ, agent.id, { callingEnd: '09:00' })).rejects.toThrow(/different times/);
  });

  it('runs a whole browser test call over a real websocket and never creates a lead', async () => {
    const server: Server = createServer();
    const gateway = new MediaGatewayService({ httpAdapter: { getHttpServer: () => server } } as never, runner, calling);
    gateway.onApplicationBootstrap();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    const test = await calling.createTestCall(BIZ);
    const ws = new WebSocket(`ws://127.0.0.1:${port}${BROWSER_STREAM_PATH}`);
    const received: Array<Record<string, unknown>> = [];
    const ended = new Promise<void>(resolve =>
      ws.on('message', raw => {
        const msg = JSON.parse(wsText(raw)) as Record<string, unknown>;
        received.push(msg);
        if (msg.type === 'mark') ws.send(JSON.stringify({ type: 'mark', name: msg.name }));
        if (msg.type === 'ended') resolve();
      }),
    );
    await new Promise(resolve => ws.on('open', resolve));
    ws.send(JSON.stringify({ type: 'start', token: runner.tokens.issue(test.id) }));
    await new Promise(resolve => setTimeout(resolve, 50));
    stt.emit('speech_start');
    stt.emit('final', { text: 'ના, આભાર', language: 'gu-IN', confidence: 0.9 });
    await ended;
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(received.some(m => m.type === 'audio')).toBe(true);
    expect(received.filter(m => m.type === 'turn')).toHaveLength(3);
    const saved = await ds.getRepository(AiCall).findOneByOrFail({ id: test.id });
    expect(saved).toMatchObject({
      status: AiCallStatus.COMPLETED,
      channel: 'browser',
      isVerifiedLead: true,
      leadId: null,
    });
    expect(saved.transcript).toHaveLength(3);
    expect(await ds.getRepository(Lead).count()).toBe(0);

    // A forged token is refused.
    const bad = new WebSocket(`ws://127.0.0.1:${port}${BROWSER_STREAM_PATH}`);
    await new Promise(resolve => bad.on('open', resolve));
    bad.send(JSON.stringify({ type: 'start', token: 'nope' }));
    await new Promise(resolve => bad.on('close', resolve));

    ws.close();
    gateway.onModuleDestroy();
    await new Promise(resolve => server.close(resolve));
  });

  it('keeps a Plivo call whose start message comes right after connecting, and says who closed the socket', async () => {
    process.env.PLIVO_AUTH_ID = 'MA1';
    process.env.PLIVO_AUTH_TOKEN = 'plivo-secret';
    process.env.PLIVO_PHONE_NUMBER = '+918069000000';
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ request_uuid: 'REQ1' }), { status: 201 })),
    );
    const server: Server = createServer();
    const gateway = new MediaGatewayService({ httpAdapter: { getHttpServer: () => server } } as never, runner, calling);
    gateway.onApplicationBootstrap();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const record = jest.spyOn(aiCallingLog, 'record');
    const closeLog = () => record.mock.calls.filter(([, , message]) => message.includes('websocket closed')).pop();
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 20));
    };

    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    const [call] = await calls();
    const xml = await dialer.answerXml('plivo', call.id, 'CU1');
    const { pathname, search } = new URL(/>(wss:[^<]+)</.exec(xml)![1]);

    // The failed call: the socket opens, then the other side closes it without a code or a start message.
    const cut = new WebSocket(`${base}${pathname}${search}`);
    cut.on('open', () => cut.close());
    await until(() => Boolean(closeLog()));
    expect(closeLog()).toEqual([
      'warn',
      'media',
      'Plivo audio websocket closed before it started (code 1005) by Plivo',
      expect.objectContaining({ callId: call.id, details: expect.objectContaining({ closedByUs: false }) as unknown }),
    ]);

    // Start in the same moment the socket opens, before any database work is done.
    const ws = new WebSocket(`${base}${pathname}${search}`);
    const events: string[] = [];
    ws.on('message', raw => events.push((JSON.parse(wsText(raw)) as { event: string }).event));
    ws.on('open', () => ws.send(JSON.stringify({ event: 'start', start: { callId: 'CU1', streamId: 'S1' } })));
    const closed = new Promise<[number, string]>(resolve => ws.on('close', (c, r) => resolve([c, r.toString()])));
    await until(() => events.includes('playAudio'));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(events).toContain('playAudio');
    expect((await calls())[0].status).toBe(AiCallStatus.IN_PROGRESS);

    // Ending the talk hangs up through Plivo's API, then closes with a code and reason.
    runner.end(call.id, 'test over');
    expect(await closed).toEqual([1000, 'call ended']);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.plivo.com/v1/Account/MA1/Call/CU1/',
      expect.objectContaining({ method: 'DELETE' }),
    );
    await until(() => closeLog()?.[0] === 'info');
    expect(closeLog()?.[2]).toBe('Plivo audio websocket closed (code 1000) by us: call ended');

    record.mockRestore();
    await gateway.onModuleDestroy();
    await new Promise(resolve => server.close(resolve));
  });

  it('only accepts Twilio callbacks signed for the saved public URL', () => {
    const url = 'https://abc.trycloudflare.com/api/ai-calling/twilio/status';
    const params = { CallSid: 'CA1', CallStatus: 'ringing' };
    expect(twilioSignature('secret', url, params)).not.toBe(twilioSignature('secret', `${url}x`, params));
  });

  it('keeps the batch running until every call is done', async () => {
    const batch = await calling.createBatch(BIZ, { name: 'x', contacts: [{ phone: '9876543210', name: null }] });
    await dialer.tick(NOON_IST);
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'failed' });
    await dialer.tick(NOON_IST);
    const saved = await ds.getRepository(AiCallBatch).findOneByOrFail({ id: batch.id });
    expect(saved.status).toBe(AiCallBatchStatus.COMPLETED);
    const listed = await calling.listBatches(BIZ);
    expect(listed[0].counts).toEqual({ failed: 1 });
  });

  it('tells a call that reached the AI from one that did not, and each call is judged alone', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall(BIZ, { phone: '9876543211' });
    await dialer.tick(NOON_IST);
    const [first] = await calls();
    await dialer.answerXml('twilio', first.id); // the answered call reached the AI
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'completed', CallDuration: '0' });
    expect((await calls())[0].error).toContain('the audio stream to the AI never opened');

    await dialer.tick(NOON_IST); // the second call dials; it never reached the AI
    await dialer.onTwilioStatus({ CallSid: 'CA2', CallStatus: 'completed', CallDuration: '0' });
    expect((await calls())[1].error).toContain('ended before it reached the AI');
  });

  it('preserves a real Twilio stream-error instead of overwriting it with the generic fallback error', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    const [call] = await calls();
    await dialer.answerXml('twilio', call.id);
    await dialer.onStreamEvent(call.id, 'stream-error', '31924 WebSocket handshake failed');
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'completed', CallDuration: '4' });
    expect((await calls())[0].error).toContain('31924 WebSocket handshake failed');
  });

  it('surfaces Twilio debugger notification errors on empty completed calls', async () => {
    fetchMock.mockImplementation((input: string | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/Notifications.json')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              notifications: [
                { error_code: '31920', message_text: 'Stream - Connection timeout', log: '0', call_sid: 'CA1' },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ sid: 'CA1', status: 'queued' }), { status: 201 }));
    });
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await dialer.tick(NOON_IST);
    const [call] = await calls();
    await dialer.answerXml('twilio', call.id);
    await dialer.onTwilioStatus({ CallSid: 'CA1', CallStatus: 'completed', CallDuration: '7' });
    expect((await calls())[0].error).toBe('Twilio error 31920: Stream - Connection timeout');
  });
});
