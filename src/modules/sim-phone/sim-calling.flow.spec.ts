import { EventEmitter } from 'events';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { DataSource } from 'typeorm';
import WebSocket from 'ws';
import { AddSimPhone1794500000000 } from '../../database/migrations/1794500000000-AddSimPhone';
import { AddSimCalling1794510000000 } from '../../database/migrations/1794510000000-AddSimCalling';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { CallOutcomeService } from '../ai-calling/call-outcome.service';
import { CallRunnerService } from '../ai-calling/call-runner.service';
import { DialerService } from '../ai-calling/dialer.service';
import { AiCallBatch } from '../ai-calling/entities/ai-call-batch.entity';
import { AiCall, AiCallOutcome, AiCallStatus } from '../ai-calling/entities/ai-call.entity';
import { AiCallingBusinessSetting } from '../ai-calling/entities/ai-calling-business-setting.entity';
import { AiCallingSetting } from '../ai-calling/entities/ai-calling-setting.entity';
import { VoiceAgent } from '../ai-calling/entities/voice-agent.entity';
import { MediaGatewayService } from '../ai-calling/media-gateway.service';
import { ProviderSettingsService } from '../ai-calling/provider-settings.service';
import { ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Session } from '../session/entities/session.entity';
import { DeviceGatewayService } from './device-gateway.service';
import { SimCall } from './entities/sim-call.entity';
import { SimMessage } from './entities/sim-message.entity';
import { SimPhone } from './entities/sim-phone.entity';
import { SimPhoneService } from './sim-phone.service';

jest.setTimeout(30_000);

const BIZ = 'b1';
const SECOND = 8000;
type Msg = Record<string, unknown> & { type: string };

class FakeStt extends EventEmitter {
  send = jest.fn();
  close = jest.fn();
}
class FakeTts extends EventEmitter {
  say(text: string): void {
    setImmediate(() => {
      this.emit('audio', Buffer.from(text));
      this.emit('spoken');
    });
  }
  setStyle = jest.fn();
  reset = jest.fn();
  close = jest.fn();
}

const until = async (done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 400 && !(await done()); i++) await new Promise(resolve => setTimeout(resolve, 10));
  expect(await done()).toBe(true);
};

