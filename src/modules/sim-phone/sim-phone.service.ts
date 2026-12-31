import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import * as qrcode from 'qrcode';
import {
  Between,
  EntityManager,
  FindOptionsSelect,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThan,
  Not,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { WalletService } from '../wallet/wallet.service';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { CallListsService, listStatusOf } from '../ai-calling/call-lists.service';
import { CallListContact } from '../ai-calling/entities/call-list-contact.entity';
import { dashboardStart, type DashboardDays } from '../ai-calling/call-dashboard';
import { chatIdFor, toE164 } from '../ai-calling/contacts';
import { DialerService, INCOMING_BRIEFING, withinCallingHours } from '../ai-calling/dialer.service';
import { AiCall, AiCallOutcome, POSITIVE_OUTCOMES } from '../ai-calling/entities/ai-call.entity';
import type { VoiceAgent } from '../ai-calling/entities/voice-agent.entity';
import {
  TelephonyApiError,
  type SimLine,
  type StatusUpdate,
  type TelephonyProvider,
} from '../ai-calling/telephony-types';
import { hashApiKey } from '../auth/api-key-hash';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { canUseFeature, pagesOf, pagesReachRoute, type FeatureId } from '../auth/features';
import { Contact } from '../conversation/entities/contact.entity';
import { LeadClassifiedBy, LeadInterest, LeadTemperature } from '../workflow/entities/lead.entity';
import { LeadService } from '../workflow/lead.service';
import { DeviceGatewayService, type DeviceHandler } from './device-gateway.service';
import {
  AUDIO_ROUTES,
  DEVICE_SOCKET_PATH,
  type AudioRoute,
  type CallAction,
  type DeviceAiCall,
  type DeviceCallNote,
  type DeviceContactUpdate,
  type DeviceListCall,
  type DeviceListContacts,
  type DeviceCallEvent,
  type DeviceHistory,
  type DeviceHello,
  type DeviceMessage,
  type DeviceRefusal,
  type DeviceSmsEvent,
  type PhoneAgent,
  type PhoneAiCall,
  type PhoneBrief,
  type PhoneList,
  type PhoneListContact,
} from './device-protocol';
import type {
  DialDto,
  ListSimCallsDto,
  ListSimMessagesDto,
  PairPhoneDto,
  SaveReplyDto,
  SendSimSmsDto,
} from './dto/sim-phone.dto';
import { SimCall, type SimCallOutcome, type SimCallStatus } from './entities/sim-call.entity';
import { SimMessage } from './entities/sim-message.entity';
import { SimPhone } from './entities/sim-phone.entity';

export const MAX_PHONES = 10;
const PAIR_CODE_MS = 10 * 60_000;
// Without I, L, O, 0 and 1, which people mistype.
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
const DIAL_WAIT_MS = 20_000;
const SMS_WAIT_MS = 60_000;
const HOUR_MS = 60 * 60_000;
/** What the privacy policy promises; SIM_PHONE_RETENTION_DAYS changes it, 0 keeps everything. */
const DEFAULT_RETENTION_DAYS = 180;
/** A paired phone is paid for this many days at a time (plan 024). */
const FEE_DAYS = 30;
const FEE_DUE = "This phone's monthly fee is due. Recharge the wallet and try again.";
/** Keeps a SIM from sending in bulk, which gets it blocked. */
export const SMS_PER_HOUR = 20;
export const SMS_PER_DAY = 100;
/** Calls Artha itself makes from one phone in 24 hours. Many calls in a day get a SIM reported and blocked. */
const automaticCallsPerDay = () => Number(process.env.SIM_CALLS_PER_DAY) || 100;
const PAUSE_BETWEEN_CALLS_MS = 20_000;
const IS_POSITIVE = 'COALESCE(r.reply, a.outcome) IN (:...positive)';
/** AI calls one phone may start itself in an hour: a lost phone cannot run up costs or annoy many people. */
export const AI_CALLS_FROM_PHONE_PER_HOUR = 20;
/** "AI call this list" from one phone, an hour. */
export const LIST_RUNS_FROM_PHONE_PER_HOUR = 5;
/** Lists and people a phone gets at once. */
const PHONE_LISTS = 50;
const PHONE_LIST_PAGE = 50;
/** How many AI calls the phone's AI tab lists. */
const PHONE_AI_CALLS = 30;
// The list never shows conversations, which are long; the detail message has them.
const AI_CALL_LIST_FIELDS: FindOptionsSelect<AiCall> = {
  id: true,
  phone: true,
  contactName: true,
  createdAt: true,
  durationSeconds: true,
  briefing: true,
  status: true,
  outcome: true,
  leadTemperature: true,
  isVerifiedLead: true,
  leadId: true,
  summary: true,
  extracted: true,
};

export function phoneAiCall(c: AiCall): PhoneAiCall {
  const x = c.extracted ?? {};
  return {
    id: c.id,
    number: c.phone,
    name: c.contactName,
    at: c.createdAt.getTime(),
    seconds: c.durationSeconds ?? 0,
    incoming: c.briefing === INCOMING_BRIEFING,
    status: c.status,
    outcome: c.outcome,
    temperature: c.leadTemperature,
    score: typeof x.score === 'number' ? x.score : null,
    lead: c.isVerifiedLead || !!c.leadId,
    summary: c.summary,
    nextStep: x.nextStep ?? null,
    need: x.need ?? null,
    callbackTime: x.callbackTime ?? null,
  };
}
/** A call of the phone's history this close to one Artha already has, with the same number, is that call. */
const SAME_CALL_MS = 90_000;
const HISTORY_GAP_MS = 2_000;

/** What a phone may do, by the key it was paired with. */
type Access = { simPhone: boolean; aiCalling: boolean };
const FULL_ACCESS: Access = { simPhone: true, aiCalling: true };

/** How far a call has come; an event that says less than what is known is an old one. */
const PROGRESS: Record<SimCallStatus, number> = {
  requested: 0,
  dialing: 1,
  ringing: 1,
  active: 2,
  holding: 2,
  ended: 3,
};

/** E.164 for a number that can be called: what `toE164` reads, and Indian landlines (079 2345 6789). */
export function dialable(raw: string): string | null {
  const mobile = toE164(raw);
  if (mobile) return mobile;
  const landline = /^(?:\+?91|0)([1-8]\d{9})$/.exec(raw.replace(/[\s\-().]/g, ''));
  return landline ? `+91${landline[1]}` : null;
}

/** A time that still makes no sense, such as after the phone's clock was changed, is replaced by ours. */
function plausible(at: number, now: Date): Date {
  const ahead = at - now.getTime();
  return ahead > 5 * 60_000 || ahead < -7 * 24 * HOUR_MS ? now : new Date(at);
}

function outcomeOf(call: SimCall, reason: DeviceCallEvent['endReason']): SimCallOutcome {
  if (call.answeredAt) return 'answered';
  if (reason === 'rejected' || reason === 'busy') return reason;
  if (reason === 'error') return 'failed';
  return call.direction === 'in' ? 'missed' : 'no_answer';
}

/** A SIM call's result in the AI dialer's words. Someone who presses "reject" is busy: they may be tried again. */
const DIALER_STATUS: Record<SimCallOutcome, string> = {
  answered: 'completed',
  rejected: 'busy',
  busy: 'busy',
  no_answer: 'no-answer',
  missed: 'no-answer',
  failed: 'failed',
};

/** Starts the error of a ringing call the agent was set to answer and did not. */
const NO_ANSWER = 'The AI did not answer:';

function dialerStatus(call: SimCall): StatusUpdate {
  const status = call.outcome ? DIALER_STATUS[call.outcome] : call.status === 'requested' ? 'queued' : 'ringing';
  return { status, duration: call.durationSeconds, error: call.error ?? undefined };
}

/**
 * Calls and SMS through a business's own Android phones, also as a phone line for AI Calling. A person's call keeps
 * its sound on the phone; on a call of AI Calling the app sends it to the server (see `sound` in device-protocol).
 */
@Injectable()
export class SimPhoneService implements DeviceHandler, SimLine, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('SimPhone');
  /** shortcut: pairing codes live in memory, so a restart drops them; keep them in the database for a second instance. */
  private readonly codes = new Map<string, { businessId: string; apiKeyId: string | null; expiresAt: number }>();
  /** Commands the phone has not reacted to yet, by call or message id. */
  private readonly waiting = new Map<string, NodeJS.Timeout>();
  /** Phones a call is being started on, so two requests at once cannot both dial. */
  private readonly dialing = new Set<string>();
  /** Shown while a call lasts, never stored. */
  private readonly sound = new Map<string, { muted: boolean; route: AudioRoute | null }>();
  /** How many ms each phone's clock is ahead of ours. */
  private readonly clockAhead = new Map<string, number>();
  /** When each phone started AI calls itself, in the last hour. */
  private readonly aiCallsFromPhone = new Map<string, number[]>();
  private readonly listRunsFromPhone = new Map<string, number[]>();
  /** When each phone last sent part of its call history. */
  private readonly lastHistory = new Map<string, number>();
  private hourly?: NodeJS.Timeout;
  /** Calls an agent answers if nobody picks them up first, by call id. */
  private readonly answerLater = new Map<string, NodeJS.Timeout>();
  /** Phones whose business was told this period's fee could not be paid. */
  private readonly feeNoticeSent = new Set<string>();

  constructor(
    @InjectRepository(SimPhone, 'data') private readonly phones: Repository<SimPhone>,
    @InjectRepository(SimCall, 'data') private readonly calls: Repository<SimCall>,
    @InjectRepository(SimMessage, 'data') private readonly messages: Repository<SimMessage>,
    @InjectRepository(Contact, 'data') private readonly contacts: Repository<Contact>,
    private readonly gateway: DeviceGatewayService,
    private readonly aiCalling: AiCallingService,
    private readonly dialer: DialerService,
    private readonly leads: LeadService,
    // Optional only for tests that build the service by hand; Nest always gives it.
    @InjectRepository(ApiKey, 'main') private readonly keys?: Repository<ApiKey>,
    @Optional() private readonly wallet?: WalletService,
    @Optional() private readonly lists?: CallListsService,
  ) {}

  onModuleInit(): void {
    this.gateway.handler = this;
    this.aiCalling.sim = this;
    this.hourly = setInterval(() => void this.everyHour(), HOUR_MS);
    this.hourly.unref();
  }

  private async everyHour(): Promise<void> {
    await this.renewDue().catch(err => this.logger.warn(`Renewing SIM phone fees failed: ${String(err)}`));
    await this.deleteOld().catch(err => this.logger.warn(`Deleting old SIM data failed: ${String(err)}`));
  }

  // ── monthly fee (plan 024) ──

  /**
   * Pays the next 30 days of a phone from its business's wallet, with `insert` (a new phone's row) in the same
   * transaction. Free, and always true, without a fee or for a business that does not pay through the wallet.
   */
  private async payMonth(
    phone: SimPhone,
    insert?: (em: EntityManager) => Promise<unknown>,
    throwIfUnpaid = false,
  ): Promise<boolean> {
    const now = Date.now();
    const start = new Date(Math.max(phone.paidUntil?.getTime() ?? now, now));
    const until = new Date(start.getTime() + FEE_DAYS * 24 * HOUR_MS);
    const paid = async (em: EntityManager) => {
      await insert?.(em);
      await em.update(SimPhone, { id: phone.id }, { paidUntil: until });
    };
    const fee = (await this.wallet?.simPhoneMonthPaise()) ?? 0;
    if (!this.wallet || fee <= 0 || !(await this.wallet.paysByWallet(phone.businessId))) {
      await this.phones.manager.transaction(paid);
      phone.paidUntil = until;
      return true;
    }
    const reference = `sim-month:${phone.id}:${start.toISOString().slice(0, 10)}`;
    try {
      await this.wallet.spend(phone.businessId, fee, `SIM phone ${phone.name}, 30 days`, reference, paid);
      phone.paidUntil = until;
      return true;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        // Another run charged this very period at the same moment: it is paid.
        phone.paidUntil = until;
        return true;
      }
      if (throwIfUnpaid || !(err instanceof BadRequestException)) throw err;
      return false;
    }
  }

  /** Throws when the phone's 30 days are over and its wallet cannot pay the next ones. */
  private async assertPaid(phone: SimPhone): Promise<void> {
    if (phone.paidUntil === null) {
      // Paired before there were fees: one free period, then it pays like any other phone.
      const until = new Date(Date.now() + FEE_DAYS * 24 * HOUR_MS);
      await this.phones.update({ id: phone.id, paidUntil: IsNull() }, { paidUntil: until });
      phone.paidUntil = until;
      return;
    }
    if (phone.paidUntil.getTime() > Date.now()) return;
    if (!(await this.payMonth(phone))) throw new BadRequestException(FEE_DUE);
  }

  /** Every hour: pays the phones whose 30 days are over, and tells a business once when it cannot. */
  async renewDue(): Promise<number> {
    const due = await this.phones.find({
      where: { paidUntil: LessThanOrEqual(new Date()) },
      order: { paidUntil: 'ASC' },
      take: 200,
    });
    let paid = 0;
    for (const phone of due) {
      const notice = `${phone.id}:${phone.paidUntil?.toISOString()}`;
      try {
        if (await this.payMonth(phone)) {
          paid++;
          continue;
        }
      } catch (err) {
        this.logger.warn(`Could not renew phone ${phone.id}: ${String(err)}`);
        continue;
      }
      if (this.feeNoticeSent.has(notice)) continue;
      this.feeNoticeSent.add(notice);
      await this.wallet?.notify(
        phone.businessId,
        'SIM phone fee due',
        `${phone.name} stops calling and sending SMS until the wallet is recharged.`,
      );
    }
    return paid;
  }

  /** Deletes ended calls and finished SMS older than SIM_PHONE_RETENTION_DAYS (default 180; 0 keeps them). */
  async deleteOld(): Promise<number> {
    const set = process.env.SIM_PHONE_RETENTION_DAYS?.trim();
    const days = set ? Number(set) : DEFAULT_RETENTION_DAYS;
    if (!(days > 0)) return 0;
    const before = LessThan(new Date(Date.now() - days * 24 * HOUR_MS));
    const calls = await this.calls.delete({ status: 'ended', createdAt: before });
    const sms = await this.messages.delete({ status: Not('requested'), createdAt: before });
    return (calls.affected ?? 0) + (sms.affected ?? 0);
  }

  /** A restart loses the timers of commands on their way, so their rows would wait for ever. */
  async onApplicationBootstrap(): Promise<void> {
    const error = 'The server restarted';
    await this.calls.update(
      { status: 'requested' },
      { status: 'ended', outcome: 'failed', error, endedAt: new Date() },
    );
    await this.messages.update({ status: 'requested' }, { status: 'failed', error });
  }

  onModuleDestroy(): void {
    clearInterval(this.hourly);
    for (const timer of this.answerLater.values()) clearTimeout(timer);
    this.answerLater.clear();
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  // ── pairing ──

  async createPairCode(
    businessId: string,
    server?: string,
    apiKeyId: string | null = null,
  ): Promise<{ code: string; expiresAt: Date; qr?: string; appUrl?: string; appQr?: string }> {
    await this.assertRoom(businessId);
    for (const [code, pending] of this.codes) {
      if (pending.businessId === businessId || pending.expiresAt < Date.now()) this.codes.delete(code);
    }
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    const expiresAt = Date.now() + PAIR_CODE_MS;
    this.codes.set(code, { businessId, apiKeyId, expiresAt });
    const link = server && `artha-sim://pair?${new URLSearchParams({ server, code }).toString()}`;
    // The APK is not in git, so the server cannot serve it; it lives in a GitHub Release (plan 023).
    const appUrl = process.env.SIM_APP_URL?.trim() || undefined;
    return {
      code,
      expiresAt: new Date(expiresAt),
      qr: link ? await qrcode.toDataURL(link, { width: 240 }) : undefined,
      appUrl,
      appQr: appUrl ? await qrcode.toDataURL(appUrl, { width: 240 }) : undefined,
    };
  }

  /** The phone's side: a code from the dashboard becomes the token it logs in with from now on. */
  async pair(input: PairPhoneDto): Promise<{ phoneId: string; token: string; socketPath: string }> {
    const code = input.code.toUpperCase().replace(/[\s-]/g, '');
    const pending = this.codes.get(code);
    this.codes.delete(code);
    if (!pending || pending.expiresAt < Date.now()) {
      throw new ForbiddenException('This code is wrong or has expired');
    }
    await this.assertRoom(pending.businessId);
    const token = `owp_${randomBytes(32).toString('hex')}`;
    const phone = this.phones.create({
      id: randomUUID(),
      paidUntil: null,
      businessId: pending.businessId,
      name: input.name.trim(),
      model: input.model ?? null,
      androidVersion: input.androidVersion ?? null,
      appVersion: input.appVersion ?? null,
      sims: [],
      tokenHash: this.hash(token),
      apiKeyId: pending.apiKeyId,
    });
    // The first 30 days are paid as the phone is added: both happen, or neither.
    await this.payMonth(phone, em => em.insert(SimPhone, phone), true);
    this.logger.log(`Phone ${phone.id} paired with business ${phone.businessId}`);
    return { phoneId: phone.id, token, socketPath: DEVICE_SOCKET_PATH };
  }

  async authenticate(token: string): Promise<{ id: string } | null> {
    const phone = await this.phones.findOne({
      where: { tokenHash: this.hash(token) },
      select: { id: true, apiKeyId: true },
    });
    if (!phone || !(await this.access(phone.apiKeyId)).simPhone) return null;
    await this.phones.update({ id: phone.id }, { lastSeenAt: new Date() });
    return { id: phone.id };
  }

  /** The same rules ApiKeyGuard applies to the key on these routes, so the app can do what the key can do. */
  private async access(apiKeyId: string | null): Promise<Access> {
    if (!apiKeyId) return FULL_ACCESS;
    const key = await this.keys?.findOneBy({ id: apiKeyId });
    if (!key?.isActive || (key.expiresAt && key.expiresAt.getTime() < Date.now())) {
      return { simPhone: false, aiCalling: false };
    }
    const reaches = (feature: FeatureId, method: string, route: string) => {
      const pages = pagesOf(key.allowedFeatures);
      return pages
        ? !!key.businessId && pagesReachRoute(pages, method, route)
        : canUseFeature(key.allowedFeatures ?? null, feature);
    };
    return {
      simPhone: reaches('simPhone', 'POST', 'sim-phone/pair-codes'),
      aiCalling: key.role !== ApiKeyRole.VIEWER && reaches('aiCalling', 'POST', 'ai-calling/calls'),
    };
  }

  async renamePhone(businessId: string, id: string, name: string): Promise<SimPhone> {
    const phone = await this.phone(businessId, id);
    phone.name = name.trim();
    await this.phones.update({ id }, { name: phone.name });
    return phone;
  }

  async removePhone(businessId: string, id: string): Promise<void> {
    await this.phone(businessId, id);
    await this.phones.delete({ id, businessId });
    await this.calls.update(
      { phoneId: id, status: Not('ended') },
      { status: 'ended', outcome: 'failed', error: 'The phone was removed', endedAt: new Date() },
    );
    this.gateway.disconnect(id);
    this.clockAhead.delete(id);
  }

  /** What the page shows right now: the phones, and the calls going on. */
  async live(businessId: string) {
    const [phones, calls] = await Promise.all([
      this.phones.find({ where: { businessId }, order: { createdAt: 'ASC' } }),
      this.calls.find({ where: { businessId, status: Not('ended') }, order: { createdAt: 'DESC' }, take: 50 }),
    ]);
    return {
      phones: phones.map(p => {
        const hello = this.gateway.hello(p.id);
        return {
          id: p.id,
          name: p.name,
          model: p.model,
          sims: p.sims,
          lastSeenAt: p.lastSeenAt,
          paidUntil: p.paidUntil,
          online: hello !== null,
          canControlCalls: hello?.canControlCalls ?? false,
          canSendSms: hello?.canSendSms ?? false,
          canCarrySound: hello?.canCarrySound ?? false,
        };
      }),
      calls: calls.map(c => ({
        ...c,
        ...(this.sound.get(c.id) ?? { muted: false, route: null }),
        // Counted here: the clock of the PC that shows it may be wrong.
        talkedSeconds: c.answeredAt ? Math.max(0, Math.round((Date.now() - c.answeredAt.getTime()) / 1000)) : 0,
      })),
    };
  }

  // ── calls ──

  async dial(businessId: string, keyId: string | null, input: DialDto, sound?: string): Promise<SimCall> {
    if (this.dialing.has(input.phoneId)) throw new ConflictException('This phone is already in a call');
    this.dialing.add(input.phoneId);
    try {
      return await this.startCall(businessId, keyId, input, sound);
    } finally {
      this.dialing.delete(input.phoneId);
    }
  }

  private async startCall(businessId: string, keyId: string | null, input: DialDto, sound?: string): Promise<SimCall> {
    const phone = await this.phone(businessId, input.phoneId);
    const phoneId = phone.id;
    const number = dialable(input.number);
    if (!number) throw new BadRequestException('Enter a valid number, e.g. 98765 43210 or 079 2345 6789');
    if (!this.online(phoneId).canControlCalls) {
      throw new ConflictException('Make the Artha app the phone app on this phone first');
    }
    await this.assertMayContact(businessId, number);
    await this.assertPaid(phone);
    if (await this.calls.existsBy({ phoneId, status: Not('ended') })) {
      throw new ConflictException('This phone is already in a call');
    }
    const call = await this.calls.save({
      businessId,
      phoneId,
      deviceCallId: null,
      direction: 'out' as const,
      number,
      contactName: await this.nameOf(businessId, number),
      simSlot: input.simSlot ?? null,
      status: 'requested' as const,
      outcome: null,
      error: null,
      startedAt: new Date(),
      answeredAt: null,
      endedAt: null,
      durationSeconds: 0,
      automatic: sound !== undefined,
      requestedBy: keyId,
    });
    this.waitFor(call.id, DIAL_WAIT_MS, () => this.failCall(call.id, 'The phone did not answer'));
    if (!this.gateway.send(phoneId, { type: 'dial', commandId: call.id, number, simSlot: input.simSlot, sound })) {
      await this.failCall(call.id, 'The phone is not connected');
      throw this.offline();
    }
    return this.calls.findOneByOrFail({ id: call.id });
  }

  // ── as a phone line of AI Calling ──

  async waitingFor(businessId: string, phoneId: string): Promise<string | null> {
    if (!(await this.phones.existsBy({ id: phoneId, businessId }))) {
      return 'the phone of this agent was removed. Choose another one in the agent settings';
    }
    const hello = this.gateway.hello(phoneId);
    if (!hello) return 'the phone is not connected. Open the Artha app on it';
    if (!hello.canControlCalls) return 'make the Artha app the phone app on this phone first';
    if (!hello.canCarrySound) return 'the call sound helper is not running on the phone. Start it again over USB';
    const since = new Date(Date.now() - PAUSE_BETWEEN_CALLS_MS);
    const mine = { phoneId };
    if (
      await this.calls.existsBy([
        { ...mine, status: Not('ended') },
        { ...mine, endedAt: MoreThan(since) },
      ])
    ) {
      return 'calls from a phone go out one at a time, with a short pause in between';
    }
    const day = { ...mine, automatic: true, createdAt: MoreThan(new Date(Date.now() - 24 * HOUR_MS)) };
    if ((await this.calls.countBy(day)) >= automaticCallsPerDay()) {
      return `this phone has made its ${automaticCallsPerDay()} automatic calls for today`;
    }
    return null;
  }

  provider(businessId: string, phoneId: string, simSlot: number | null): TelephonyProvider {
    const byId = (id: string) => this.calls.findOneBy({ id });
    return {
      name: 'sim',
      createCall: async ({ to, links }) => {
        const input = { phoneId, number: to, simSlot: simSlot ?? undefined };
        try {
          return { sid: (await this.dial(businessId, null, input, links.streamUrl)).id, status: 'queued' };
        } catch (err) {
          // A phone that is busy or offline can take the call later; a wrong number or a removed phone never will.
          const status = err instanceof HttpException && !(err instanceof ConflictException) ? err.getStatus() : 503;
          throw new TelephonyApiError(err instanceof Error ? err.message : String(err), status);
        }
      },
      getCall: async id => {
        const call = await byId(id);
        return call ? dialerStatus(call) : { status: 'failed', duration: 0 };
      },
      hangup: async id => {
        const call = await byId(id);
        if (call?.deviceCallId && call.status !== 'ended') await this.callAction(call.businessId, id, 'end');
      },
      verify: () => Promise.resolve(),
    };
  }

  private async tellDialer(call: SimCall): Promise<void> {
    if (call.automatic) await this.dialer.onSimStatus(call.id, dialerStatus(call));
  }

  async callAction(businessId: string, id: string, action: CallAction, value?: string): Promise<{ sent: true }> {
    const needsValue = action === 'dtmf' || action === 'route';
    const valid =
      action === 'dtmf'
        ? /^[0-9*#]{1,20}$/.test(value ?? '')
        : action === 'route'
          ? (AUDIO_ROUTES as readonly string[]).includes(value ?? '')
          : value === undefined;
    if (!valid) throw new BadRequestException(needsValue ? `Give a valid value for ${action}` : 'No value needed');

    const call = await this.calls.findOneBy({ id, businessId });
    if (!call) throw new NotFoundException('Call not found');
    if (call.status === 'ended') throw new ConflictException('This call has ended');
    if (!call.deviceCallId) throw new ConflictException('The phone has not started this call yet');
    const talking = call.status === 'active' || call.status === 'holding';
    if (action === 'answer' || action === 'reject') {
      if (call.direction !== 'in' || call.status !== 'ringing') {
        throw new ConflictException('This call is not waiting to be answered');
      }
    } else if (action !== 'end' && !talking) {
      throw new ConflictException('This call has not been answered yet');
    }
    const { deviceCallId } = call;
    if (!this.gateway.send(call.phoneId, { type: 'call-action', commandId: id, deviceCallId, action, value })) {
      throw this.offline();
    }
    return { sent: true };
  }

  /** Every call, with what came of it: what a person wrote down, else what the AI made of its own call. */
  async listCalls(businessId: string, q: ListSimCallsDto) {
    const qb = this.callsWithTalk(businessId, q.days).select([
      'r',
      ...['id', 'outcome', 'summary', 'leadId'].map(name => `a.${name}`),
    ]);
    if (q.outcome) qb.andWhere('r.outcome = :outcome', { outcome: q.outcome });
    if (q.only === 'positive') qb.andWhere(IS_POSITIVE);
    if (q.only === 'lead') qb.andWhere('COALESCE(a.leadId, r.leadId) IS NOT NULL');
    const { items, total } = await this.page(qb, q);
    return {
      items: (items as Array<SimCall & { ai?: AiCall | null }>).map(({ ai, note, ...call }) => ({
        ...call,
        aiCallId: ai?.id ?? null,
        reply: call.reply ?? ai?.outcome ?? null,
        summary: note ?? ai?.summary ?? null,
        leadId: call.leadId ?? ai?.leadId ?? null,
      })),
      total,
    };
  }

  async report(businessId: string, days?: DashboardDays) {
    const row = await this.callsWithTalk(businessId, days)
      .select('COUNT(*)', 'calls')
      .addSelect("SUM(CASE WHEN r.outcome = 'answered' THEN 1 ELSE 0 END)", 'answered')
      .addSelect('SUM(r.durationSeconds)', 'talkSeconds')
      .addSelect(`SUM(CASE WHEN ${IS_POSITIVE} THEN 1 ELSE 0 END)`, 'positive')
      .addSelect('COUNT(DISTINCT COALESCE(a.leadId, r.leadId))', 'leads')
      .getRawOne<Record<string, string | number | null>>();
    const count = (name: string) => Number(row?.[name] ?? 0);
    return {
      calls: count('calls'),
      answered: count('answered'),
      talkSeconds: count('talkSeconds'),
      positive: count('positive'),
      leads: count('leads'),
    };
  }

  private callsWithTalk(businessId: string, days?: DashboardDays): SelectQueryBuilder<SimCall> {
    const qb = this.calls
      .createQueryBuilder('r')
      .leftJoinAndMapOne(
        'r.ai',
        AiCall,
        'a',
        "a.businessId = r.businessId AND a.telephonyProvider = 'sim' AND a.providerCallSid = r.id",
      )
      .where('r.businessId = :businessId', { businessId })
      .setParameter('positive', POSITIVE_OUTCOMES);
    if (days) qb.andWhere('r.createdAt >= :from', { from: dashboardStart(days, new Date()) });
    return qb;
  }

  /** For a call a person talked on, which Artha does not hear, and to correct what the AI made of its own. */
  async saveReply(businessId: string, id: string, { reply, note }: SaveReplyDto): Promise<void> {
    const call: (SimCall & { ai?: AiCall | null }) | null = await this.callsWithTalk(businessId)
      .andWhere('r.id = :id', { id })
      .getOne();
    if (!call) throw new NotFoundException('Call not found');
    if (call.outcome !== 'answered') throw new BadRequestException('Nobody talked on this call');
    await this.calls.update({ id }, { reply, note: note || null });
    if (!call.number) return;
    await this.lists?.recordCall(businessId, call.number, {
      status: listStatusOf(reply),
      summary: note || null,
      counts: false,
    });
    if (reply === AiCallOutcome.DO_NOT_CALL) await this.aiCalling.markOptedOut(businessId, call.number);
    if (!POSITIVE_OUTCOMES.includes(reply) || call.leadId || call.ai?.leadId) return;
    const lead = await this.leads.createOrUpdateLead({
      businessId,
      chatId: chatIdFor(call.number),
      customerPhone: call.number,
      customerName: call.contactName ?? undefined,
      mainService: 'general',
      selectedService: 'sim_call',
      issueDescription: note || undefined,
      pincode: '',
      metadata: { source: 'sim_call', callId: id },
    });
    await this.calls.update({ id }, { leadId: lead.id });
    await this.leads.applyAutoClassification(lead.id, {
      temperature: LeadTemperature.WARM,
      interest: LeadInterest.GENERAL,
      classifiedBy: LeadClassifiedBy.RULES,
      reason: `Call: ${note || reply}`.slice(0, 300), // shown on the Leads page
    });
  }

  async forget(call: AiCall, db: EntityManager): Promise<void> {
    // Only one open call per number is allowed, so every try in this time belongs to this call.
    // A second earlier: the database rounds the time a row was made down to whole seconds.
    const during = Between(new Date(call.createdAt.getTime() - 1000), call.endedAt ?? new Date());
    await db
      .getRepository(SimCall)
      .update(
        { businessId: call.businessId, number: call.phone, automatic: true, createdAt: during },
        { number: '', contactName: null, reply: null, note: null, leadId: null },
      );
  }

  // ── SMS ──

  async sendSms(businessId: string, keyId: string | null, input: SendSimSmsDto): Promise<SimMessage> {
    const phone = await this.phone(businessId, input.phoneId);
    const phoneId = phone.id;
    const number = toE164(input.number);
    if (!number) throw new BadRequestException('Enter a valid mobile number, e.g. 98765 43210');
    if (!this.online(phoneId).canSendSms) {
      throw new ConflictException('Allow SMS for the Artha app on this phone first');
    }
    await this.assertMayContact(businessId, number);
    await this.assertPaid(phone);
    const message = await this.messages.save({
      businessId,
      phoneId,
      number,
      contactName: await this.nameOf(businessId, number),
      body: input.body.trim(),
      simSlot: input.simSlot ?? null,
      status: 'requested' as const,
      error: null,
      requestedBy: keyId,
    });
    // Counted with this one already saved, so many requests at once cannot all slip under the limit.
    const since = (ms: number) => this.messages.countBy({ phoneId, createdAt: MoreThan(new Date(Date.now() - ms)) });
    if ((await since(HOUR_MS)) > SMS_PER_HOUR || (await since(24 * HOUR_MS)) > SMS_PER_DAY) {
      await this.messages.delete({ id: message.id });
      throw new HttpException('This phone has reached its SMS limit. Try again later', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.waitFor(message.id, SMS_WAIT_MS, () =>
      this.failSms(message.id, 'No answer from the phone. It may still have been sent'),
    );
    const { id: commandId, body } = message;
    if (!this.gateway.send(phoneId, { type: 'send-sms', commandId, number, body, simSlot: input.simSlot })) {
      await this.failSms(message.id, 'The phone is not connected');
      throw this.offline();
    }
    return this.messages.findOneByOrFail({ id: message.id });
  }

  async listMessages(businessId: string, q: ListSimMessagesDto): Promise<{ items: SimMessage[]; total: number }> {
    return this.page(this.messages.createQueryBuilder('r').where('r.businessId = :businessId', { businessId }), q);
  }

  // ── what the phone reports ──

  async onMessage(phoneId: string, msg: DeviceMessage): Promise<'ok' | 'unpaired'> {
    const phone = await this.phones.findOneBy({ id: phoneId });
    if (!phone) return 'unpaired';
    if (msg.type === 'hello') await this.onHello(phone, msg);
    else if (msg.type === 'call') await this.onCall(phone, msg);
    else if (msg.type === 'sms') await this.onSms(phone, msg);
    else if (msg.type === 'aiCall') await this.onAiCall(phone, msg);
    else if (msg.type === 'history') await this.onHistory(phone, msg);
    else if (msg.type === 'aiCalls') await this.sendAiCalls(phone);
    else if (msg.type === 'aiCallDetail') await this.sendAiCallDetail(phone, msg.id);
    else if (msg.type === 'brief') await this.sendBrief(phone, msg.number);
    else if (msg.type === 'callNote') await this.onCallNote(phone, msg);
    else if (msg.type === 'lists') await this.sendLists(phone);
    else if (msg.type === 'listContacts') await this.sendListContacts(phone, msg);
    else if (msg.type === 'contactUpdate') await this.onContactUpdate(phone, msg);
    else if (msg.type === 'listCall') await this.onListCall(phone, msg);
    else await this.onRefused(phone, msg);
    return 'ok';
  }

  private async onHello(phone: SimPhone, hello: DeviceHello): Promise<void> {
    this.clockAhead.set(phone.id, hello.at - Date.now());
    const { model, androidVersion, appVersion, sims } = hello;
    await this.phones.update({ id: phone.id }, { model, androidVersion, appVersion, sims, lastSeenAt: new Date() });
    const open = await this.calls.findBy({ phoneId: phone.id, status: Not('ended'), deviceCallId: Not(IsNull()) });
    for (const call of open.filter(c => !hello.openCalls.includes(c.deviceCallId!))) {
      await this.finish(call, call.answeredAt ? 'answered' : 'failed', new Date(), {
        error: 'The end of this call was not reported',
      });
    }
    const { aiCalling } = await this.access(phone.apiKeyId);
    this.gateway.send(phone.id, { type: 'access', aiCalling });
    if (aiCalling) {
      this.gateway.send(phone.id, { type: 'agents', agents: await this.agentsOf(phone) });
      await this.sendAiCalls(phone);
    }
  }

  /** AI calls on this phone: calls of the agents that use it, newest first. Empty for a key without AI calling. */
  private async aiCallsOf(phone: SimPhone, id?: string): Promise<AiCall[]> {
    if (!(await this.access(phone.apiKeyId)).aiCalling) return [];
    const agentIds = (await this.agentsOf(phone)).map(a => a.id);
    if (!agentIds.length) return [];
    return this.phones.manager.getRepository(AiCall).find({
      where: {
        businessId: phone.businessId,
        agentId: In(agentIds),
        telephonyProvider: 'sim',
        channel: 'phone',
        ...(id ? { id } : {}),
      },
      order: { createdAt: 'DESC' },
      take: id ? 1 : PHONE_AI_CALLS,
      ...(id ? {} : { select: AI_CALL_LIST_FIELDS }),
    });
  }

  private async sendAiCalls(phone: SimPhone): Promise<void> {
    this.gateway.send(phone.id, { type: 'aiCalls', calls: (await this.aiCallsOf(phone)).map(phoneAiCall) });
  }

  private async sendAiCallDetail(phone: SimPhone, id: string): Promise<void> {
    const [call] = await this.aiCallsOf(phone, id);
    const turns = (call?.transcript ?? []).map(t => ({
      who: t.role === 'agent' ? ('ai' as const) : ('person' as const),
      text: t.text,
    }));
    this.gateway.send(phone.id, { type: 'aiCallDetail', id, call: call ? { ...phoneAiCall(call), turns } : null });
  }

  private async sendBrief(phone: SimPhone, raw: string): Promise<void> {
    this.gateway.send(phone.id, { type: 'brief', number: raw, brief: await this.briefOf(phone, raw) });
  }

  /** The newest talk with this number: an analysed AI call or a call with a reply written after it. */
  async briefOf(phone: SimPhone, raw: string): Promise<PhoneBrief | null> {
    const number = dialable(raw);
    if (!number || !(await this.access(phone.apiKeyId)).simPhone) return null;
    const { businessId } = phone;
    const ai = await this.phones.manager.getRepository(AiCall).findOne({
      where: { businessId, phone: number, channel: 'phone', sentiment: Not(IsNull()) },
      order: { createdAt: 'DESC' },
    });
    const own = await this.calls.findOne({
      where: { businessId, number, reply: Not(IsNull()) },
      order: { createdAt: 'DESC' },
    });
    const listed = await this.phones.manager
      .getRepository(CallListContact)
      .findOne({ where: { businessId, phone: number }, order: { updatedAt: 'DESC' } })
      .catch(() => null); // a server without call lists
    if (!ai && !own && !listed) return null;
    const leadId = own?.leadId ?? ai?.leadId;
    const lead = leadId ? await this.leads.getLeadById(leadId).catch(() => null) : null;
    const name =
      lead?.customerName ||
      own?.contactName ||
      ai?.contactName ||
      listed?.name ||
      (await this.nameOf(businessId, number));
    const x = ai?.extracted ?? {};
    const byAi = !!ai && (!own || ai.createdAt >= own.createdAt);
    const list = { company: listed?.company ?? null, about: listed?.about ?? null };
    if (!ai && !own) {
      // Only on a list: never called yet, but its business is known.
      return {
        name: listed!.name ?? (await this.nameOf(businessId, number)),
        temperature: null,
        score: null,
        lastAt: 0,
        lastBy: 'you',
        last: null,
        reply: null,
        nextStep: null,
        callbackTime: null,
        ...list,
      };
    }
    return {
      name: name ?? null,
      temperature: lead?.temperature ?? ai?.leadTemperature ?? null,
      score: typeof x.score === 'number' ? x.score : null,
      lastAt: (byAi ? ai : own!).createdAt.getTime(),
      lastBy: byAi ? 'ai' : 'you',
      last: byAi ? ai.summary : own!.note,
      reply: byAi ? ai.outcome : own!.reply,
      nextStep: byAi ? (x.nextStep ?? null) : null,
      callbackTime: byAi ? (x.callbackTime ?? null) : null,
      ...list,
    };
  }

  private async onCallNote(phone: SimPhone, msg: DeviceCallNote): Promise<void> {
    const find = () =>
      this.calls.findOne({
        where: { phoneId: phone.id, deviceCallId: msg.deviceCallId },
        select: { id: true, status: true },
      });
    let call = await find();
    // Sent offline, the note can come in with the call's last events, which are stored at the same time.
    for (let i = 0; call && call.status !== 'ended' && i < 5; i++) {
      await new Promise(done => setTimeout(done, 400));
      call = await find();
    }
    if (!call) return;
    await this.saveReply(phone.businessId, call.id, {
      reply: msg.reply as AiCallOutcome,
      note: msg.note?.trim() || undefined,
    }).catch(err =>
      this.logger.warn(
        `Could not save the note of call ${call.id}: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  // ── call lists (plan 030) ──

  /** A file the app uploads with the phone's token; the business is the phone's, never the request's. */
  async uploadListFromPhone(token: string, name: string, file: { buffer: Buffer; originalname?: string }) {
    const known = token ? await this.authenticate(token) : null;
    // 403, not 401: a 401 means a bad API key to the dashboard, which then logs the person out.
    if (!known) throw new ForbiddenException('This phone is not paired');
    const phone = await this.phones.findOneByOrFail({ id: known.id });
    if (!this.lists) throw new BadRequestException('Call lists are not available on this server');
    const result = await this.lists.upload(phone.businessId, name, file, 'phone');
    await this.sendLists(phone);
    return { listId: result.list.id, added: result.added, invalid: result.invalid, notRead: result.notRead };
  }

  private async sendLists(phone: SimPhone): Promise<void> {
    if (!this.lists || !(await this.access(phone.apiKeyId)).simPhone) return;
    const { items } = await this.lists.listLists(phone.businessId, 1, PHONE_LISTS);
    const lists: PhoneList[] = items.map(l => ({
      id: l.id,
      name: l.name,
      total: l.total,
      counts: l.counts,
    }));
    this.gateway.send(phone.id, { type: 'lists', lists });
  }

  private async sendListContacts(phone: SimPhone, msg: DeviceListContacts): Promise<void> {
    if (!this.lists || !(await this.access(phone.apiKeyId)).simPhone) return;
    const page = await this.lists
      .listContacts(phone.businessId, msg.listId, { status: msg.status, page: msg.page, limit: PHONE_LIST_PAGE })
      .catch(() => ({ items: [], total: 0 })); // another business's list: nothing
    const contacts: PhoneListContact[] = page.items.map(c => ({
      id: c.id,
      phone: c.phone,
      name: c.name,
      company: c.company,
      about: c.about,
      status: c.status,
      score: c.score,
      temperature: c.temperature,
      lastSummary: c.lastSummary,
      nextStep: c.nextStep,
      notes: c.notes,
      lastCallAt: c.lastCallAt?.getTime() ?? null,
    }));
    this.gateway.send(phone.id, {
      type: 'listContacts',
      listId: msg.listId,
      page: msg.page,
      total: page.total,
      contacts,
    });
  }

  private async onContactUpdate(phone: SimPhone, msg: DeviceContactUpdate): Promise<void> {
    if (!this.lists || !(await this.access(phone.apiKeyId)).simPhone) return;
    try {
      await this.lists.updateContact(phone.businessId, msg.listId, msg.contactId, {
        status: msg.status,
        notes: msg.notes,
      });
    } catch (err) {
      // Acked anyway: a person deleted meanwhile would otherwise be sent for ever.
      return this.logger.warn(
        `List change from phone ${phone.id} refused: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    await this.sendLists(phone);
  }

  private async onListCall(phone: SimPhone, msg: DeviceListCall): Promise<void> {
    const reply = (r: { ok: boolean; queued?: number; skipped?: number; error?: string }): void => {
      this.gateway.send(phone.id, { type: 'listCallReply', requestId: msg.requestId, ...r });
    };
    if (!this.lists || !(await this.access(phone.apiKeyId)).aiCalling)
      return reply({ ok: false, error: 'This key may not start AI calls' });
    if (!(await this.agentsOf(phone)).some(a => a.id === msg.agentId))
      return reply({ ok: false, error: 'This agent does not use this phone' });
    const now = Date.now();
    const recent = (this.listRunsFromPhone.get(phone.id) ?? []).filter(at => at > now - HOUR_MS);
    if (recent.length >= LIST_RUNS_FROM_PHONE_PER_HOUR)
      return reply({ ok: false, error: 'Too many list calls from this phone. Try again later.' });
    try {
      await this.assertPaid(phone);
      const batch = await this.lists.callList(phone.businessId, msg.listId, { agentId: msg.agentId, only: msg.only });
      this.listRunsFromPhone.set(phone.id, [...recent, now]);
      // Who said these people may be called, should anyone ask later.
      this.logger.log(`Call list ${msg.listId}: permission to call confirmed on phone ${phone.id}`);
      reply({ ok: true, queued: batch.queued, skipped: batch.skipped });
      await this.sendLists(phone);
    } catch (err) {
      reply({ ok: false, error: err instanceof HttpException ? err.message : 'Could not start the calls' });
    }
  }

  listsChanged(businessId: string): void {
    void (async () => {
      for (const phone of await this.phones.findBy({ businessId })) {
        if (this.gateway.isOnline(phone.id)) await this.sendLists(phone);
      }
    })().catch(err => this.logger.warn(`Could not send lists: ${err instanceof Error ? err.message : String(err)}`));
  }

  aiCallsChanged(businessId: string): void {
    void (async () => {
      for (const phone of await this.phones.findBy({ businessId })) {
        if (this.gateway.isOnline(phone.id)) await this.sendAiCalls(phone);
      }
    })().catch(err => this.logger.warn(`Could not send AI calls: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** The agents that call from this phone, for its AI call tab. */
  private async agentsOf(phone: SimPhone): Promise<PhoneAgent[]> {
    const agents = await this.aiCalling.listAgents(phone.businessId);
    return agents
      .filter(a => a.simPhoneId === phone.id)
      .map(a => ({ id: a.id, name: a.name, language: a.defaultLanguage, greeting: a.greeting }));
  }

  agentsChanged(businessId: string): void {
    void (async () => {
      for (const phone of await this.phones.findBy({ businessId })) {
        if (!this.gateway.isOnline(phone.id) || !(await this.access(phone.apiKeyId)).aiCalling) continue;
        this.gateway.send(phone.id, { type: 'agents', agents: await this.agentsOf(phone) });
      }
    })().catch(err => this.logger.warn(`Could not send agents: ${err instanceof Error ? err.message : String(err)}`));
  }

  private async onAiCall(phone: SimPhone, msg: DeviceAiCall): Promise<void> {
    const reply = (result: { ok: boolean; callId?: string; error?: string }): void => {
      this.gateway.send(phone.id, { type: 'aiCallReply', requestId: msg.requestId, ...result });
    };
    if (!(await this.access(phone.apiKeyId)).aiCalling)
      return reply({ ok: false, error: 'This key may not start AI calls' });
    if (!(await this.agentsOf(phone)).some(a => a.id === msg.agentId)) {
      return reply({ ok: false, error: 'This agent does not use this phone' });
    }
    // Not queued when the phone itself cannot carry it: the call would only wait, with the reason hidden on the dashboard.
    const hello = this.gateway.hello(phone.id);
    if (!hello?.canControlCalls) {
      return reply({ ok: false, error: 'Make Artha SIM the phone app on this phone first' });
    }
    if (!hello.canCarrySound) {
      return reply({
        ok: false,
        error: 'The call sound helper is not running on this phone. Start it first (Link tab)',
      });
    }
    try {
      await this.assertPaid(phone);
    } catch (err) {
      return reply({ ok: false, error: err instanceof HttpException ? err.message : 'Could not start the call' });
    }
    const now = Date.now();
    const recent = (this.aiCallsFromPhone.get(phone.id) ?? []).filter(at => at > now - HOUR_MS);
    if (recent.length >= AI_CALLS_FROM_PHONE_PER_HOUR) {
      return reply({ ok: false, error: 'Too many AI calls from this phone. Try again later.' });
    }
    this.aiCallsFromPhone.set(phone.id, [...recent, now]);
    try {
      const call = await this.aiCalling.queueCall(phone.businessId, {
        phone: msg.number,
        name: msg.name?.trim() || null,
        agentId: msg.agentId,
        greeting: msg.greeting?.trim() || null,
        briefing: msg.briefing?.trim() || null,
      });
      reply({ ok: true, callId: call.id });
    } catch (err) {
      if (err instanceof HttpException) return reply({ ok: false, error: err.message });
      this.logger.error(`AI call from phone ${phone.id} failed`, err instanceof Error ? err.message : String(err));
      reply({ ok: false, error: 'Could not start the call' });
    }
  }

  /** The phone's own call history, as calls of this phone. Not linked to contacts: it holds private calls too. */
  private async onHistory(phone: SimPhone, { entries }: DeviceHistory): Promise<void> {
    const now = Date.now();
    if (now - (this.lastHistory.get(phone.id) ?? 0) < HISTORY_GAP_MS) return;
    this.lastHistory.set(phone.id, now);
    const ahead = this.clockAhead.get(phone.id) ?? 0;
    const rows = entries.map(e => ({
      ...e,
      deviceCallId: `log-${e.id}`,
      start: plausible(e.at - ahead, new Date(now)),
    }));
    const known = new Set(
      (
        await this.calls.find({
          where: { phoneId: phone.id, deviceCallId: In(rows.map(r => r.deviceCallId)) },
          select: { deviceCallId: true },
        })
      ).map(c => c.deviceCallId),
    );
    const times = rows.map(r => r.start.getTime());
    const nearby = await this.calls.find({
      where: {
        phoneId: phone.id,
        number: In([...new Set(rows.map(r => dialable(r.number) ?? r.number.slice(0, 20)))]),
        startedAt: Between(new Date(Math.min(...times) - SAME_CALL_MS), new Date(Math.max(...times) + SAME_CALL_MS)),
      },
      select: { number: true, startedAt: true },
    });
    const fresh = rows
      .map(r => ({ ...r, number: dialable(r.number) ?? r.number.slice(0, 20) }))
      .filter(r => !known.has(r.deviceCallId))
      .filter(
        r =>
          !nearby.some(
            c => c.number === r.number && Math.abs(c.startedAt.getTime() - r.start.getTime()) < SAME_CALL_MS,
          ),
      );
    if (fresh.length) {
      await this.calls.insert(
        fresh.map(r => ({
          businessId: phone.businessId,
          phoneId: phone.id,
          deviceCallId: r.deviceCallId,
          direction: r.direction,
          number: r.number,
          contactName: r.name?.trim().slice(0, 200) || null,
          simSlot: r.slot ?? null,
          status: 'ended' as const,
          outcome: r.outcome,
          startedAt: r.start,
          answeredAt: r.outcome === 'answered' ? r.start : null,
          endedAt: new Date(r.start.getTime() + r.seconds * 1000),
          durationSeconds: r.seconds,
          automatic: false,
        })),
      );
    }
    const upTo = entries.reduce((max, e) => (BigInt(e.id) > BigInt(max) ? e.id : max), entries[0].id);
    this.gateway.send(phone.id, { type: 'historyAck', upTo });
  }

  private async onCall(phone: SimPhone, event: DeviceCallEvent): Promise<void> {
    const at = plausible(event.at - (this.clockAhead.get(phone.id) ?? 0), new Date());
    const { deviceCallId, commandId } = event;
    let call = commandId ? await this.calls.findOneBy({ id: commandId, phoneId: phone.id }) : null;
    if (!call || (call.deviceCallId && call.deviceCallId !== deviceCallId)) {
      call = await this.calls.findOneBy({ phoneId: phone.id, deviceCallId });
    }
    call ??= this.calls.create({
      businessId: phone.businessId,
      phoneId: phone.id,
      direction: event.direction,
      number: '',
      status: 'requested',
      startedAt: at,
      durationSeconds: 0,
    });
    // The phone was only slow: we had given this call up before it started.
    if (call.status === 'ended' && call.outcome === 'failed' && !call.deviceCallId) {
      Object.assign(call, { status: 'requested', outcome: null, error: null, endedAt: null });
    }
    if (call.status === 'ended' || PROGRESS[event.state] < PROGRESS[call.status]) return;

    if (!call.number && event.number) {
      const number = dialable(event.number);
      call.number = number ?? event.number.slice(0, 20);
      call.contactName = number ? await this.nameOf(phone.businessId, number) : null;
    }
    call.deviceCallId = deviceCallId;
    // Of a button that did not work: the call has moved on. Why the agent did not answer stays on the call.
    if (!call.error?.startsWith(NO_ANSWER)) call.error = null;
    call.simSlot = event.simSlot ?? call.simSlot ?? null;
    if (call.id) this.stopWaiting(call.id);
    if (call.id && event.state !== 'ringing' && this.answerLater.has(call.id)) {
      clearTimeout(this.answerLater.get(call.id)); // somebody picked it up, or it ended
      this.answerLater.delete(call.id);
    }
    if (event.state === 'active') call.answeredAt ??= at;
    if (event.state === 'ended') return this.finish(call, outcomeOf(call, event.endReason), at);
    const startsRinging = call.direction === 'in' && event.state === 'ringing' && call.status !== 'ringing';
    call.status = event.state;
    const { id } = await this.calls.save(call);
    this.sound.set(id, { muted: event.muted ?? false, route: event.route ?? null });
    await this.tellDialer(call);
    if (startsRinging) await this.maybeAnswer(phone, call);
  }

  // ── an agent answers calls that ring on the phone ──

  /** Whether an agent answers this ringing call now, later (if nobody picks it up), or not at all. */
  private async maybeAnswer(phone: SimPhone, call: SimCall): Promise<void> {
    const agent = (await this.aiCalling.listAgents(phone.businessId)).find(
      a => a.simPhoneId === phone.id && a.incomingMode && a.incomingMode !== 'off',
    );
    if (!agent) return;
    if (agent.incomingHours === 'agent' && !withinCallingHours(agent, new Date())) {
      return this.noAnswer(call.id, agent, "it is outside the agent's calling hours");
    }
    if (agent.incomingMode === 'unknown' && call.contactName) {
      return this.noAnswer(call.id, agent, 'the number is saved in Artha contacts');
    }
    if (agent.incomingMode !== 'missed') return this.answer(phone, call.id, agent);
    const timer = setTimeout(() => {
      this.answerLater.delete(call.id);
      void this.answer(phone, call.id, agent).catch(err =>
        this.logger.warn(`Could not answer call ${call.id}: ${String(err)}`),
      );
    }, agent.incomingAfterSeconds * 1000);
    timer.unref();
    this.answerLater.set(call.id, timer);
  }

  /** Answers a call still ringing, with the agent talking. Leaves it ringing whenever that cannot be done. */
  private async answer(phone: SimPhone, simCallId: string, agent: VoiceAgent): Promise<void> {
    const call = await this.calls.findOneBy({ id: simCallId });
    if (!call || call.status !== 'ringing' || !call.deviceCallId) return; // picked up, or gone
    const why = await this.whyNotAnswer(phone, call);
    if (why) return this.noAnswer(call.id, agent, why);
    let ai: { callId: string; streamUrl: string };
    try {
      ai = await this.dialer.answerOnSim({
        agent,
        simCallId: call.id,
        phone: toE164(call.number) ?? call.number,
        contactName: call.contactName,
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      return this.noAnswer(call.id, agent, 'an AI call with this number is already open');
    }
    await this.calls.update(call.id, { automatic: true });
    const sent = this.gateway.send(phone.id, {
      type: 'call-action',
      commandId: call.id,
      deviceCallId: call.deviceCallId,
      action: 'answer',
      sound: ai.streamUrl,
    });
    if (!sent) await this.giveBackToPerson(call, 'The phone went offline');
  }

  /** The agent could not answer after all: its AI call fails, and the ringing call is the person's again. */
  private async giveBackToPerson(call: SimCall, error: string): Promise<void> {
    await this.dialer.onSimStatus(call.id, { status: 'failed', duration: 0, error });
    await this.calls.update(call.id, { automatic: false, error: `${NO_ANSWER} ${error}`.slice(0, 200) });
  }

  /** Shown with the call in the dashboard, so the owner sees why the agent left it ringing. */
  private async noAnswer(simCallId: string, agent: VoiceAgent, why: string): Promise<void> {
    this.logger.log(`Call ${simCallId} not answered by ${agent.name}: ${why}`);
    await this.calls.update(simCallId, { error: `${NO_ANSWER} ${why}`.slice(0, 200) });
  }

  /** Null when the agent can answer this call on this phone now. */
  private async whyNotAnswer(phone: SimPhone, call: SimCall): Promise<string | null> {
    const hello = this.gateway.hello(phone.id);
    if (!hello) return 'the phone is offline';
    if (!hello.canCarrySound) return 'the call sound helper is not running on the phone';
    if (!(await this.access(phone.apiKeyId)).aiCalling) return 'the key this phone uses may not make AI calls';
    // Only calls the phone started: a dial it never took up stays 'requested' after a restart, and is no call.
    const other = { phoneId: phone.id, status: Not('ended' as const), id: Not(call.id), deviceCallId: Not(IsNull()) };
    if (await this.calls.existsBy(other)) {
      return 'the phone is in another call';
    }
    try {
      await this.assertPaid(phone);
    } catch {
      return "the phone's monthly fee is due";
    }
    return null;
  }

  private async finish(call: SimCall, outcome: SimCallOutcome, at: Date, extra: { error?: string } = {}) {
    const talked = call.answeredAt ? at.getTime() - call.answeredAt.getTime() : 0;
    const ended = await this.calls.save({
      ...call,
      ...extra,
      status: 'ended' as const,
      outcome,
      endedAt: at,
      durationSeconds: Math.max(0, Math.round(talked / 1000)),
    });
    if (call.id) this.sound.delete(call.id);
    await this.tellDialer(ended);
    // A call a person made from this phone; Artha's own calls reach the lists through their analysis.
    if (!ended.automatic && ended.direction === 'out' && ended.number) {
      await this.lists
        ?.recordCall(ended.businessId, ended.number, { status: outcome === 'answered' ? undefined : 'no_answer' })
        .catch(err => this.logger.warn(`Call list update failed: ${String(err)}`));
    }
  }

  private async onSms(phone: SimPhone, event: DeviceSmsEvent): Promise<void> {
    this.stopWaiting(event.commandId);
    const before = {
      sent: ['requested', 'failed'],
      delivered: ['requested', 'failed', 'sent'],
      failed: ['requested', 'sent'],
    };
    await this.messages.update(
      { id: event.commandId, phoneId: phone.id, status: In(before[event.state]) },
      { status: event.state, error: event.state === 'failed' ? (event.error ?? 'The phone could not send it') : null },
    );
  }

  private async onRefused(phone: SimPhone, { commandId, error }: DeviceRefusal): Promise<void> {
    this.stopWaiting(commandId);
    const call = await this.calls.findOneBy({ id: commandId, phoneId: phone.id });
    if (!call) return this.failSms(commandId, error, phone.id);
    if (call.direction === 'in' && call.automatic) return this.giveBackToPerson(call, error);
    if (call.deviceCallId) await this.calls.update({ id: commandId }, { error });
    else await this.failCall(commandId, error);
  }

  // ── helpers ──

  private hash(token: string): string {
    return hashApiKey(token, process.env.API_KEY_PEPPER);
  }

  private async phone(businessId: string, id: string): Promise<SimPhone> {
    const phone = await this.phones.findOneBy({ id, businessId });
    if (!phone) throw new NotFoundException('Phone not found');
    return phone;
  }

  private offline = () => new ConflictException('The phone is not connected. Open the Artha app on it');

  private online(phoneId: string): DeviceHello {
    const hello = this.gateway.hello(phoneId);
    if (!hello) throw this.offline();
    return hello;
  }

  private async assertRoom(businessId: string): Promise<void> {
    if ((await this.phones.countBy({ businessId })) >= MAX_PHONES) {
      throw new ConflictException(`You already have ${MAX_PHONES} phones. Remove a phone first`);
    }
  }

  private async assertMayContact(businessId: string, number: string): Promise<void> {
    if (await this.aiCalling.isDoNotCall(businessId, number)) {
      throw new ConflictException('This person asked not to be contacted');
    }
  }

  private async nameOf(businessId: string, number: string): Promise<string | null> {
    const contact = await this.contacts.findOne({
      where: { businessId, waContactId: chatIdFor(number) },
      select: { id: true, name: true },
    });
    return contact?.name ?? null;
  }

  /** Runs `giveUp` unless the phone reacts to this command in time. */
  private waitFor(id: string, ms: number, giveUp: () => Promise<void>): void {
    const timer = setTimeout(() => {
      this.waiting.delete(id);
      giveUp().catch(err =>
        this.logger.error(`Could not close command ${id}`, err instanceof Error ? err.message : String(err)),
      );
    }, ms);
    timer.unref();
    this.waiting.set(id, timer);
  }

  private stopWaiting(id: string): void {
    clearTimeout(this.waiting.get(id));
    this.waiting.delete(id);
  }

  /** Only a call the phone has not started; one it reports is ended by its own event. */
  private async failCall(id: string, error: string): Promise<void> {
    this.stopWaiting(id);
    const { affected } = await this.calls.update(
      { id, status: 'requested', deviceCallId: IsNull() },
      { status: 'ended', outcome: 'failed', error, endedAt: new Date() },
    );
    const call = affected ? await this.calls.findOneBy({ id }) : null;
    if (call) await this.tellDialer(call);
  }

  private async failSms(id: string, error: string, phoneId?: string): Promise<void> {
    this.stopWaiting(id);
    await this.messages.update({ id, status: 'requested', ...(phoneId && { phoneId }) }, { status: 'failed', error });
  }

  private async page<T extends SimCall | SimMessage>(qb: SelectQueryBuilder<T>, q: ListSimMessagesDto) {
    if (q.phoneId) qb.andWhere('r.phoneId = :phoneId', { phoneId: q.phoneId });
    if (q.search?.trim()) {
      const text = q.search.trim();
      // A number is stored without the spaces people type.
      const search = /^[+\d\s()-]+$/.test(text) ? text.replace(/[^+\d]/g, '') : text;
      qb.andWhere('(r.number LIKE :q OR LOWER(r.contactName) LIKE LOWER(:q))', { q: `%${search}%` });
    }
    const [items, total] = await qb
      .orderBy('r.createdAt', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .take(q.limit ?? 50)
      .skip(q.offset ?? 0)
      .getManyAndCount();
    return { items, total };
  }
}
