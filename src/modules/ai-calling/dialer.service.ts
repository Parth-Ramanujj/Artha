import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, Not, Repository } from 'typeorm';
import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { AiCall, AiCallStatus, ACTIVE_CALL_STATUSES } from './entities/ai-call.entity';
import { maskPhones } from './contacts';
import { AiCallBatch, AiCallBatchStatus } from './entities/ai-call-batch.entity';
import { VoiceAgent } from './entities/voice-agent.entity';
import { AiCallingService, PERMITTED_END, PERMITTED_START } from './ai-calling.service';
import { CallRunnerService } from './call-runner.service';
import { CallOutcomeService } from './call-outcome.service';
import { ProviderSettingsService } from './provider-settings.service';
import { TwilioGatherService } from './twilio-gather.service';
import { TwilioClient, parseTwilioStatus, streamTwiml } from './twilio.client';
import { parsePlivoStatus, plivoStreamXml } from './plivo.client';
import { parseExotelStatus } from './exotel.client';
import { TelephonyApiError, type LineName, type StatusUpdate, type TelephonyProvider } from './telephony-types';
import { callLinks, telephonyClient } from './telephony';
import { aiCallingLog } from './ai-calling-log.service';
import { createLogger } from '../../common/services/logger.service';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { BusinessService } from '../business/business.service';

// 15s keeps an idle free-tier instance quiet; queued calls start at most 15s late.
const TICK_MS = 15_000;
// A call still marked active this long after it started belonged to a process that died.
const STALE_ACTIVE_MS = 20 * 60 * 1000;
// A browser test whose microphone link never opened (its token lives 60 s) is abandoned.
const STALE_BROWSER_MS = 2 * 60 * 1000;
const QUEUE_SCAN = 200;
// An unfinished phone call this quiet (no status update) is checked against Twilio.
const RECONCILE_AFTER_MS = 90 * 1000;
// Twilio overloaded or unreachable: try the same call again shortly instead of failing it.
const TRANSIENT_RETRY_MS = 60 * 1000;
// The reply to a dial request got lost: the call may well be ringing, so wait this long to hear about it.
const UNCONFIRMED_MS = 2 * 60 * 1000;
// Twilio refused the account itself (expired trial, wrong token): hold the queue and ask again this often.
const ACCOUNT_RETRY_MS = 5 * 60 * 1000;
// This many calls of one agent refused in a row with the same words: probably not the numbers. Slow down.
const SAME_REFUSAL_LIMIT = 3;
// shortcut: low until a load test shows what one server can carry, then raise AI_CALLING_MAX_CALLS.
const DEFAULT_MAX_CALLS = 5;

/** Twilio codes for our own From number or addresses: wrong for every call, not for this one number. */
const TWILIO_SETUP_CODES = new Set([21205, 21209, 21210, 21212, 21213]);

/** The account or its setup was refused (keys, balance, a feature, the From number), not the number dialled. */
function isAccountRefusal(err: unknown): err is TelephonyApiError {
  return (
    err instanceof TelephonyApiError &&
    ([401, 402, 403].includes(err.status) || (err.code !== undefined && TWILIO_SETUP_CODES.has(err.code)))
  );
}