/** AI Calling over a paired phone's SIM: real services, database and websockets; only the phone and the AI are made up. */
describe('AI Calling through a SIM', () => {
  let ds: DataSource;
  let server: Server;
  let base: string;
  let calling: AiCallingService;
  let runner: CallRunnerService;
  let dialer: DialerService;
  let media: MediaGatewayService;
  let gateway: DeviceGatewayService;
  let sims: SimPhoneService;
  let stt: FakeStt;
  let phone: WebSocket;
  let inbox: Msg[];
  let agentId: string;
  const leads = { createOrUpdateLead: jest.fn(), applyAutoClassification: jest.fn() };
  const env = { ...process.env };
  const noon = (() => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 6, 30));
  })();

  const call = async () => (await ds.getRepository(AiCall).find({ order: { createdAt: 'ASC' } }))[0];
  const simCalls = () => ds.getRepository(SimCall).find({ order: { createdAt: 'ASC' } });
  const hello = (more: object = {}) =>
    phone.send(
      JSON.stringify({
        type: 'hello',
        appVersion: '1.0',
        androidVersion: '16',
        model: 'vivo',
        sims: [{ slot: 0, label: 'Airtel' }],
        canControlCalls: true,
        canSendSms: true,
        canCarrySound: true,
        openCalls: [],
        at: Date.now(),
        ...more,
      }),
    );
  let events = 0;
  const report = (commandId: string, state: string, more: object = {}) =>
    phone.send(
      JSON.stringify({
        type: 'call',
        eventId: `e${++events}`,
        deviceCallId: `d-${commandId.slice(0, 8)}`,
        commandId,
        direction: 'out',
        number: '+919876543210',
        state,
        at: Date.now(),
        ...more,
      }),
    );
  /** Dials the queued call and gives what the phone was told. */
  const dialled = async () => {
    expect(await dialer.tick(noon)).toBe(1);
    await until(() => inbox.some(m => m.type === 'dial'));
    return inbox.splice(
      inbox.findIndex(m => m.type === 'dial'),
      1,
    )[0] as Msg & { commandId: string; sound: string };
  };
  /** The app's side of the sound: plays what comes, and says so at once. */
  const answer = async (path: string, playMarks = Infinity) => {
    const ws = new WebSocket(base + path);
    const got: Msg[] = [];
    let marks = 0;
    ws.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as Msg;
      got.push(msg);
      if (msg.type === 'mark' && ++marks <= playMarks) ws.send(JSON.stringify({ type: 'mark', name: msg.name }));
    });
    const closed = new Promise<void>(resolve => ws.once('close', () => resolve()));
    await new Promise(resolve => ws.once('open', resolve));
    ws.send(JSON.stringify({ type: 'start' }));
    return { ws, got, closed };
  };
  const record = (seconds: number) =>
    calling.setRecording(BIZ, agentId, {
      name: 'Diwali.mp3',
      audio: Buffer.alloc(seconds * SECOND, 7).toString('base64'),
    });

  beforeEach(async () => {
    process.env.SARVAM_API_KEY = 'test';
    process.env.API_MASTER_KEY = 'a-master-key-for-tests';
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [
        VoiceAgent,
        AiCall,
        AiCallBatch,
        AiCallingSetting,
        AiCallingBusinessSetting,
        Conversation,
        ContactConsent,
        Session,
        Contact,
        SimPhone,
        SimCall,
        SimMessage,
      ],
    }).initialize();
    const repo = <T extends object>(entity: new () => T) => ds.getRepository(entity);
    server = createServer();
    const host = { httpAdapter: { getHttpServer: () => server } } as never;
    calling = new AiCallingService(
      repo(VoiceAgent),
      repo(AiCall),
      repo(AiCallBatch),
      repo(AiCallingSetting),
      repo(Conversation),
      repo(ContactConsent),
      new ProviderSettingsService(repo(AiCallingSetting), repo(AiCallingBusinessSetting)),
    );
    const ai = {
      complete: jest.fn().mockResolvedValue({
        content:
          '{"summary":"Wants to know more.","sentiment":"positive","outcome":"interested","isVerifiedLead":false,"extracted":{}}',
      }),
      // eslint-disable-next-line @typescript-eslint/require-await
      streamComplete: jest.fn(async function* () {
        yield 'આભાર, આવજો. [[END_CALL]]';
      }),
    };
    const outcome = new CallOutcomeService(
      repo(AiCall),
      repo(AiCallBatch),
      repo(VoiceAgent),
      repo(Session),
      repo(Conversation),
      calling,
      ai as never,
      leads as never,
    );
    runner = new CallRunnerService(repo(AiCall), repo(VoiceAgent), outcome, ai as never);
    stt = new FakeStt();
    runner.useSpeech({ stt: () => stt, tts: () => new FakeTts() });
    dialer = new DialerService(repo(AiCall), repo(AiCallBatch), repo(VoiceAgent), calling, runner, outcome);
    media = new MediaGatewayService(host, runner, calling);
    gateway = new DeviceGatewayService(host, { get: () => [] } as never);
    sims = new SimPhoneService(
      repo(SimPhone),
      repo(SimCall),
      repo(SimMessage),
      repo(Contact),
      gateway,
      calling,
      dialer,
      leads as never,
    );
    leads.createOrUpdateLead.mockReset().mockResolvedValue({ id: 'lead-1' });
    sims.onModuleInit();
    media.onApplicationBootstrap();
    gateway.onApplicationBootstrap();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const { code } = await sims.createPairCode(BIZ);
    const paired = await sims.pair({ code, name: 'Shop phone' });
    phone = new WebSocket(base + paired.socketPath, { headers: { authorization: `Bearer ${paired.token}` } });
    inbox = [];
    phone.on('message', (raw: Buffer) => inbox.push(JSON.parse(raw.toString()) as Msg));
    await until(() => inbox.some(m => m.type === 'ready'));
    hello();
    await until(() => gateway.isOnline(paired.phoneId));
    agentId = (await calling.getDefaultAgent(BIZ)).id;
    await calling.updateAgent(BIZ, agentId, { simPhoneId: paired.phoneId, simSlot: 0, concurrency: 5 });
  });

  afterEach(async () => {
    process.env = { ...env };
    phone.close();
    sims.onModuleDestroy();
    gateway.onModuleDestroy();
    await runner.endAll();
    await media.onModuleDestroy();
    await new Promise(resolve => server.close(resolve));
    await ds.destroy();
  });

  it('plays the recorded voice, writes down the answer and tracks how much was heard', async () => {
    await record(3);
    await calling.queueCall(BIZ, { phone: '9876543210', name: 'Ramesh' });
    const dial = await dialled();
    expect(dial).toMatchObject({ number: '+919876543210', simSlot: 0 });
    report(dial.commandId, 'dialing');
    await until(async () => (await call()).status === AiCallStatus.RINGING);
    report(dial.commandId, 'active');

    const { got, closed } = await answer(dial.sound);
    await until(() => got.filter(m => m.type === 'mark').length === 3);
    const played = Buffer.concat(
      got.filter(m => m.type === 'audio').map(m => Buffer.from(m.audio as string, 'base64')),
    );
    expect(played).toEqual(Buffer.alloc(3 * SECOND, 7));
    stt.emit('final', { text: 'હા, મને વિગત મોકલો', language: 'gu-IN' });
    await closed; // the app ends its call on this
    report(dial.commandId, 'ended', { endReason: 'local' });

    await until(async () => (await call()).summary === 'Wants to know more.');
    expect(await call()).toMatchObject({
      status: 'completed',
      telephonyProvider: 'sim',
      heardSeconds: 3,
      outcome: 'interested',
    });
    expect((await call()).transcript?.map(t => t.text)).toEqual(['▶ Diwali.mp3', 'હા, મને વિગત મોકલો']);
    await until(async () => (await simCalls())[0].status === 'ended');
    expect((await simCalls())[0]).toMatchObject({
      automatic: true,
      outcome: 'answered',
      id: (await call()).providerCallSid,
    });

    // On the SIM Phone page: what was said, and a lead although the agent's own rule was not met.
    await until(async () => (await call()).leadId === 'lead-1');
    expect((await sims.listCalls(BIZ, { only: 'lead' })).items).toEqual([
      expect.objectContaining({
        aiCallId: (await call()).id,
        reply: 'interested',
        summary: 'Wants to know more.',
        leadId: 'lead-1',
      }),
    ]);
    expect(await sims.report(BIZ, 1)).toMatchObject({ calls: 1, answered: 1, positive: 1, leads: 1 });

    // Deleting the call takes the person out of the phone's history too.
    await calling.deleteCall(BIZ, (await call()).id);
    expect((await simCalls())[0]).toMatchObject({ number: '', contactName: null, outcome: 'answered' });
    expect((await sims.listCalls(BIZ, {})).items[0]).toMatchObject({ aiCallId: null, summary: null, leadId: null });
  });

  it('stops a recording at once for someone who does not want calls, and never calls them again', async () => {
    await record(60);
    await calling.queueCall(BIZ, { phone: '9876543210' });
    const dial = await dialled();
    report(dial.commandId, 'active');
    const { got, closed } = await answer(dial.sound, 2);
    await until(() => got.filter(m => m.type === 'mark').length === 7); // two played, five on their way: not all 60
    stt.emit('final', { text: 'મને ફરી ક્યારેય ફોન ના કરો', language: 'gu-IN' });
    await closed;
    await until(async () => (await call()).outcome === AiCallOutcome.DO_NOT_CALL);
    expect((await call()).heardSeconds).toBe(2);
    expect(await calling.isDoNotCall(BIZ, '+919876543210')).toBe(true);
  });

  it('lets the AI talk when there is no recording', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    const dial = await dialled();
    report(dial.commandId, 'active');
    const { got, closed } = await answer(dial.sound);
    await until(() => got.some(m => m.type === 'audio'));
    stt.emit('speech_start');
    stt.emit('final', { text: 'ના, આભાર', language: 'gu-IN', confidence: 0.9 });
    await closed;
    await until(async () => (await call()).status === AiCallStatus.COMPLETED);
    expect((await call()).transcript).toHaveLength(3);
    expect((await call()).heardSeconds).toBeNull();
  });

  it('tries again later when nobody answers, and one call at a time with a pause', async () => {
    await record(3);
    await calling.queueCall(BIZ, { phone: '9876543210' });
    await calling.queueCall(BIZ, { phone: '9876543211' });
    const dial = await dialled();
    await dialer.tick(noon);
    const second = async () => (await ds.getRepository(AiCall).findOneByOrFail({ phone: '+919876543211' })).error;
    expect(await second()).toMatch(/one at a time/);

    report(dial.commandId, 'dialing');
    report(dial.commandId, 'ended', { endReason: 'remote' });
    await until(async () => (await call()).status === AiCallStatus.QUEUED);
    expect(await call()).toMatchObject({ attempts: 1, error: expect.stringContaining('will retry') as string });
    expect(await dialer.tick(noon)).toBe(0); // the pause
    await ds.getRepository(SimCall).update({ id: dial.commandId }, { endedAt: new Date(Date.now() - 60_000) });
    await dialled();
  });

  it('keeps the list waiting, with the reason, while the phone cannot call', async () => {
    await calling.queueCall(BIZ, { phone: '9876543210' });
    const phoneId = (await calling.getDefaultAgent(BIZ)).simPhoneId!;
    const waitsFor = async (reason: RegExp) => {
      expect(await dialer.tick(noon)).toBe(0);
      expect((await call()).error).toMatch(reason);
    };
    hello({ canCarrySound: false });
    await until(() => gateway.hello(phoneId)?.canCarrySound === false);
    await waitsFor(/call sound helper/);
    hello({ canControlCalls: false });
    await until(() => gateway.hello(phoneId)?.canControlCalls === false);
    await waitsFor(/phone app/);
    hello();
    await until(() => gateway.hello(phoneId)?.canControlCalls === true);
    process.env.SIM_CALLS_PER_DAY = '1';
    await ds.getRepository(SimCall).save({
      businessId: BIZ,
      phoneId,
      direction: 'out',
      number: '+919999999999',
      status: 'ended',
      startedAt: new Date(),
      endedAt: new Date(Date.now() - 60_000),
      automatic: true,
    });
    await waitsFor(/for today/);
    phone.close();
    await until(() => !gateway.isOnline(phoneId));
    await waitsFor(/not connected/);
    expect((await call()).status).toBe('queued');
  });

  it('never calls from the phone of another business', async () => {
    const { code } = await sims.createPairCode('b2');
    const theirs = await sims.pair({ code, name: 'Not yours' });
    await calling.updateAgent(BIZ, agentId, { simPhoneId: theirs.phoneId });
    await calling.queueCall(BIZ, { phone: '9876543210' });
    expect(await dialer.tick(noon)).toBe(0);
    expect((await call()).error).toMatch(/was removed/);
    await expect(
      sims.provider(BIZ, theirs.phoneId, null).createCall({
        to: '+919876543210',
        links: { answerUrl: '', statusUrl: '', streamUrl: '/x' },
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('answers a call that rings on the phone, and the agent talks on it', async () => {
    await calling.updateAgent(BIZ, agentId, { incomingMode: 'all' });
    const ring = { direction: 'in', number: '+919812345678', deviceCallId: 'in-1', commandId: undefined };
    report('in-1', 'ringing', ring);
    await until(() => inbox.some(m => m.type === 'call-action'));
    const action = inbox.find(m => m.type === 'call-action') as Msg & { sound: string };
    expect(action).toMatchObject({ action: 'answer', deviceCallId: 'in-1' });
    expect((await call()).status).toBe(AiCallStatus.RINGING);

    report('in-1', 'active', ring);
    const { got } = await answer(action.sound);
    await until(() => got.some(m => m.type === 'audio'));
  });

  it('keeps a recorded voice inside its business', async () => {
    await record(2);
    const other = '99999999-9999-4999-8999-999999999999';
    const missing = 'agent not found';
    await expect(calling.getRecording(other, agentId)).rejects.toThrow(new RegExp(missing, 'i'));
    await expect(calling.setRecording(other, agentId, null)).rejects.toThrow(new RegExp(missing, 'i'));
    expect((await calling.getRecording(BIZ, agentId)).audio).toHaveLength(Math.ceil((2 * SECOND) / 3) * 4);
  });

  it('refuses the sound of a call without its key, and a recording that is too long', async () => {
    const { got, closed } = await answer('/api/ai-calling/stream/sim?token=forged');
    await closed;
    expect(got.some(m => m.type === 'audio')).toBe(false);
    await expect(record(181)).rejects.toThrow(/1 to 180 seconds/);
  });

  it('adds its columns to the tables of a running product', async () => {
    const old = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const qr = old.createQueryRunner();
    await qr.query('CREATE TABLE "voice_agents" ("id" varchar PRIMARY KEY)');
    await qr.query('CREATE TABLE "ai_calls" ("id" varchar PRIMARY KEY)');
    await new AddSimPhone1794500000000().up(qr);
    await new AddSimCalling1794510000000().up(qr);
    await new AddSimCalling1794510000000().up(qr);
    for (const [table, column] of [
      ['voice_agents', 'recordingSeconds'],
      ['ai_calls', 'heardSeconds'],
      ['sim_calls', 'automatic'],
    ]) {
      expect(await qr.hasColumn(table, column)).toBe(true);
    }
    await new AddSimCalling1794510000000().down(qr);
    expect(await qr.hasColumn('voice_agents', 'recording')).toBe(false);
    await old.destroy();
  });
});
