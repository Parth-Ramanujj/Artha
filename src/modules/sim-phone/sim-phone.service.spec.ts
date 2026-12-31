import { randomUUID } from 'crypto';
import { CallListsService } from '../ai-calling/call-lists.service';
import { CallList } from '../ai-calling/entities/call-list.entity';
import { CallListContact } from '../ai-calling/entities/call-list-contact.entity';
import { DataSource } from 'typeorm';
import type { AiCallingService } from '../ai-calling/ai-calling.service';
import type { DialerService } from '../ai-calling/dialer.service';
import { AiCall, AiCallOutcome } from '../ai-calling/entities/ai-call.entity';
import type { VoiceAgent } from '../ai-calling/entities/voice-agent.entity';
import { Contact } from '../conversation/entities/contact.entity';
import type { LeadService } from '../workflow/lead.service';
import type { DeviceGatewayService } from './device-gateway.service';
import type { DeviceHello, ServerMessage } from './device-protocol';
import { SimCall } from './entities/sim-call.entity';
import { SimMessage } from './entities/sim-message.entity';
import { SimPhone } from './entities/sim-phone.entity';
import { BadRequestException } from '@nestjs/common';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { AI_CALLS_FROM_PHONE_PER_HOUR, dialable, MAX_PHONES, SimPhoneService, SMS_PER_HOUR } from './sim-phone.service';

const HELLO: DeviceHello = {
  type: 'hello',
  appVersion: '1.0',
  androidVersion: '15',
  model: 'Pixel',
  sims: [{ slot: 0, label: 'Jio' }],
  canControlCalls: true,
  canSendSms: true,
  canCarrySound: true,
  openCalls: [],
  at: Date.now(),
};
const NUMBER = '+919876543210';