/** Minutes since local midnight in a time zone. */
export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find(p => p.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

/**
 * The hours in which anyone may be called, whatever the agent's own hours say: 09:00 to 21:00 where the person is
 * (India for +91 numbers, else the agent's time zone).
 */
export function permittedCallTime(phone: string, agentTimezone: string, now: Date): boolean {
  const zone = phone.startsWith('+91') ? 'Asia/Kolkata' : agentTimezone || 'Asia/Kolkata';
  const minutes = localMinutes(now, zone);
  return minutes >= minutesOf(PERMITTED_START) && minutes < minutesOf(PERMITTED_END);
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function withinCallingHours(
  agent: Pick<VoiceAgent, 'callingStart' | 'callingEnd' | 'callingTimezone'>,
  now: Date,
): boolean {
  const minutes = localMinutes(now, agent.callingTimezone || 'Asia/Kolkata');
  const start = minutesOf(agent.callingStart);
  const end = minutesOf(agent.callingEnd);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** For a call the agent answers: the person called the business, not the other way round. */
export const INCOMING_BRIEFING =
  'This person called the business on its own number; you answered the call. Ask what they need and help them. ' +
  'Do not say that you called them.';

/** What the agent says first on a call it answers, when the business wrote nothing of its own. */
export function incomingWelcome(agent: Pick<VoiceAgent, 'companyName' | 'personaName' | 'defaultLanguage'>): string {
  return agent.defaultLanguage === 'hi-IN'
    ? `नमस्ते! ${agent.companyName} में आपका स्वागत है. मैं ${agent.personaName}, बताइए, आपकी क्या मदद करूँ?`
    : `નમસ્તે! ${agent.companyName} માં આપનું સ્વાગત છે. હું ${agent.personaName}, કહો, હું આપની શું મદદ કરું?`;
}

/** Final call states, in the dialer's (Twilio's) words; every phone company's adapter maps onto them. */
const FINAL_STATUS: Record<string, AiCallStatus> = {
  busy: AiCallStatus.BUSY,
  'no-answer': AiCallStatus.NO_ANSWER,
  failed: AiCallStatus.FAILED,
  canceled: AiCallStatus.CANCELED,
};

const LABEL: Record<LineName, string> = { twilio: 'Twilio', plivo: 'Plivo', exotel: 'Exotel', sim: 'Your phone' };
const HANGUP_XML = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';

const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/** The request may have reached the phone company although no answer came back (timeout, dropped connection). */
function mayHaveDialled(err: unknown): boolean {
  if (err instanceof TelephonyApiError) return err.status === 502 || err.status === 504;
  const cause = err instanceof Error ? (err.cause as { code?: string } | undefined) : undefined;
  return !NEVER_SENT.has(cause?.code ?? '');
}

/** Places queued calls through the active phone company and keeps their status in step with its callbacks. */
@Injectable()
export class DialerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('AiCallDialer');
  private timer?: NodeJS.Timeout;
  private ticking = false;
  /** Calls whose TwiML Twilio fetched, i.e. that got past ringing (and a trial account's key press). */
  private readonly connecting = new Set<string>();
  /** When each quiet call was last checked with Twilio, so it is asked at most every 90 s. */
  private readonly reconciled = new Map<string, number>();
  /** Twilio account type (Trial or not) per account SID: each business may bring its own account. */
  private readonly accountTypes = new Map<string, { type: string; checkedAt: number }>();
  /** The phone company refused the account, not one number: nothing is dialled until then, and queued calls say why. */
  /** Per business: its phone company account refused calls; its queue waits, other businesses carry on. */
  private readonly accountBlocks = new Map<string, { until: number; reason: string }>();
  /** Per agent: the latest refusal, how often it came in a row, and until when its list waits because of it. */
  private readonly refusals = new Map<string, { message: string; count: number; until: number }>();

  constructor(
    @InjectRepository(AiCall, 'data') private readonly callRepo: Repository<AiCall>,
    @InjectRepository(AiCallBatch, 'data') private readonly batchRepo: Repository<AiCallBatch>,
    @InjectRepository(VoiceAgent, 'data') private readonly agentRepo: Repository<VoiceAgent>,
    private readonly calling: AiCallingService,
    private readonly runner: CallRunnerService,
    private readonly outcome: CallOutcomeService,
    @Optional() private readonly providers?: ProviderSettingsService,
    @Optional() private readonly gather?: TwilioGatherService,
    @Optional() private readonly limits?: WorkforceLimitsService,
    @Optional() private readonly businesses?: BusinessService,
  ) {}

  onModuleInit(): void {
    void this.recoverStale().catch(err => this.logger.warn(`Stale call recovery failed: ${String(err)}`));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.runner.drain();
  }

  /** Calls left "active" by a previous process can never finish; close them so they stop counting. */
  async recoverStale(now = new Date()): Promise<number> {
    const stale = await this.callRepo.find({ where: { status: In(ACTIVE_CALL_STATUSES) } });
    let closed = 0;
    for (const call of stale) {
      const started = (call.startedAt ?? call.createdAt).getTime();
      const browser = call.channel === 'browser';
      const limit = browser ? STALE_BROWSER_MS : STALE_ACTIVE_MS;
      if (this.runner.isLive(call.id) || now.getTime() - started < limit) continue;
      if (!browser && call.transcript?.length) {
        await this.finishOrphan(call, now, 'The server restarted during the call; the transcript up to then was kept');
        closed++;
        continue;
      }
      await this.callRepo.update(
        { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
        {
          status: AiCallStatus.FAILED,
          error: browser ? 'The browser test call never connected' : 'The call was left unfinished (server restart)',
          endedAt: now,
        },
      );
      this.connecting.delete(call.id);
      this.reconciled.delete(call.id);
      closed++;
    }
    return closed;
  }

  async tick(now = new Date()): Promise<number> {
    if (this.ticking || this.runner.stopping) return 0;
    this.ticking = true;
    try {
      await this.recoverStale(now);
      await this.reconcileWithProviders(now);
      await this.releaseUnconfirmed(now);
      return await this.dialDue(now);
    } catch (err) {
      this.logger.warn(`Dialer tick failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    } finally {
      this.ticking = false;
    }
  }

  /** Stops a call at once, whatever its stage: still queued, ringing or in conversation. */
  async endCall(businessId: string, id: string): Promise<AiCall> {
    const call = await this.calling.getCall(businessId, id);
    if (call.status === AiCallStatus.QUEUED) return this.calling.cancelCall(businessId, id);
    if (!ACTIVE_CALL_STATUSES.includes(call.status)) throw new BadRequestException('This call is already over');
    const note = 'Ended by a team member';
    // A live conversation hangs up its own line.
    if (this.runner.end(id, note)) return this.calling.getCall(businessId, id);
    // Hang up before saving: the summary of a trial call takes a while.
    if (call.providerCallSid) {
      await this.calling
        .hangup(call.telephonyProvider ?? 'twilio', call.providerCallSid)
        .catch(err => this.logger.warn(`Could not hang up call ${id}: ${String(err)}`));
    }
    if (!(await this.gather?.end(id, note))) {
      await this.callRepo.update(
        { id, status: In(ACTIVE_CALL_STATUSES) },
        { status: AiCallStatus.CANCELED, error: note, endedAt: new Date() },
      );
      this.connecting.delete(id);
    }
    return this.calling.getCall(businessId, id);
  }

  /** Cancels a list and ends the calls it has running. */
  async stopBatch(businessId: string, id: string): Promise<AiCallBatch> {
    const batch = await this.calling.setBatchStatus(businessId, id, 'cancel');
    const live = await this.callRepo.find({ where: { businessId, batchId: id, status: In(ACTIVE_CALL_STATUSES) } });
    // One that ends by itself meanwhile is fine.
    await Promise.allSettled(live.map(call => this.endCall(businessId, call.id)));
    return batch;
  }

  /** Queued phone calls that may be dialled: not held back by a paused or cancelled list. */
  private queued(agentId?: string) {
    const qb = this.callRepo
      .createQueryBuilder('c')
      .leftJoin(AiCallBatch, 'b', 'b.id = c.batchId')
      .where('c.status = :queued', { queued: AiCallStatus.QUEUED })
      .andWhere("c.channel = 'phone'")
      .andWhere('(c.batchId IS NULL OR b.status = :running)', { running: AiCallBatchStatus.RUNNING });
    if (agentId) qb.andWhere('c.agentId = :agentId', { agentId });
    return qb;
  }

  private async dialDue(now: Date): Promise<number> {
    // Each agent is scanned on its own, so one agent's backlog never hides another's calls.
    const queued = this.queued().select('c.agentId', 'agentId').distinct(true);
    // A deactivated business's calls stay queued; they go out once it is active again.
    const suspended = (await this.businesses?.suspendedIds()) ?? [];
    if (suspended.length) queued.andWhere('c.businessId NOT IN (:...suspended)', { suspended });
    const agentIds = (await queued.getRawMany<{ agentId: string }>()).map(r => r.agentId);
    if (agentIds.length === 0) {
      await this.completeFinishedBatches();
      return 0;
    }
    const publicUrl = await this.calling.getPublicUrl();
    // Each business may have its own phone company account: one lookup per business per tick.
    const lines = new Map<string, { client: TelephonyProvider | null; missing: string | null }>();
    const lineFor = async (businessId: string) => {
      let line = lines.get(businessId);
      if (!line) {
        const creds = await this.calling.telephonyCredentials(businessId);
        const client = telephonyClient(creds, creds.active);
        const blocked = this.accountBlocks.get(businessId);
        const missing = !client
          ? 'Waiting: no phone company is set up. Save the Plivo, Exotel or Twilio keys in AI Calling setup'
          : !publicUrl
            ? 'Waiting: save the public https address of this server in AI Calling setup, then queued calls start'
            : blocked && blocked.until > now.getTime()
              ? blocked.reason
              : this.runner.engineWait(); // real time: `now` may be a planned moment
        line = { client, missing };
        lines.set(businessId, line);
      }
      return line;
    };

    const active = new Map<string, number>();
    // Only phone calls use a line; browser tests must never hold up real calls.
    for (const row of await this.callRepo.find({
      where: { status: In(ACTIVE_CALL_STATUSES), channel: 'phone' },
      select: { agentId: true },
    })) {
      active.set(row.agentId, (active.get(row.agentId) ?? 0) + 1);
    }

    // The customer with the fewest calls going on is served first, so one long list cannot take every line.
    agentIds.sort((a, b) => (active.get(a) ?? 0) - (active.get(b) ?? 0));

    let dialled = 0;
    for (const agentId of agentIds) {
      // Soonest first: retries scheduled for later sort last, so due calls are always in the window.
      const rows = await this.queued(agentId).orderBy('c.nextAttemptAt', 'ASC').limit(QUEUE_SCAN).getMany();
      const due = rows.filter(c => !c.nextAttemptAt || c.nextAttemptAt.getTime() <= now.getTime());
      if (due.length === 0) continue;
      const agent = await this.agentRepo.findOne({ where: { id: agentId } });
      if (!agent) {
        for (const call of due)
          await this.callRepo.update(
            { id: call.id, status: AiCallStatus.QUEUED },
            { status: AiCallStatus.FAILED, error: 'Calling agent was deleted', endedAt: now },
          );
        continue;
      }
      const { client, missing } = agent.simPhoneId ? await this.simLine(agent) : await lineFor(agent.businessId);
      if (missing || !client) {
        for (const call of due) await this.noteWaiting(call, missing ?? 'Waiting');
        continue;
      }
      if (!withinCallingHours(agent, now)) {
        const reason = `Waiting: outside calling hours (${agent.callingStart}–${agent.callingEnd} ${agent.callingTimezone || 'Asia/Kolkata'})`;
        for (const call of due) await this.noteWaiting(call, reason);
        continue;
      }
      // A hired calling agent waits once its plan ends or its call minutes are used up; renewing or a
      // higher cap from the platform owner lets the queue carry on by itself.
      const blocked = (await this.limits?.allowance(agent.businessId, 'calling', now))?.blocked;
      if (blocked) {
        for (const call of due) await this.noteWaiting(call, `Waiting: ${blocked}`);
        continue;
      }
      dialled += await this.dialForAgent(client, publicUrl ?? '', agent, due, active, now);
    }
    await this.completeFinishedBatches();
    return dialled;
  }

  /** The SIM of the phone this agent calls from. It needs no phone company and no public address. */
  private async simLine(agent: VoiceAgent): Promise<{ client: TelephonyProvider | null; missing: string | null }> {
    const { sim } = this.calling;
    if (!sim || !agent.simPhoneId) return { client: null, missing: 'Waiting: this server has no SIM phones' };
    const reason = await sim.waitingFor(agent.businessId, agent.simPhoneId);
    return {
      client: sim.provider(agent.businessId, agent.simPhoneId, agent.simSlot),
      missing: reason ? `Waiting: ${reason}` : agent.recordingSeconds ? null : this.runner.engineWait(),
    };
  }

  private async dialForAgent(
    client: TelephonyProvider,
    publicUrl: string,
    agent: VoiceAgent,
    due: AiCall[],
    active: Map<string, number>,
    now: Date,
  ): Promise<number> {
    let dialled = 0;
    // A backstop a minute after our own limit. Trial accounts refuse extra dial settings, so they go without.
    const trial = client.name === 'twilio' && (await this.resolveTwilioMode(agent.businessId)) === 'gather';
    const maxSeconds = trial ? undefined : agent.maxCallSeconds + 60;
    const concurrency = client.name === 'sim' ? 1 : agent.concurrency;
    for (const call of due) {
      const blocked = client.name === 'sim' ? undefined : this.accountBlocks.get(agent.businessId);
      if (blocked && blocked.until > now.getTime()) {
        await this.noteWaiting(call, blocked.reason);
        continue;
      }
      if (trial && agent.recordingSeconds) {
        await this.noteWaiting(call, 'Waiting: a Twilio trial account cannot play a recorded voice');
        continue;
      }
      if (!permittedCallTime(call.phone, agent.callingTimezone, now)) {
        await this.noteWaiting(
          call,
          `Waiting: people may only be called between ${PERMITTED_START} and ${PERMITTED_END} their time`,
        );
        continue;
      }
      const refusal = this.refusals.get(agent.id);
      if (refusal && refusal.until > now.getTime()) {
        await this.noteWaiting(call, `Waiting: the last calls were all refused (${refusal.message})`);
        continue;
      }
      if ((active.get(agent.id) ?? 0) >= concurrency) {
        await this.noteWaiting(call, `Waiting: the agent is already on ${concurrency} call(s)`);
        continue;
      }
      const maxCalls = Number(process.env.AI_CALLING_MAX_CALLS) || DEFAULT_MAX_CALLS;
      if ([...active.values()].reduce((sum, n) => sum + n, 0) >= maxCalls) {
        await this.noteWaiting(call, `Waiting: this server is already on ${maxCalls} call(s)`);
        continue;
      }
      if (await this.calling.isDoNotCall(call.businessId, call.phone)) {
        await this.callRepo.update(call.id, { status: AiCallStatus.SKIPPED, error: 'Contact opted out (DND)' });
        continue;
      }

      // Claim the row first so a second tick (or instance) cannot dial the same call.
      const claim = await this.callRepo.update(
        { id: call.id, status: AiCallStatus.QUEUED },
        {
          status: AiCallStatus.DIALING,
          attempts: call.attempts + 1,
          startedAt: now,
          error: null,
          providerCallSid: null,
          telephonyProvider: null,
        },
      );
      if (!claim.affected) continue;
      active.set(agent.id, (active.get(agent.id) ?? 0) + 1);

      const label = LABEL[client.name];
      try {
        const result = await client.createCall({
          to: call.phone,
          links: callLinks(client.name, publicUrl, call.id, this.runner.tokens),
          maxSeconds,
        });
        await this.callRepo.update(call.id, { providerCallSid: result.sid, telephonyProvider: client.name });
        dialled++;
        this.refusals.delete(agent.id);
        this.logger.log(`Dialling ${maskPhones(call.phone)} through ${label} (call ${call.id})`);
        aiCallingLog.info('dialer', `${label} outbound call created for ${call.phone}`, {
          callId: call.id,
          channel: 'phone',
          details: { provider: client.name, sid: result.sid, status: result.status, publicUrl },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (mayHaveDialled(err)) {
          // Dialling again now could ring the same person twice. A provider set without a call id marks the
          // doubt: the call's callbacks settle it, or releaseUnconfirmed() does.
          const note = `${label} did not confirm the call (${message}); waiting to see whether it was placed`;
          await this.callRepo.update(call.id, { telephonyProvider: client.name, error: note });
          this.logger.warn(`Call ${call.id}: ${note}`);
          aiCallingLog.warn('dialer', note, { callId: call.id, channel: 'phone' });
          continue;
        }
        active.set(agent.id, (active.get(agent.id) ?? 1) - 1);
        // Rate limits, provider outages and network timeouts pass; a rejected number does not.
        const transient = !(err instanceof TelephonyApiError) || err.status === 429 || err.status >= 500;
        if (isAccountRefusal(err)) {
          // The account, not this number, was refused: failing every queued call would empty the whole list.
          const reason = `Waiting: ${label} refused the account (${message}). Fix the keys, the phone number or the account in ${label}; queued calls then start by themselves`;
          this.accountBlocks.set(agent.businessId, { until: now.getTime() + ACCOUNT_RETRY_MS, reason });
          await this.callRepo.update(call.id, { status: AiCallStatus.QUEUED, attempts: call.attempts, error: reason });
        } else if (transient) {
          await this.callRepo.update(call.id, {
            status: AiCallStatus.QUEUED,
            attempts: call.attempts,
            nextAttemptAt: new Date(now.getTime() + TRANSIENT_RETRY_MS),
            error: `Waiting: ${label} did not accept the call (${message}); trying again in a minute`,
          });
        } else {
          await this.callRepo.update(call.id, { status: AiCallStatus.FAILED, error: message, endedAt: new Date() });
          const last = this.refusals.get(agent.id);
          const count = last?.message === message ? last.count + 1 : 1;
          const until = count >= SAME_REFUSAL_LIMIT ? now.getTime() + ACCOUNT_RETRY_MS : 0;
          this.refusals.set(agent.id, { message, count, until });
        }
        this.logger.warn(maskPhones(`Could not dial ${call.phone}: ${message}`));
        aiCallingLog.warn('dialer', `Could not dial ${call.phone}: ${message}`, {
          callId: call.id,
          details: { error: maskPhones(message) },
        });
      }
    }
    return dialled;
  }

  /**
   * A call whose conversation outlived its process (restart mid-call): it really happened, so keep it as
   * completed and still analyse it, which creates the lead and WhatsApp follow-up like any other call.
   */
  private async finishOrphan(call: AiCall, now: Date, note: string): Promise<void> {
    const claim = await this.callRepo.update(
      { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
      {
        status: AiCallStatus.COMPLETED,
        endedAt: now,
        durationSeconds: call.answeredAt ? Math.round((now.getTime() - call.answeredAt.getTime()) / 1000) : 0,
        error: note,
      },
    );
    this.connecting.delete(call.id);
    this.reconciled.delete(call.id);
    if (!claim.affected) return;
    const customerSpoke = (call.transcript ?? []).some(t => t.role === 'customer');
    await this.outcome
      .process(call.id, customerSpoke)
      .catch(err => this.logger.warn(`Could not analyse call ${call.id}: ${String(err)}`));
  }

  /**
   * A status callback lost on the way (tunnel hiccup, server restart) would leave a finished call
   * "dialing" and block the agent's line; ask its phone company for the real status of calls that went quiet.
   */
  private async reconcileWithProviders(now: Date): Promise<void> {
    // Cheap query first: resolving the provider keys costs a settings read and decrypts per tick.
    const open = await this.callRepo.find({
      where: { status: In(ACTIVE_CALL_STATUSES), channel: 'phone', providerCallSid: Not(IsNull()) },
    });
    const quiet = open.filter(call => {
      if (this.runner.isLive(call.id) || now.getTime() - call.updatedAt.getTime() < RECONCILE_AFTER_MS) return false;
      return now.getTime() - (this.reconciled.get(call.id) ?? 0) >= RECONCILE_AFTER_MS;
    });
    if (!quiet.length) return;
    const credsByBusiness = new Map<string, Awaited<ReturnType<AiCallingService['telephonyCredentials']>>>();
    for (const call of quiet) {
      let creds = credsByBusiness.get(call.businessId);
      if (!creds) {
        creds = await this.calling.telephonyCredentials(call.businessId);
        credsByBusiness.set(call.businessId, creds);
      }
      // Calls from before Plivo and Exotel have no provider stored; they were all Twilio.
      const line = call.telephonyProvider ?? 'twilio';
      const client =
        line === 'sim' ? this.calling.sim?.provider(call.businessId, '', null) : telephonyClient(creds, line);
      if (!client) continue;
      this.reconciled.set(call.id, now.getTime());
      try {
        const remote = await client.getCall(call.providerCallSid!);
        if (remote.status === 'completed' || FINAL_STATUS[remote.status]) {
          this.reconciled.delete(call.id);
          await this.applyStatus(call, { status: remote.status, duration: remote.duration });
        }
      } catch (err) {
        this.logger.warn(
          `Could not check call ${call.id} with ${LABEL[client.name]}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /** Dial requests whose reply was lost and that nothing was heard of since: try again, as often as the agent allows. */
  private async releaseUnconfirmed(now: Date): Promise<void> {
    const silent = await this.callRepo.find({
      where: {
        status: AiCallStatus.DIALING,
        channel: 'phone',
        providerCallSid: IsNull(),
        telephonyProvider: Not(IsNull()),
        startedAt: LessThanOrEqual(new Date(now.getTime() - UNCONFIRMED_MS)),
      },
    });
    for (const call of silent) {
      if (this.runner.isLive(call.id)) continue;
      const agent = await this.agentRepo.findOne({ where: { id: call.agentId } });
      const again = agent && call.attempts < agent.maxAttempts;
      await this.callRepo.update(
        { id: call.id, status: AiCallStatus.DIALING, providerCallSid: IsNull() },
        again
          ? { status: AiCallStatus.QUEUED, nextAttemptAt: now, error: 'The phone company never confirmed the call' }
          : { status: AiCallStatus.FAILED, endedAt: now, error: 'The phone company never confirmed the call' },
      );
    }
  }

  /** Shows on the queued call why it has not been dialled yet; cleared when it is dialled. */
  private async noteWaiting(call: AiCall, reason: string): Promise<void> {
    if (call.error === reason) return;
    await this.callRepo.update({ id: call.id, status: AiCallStatus.QUEUED }, { error: reason });
  }

  /** Gather on Twilio Trial accounts (or when chosen), Stream otherwise. Cached; never throws. */
  async resolveTwilioMode(businessId: string | null = null): Promise<'stream' | 'gather'> {
    if (!this.gather) return 'stream';
    const cfg = this.providers ? await this.providers.config(businessId).catch(() => null) : null;
    if (cfg?.twilioMode === 'gather') return 'gather';
    if (cfg?.twilioMode === 'stream') return 'stream';
    const twilio = await this.calling.twilioConfig(businessId).catch(() => null);
    if (!twilio) return 'stream';
    const now = Date.now();
    const cached = this.accountTypes.get(twilio.accountSid);
    if (cached && now - cached.checkedAt < 5 * 60 * 1000) {
      return cached.type === 'Trial' ? 'gather' : 'stream';
    }
    try {
      // One quick lookup: Twilio is waiting for the TwiML and gives up after 15 s.
      const type = await new TwilioClient(twilio).accountType();
      this.accountTypes.set(twilio.accountSid, { type, checkedAt: now });
      return type === 'Trial' ? 'gather' : 'stream';
    } catch {
      // Twilio's API did not answer: what the account was a while ago beats a guess.
      return cached?.type === 'Trial' ? 'gather' : 'stream';
    }
  }

  /**
   * Instructions for an answered call (the request is already checked): connects the call to our media
   * stream with a fresh token (or Speech Gather on a Twilio Trial), or hangs up a call we no longer want.
   * `providerCallSid` is Plivo's CallUUID: its dial request only returned a request id.
   */
  async answerXml(
    name: 'twilio' | 'plivo',
    callId: string | undefined,
    providerCallSid?: string,
    answeredBy = '',
  ): Promise<string> {
    const call = callId ? await this.callRepo.findOne({ where: { id: callId } }) : null;
    const publicUrl = await this.calling.getPublicUrl();
    const provider = call?.telephonyProvider ?? 'twilio';
    if (
      !call ||
      !publicUrl ||
      call.channel !== 'phone' ||
      provider !== name ||
      !ACTIVE_CALL_STATUSES.includes(call.status)
    ) {
      return HANGUP_XML;
    }
    if (/^(machine|fax)/.test(answeredBy)) {
      await this.applyStatus(call, { status: 'no-answer', duration: 0, error: 'An answering machine picked up' });
      return HANGUP_XML;
    }
    if (providerCallSid && providerCallSid !== call.providerCallSid) {
      await this.callRepo.update(call.id, { providerCallSid });
    }
    if (name === 'twilio' && (await this.resolveTwilioMode(call.businessId)) === 'gather' && this.gather) {
      return this.gather.startCall(call, publicUrl);
    }
    this.connecting.add(call.id);
    this.logger.log(`Connecting answered call ${call.id} to the AI agent`);
    const links = callLinks(name, publicUrl, call.id, this.runner.tokens);
    aiCallingLog.info(
      'dialer',
      `${LABEL[name]} fetched the call instructions -> streaming to ${links.streamUrl.split('?')[0]}`,
      {
        callId: call.id,
        channel: 'phone',
      },
    );
    if (name === 'plivo') return plivoStreamXml(links.streamUrl);
    // Twilio reports stream start, stop and errors (e.g. it could not reach the websocket) here.
    const streamStatus = `${publicUrl}/api/ai-calling/twilio/stream-status?callId=${encodeURIComponent(call.id)}&key=${this.runner.tokens.callKey(call.id)}`;
    return streamTwiml(links.streamUrl, { token: this.runner.tokens.issue(call.id), callId: call.id }, streamStatus);
  }

  /** A Twilio stream error is the real reason a call never reached the AI; keep it on the call and log it. */
  async onStreamEvent(callId: string | undefined, event: string, error?: string): Promise<void> {
    if (!callId) return;
    if (event === 'stream-error') {
      const msg = `Twilio could not open the audio stream: ${error ?? 'unknown error'}`;
      aiCallingLog.error('media', msg, { callId, channel: 'phone', details: { event, error } });
      await this.callRepo.update(callId, { error: msg });
      return;
    }
    aiCallingLog.info('media', `Twilio stream event: ${event}`, {
      callId,
      channel: 'phone',
      details: { event, ...(error ? { error } : {}) },
    });
  }

  /** Twilio status callback (already signature-checked); Twilio's callback only names the call by its CallSid. */
  /** `businessId`: whose Twilio token signed the callback (null = the platform's); limits the number fallback. */
  async onTwilioStatus(params: Record<string, string>, businessId?: string | null): Promise<void> {
    const update = parseTwilioStatus(params);
    if (!update.sid) return;
    let call = await this.callRepo.findOne({ where: { providerCallSid: update.sid } });
    if (!call && params.To) {
      // The reply to this dial request was lost, so its id is news to us; the number says which call it is.
      call = await this.callRepo.findOne({
        where: {
          phone: params.To,
          status: AiCallStatus.DIALING,
          providerCallSid: IsNull(),
          telephonyProvider: 'twilio',
          ...(businessId ? { businessId } : {}),
        },
        order: { startedAt: 'DESC' },
      });
      if (call) {
        await this.callRepo.update(call.id, { providerCallSid: update.sid, error: null });
        call.providerCallSid = update.sid;
        call.error = null;
      }
    }
    if (call) await this.applyStatus(call, update);
  }

  /** Plivo or Exotel status callback for one of our calls (its URL key already checked). */
  async onProviderStatus(name: 'plivo' | 'exotel', callId: string, body: Record<string, unknown>): Promise<void> {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call || call.telephonyProvider !== name) return;
    const update = name === 'plivo' ? parsePlivoStatus(body) : parseExotelStatus(body);
    if (!update.status) return;
    if (name === 'plivo' && typeof body.HangupCauseName === 'string') {
      // The only place that says who ended the call: a completed call keeps no error of its own.
      aiCallingLog.info('dialer', `Plivo ended the call: ${body.HangupCauseName}`, {
        callId: call.id,
        channel: 'phone',
        details: {
          status: update.status,
          code: body.HangupCauseCode,
          source: body.HangupSource,
          seconds: update.duration,
        },
      });
    }
    if (update.sid && update.sid !== call.providerCallSid && ACTIVE_CALL_STATUSES.includes(call.status)) {
      await this.callRepo.update(call.id, { providerCallSid: update.sid });
      call.providerCallSid = update.sid;
    }
    await this.applyStatus(call, update);
  }

  /** What a paired phone reported about the call with this id of the SIM phone module. */
  /**
   * A call ringing on a paired phone that `agent` answers: its record, as a call already ringing on the SIM line, and
   * the path the phone sends the call's sound to. Throws a unique-constraint error when this number already has an
   * open AI call.
   */
  async answerOnSim(input: {
    agent: VoiceAgent;
    simCallId: string;
    phone: string;
    contactName: string | null;
  }): Promise<{ callId: string; streamUrl: string }> {
    const { agent } = input;
    const call = await this.callRepo.save(
      this.callRepo.create({
        businessId: agent.businessId,
        agentId: agent.id,
        phone: input.phone,
        contactName: input.contactName,
        channel: 'phone',
        status: AiCallStatus.RINGING,
        attempts: 1,
        telephonyProvider: 'sim',
        providerCallSid: input.simCallId,
        startedAt: new Date(),
        greeting: agent.incomingGreeting?.trim() || incomingWelcome(agent),
        briefing: INCOMING_BRIEFING,
      }),
    );
    return { callId: call.id, streamUrl: callLinks('sim', '', call.id, this.runner.tokens).streamUrl };
  }

  async onSimStatus(sid: string, update: StatusUpdate): Promise<void> {
    const call = await this.callRepo.findOne({ where: { providerCallSid: sid, telephonyProvider: 'sim' } });
    if (call) await this.applyStatus(call, update);
  }

  /** Moves a call on from a phone company's status, in the dialer's (Twilio's) vocabulary. */
  private async applyStatus(call: AiCall, update: StatusUpdate): Promise<void> {
    const { status } = update;
    const provider = call.telephonyProvider ?? 'twilio';
    // Finished on the provider's side: nothing left to reconcile for this call.
    if (status === 'completed' || FINAL_STATUS[status]) this.reconciled.delete(call.id);

    if (status === 'ringing' && call.status === AiCallStatus.DIALING) {
      await this.callRepo.update({ id: call.id, status: AiCallStatus.DIALING }, { status: AiCallStatus.RINGING });
      return;
    }
    // A live conversation saves its own result; a finished call keeps the result it has.
    if (this.runner.isLive(call.id) || !ACTIVE_CALL_STATUSES.includes(call.status)) {
      if (status === 'completed' || FINAL_STATUS[status]) this.connecting.delete(call.id);
      return;
    }
    if (status === 'completed') {
      if (provider === 'twilio' && this.gather?.hasActiveCall(call.id)) {
        this.connecting.delete(call.id);
        await this.gather.onTwilioCompleted(call.id, update.duration);
        return;
      }
      const reached = this.connecting.delete(call.id);
      if (call.transcript?.length) {
        await this.finishOrphan(
          call,
          new Date(),
          'The server restarted during the call; the transcript up to then was kept',
        );
        return;
      }
      const providerError =
        call.error ?? update.error ?? (provider === 'twilio' ? await this.twilioNotice(call) : null);
      const trialHint =
        provider === 'twilio' ? " On a Twilio trial account, press any key after Twilio's message." : '';
      await this.callRepo.update(
        { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
        {
          status: AiCallStatus.COMPLETED,
          endedAt: new Date(),
          durationSeconds: update.duration,
          // Preserve any concrete stream/startup or provider error before the generic explanation.
          error:
            providerError ||
            (reached
              ? `The call was answered but the audio stream to the AI never opened.${trialHint}`
              : `The call ended before it reached the AI.${trialHint}`),
        },
      );
      return;
    }
    const final = FINAL_STATUS[status];
    if (!final) return;
    // Not connected any more; a retry starts a new attempt tracked from scratch.
    this.connecting.delete(call.id);

    const agent = await this.agentRepo.findOne({ where: { id: call.agentId } });
    const batch = call.batchId ? await this.batchRepo.findOne({ where: { id: call.batchId } }) : null;
    if (batch?.status === AiCallBatchStatus.CANCELED) {
      await this.callRepo.update(
        { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
        { status: AiCallStatus.CANCELED, endedAt: new Date(), error: 'List cancelled' },
      );
      return;
    }
    const retry =
      (final === AiCallStatus.NO_ANSWER || final === AiCallStatus.BUSY) && agent && call.attempts < agent.maxAttempts;
    if (retry) {
      await this.callRepo.update(
        { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
        {
          status: AiCallStatus.QUEUED,
          nextAttemptAt: new Date(Date.now() + agent.retryAfterMinutes * 60 * 1000),
          error: final === AiCallStatus.BUSY ? 'Busy — will retry' : `${update.error ?? 'No answer'} — will retry`,
          providerCallSid: null,
        },
      );
    } else {
      await this.callRepo.update(
        { id: call.id, status: In(ACTIVE_CALL_STATUSES) },
        {
          status: final,
          endedAt: new Date(),
          error:
            update.error || (final === AiCallStatus.FAILED ? `${LABEL[provider]} could not connect the call` : null),
        },
      );
    }
  }

  /** Twilio's Debugger note for a call that ended without reaching the AI, if it recorded one. */
  private async twilioNotice(call: AiCall): Promise<string | null> {
    const twilio = await this.calling.twilioConfig(call.businessId);
    if (!twilio || !call.providerCallSid) return null;
    const notes = await new TwilioClient(twilio).getCallNotifications(call.providerCallSid);
    if (!notes.length) return null;
    const first = notes[0];
    const codeLabel = first.errorCode ? `Twilio error ${first.errorCode}` : 'Twilio notification';
    const message = `${codeLabel}: ${first.messageText || 'Call notification reported by Twilio'}`;
    aiCallingLog.error('dialer', message, {
      callId: call.id,
      channel: 'phone',
      details: { callSid: call.providerCallSid, notifications: notes },
    });
    return message;
  }

  private async completeFinishedBatches(): Promise<void> {
    const running = await this.batchRepo.find({ where: { status: AiCallBatchStatus.RUNNING } });
    for (const batch of running) {
      const open = await this.callRepo.count({
        where: { batchId: batch.id, status: In([AiCallStatus.QUEUED, ...ACTIVE_CALL_STATUSES]) },
      });
      if (open === 0) await this.batchRepo.update(batch.id, { status: AiCallBatchStatus.COMPLETED });
    }
  }
}