describe('dialable', () => {
  it.each([
    ['98765 43210', NUMBER],
    ['079 2345 6789', '+917923456789'],
    ['+91 79 2345 6789', '+917923456789'],
    ['022 2345 6789', '+912223456789'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('reads %s', (raw, expected) => expect(dialable(raw)).toBe(expected));

  it.each(['2345678901', '112', '100', '*121#', '1800 123 4567', '', 'abc'])('refuses "%s"', raw =>
    expect(dialable(raw)).toBeNull(),
  );
});

describe('SimPhoneService', () => {
  let ds: DataSource;
  let service: SimPhoneService;
  let sent: ServerMessage[];
  let hello: DeviceHello | null;
  let blocked: string[];
  const disconnect = jest.fn();
  const markOptedOut = jest.fn();
  const createOrUpdateLead = jest.fn();
  const applyAutoClassification = jest.fn();
  const queueCall = jest.fn();
  let agents: ({
    id: string;
    name: string;
    defaultLanguage: string;
    greeting: string;
    simPhoneId: string | null;
  } & Partial<
    Pick<
      VoiceAgent,
      'incomingMode' | 'incomingAfterSeconds' | 'incomingHours' | 'callingStart' | 'callingEnd' | 'callingTimezone'
    >
  >)[];
  const answerOnSim = jest.fn();
  let keys: Map<string, Partial<ApiKey>>;
  /** A wallet with the same rules as the real one: a balance, and each reference charged once. */
  const wallet = {
    fee: 0,
    onWallet: true,
    balance: 0,
    refs: [] as string[],
    notify: jest.fn(),
    simPhoneMonthPaise: () => Promise.resolve(wallet.fee),
    paysByWallet: () => Promise.resolve(wallet.onWallet),
    spend: async (_b: string, amount: number, _d: string, ref: string, purchase: (m: unknown) => Promise<void>) => {
      // Like the ledger's unique index: the reference is taken before anything is awaited.
      if (wallet.refs.includes(ref))
        throw Object.assign(new Error('UNIQUE constraint failed'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
      if (wallet.balance < amount) throw new BadRequestException('Not enough wallet balance');
      wallet.refs.push(ref);
      wallet.balance -= amount;
      await ds.transaction(purchase);
      return wallet.balance;
    },
  };

  const calls = () => ds.getRepository(SimCall);
  const messages = () => ds.getRepository(SimMessage);
  const pair = async (businessId = 'b1') => {
    const { code } = await service.createPairCode(businessId);
    return (await service.pair({ code, name: 'Shop phone' })).phoneId;
  };
  const dial = (phoneId: string, number = '98765 43210') => service.dial('b1', 'key', { phoneId, number });
  const event = (phoneId: string, state: string, more: object = {}) =>
    service.onMessage(phoneId, {
      type: 'call',
      eventId: randomUUID(),
      deviceCallId: 'c1',
      direction: 'out',
      number: NUMBER,
      state: state as 'active',
      at: Date.now(),
      ...more,
    });

  let lists: CallListsService;
  const createBatch = jest.fn();

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [SimPhone, SimCall, SimMessage, Contact, AiCall, CallList, CallListContact],
    }).initialize();
    sent = [];
    hello = HELLO;
    blocked = [];
    disconnect.mockClear();
    queueCall.mockReset().mockResolvedValue({ id: 'ai-call-1' });
    agents = [];
    keys = new Map();
    answerOnSim.mockReset().mockResolvedValue({ callId: 'ai-1', streamUrl: '/api/ai-calling/stream/sim?token=t' });
    Object.assign(wallet, { fee: 0, onWallet: true, balance: 0, refs: [] });
    wallet.notify.mockReset();
    markOptedOut.mockReset();
    createOrUpdateLead.mockReset().mockResolvedValue({ id: 'lead-1' });
    const gateway = {
      hello: () => hello,
      isOnline: () => hello !== null,
      send: (_id: string, msg: ServerMessage) => {
        if (hello) sent.push(msg);
        return hello !== null;
      },
      disconnect,
    };
    createBatch
      .mockReset()
      .mockImplementation((_b: string, input: { contacts: unknown[] }) =>
        Promise.resolve({ id: 'batch-1', queued: input.contacts.length, skipped: 0 }),
      );
    const calling = {
      isDoNotCall: (_b: string, n: string) => Promise.resolve(blocked.includes(n)),
      markOptedOut,
      listAgents: () => Promise.resolve(agents),
      queueCall,
      createBatch,
    } as unknown as AiCallingService;
    lists = new CallListsService(ds.getRepository(CallList), ds.getRepository(CallListContact), calling);
    service = new SimPhoneService(
      ds.getRepository(SimPhone),
      calls(),
      messages(),
      ds.getRepository(Contact),
      gateway as unknown as DeviceGatewayService,
      calling,
      { onSimStatus: jest.fn(), answerOnSim } as unknown as DialerService,
      {
        createOrUpdateLead,
        applyAutoClassification,
        getLeadById: (id: string) =>
          Promise.resolve(id === 'lead-9' ? { customerName: 'Asha Shah', temperature: 'hot' } : null),
      } as unknown as LeadService,
      { findOneBy: ({ id }: { id: string }) => Promise.resolve(keys.get(id) ?? null) } as never,
      wallet as never,
      lists,
    );
  });

  afterEach(async () => {
    jest.useRealTimers();
    service.onModuleDestroy();
    await ds.destroy();
  });

  describe('pairing', () => {
    afterEach(() => delete process.env.SIM_APP_URL);

    it('gives the download link and its QR only when SIM_APP_URL is set', async () => {
      process.env.SIM_APP_URL = ' https://example.test/artha-sim-1.0.1.apk ';
      const set = await service.createPairCode('b1', 'https://srv.test');
      expect(set.appUrl).toBe('https://example.test/artha-sim-1.0.1.apk');
      expect(set.appQr).toMatch(/^data:image\/png/);
      delete process.env.SIM_APP_URL;
      const unset = await service.createPairCode('b1', 'https://srv.test');
      expect(unset.appUrl).toBeUndefined();
      expect(unset.appQr).toBeUndefined();
      expect(unset.qr).toMatch(/^data:image\/png/);
    });

    it('takes a code once, however it is typed', async () => {
      const { code } = await service.createPairCode('b1');
      const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase();
      const { token, phoneId } = await service.pair({ code: typed, name: ' Shop ' });
      expect(await service.authenticate(token)).toEqual({ id: phoneId });
      expect(await service.authenticate(`${token}x`)).toBeNull();
      const stored = await ds
        .getRepository(SimPhone)
        .findOneOrFail({ where: { id: phoneId }, select: { id: true, name: true, tokenHash: true } });
      expect(stored.name).toBe('Shop');
      expect(stored.tokenHash).not.toContain(token);
      await expect(service.pair({ code, name: 'Second' })).rejects.toMatchObject({ status: 403 });
    });

    it('lets only one of two requests use the same code', async () => {
      const { code } = await service.createPairCode('b1');
      const both = await Promise.allSettled([service.pair({ code, name: 'A' }), service.pair({ code, name: 'B' })]);
      expect(both.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it('drops the old code for a new one, and any code after 10 minutes', async () => {
      const first = await service.createPairCode('b1');
      const second = await service.createPairCode('b1');
      await expect(service.pair({ code: first.code, name: 'A' })).rejects.toMatchObject({ status: 403 });
      const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
      await expect(service.pair({ code: second.code, name: 'A' })).rejects.toMatchObject({ status: 403 });
      now.mockRestore();
    });

    it(`stops at ${MAX_PHONES} phones`, async () => {
      for (let i = 0; i < MAX_PHONES; i++) await pair();
      await expect(service.createPairCode('b1')).rejects.toMatchObject({ status: 409 });
      await expect(service.createPairCode('b2')).resolves.toBeDefined();
    });

    it('ends the calls of a removed phone and logs it out', async () => {
      const id = await pair();
      const call = await dial(id);
      await expect(service.removePhone('b2', id)).rejects.toMatchObject({ status: 404 });
      await service.removePhone('b1', id);
      expect(disconnect).toHaveBeenCalledWith(id);
      expect(await calls().findOneByOrFail({ id: call.id })).toMatchObject({ status: 'ended', outcome: 'failed' });
      expect(await service.onMessage(id, HELLO)).toBe('unpaired');
    });
  });

  describe('dialling', () => {
    it('sends the number in full and names a known contact', async () => {
      await ds.getRepository(Contact).save({ businessId: 'b1', waContactId: '919876543210@c.us', name: 'Asha' });
      const call = await dial(await pair());
      expect(call).toMatchObject({ status: 'requested', number: NUMBER, contactName: 'Asha', requestedBy: 'key' });
      expect(sent).toEqual([{ type: 'dial', commandId: call.id, number: NUMBER, simSlot: undefined }]);
    });

    it('refuses what must not or cannot be called', async () => {
      const id = await pair();
      const other = await pair('b2');
      await expect(dial(other)).rejects.toMatchObject({ status: 404 });
      for (const number of ['112', '*121#']) await expect(dial(id, number)).rejects.toMatchObject({ status: 400 });
      blocked = [NUMBER];
      await expect(dial(id)).rejects.toMatchObject({ status: 409 });
      blocked = [];
      hello = { ...HELLO, canControlCalls: false };
      await expect(dial(id)).rejects.toMatchObject({ status: 409 });
      hello = null;
      await expect(dial(id)).rejects.toMatchObject({ status: 409 });
      expect(sent).toEqual([]);
      expect(await calls().count()).toBe(0);
    });

    it('starts one call when two are asked for at once', async () => {
      const id = await pair();
      const both = await Promise.allSettled([dial(id), dial(id)]);
      expect(both.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(sent).toHaveLength(1);
      await expect(dial(id)).rejects.toMatchObject({ status: 409 });
    });

    it('gives up after 20 seconds, and takes it back when the phone was only slow', async () => {
      const id = await pair();
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'Date'] });
      const { id: commandId } = await dial(id);
      await jest.advanceTimersByTimeAsync(20_000);
      jest.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(await calls().findOneByOrFail({ id: commandId })).toMatchObject({ status: 'ended', outcome: 'failed' });
      await event(id, 'dialing', { commandId });
      expect(await calls().findOneByOrFail({ id: commandId })).toMatchObject({
        status: 'dialing',
        outcome: null,
        error: null,
        endedAt: null,
        deviceCallId: 'c1',
      });
    });

    it('fails the call when the phone refuses it', async () => {
      const id = await pair();
      const { id: commandId } = await dial(id);
      await service.onMessage(id, { type: 'refused', commandId, error: 'No SIM' });
      expect(await calls().findOneByOrFail({ id: commandId })).toMatchObject({ outcome: 'failed', error: 'No SIM' });
    });
  });

  describe('call events', () => {
    it('ignores events sent twice or late', async () => {
      const id = await pair();
      const { id: commandId } = await dial(id);
      const start = Date.now();
      await event(id, 'active', { commandId, at: start });
      await event(id, 'dialing', { commandId, at: start - 3000 });
      expect(await calls().findOneByOrFail({ id: commandId })).toMatchObject({ status: 'active' });
      await event(id, 'ended', { commandId, at: start + 42_000, endReason: 'remote' });
      await event(id, 'ended', { commandId, at: start + 99_000, endReason: 'error' });
      await event(id, 'active', { commandId, at: start + 99_000 });
      const [items, total] = await calls().findAndCount();
      expect(total).toBe(1);
      expect(items[0]).toMatchObject({ status: 'ended', outcome: 'answered', durationSeconds: 42 });
    });

    it.each([
      ['in', 'missed', 'missed'],
      ['in', 'rejected', 'rejected'],
      ['out', 'busy', 'busy'],
      ['out', 'local', 'no_answer'],
      ['out', 'error', 'failed'],
    ])('reads an unanswered %s call that ended as "%s" as %s', async (direction, endReason, outcome) => {
      const id = await pair();
      await event(id, 'ended', { direction, endReason });
      expect(await calls().find()).toMatchObject([{ outcome, durationSeconds: 0, requestedBy: null }]);
    });

    it("uses the server's time when the phone's clock is wrong", async () => {
      const id = await pair();
      await event(id, 'active', { at: 0 });
      await event(id, 'ended', { at: Date.now() + 365 * 24 * 3600_000 });
      const [call] = await calls().find();
      expect(Math.abs(call.startedAt.getTime() - Date.now())).toBeLessThan(5000);
      expect(call.durationSeconds).toBeLessThan(5);
    });

    it('corrects the times of a phone whose clock is ahead', async () => {
      const id = await pair();
      const ahead = 17_000;
      await service.onMessage(id, { ...HELLO, at: Date.now() + ahead });
      await event(id, 'active', { at: Date.now() + ahead - 5000 });
      const {
        calls: [call],
      } = await service.live('b1');
      expect(Math.abs(call.answeredAt!.getTime() - (Date.now() - 5000))).toBeLessThan(1000);
      expect(Math.abs(call.talkedSeconds - 5)).toBeLessThanOrEqual(1);
    });

    it('shows why a button did not work until the call moves on', async () => {
      const id = await pair();
      await event(id, 'active');
      const [{ id: commandId }] = await calls().find();
      await service.onMessage(id, { type: 'refused', commandId, error: 'No headset' });
      expect((await service.live('b1')).calls).toMatchObject([{ status: 'active', error: 'No headset' }]);
      await event(id, 'ended', { endReason: 'local' });
      expect(await calls().find()).toMatchObject([{ outcome: 'answered', error: null }]);
    });

    it('keeps a hidden number empty', async () => {
      const id = await pair();
      await event(id, 'ringing', { direction: 'in', number: '' });
      expect(await calls().find()).toMatchObject([{ number: '', contactName: null, status: 'ringing' }]);
    });

    it('ends calls the phone no longer knows when it connects again', async () => {
      const id = await pair();
      await event(id, 'active', { deviceCallId: 'gone' });
      await event(id, 'active', { deviceCallId: 'open' });
      await service.onMessage(id, { ...HELLO, openCalls: ['open'] });
      expect(await calls().findOneByOrFail({ deviceCallId: 'gone' })).toMatchObject({ outcome: 'answered' });
      expect(await calls().findOneByOrFail({ deviceCallId: 'open' })).toMatchObject({ status: 'active' });
    });
  });

  describe('call actions', () => {
    it('passes on what fits the call and refuses the rest', async () => {
      const id = await pair();
      await event(id, 'ringing', { direction: 'in' });
      const [call] = await calls().find();
      const act = (...args: ['answer' | 'mute' | 'dtmf' | 'route' | 'end', string?]) =>
        service.callAction('b1', call.id, ...args);
      await expect(service.callAction('b2', call.id, 'answer')).rejects.toMatchObject({ status: 404 });
      await expect(act('mute')).rejects.toMatchObject({ status: 409 });
      await act('answer');
      await event(id, 'active', { direction: 'in' });
      await expect(act('answer')).rejects.toMatchObject({ status: 409 });
      for (const bad of [undefined, '', '12a', '1'.repeat(21)]) {
        await expect(act('dtmf', bad)).rejects.toMatchObject({ status: 400 });
      }
      await expect(act('route', 'moon')).rejects.toMatchObject({ status: 400 });
      await act('dtmf', '1#');
      await event(id, 'ended', { direction: 'in' });
      await expect(act('end')).rejects.toMatchObject({ status: 409 });
      expect(sent).toMatchObject([
        { type: 'call-action', deviceCallId: 'c1', action: 'answer' },
        { action: 'dtmf', value: '1#' },
      ]);
    });
  });

  describe('SMS', () => {
    const sms = (phoneId: string, number = '98765 43210') =>
      service.sendSms('b1', 'key', { phoneId, number, body: ' Ready ' });
    const report = (phoneId: string, commandId: string, state: 'sent' | 'delivered' | 'failed') =>
      service.onMessage(phoneId, { type: 'sms', eventId: randomUUID(), commandId, state });
    const statusOf = async (id: string) => (await messages().findOneByOrFail({ id })).status;

    it('sends, and never goes back from delivered', async () => {
      const id = await pair();
      const message = await sms(id);
      expect(sent).toMatchObject([{ type: 'send-sms', commandId: message.id, number: NUMBER, body: 'Ready' }]);
      await report(id, message.id, 'failed');
      expect(await statusOf(message.id)).toBe('failed');
      await report(id, message.id, 'sent');
      expect(await messages().findOneByOrFail({ id: message.id })).toMatchObject({ status: 'sent', error: null });
      await report(id, message.id, 'delivered');
      await report(id, message.id, 'sent');
      await report(id, message.id, 'failed');
      expect(await statusOf(message.id)).toBe('delivered');
    });

    it('does not let one phone change the SMS of another', async () => {
      const id = await pair();
      const other = await pair('b2');
      const message = await sms(id);
      await report(other, message.id, 'delivered');
      await service.onMessage(other, { type: 'refused', commandId: message.id, error: 'x' });
      expect(await statusOf(message.id)).toBe('requested');
    });

    it(`stops at ${SMS_PER_HOUR} an hour, also for requests at the same time`, async () => {
      const id = await pair();
      const results = await Promise.allSettled(Array.from({ length: SMS_PER_HOUR + 5 }, () => sms(id)));
      expect(results.filter(r => r.status === 'fulfilled').length).toBeLessThanOrEqual(SMS_PER_HOUR);
      expect(sent.length).toBeLessThanOrEqual(SMS_PER_HOUR);
      while ((await messages().count()) < SMS_PER_HOUR) await sms(id);
      await expect(sms(id)).rejects.toMatchObject({ status: 429 });
      expect(await messages().count()).toBe(SMS_PER_HOUR);
    });

    it('refuses landlines, people who opted out and a phone that may not send', async () => {
      const id = await pair();
      await expect(sms(id, '022 2345 6789')).rejects.toMatchObject({ status: 400 });
      blocked = [NUMBER];
      await expect(sms(id)).rejects.toMatchObject({ status: 409 });
      blocked = [];
      hello = { ...HELLO, canSendSms: false };
      await expect(sms(id)).rejects.toMatchObject({ status: 409 });
      expect(await messages().count()).toBe(0);
    });
  });

  it("lists only the business's own history and finds a number as people type it", async () => {
    const id = await pair();
    const other = await pair('b2');
    await event(id, 'ended', { deviceCallId: 'mine' });
    await event(other, 'ended', { deviceCallId: 'theirs' });
    expect(await service.listCalls('b1', {})).toMatchObject({ total: 1, items: [{ deviceCallId: 'mine' }] });
    expect((await service.listCalls('b1', { search: '98765 432' })).total).toBe(1);
    expect((await service.listCalls('b1', { search: 'Asha' })).total).toBe(0);
    expect((await service.listCalls('b1', { phoneId: other })).total).toBe(0);
    const live = await service.live('b1');
    expect(live.phones.map(p => p.id)).toEqual([id]);
    expect(JSON.stringify(live)).not.toContain('tokenHash');
  });

  it('closes what a restart left waiting', async () => {
    const id = await pair();
    const call = await dial(id);
    const message = await service.sendSms('b1', null, { phoneId: id, number: NUMBER, body: 'Hi' });
    await service.onApplicationBootstrap();
    expect(await calls().findOneByOrFail({ id: call.id })).toMatchObject({ status: 'ended', outcome: 'failed' });
    expect(await messages().findOneByOrFail({ id: message.id })).toMatchObject({ status: 'failed' });
  });

  describe('what came of the calls', () => {
    const { INTERESTED, NOT_INTERESTED, DO_NOT_CALL, CALLBACK } = AiCallOutcome;
    const talked = async (more: object = {}) =>
      calls().save({
        businessId: 'b1',
        phoneId: 'p1',
        direction: 'out' as const,
        number: NUMBER,
        status: 'ended' as const,
        outcome: 'answered' as const,
        startedAt: new Date(),
        durationSeconds: 30,
        ...more,
      });
    const aiTalk = (simCallId: string, more: object = {}) =>
      ds.getRepository(AiCall).save({
        businessId: 'b1',
        agentId: 'a1',
        phone: NUMBER,
        status: 'completed' as AiCall['status'],
        telephonyProvider: 'sim' as const,
        providerCallSid: simCallId,
        ...more,
      });

    it('shows what the AI wrote on its own calls, and the note on calls a person talked on', async () => {
      const byAi = await talked({ automatic: true });
      const ai = await aiTalk(byAi.id, { outcome: INTERESTED, summary: 'Wants a demo.', leadId: 'lead-9' });
      await aiTalk(byAi.id, { businessId: 'b2', outcome: NOT_INTERESTED, summary: 'Of another business' });
      const own = await talked({ direction: 'in' });
      await service.saveReply('b1', own.id, { reply: NOT_INTERESTED, note: 'Has one already' });
      await talked({ outcome: 'no_answer', durationSeconds: 0 });

      const { items, total } = await service.listCalls('b1', {});
      expect(total).toBe(3);
      expect(items.find(c => c.id === byAi.id)).toMatchObject({
        aiCallId: ai.id,
        reply: 'interested',
        summary: 'Wants a demo.',
        leadId: 'lead-9',
      });
      expect(items.find(c => c.id === own.id)).toMatchObject({
        aiCallId: null,
        reply: 'not_interested',
        summary: 'Has one already',
        leadId: null,
      });
      expect((await service.listCalls('b1', { only: 'positive' })).items.map(c => c.id)).toEqual([byAi.id]);
      expect((await service.listCalls('b1', { only: 'lead', days: 1 })).items.map(c => c.id)).toEqual([byAi.id]);
      expect(await service.report('b1')).toEqual({ calls: 3, answered: 2, talkSeconds: 60, positive: 1, leads: 1 });
      expect(await service.report('b2', 7)).toEqual({ calls: 0, answered: 0, talkSeconds: 0, positive: 0, leads: 0 });
    });

    it('counts only the days asked for', async () => {
      const old = await talked();
      await calls().update({ id: old.id }, { createdAt: new Date(Date.now() - 10 * 24 * 60 * 60_000) });
      await talked();
      expect((await service.report('b1', 7)).calls).toBe(1);
      expect((await service.report('b1', 30)).calls).toBe(2);
      expect((await service.listCalls('b1', { days: 7 })).total).toBe(1);
    });

    it('makes one lead of a positive reply, however often it is saved', async () => {
      const { id } = await talked({ contactName: 'Asha' });
      await service.saveReply('b1', id, { reply: INTERESTED, note: 'Wants the price list' });
      await service.saveReply('b1', id, { reply: AiCallOutcome.CALLBACK, note: 'Tomorrow at 5' });
      expect(createOrUpdateLead).toHaveBeenCalledTimes(1);
      expect(createOrUpdateLead).toHaveBeenCalledWith(
        expect.objectContaining({
          businessId: 'b1',
          chatId: '919876543210@c.us',
          customerName: 'Asha',
          issueDescription: 'Wants the price list',
        }),
      );
      expect(applyAutoClassification).toHaveBeenLastCalledWith(
        'lead-1',
        expect.objectContaining({ temperature: 'warm', reason: 'Call: Wants the price list' }),
      );
      expect((await service.listCalls('b1', { only: 'lead' })).items[0]).toMatchObject({
        leadId: 'lead-1',
        reply: 'callback',
        summary: 'Tomorrow at 5',
      });
    });

    it('obeys "do not call", and makes no lead of a hidden number', async () => {
      await service.saveReply('b1', (await talked()).id, { reply: DO_NOT_CALL });
      expect(markOptedOut).toHaveBeenCalledWith('b1', NUMBER);
      await service.saveReply('b1', (await talked({ number: '' })).id, { reply: INTERESTED });
      expect(createOrUpdateLead).not.toHaveBeenCalled();
    });

    it('lets a person correct what the AI made of its call', async () => {
      const { id } = await talked({ automatic: true });
      await aiTalk(id, { outcome: NOT_INTERESTED, summary: 'Declined.' });
      await service.saveReply('b1', id, { reply: INTERESTED, note: 'Did want it' });
      const { items } = await service.listCalls('b1', { only: 'positive' });
      expect(items).toMatchObject([{ id, reply: 'interested', summary: 'Did want it', leadId: 'lead-1' }]);
      expect((await service.report('b1')).positive).toBe(1);

      const known = await talked({ automatic: true });
      await aiTalk(known.id, { outcome: INTERESTED, leadId: 'lead-9' });
      await service.saveReply('b1', known.id, { reply: AiCallOutcome.CALLBACK });
      expect(createOrUpdateLead).toHaveBeenCalledTimes(1); // the AI's lead is enough
    });

    it('tells the call screen about the last talk with a number: the AI call, or a newer note of the person', async () => {
      const id = await pair();
      const brief = async (number: string) => {
        await service.onMessage(id, { type: 'brief', number });
        return (sent.pop() as { brief: Record<string, unknown> | null }).brief;
      };
      expect(await brief('98765 43210')).toBeNull();
      const aiDone = await aiTalk('x', {
        phone: NUMBER,
        channel: 'phone',
        sentiment: 'positive',
        outcome: INTERESTED,
        summary: 'Wants a demo.',
        leadId: 'lead-9',
        leadTemperature: 'warm',
        extracted: { score: 77, nextStep: 'Offer Tuesday 11 am.', callbackTime: 'Tuesday' },
      });
      expect(await brief('098765 43210')).toMatchObject({
        name: 'Asha Shah',
        temperature: 'hot', // the lead's, which may have changed since
        score: 77,
        lastBy: 'ai',
        last: 'Wants a demo.',
        nextStep: 'Offer Tuesday 11 am.',
        callbackTime: 'Tuesday',
      });
      await aiTalk('y', {
        businessId: 'b2',
        phone: NUMBER,
        channel: 'phone',
        sentiment: 'neutral',
        summary: 'Other business',
      });
      await talked({
        phoneId: id,
        reply: CALLBACK,
        note: 'Call after Diwali',
        createdAt: new Date(aiDone.createdAt.getTime() + 60_000),
      });
      expect(await brief(NUMBER)).toMatchObject({
        lastBy: 'you',
        last: 'Call after Diwali',
        reply: CALLBACK,
        nextStep: null,
      });
      expect(await brief('12')).toBeNull();
    });

    it('saves the note the app sends after a call, by the call id of the phone', async () => {
      const id = await pair();
      const call = await talked({ phoneId: id, deviceCallId: 'dev-7' });
      await service.onMessage(id, {
        type: 'callNote',
        eventId: 'e9',
        deviceCallId: 'dev-7',
        reply: 'interested',
        note: ' Wants 2 ',
      });
      expect(await calls().findOneByOrFail({ id: call.id })).toMatchObject({ reply: INTERESTED, note: 'Wants 2' });
      expect(createOrUpdateLead).toHaveBeenCalledWith(
        expect.objectContaining({ customerPhone: NUMBER, issueDescription: 'Wants 2' }),
      );
      // Another phone's call id, or one never reported: nothing happens.
      await service.onMessage(id, { type: 'callNote', eventId: 'e10', deviceCallId: 'nope', reply: 'interested' });
    });

    it("refuses a note on another business's call, and where nobody talked", async () => {
      const reply = { reply: INTERESTED };
      await expect(service.saveReply('b2', (await talked()).id, reply)).rejects.toThrow('Call not found');
      await expect(service.saveReply('b1', (await talked({ outcome: 'missed' })).id, reply)).rejects.toThrow(/Nobody/);
    });
  });

  describe('an agent answers calls ringing on the phone', () => {
    const ANSWERER = '33333333-3333-4333-8333-333333333333';
    const answered = () => sent.filter(m => m.type === 'call-action' && m.action === 'answer');
    const setUp = async (more: Partial<VoiceAgent> = {}) => {
      const id = await pair();
      agents = [
        {
          id: ANSWERER,
          name: 'Front desk',
          defaultLanguage: 'gu-IN',
          greeting: 'Namaste',
          simPhoneId: id,
          incomingMode: 'all',
          incomingAfterSeconds: 20,
          incomingHours: 'always',
          ...more,
        },
      ];
      return id;
    };
    const ring = (id: string) => event(id, 'ringing', { direction: 'in', deviceCallId: 'in1' });

    it('answers every call when set to, with the AI talking', async () => {
      const id = await setUp();
      await ring(id);
      expect(answered()).toEqual([
        expect.objectContaining({ deviceCallId: 'in1', sound: '/api/ai-calling/stream/sim?token=t' }),
      ]);
      const call = await calls().findOneByOrFail({ deviceCallId: 'in1' });
      const [[input]] = answerOnSim.mock.calls as [[{ simCallId: string; phone: string; agent: { id: string } }]];
      expect(input).toMatchObject({ simCallId: call.id, phone: NUMBER, agent: { id: ANSWERER } });
      expect(call.automatic).toBe(true);
    });

    it('leaves the call to the person when off, or set on another phone', async () => {
      const id = await setUp({ incomingMode: 'off' });
      await ring(id);
      agents[0] = { ...agents[0], incomingMode: 'all', simPhoneId: 'another-phone' };
      await event(id, 'ringing', { direction: 'in', deviceCallId: 'in2' });
      expect(answered()).toEqual([]);
      expect(answerOnSim).not.toHaveBeenCalled();
    });

    it('answers a call nobody picked up in time, and not one the person picked up', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'Date'] });
      const id = await setUp({ incomingMode: 'missed', incomingAfterSeconds: 15 });
      await ring(id);
      await jest.advanceTimersByTimeAsync(14_000);
      expect(answered()).toEqual([]);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(answered()).toHaveLength(1);

      await event(id, 'ended', { direction: 'in', deviceCallId: 'in1', endReason: 'remote' });
      await event(id, 'ringing', { direction: 'in', deviceCallId: 'in2' });
      await event(id, 'active', { direction: 'in', deviceCallId: 'in2' });
      await jest.advanceTimersByTimeAsync(20_000);
      expect(answered()).toHaveLength(1);
    });

    it('answers only numbers that are not a contact, when set so', async () => {
      const id = await setUp({ incomingMode: 'unknown' });
      await ds.getRepository(Contact).save({ businessId: 'b1', waContactId: '919876543210@c.us', name: 'Asha' });
      await ring(id);
      expect(answered()).toEqual([]);
      await event(id, 'ended', { direction: 'in', deviceCallId: 'in1', endReason: 'remote' });
      await event(id, 'ringing', { direction: 'in', deviceCallId: 'in2', number: '+919811122233' });
      expect(answered()).toEqual([expect.objectContaining({ deviceCallId: 'in2' })]);
    });

    it('gives the call back to the person when the phone cannot answer it', async () => {
      const id = await setUp();
      await ring(id);
      const call = await calls().findOneByOrFail({ deviceCallId: 'in1' });
      const { onSimStatus } = (service as unknown as { dialer: { onSimStatus: jest.Mock } }).dialer;
      await service.onMessage(id, {
        type: 'refused',
        commandId: call.id,
        error: 'The call sound helper is not running',
      });
      expect(onSimStatus).toHaveBeenCalledWith(call.id, expect.objectContaining({ status: 'failed' }));
      expect((await calls().findOneByOrFail({ id: call.id })).automatic).toBe(false);
    });

    it('keeps to the calling hours when set so', async () => {
      const id = await setUp({
        incomingHours: 'agent',
        callingStart: '00:00',
        callingEnd: '00:00',
        callingTimezone: 'Asia/Kolkata',
      });
      await ring(id);
      expect(answered()).toEqual([]);
    });

    it('does not answer without the call sound helper, or when the number has an open AI call', async () => {
      const id = await setUp();
      hello = { ...HELLO, canCarrySound: false };
      await ring(id);
      expect(answered()).toEqual([]);
      hello = HELLO;
      await event(id, 'ended', { direction: 'in', deviceCallId: 'in1', endReason: 'remote' });
      answerOnSim.mockRejectedValueOnce(
        Object.assign(new Error('UNIQUE constraint failed'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
      );
      await expect(event(id, 'ringing', { direction: 'in', deviceCallId: 'in2' })).resolves.toBeDefined();
      expect(answered()).toEqual([]);
    });

    it('keeps on the call why the agent did not answer it, also once it ended', async () => {
      const id = await setUp();
      hello = { ...HELLO, canCarrySound: false };
      await ring(id);
      hello = HELLO;
      await event(id, 'ended', { direction: 'in', deviceCallId: 'in1', endReason: 'missed' });
      expect((await calls().findOneByOrFail({ deviceCallId: 'in1' })).error).toBe(
        'The AI did not answer: the call sound helper is not running on the phone',
      );
    });

    it('is not kept from answering by a dial the phone never took up', async () => {
      const id = await setUp();
      await calls().save({
        businessId: 'b1',
        phoneId: id,
        direction: 'out',
        number: NUMBER,
        status: 'requested',
        startedAt: new Date(),
      });
      await ring(id);
      expect(answered()).toHaveLength(1);
    });
  });

  describe('monthly fee (plan 024)', () => {
    const DAY = 24 * 60 * 60_000;
    const phoneRow = (id: string) => ds.getRepository(SimPhone).findOneByOrFail({ id });

    it('pays the first 30 days as the phone is added, or adds no phone', async () => {
      wallet.fee = 29_900;
      wallet.balance = 10_000;
      const { code } = await service.createPairCode('b1');
      await expect(service.pair({ code, name: 'Shop' })).rejects.toThrow('Not enough wallet balance');
      expect(await ds.getRepository(SimPhone).count()).toBe(0);

      wallet.balance = 50_000;
      const id = await pair();
      expect(wallet.balance).toBe(20_100);
      expect(wallet.refs).toEqual([`sim-month:${id}:${new Date().toISOString().slice(0, 10)}`]);
      const until = (await phoneRow(id)).paidUntil!.getTime();
      expect(Math.abs(until - (Date.now() + 30 * DAY))).toBeLessThan(60_000);
    });

    it('charges nothing for a free price, or for a business that does not pay through the wallet', async () => {
      await pair();
      wallet.fee = 29_900;
      wallet.onWallet = false;
      await pair();
      expect(wallet.refs).toEqual([]);
    });

    it('stops calls and SMS when the next 30 days cannot be paid, and goes on after a recharge', async () => {
      const id = await pair();
      await ds.getRepository(SimPhone).update(id, { paidUntil: new Date(Date.now() - 1000) });
      wallet.fee = 29_900;
      await expect(dial(id)).rejects.toThrow("This phone's monthly fee is due");
      await expect(service.sendSms('b1', 'key', { phoneId: id, number: '98765 43210', body: 'Hi' })).rejects.toThrow(
        "This phone's monthly fee is due",
      );
      wallet.balance = 30_000;
      await expect(dial(id)).resolves.toMatchObject({ status: 'requested' });
      expect(wallet.balance).toBe(100);
    });

    it('gives a phone paired before fees one free period', async () => {
      const id = await pair();
      await ds.getRepository(SimPhone).update(id, { paidUntil: null });
      wallet.fee = 29_900;
      await expect(dial(id)).resolves.toBeDefined();
      expect(wallet.refs).toEqual([]);
      expect((await phoneRow(id)).paidUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    });

    it('renews due phones every hour, once per period, and tells the business once when it cannot', async () => {
      const id = await pair();
      const unpaid = await pair('b2'); // both paired while it was free
      const past = new Date(Date.now() - 1000);
      await ds.getRepository(SimPhone).update(id, { paidUntil: past });
      wallet.fee = 100;
      wallet.balance = 250;
      // Two runs at once both see the phone as due; only one may charge it.
      expect((await Promise.all([service.renewDue(), service.renewDue()])).sort()).toEqual([1, 1]);
      expect(wallet.refs).toHaveLength(1);
      expect(wallet.balance).toBe(150);
      expect(await service.renewDue()).toBe(0); // paid ahead: nothing due

      await ds.getRepository(SimPhone).update(unpaid, { paidUntil: past });
      wallet.balance = 0;
      expect(await service.renewDue()).toBe(0);
      expect(await service.renewDue()).toBe(0);
      expect(wallet.notify).toHaveBeenCalledTimes(1);
      expect(wallet.notify).toHaveBeenCalledWith('b2', 'SIM phone fee due', expect.stringContaining('Shop phone'));
    });
  });

  describe('old data (plan 025)', () => {
    afterEach(() => delete process.env.SIM_PHONE_RETENTION_DAYS);
    const daysAgo = (d: number) => new Date(Date.now() - d * 24 * 60 * 60_000);

    it('deletes ended calls and finished SMS after 180 days by default, never one in progress', async () => {
      const oldEnded = await dial(await pair());
      const oldActive = await dial(await pair());
      const recent = await dial(await pair());
      await calls().update(oldEnded.id, { status: 'ended', createdAt: daysAgo(200) });
      await calls().update(oldActive.id, { status: 'active', createdAt: daysAgo(200) });
      await calls().update(recent.id, { status: 'ended', createdAt: daysAgo(10) });
      const phone = await pair();
      const oldSms = await service.sendSms('b1', 'key', { phoneId: phone, number: '98765 43210', body: 'Hi' });
      await messages().update(oldSms.id, { status: 'sent', createdAt: daysAgo(200) });

      expect(await service.deleteOld()).toBe(2);
      expect((await calls().find()).map(c => c.id).sort()).toEqual([oldActive.id, recent.id].sort());
      expect(await messages().count()).toBe(0);
    });

    it('follows SIM_PHONE_RETENTION_DAYS, and 0 keeps everything', async () => {
      const call = await dial(await pair());
      await calls().update(call.id, { status: 'ended', createdAt: daysAgo(40) });
      process.env.SIM_PHONE_RETENTION_DAYS = '0';
      expect(await service.deleteOld()).toBe(0);
      delete process.env.SIM_PHONE_RETENTION_DAYS;
      expect(await service.deleteOld()).toBe(0);
      process.env.SIM_PHONE_RETENTION_DAYS = '30';
      expect(await service.deleteOld()).toBe(1);
    });
  });

  describe('the app itself (plans 021 and 022)', () => {
    const AGENT = '11111111-1111-4111-8111-111111111111';
    const OTHER_AGENT = '22222222-2222-4222-8222-222222222222';
    const key = (more: Partial<ApiKey> = {}): Partial<ApiKey> => ({
      id: 'k1',
      isActive: true,
      expiresAt: null,
      role: ApiKeyRole.OPERATOR,
      businessId: 'b1',
      allowedFeatures: ['simPhone', 'aiCalling'],
      ...more,
    });
    const pairWithKey = async (more: Partial<ApiKey> = {}) => {
      keys.set('k1', key(more));
      const { code } = await service.createPairCode('b1', undefined, 'k1');
      return service.pair({ code, name: 'Shop phone' });
    };
    const aiCall = (phoneId: string, more: object = {}) =>
      service.onMessage(phoneId, {
        type: 'aiCall',
        requestId: 'r1',
        agentId: AGENT,
        number: '98765 43210',
        ...more,
      });
    const replies = () => sent.filter(m => m.type === 'aiCallReply');

    it("tells the phone what its key allows, and only this phone's agents", async () => {
      const id = await pair();
      agents = [
        { id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'Namaste', simPhoneId: id },
        { id: OTHER_AGENT, name: 'Other', defaultLanguage: 'hi-IN', greeting: 'Hi', simPhoneId: 'another-phone' },
      ];
      await service.onMessage(id, HELLO);
      expect(sent).toEqual([
        { type: 'access', aiCalling: true },
        { type: 'agents', agents: [{ id: AGENT, name: 'Shops', language: 'gu-IN', greeting: 'Namaste' }] },
        { type: 'aiCalls', calls: [] },
      ]);
    });

    it("lists this phone's AI calls with the lead and next follow-up, and sends one call's conversation", async () => {
      const id = await pair();
      agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: id }];
      const repo = ds.getRepository(AiCall);
      const base = { businessId: 'b1', phone: '+919876543210', channel: 'phone', telephonyProvider: 'sim' as const };
      const mine = await repo.save({
        ...base,
        agentId: AGENT,
        summary: 'Wants a listing.',
        leadTemperature: 'hot',
        isVerifiedLead: true,
        extracted: { score: 82, nextStep: 'Ask for a shop photo.' },
        transcript: [
          { role: 'agent' as const, text: 'Namaste', at: '' },
          { role: 'customer' as const, text: 'Haan', at: '' },
        ],
      });
      await repo.save({ ...base, agentId: OTHER_AGENT, phone: '+919800000000' });
      await repo.save({ ...base, agentId: AGENT, phone: '+919811111111', businessId: 'b2' });
      sent.length = 0;
      await service.onMessage(id, { type: 'aiCalls' });
      const list = sent.pop() as { type: string; calls: Record<string, unknown>[] };
      expect(list.calls).toHaveLength(1);
      expect(list.calls[0]).toMatchObject({
        id: mine.id,
        temperature: 'hot',
        score: 82,
        lead: true,
        nextStep: 'Ask for a shop photo.',
      });
      expect(list.calls[0]).not.toHaveProperty('turns');

      await service.onMessage(id, { type: 'aiCallDetail', id: mine.id });
      expect(sent.pop()).toMatchObject({
        type: 'aiCallDetail',
        call: {
          id: mine.id,
          turns: [
            { who: 'ai', text: 'Namaste' },
            { who: 'person', text: 'Haan' },
          ],
        },
      });
      const other = (await repo.findOneByOrFail({ agentId: OTHER_AGENT })).id;
      await service.onMessage(id, { type: 'aiCallDetail', id: other });
      expect(sent.pop()).toEqual({ type: 'aiCallDetail', id: other, call: null });
    });

    it('starts an AI call with what was typed, through the dialer queue', async () => {
      const id = await pair();
      agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: id }];
      await aiCall(id, { name: ' Asha ', greeting: ' Hello ', briefing: '' });
      expect(queueCall).toHaveBeenCalledWith('b1', {
        phone: '98765 43210',
        name: 'Asha',
        agentId: AGENT,
        greeting: 'Hello',
        briefing: null,
      });
      expect(replies()).toEqual([{ type: 'aiCallReply', requestId: 'r1', ok: true, callId: 'ai-call-1' }]);
    });

    it('does not queue an AI call the phone cannot carry, and says what to set up', async () => {
      const id = await pair();
      agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: id }];
      hello = { ...HELLO, canCarrySound: false };
      await aiCall(id);
      expect(replies().pop()).toMatchObject({
        ok: false,
        error: expect.stringContaining('call sound helper') as string,
      });
      hello = { ...HELLO, canControlCalls: false };
      await aiCall(id);
      expect(replies().pop()).toMatchObject({ ok: false, error: expect.stringContaining('phone app') as string });
      expect(queueCall).not.toHaveBeenCalled();
    });

    it('refuses an agent of another phone or business, too many calls, and gives back why the queue said no', async () => {
      const id = await pair();
      agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: 'another-phone' }];
      await aiCall(id);
      expect(replies().pop()).toMatchObject({ ok: false, error: 'This agent does not use this phone' });

      agents[0].simPhoneId = id;
      queueCall.mockRejectedValueOnce(new BadRequestException('This number already has a call queued or in progress'));
      await aiCall(id);
      expect(replies().pop()).toMatchObject({
        ok: false,
        error: 'This number already has a call queued or in progress',
      });

      for (let i = 1; i < AI_CALLS_FROM_PHONE_PER_HOUR; i++) await aiCall(id);
      await aiCall(id);
      expect(JSON.stringify(replies().pop())).toMatch(/"ok":false.*Too many AI calls/);
      expect(queueCall).toHaveBeenCalledTimes(AI_CALLS_FROM_PHONE_PER_HOUR);
    });

    it('remembers the key and logs the phone out when the key stops being valid', async () => {
      const { phoneId, token } = await pairWithKey();
      const stored = await ds.getRepository(SimPhone).findOneByOrFail({ id: phoneId });
      expect(stored.apiKeyId).toBe('k1');
      expect(await service.authenticate(token)).toEqual({ id: phoneId });
      for (const broken of [
        key({ isActive: false }),
        key({ expiresAt: new Date(Date.now() - 1000) }),
        key({ allowedFeatures: ['aiCalling'] }),
        key({ allowedFeatures: ['/leads'] }),
      ]) {
        keys.set('k1', broken);
        expect(await service.authenticate(token)).toBeNull();
      }
      keys.delete('k1');
      expect(await service.authenticate(token)).toBeNull();
    });

    it('hides AI calls from a viewer key or a key without AI Calling, and refuses them on the server too', async () => {
      for (const limited of [{ role: ApiKeyRole.VIEWER }, { allowedFeatures: ['simPhone'] }]) {
        sent = [];
        const { phoneId } = await pairWithKey(limited);
        agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: phoneId }];
        await service.onMessage(phoneId, HELLO);
        expect(sent).toEqual([{ type: 'access', aiCalling: false }]);
        await aiCall(phoneId);
        expect(replies().pop()).toMatchObject({ ok: false, error: 'This key may not start AI calls' });
      }
      expect(queueCall).not.toHaveBeenCalled();
    });

    describe('call lists (plan 030)', () => {
      const CSV = 'Mobile,Name,Business\n9876543210,Ramesh,Hardware shop\n9876500001,Sita,Saree shop';
      const upload = (token: string) =>
        service.uploadListFromPhone(token, 'Shops', { buffer: Buffer.from(CSV), originalname: 'shops.csv' });
      const last = <T>(type: string) => [...sent].reverse().find(m => m.type === type) as T;

      it('saves a file the app uploads with its token, for its own business only', async () => {
        const { token } = await pairWithKey();
        await expect(upload('wrong')).rejects.toThrow('This phone is not paired');
        await expect(upload('')).rejects.toThrow('This phone is not paired');
        expect(await upload(token)).toMatchObject({ added: 2, invalid: 0 });
        expect(last<{ lists: { name: string; total: number }[] }>('lists').lists).toEqual([
          expect.objectContaining({ name: 'Shops', total: 2, counts: { new: 2 } }),
        ]);
        expect(await ds.getRepository(CallList).findOneByOrFail({ name: 'Shops' })).toMatchObject({
          businessId: 'b1',
          source: 'phone',
        });
      });

      it('sends a page of a list, changes a person, and shows nothing of another business', async () => {
        const { phoneId, token } = await pairWithKey();
        await upload(token);
        const listId = (await ds.getRepository(CallList).findOneByOrFail({ name: 'Shops' })).id;
        await service.onMessage(phoneId, { type: 'listContacts', listId, page: 1 });
        const page = last<{ total: number; contacts: { id: string; name: string; company: string }[] }>('listContacts');
        expect(page.total).toBe(2);
        const ramesh = page.contacts.find(c => c.name === 'Ramesh')!;
        expect(ramesh.company).toBe('Hardware shop');
        await service.onMessage(phoneId, {
          type: 'contactUpdate',
          eventId: 'e1',
          listId,
          contactId: ramesh.id,
          status: 'interested',
          notes: 'Wants photos',
        });
        expect(await ds.getRepository(CallListContact).findOneByOrFail({ id: ramesh.id })).toMatchObject({
          status: 'interested',
          notes: 'Wants photos',
        });

        const foreign = await ds.getRepository(CallList).save({ businessId: 'b2', name: 'Theirs' });
        await ds.getRepository(CallListContact).save({ businessId: 'b2', listId: foreign.id, phone: '+919800000000' });
        await service.onMessage(phoneId, { type: 'listContacts', listId: foreign.id, page: 1 });
        expect(last<{ total: number }>('listContacts').total).toBe(0);
      });

      it("AI-calls a list with one of this phone's agents, at most 5 runs an hour", async () => {
        const { phoneId, token } = await pairWithKey();
        await upload(token);
        const listId = (await ds.getRepository(CallList).findOneByOrFail({ name: 'Shops' })).id;
        const run = (agentId = AGENT) =>
          service.onMessage(phoneId, {
            type: 'listCall',
            requestId: 'r1',
            listId,
            agentId,
            consentConfirmed: true,
            only: 'new',
          });
        agents = [{ id: AGENT, name: 'Shops', defaultLanguage: 'gu-IN', greeting: 'x', simPhoneId: 'another-phone' }];
        await run();
        expect(last('listCallReply')).toMatchObject({ ok: false, error: 'This agent does not use this phone' });
        agents[0].simPhoneId = phoneId;
        await run();
        expect(last('listCallReply')).toEqual({
          type: 'listCallReply',
          requestId: 'r1',
          ok: true,
          queued: 2,
          skipped: 0,
        });
        const [, input] = createBatch.mock.calls[0] as [string, { contacts: { briefing?: string }[] }];
        expect(input.contacts[0].briefing).toContain('This person runs:');
        for (let i = 1; i < 5; i++) await run();
        await run();
        expect(last<{ ok: boolean; error: string }>('listCallReply').error).toMatch(/Too many list calls/);
        expect(createBatch).toHaveBeenCalledTimes(5);
      });

      it('names the business of a listed number on the call screen, before any call', async () => {
        const { phoneId, token } = await pairWithKey();
        await upload(token);
        await service.onMessage(phoneId, { type: 'brief', number: '98765 43210' });
        expect(last<{ brief: object }>('brief').brief).toMatchObject({
          name: 'Ramesh',
          company: 'Hardware shop',
          last: null,
          nextStep: null,
        });
      });
    });

    describe('call history', () => {
      const at = Date.UTC(2026, 11, 29, 10);
      const entry = (id: string, more: object = {}) => ({
        id,
        number: '98765 43210',
        direction: 'in' as const,
        outcome: 'answered' as const,
        at,
        seconds: 65,
        ...more,
      });
      const history = (phoneId: string, entries: ReturnType<typeof entry>[]) =>
        service.onMessage(phoneId, { type: 'history', entries });

      it('stores new calls once, skips the ones Artha already has, and says how far it got', async () => {
        const id = await pair();
        const now = jest.spyOn(Date, 'now');
        const later = at + 4 * 60 * 60_000; // the phone's times must lie in the past
        now.mockReturnValue(later);
        await calls().save({
          businessId: 'b1',
          phoneId: id,
          deviceCallId: 'c9',
          direction: 'out',
          number: '+919811111111',
          status: 'ended',
          outcome: 'answered',
          startedAt: new Date(at + 3 * 60 * 60_000 + 30_000),
        });
        await history(id, [
          entry('7'),
          entry('12', { number: '98111 11111', direction: 'out', at: at + 3 * 60 * 60_000 }), // Artha has it
          entry('9', { outcome: 'missed', seconds: 0, name: 'Asha', slot: 1 }),
        ]);
        expect(sent).toContainEqual({ type: 'historyAck', upTo: '12' });
        const stored = await calls().find({ where: { phoneId: id }, order: { deviceCallId: 'ASC' } });
        expect(stored.map(c => c.deviceCallId)).toEqual(['c9', 'log-7', 'log-9']);
        expect(stored[1]).toMatchObject({
          number: NUMBER,
          status: 'ended',
          outcome: 'answered',
          durationSeconds: 65,
          automatic: false,
        });
        expect(stored[1].endedAt!.getTime() - stored[1].startedAt.getTime()).toBe(65_000);
        expect(stored[2]).toMatchObject({ outcome: 'missed', answeredAt: null, contactName: 'Asha', simSlot: 1 });

        now.mockReturnValue(later + 1_000); // too soon: dropped without an answer
        sent = [];
        await history(id, [entry('20')]);
        expect(sent).toEqual([]);

        now.mockReturnValue(later + 10_000); // sent again: nothing twice
        await history(id, [entry('7'), entry('9', { outcome: 'missed', seconds: 0 })]);
        expect(await calls().countBy({ phoneId: id })).toBe(3);
        expect(sent).toEqual([{ type: 'historyAck', upTo: '9' }]);
      });
    });
  });
});
