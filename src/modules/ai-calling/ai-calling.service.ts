import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, LessThan, MoreThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { dashboardStart, summarizeCalls, type CallDashboard, type DashboardDays } from './call-dashboard';
import { VoiceAgent } from './entities/voice-agent.entity';
import { AiCall, AiCallOutcome, AiCallStatus, ACTIVE_CALL_STATUSES, DELETED_CHANNEL } from './entities/ai-call.entity';
import { CallListContact } from './entities/call-list-contact.entity';
import { AiCallBatch, AiCallBatchStatus } from './entities/ai-call-batch.entity';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Lead } from '../workflow/entities/lead.entity';
import { ContactConsent, ConsentStatus } from '../campaign/entities/contact-consent.entity';
import { hasDndTag } from '../conversation/dnd';
import { DEFAULT_AGENT } from './call-brain';
import { CallContact, chatIdFor, toE164 } from './contacts';
import { TwilioClient, type TwilioConfig } from './twilio.client';
import { telephonyClient, type TelephonyCredentials } from './telephony';
import { RECORDING_RATE } from './recorded-session';
import type { LineName, SimLine, TelephonyName } from './telephony-types';
import { ProviderSettingsService } from './provider-settings.service';
import { agentOverrides, hasGroqEnvKey, PUBLIC_URL_SETTING } from './provider-settings';
import { aiCallingLog } from './ai-calling-log.service';
import { createLogger } from '../../common/services/logger.service';
import { isUniqueViolation } from '../../common/utils/db-errors';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';

/** Sales calls outside these hours are not placed, whoever asks for them. */
export const PERMITTED_START = '09:00';
export const PERMITTED_END = '21:00';
const MAX_BATCH_CONTACTS = 10_000;
/** Browser conversations (test calls and the public assistant) one business may have at the same time. */
const MAX_BROWSER_CALLS = 3;
/** A browser call that has not connected by now never will: its token lives this long. */
const BROWSER_CONNECT_MS = 60_000;

const MAX_RECORDING_SECONDS = 180;
/** Agent settings that may be empty. */
const MAY_BE_EMPTY = new Set(['whatsappMessage', 'whatsappSessionId', 'simPhoneId', 'simSlot', 'incomingGreeting']);

export type AgentInput = Partial<
  Omit<
    VoiceAgent,
    'id' | 'businessId' | 'createdAt' | 'updatedAt' | 'isDefault' | 'recording' | 'recordingName' | 'recordingSeconds'
  >
>;

export interface CallFilters {
  status?: string;
  verified?: boolean;
  batchId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface SetupStatus {
  sarvamKey: boolean;
  groqKey: boolean;
  /** The phone company that places calls now (auto picks the first with all keys set), or null. */
  telephonyProvider: TelephonyName | null;
  /** The active company's answer when asked whether the account can place calls; null when it can. */
  telephonyError: string | null;
  twilioConfigured: boolean;
  twilioAccountType: string | null;
  twilioNumberOwned: boolean | null;
  twilioVerifiedCallerIds: number | null;
  twilioError: string | null;
  publicUrl: string | null;
  publicUrlReachable: boolean | null;
  readyForPhoneCalls: boolean;
  /** Voices and model set for every agent by the global settings; the agent's own choice is not used. */
  agentOverrides: ReturnType<typeof agentOverrides>;
  /** Port this server listens on, for the tunnel command in the setup guide. */
  serverPort: number;
}

/** The part of the setup status that takes requests to the phone company and to the public address. */
type LineCheck = Pick<
  SetupStatus,
  | 'telephonyError'
  | 'twilioAccountType'
  | 'twilioNumberOwned'
  | 'twilioVerifiedCallerIds'
  | 'twilioError'
  | 'publicUrlReachable'
>;
const LINE_CHECK_MS = 60_000;

// Opt-out lookups run in chunks so a 10,000-contact list stays a handful of queries.
const LOOKUP_CHUNK = 500;

@Injectable()
export class AiCallingService {
  private readonly logger = createLogger('AiCallingService');
  /** Per business ('platform' for null): each can have its own phone company account. */
  private readonly lineChecks = new Map<string, { key: string; at: number; result: Promise<LineCheck> }>();

  /** The businesses' own phones as lines, once the SIM phone module has started. */
  sim?: SimLine;

  constructor(
    @InjectRepository(VoiceAgent, 'data') private readonly agentRepo: Repository<VoiceAgent>,
    @InjectRepository(AiCall, 'data') private readonly callRepo: Repository<AiCall>,
    @InjectRepository(AiCallBatch, 'data') private readonly batchRepo: Repository<AiCallBatch>,
    @InjectRepository(AiCallingSetting, 'data') private readonly settingRepo: Repository<AiCallingSetting>,
    @InjectRepository(Conversation, 'data') private readonly conversationRepo: Repository<Conversation>,
    @InjectRepository(ContactConsent, 'data') private readonly consentRepo: Repository<ContactConsent>,
    private readonly providers: ProviderSettingsService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  /** Twilio credentials from the saved settings (environment as fallback). */
  async twilioConfig(businessId: string | null = null): Promise<TwilioConfig | null> {
    return this.providers.twilio(businessId);
  }

  /** Every phone company's credentials and which one places new calls. */
  async telephonyCredentials(businessId: string | null = null): Promise<TelephonyCredentials> {
    return this.providers.telephony(businessId);
  }

  /** Hangs up a call through the line that placed it. */
  async hangup(name: LineName, callSid: string): Promise<void> {
    if (name === 'sim') return this.sim?.provider('', '', null).hangup(callSid);
    // The call says whose phone company account placed it.
    const call = await this.callRepo.findOne({ where: { providerCallSid: callSid }, select: { businessId: true } });
    await telephonyClient(await this.telephonyCredentials(call?.businessId ?? null), name)?.hangup(callSid);
  }

  // ── settings ──

  async getPublicUrl(): Promise<string | null> {
    const row = await this.settingRepo.findOne({ where: { key: PUBLIC_URL_SETTING } });
    const value = row?.value || process.env.AI_CALLING_PUBLIC_URL || '';
    return value.trim().replace(/\/+$/, '') || null;
  }

  async setPublicUrl(url: string): Promise<string | null> {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean && !/^https:\/\/[^\s/]+$/i.test(clean)) {
      throw new BadRequestException(
        'Use the public https address of this server, e.g. https://your-app.onrender.com (or a tunnel address when running locally)',
      );
    }
    await this.settingRepo.save({ key: PUBLIC_URL_SETTING, value: clean });
    return clean || null;
  }

  /** The phone company and the public address are asked once a minute, or right away with `fresh`. */
  async setupStatus(fresh = false, businessId: string | null = null): Promise<SetupStatus> {
    const creds = await this.telephonyCredentials(businessId);
    const publicUrl = await this.getPublicUrl();
    const resolved = await this.providers.resolve(businessId);
    const sarvamKey = Boolean(resolved.secrets.SARVAM_API_KEY || process.env.SARVAM_API_KEY?.trim());
    const deepgramKey = Boolean(resolved.secrets.DEEPGRAM_API_KEY || process.env.DEEPGRAM_API_KEY?.trim());
    const elevenKey = Boolean(
      (resolved.secrets.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEY?.trim()) && resolved.config.elevenVoiceId,
    );
    const hasGroqEnv = hasGroqEnvKey();
    const groqKey =
      hasGroqEnv ||
      Boolean(
        resolved.config.llm === 'openai-compatible' && resolved.secrets.LLM_API_KEY && resolved.config.llmBaseUrl,
      );

    const isOverrideActive = Boolean(resolved.config.overrideAgentSettings ?? true);
    const chariotKey = Boolean(resolved.secrets.CHARIOT_API_KEY || process.env.CHARIOT_API_KEY?.trim());
    const chariotTtsKey = chariotKey && Boolean(resolved.config.chariotVoiceId);
    const sttKeys = { sarvam: sarvamKey, deepgram: deepgramKey, chariot: chariotKey };
    const ttsKeys = { sarvam: sarvamKey, elevenlabs: elevenKey, chariot: chariotTtsKey };
    const sttReady = isOverrideActive ? sttKeys[resolved.config.stt] : sarvamKey;
    const ttsReady = isOverrideActive
      ? ttsKeys[resolved.config.ttsGujarati] && ttsKeys[resolved.config.ttsHindi]
      : sarvamKey;
    const speechReady = sttReady && ttsReady;

    // Part of the key: new credentials or a new address are checked at once.
    const key = JSON.stringify([creds, publicUrl]);
    const slot = businessId ?? 'platform';
    let lineCheck = this.lineChecks.get(slot);
    if (fresh || lineCheck?.key !== key || Date.now() - lineCheck.at > LINE_CHECK_MS) {
      lineCheck = { key, at: Date.now(), result: this.checkLine(creds, publicUrl) };
      this.lineChecks.set(slot, lineCheck);
    }
    const status: SetupStatus = {
      sarvamKey: Boolean(sarvamKey || speechReady),
      groqKey: Boolean(groqKey),
      telephonyProvider: creds.active,
      twilioConfigured: Boolean(creds.twilio),
      publicUrl,
      ...(await lineCheck.result),
      readyForPhoneCalls: false,
      agentOverrides: agentOverrides(resolved.config),
      serverPort: Number(process.env.PORT) || 2785,
    };
    status.readyForPhoneCalls =
      status.sarvamKey &&
      status.groqKey &&
      Boolean(creds.active) &&
      // The phone company answered that the account cannot place calls (expired trial, wrong keys, no funds).
      !status.twilioError &&
      !status.telephonyError &&
      (creds.active !== 'twilio' || status.twilioNumberOwned !== false) &&
      status.publicUrlReachable === true;
    return status;
  }

  private async checkLine(creds: TelephonyCredentials, publicUrl: string | null): Promise<LineCheck> {
    const status: LineCheck = {
      telephonyError: null,
      twilioAccountType: null,
      twilioNumberOwned: null,
      twilioVerifiedCallerIds: null,
      twilioError: null,
      publicUrlReachable: null,
    };
    const twilio = creds.active === 'twilio' ? creds.twilio : null;
    if (twilio) {
      try {
        const check = await new TwilioClient(twilio).check();
        status.twilioAccountType = check.accountType;
        // Trial accounts get empty phone-number and caller-id lists from the API even when both exist
        // (calls still go through), so an empty list there means "unknown", not "missing".
        const trial = check.accountType === 'Trial';
        status.twilioNumberOwned = check.fromNumberOwned || (trial ? null : false);
        status.twilioVerifiedCallerIds = check.verifiedCallerIds || (trial ? null : 0);
      } catch (err) {
        status.twilioError = err instanceof Error ? err.message : String(err);
      }
    }
    const other = creds.active && creds.active !== 'twilio' ? telephonyClient(creds, creds.active) : null;
    status.telephonyError = other
      ? await other.verify().then(
          () => null,
          (err: unknown) => (err instanceof Error ? err.message : String(err)),
        )
      : status.twilioError;
    if (publicUrl) {
      status.publicUrlReachable = await fetch(`${publicUrl}/api/health`, { signal: AbortSignal.timeout(8000) })
        .then(r => r.ok)
        .catch(() => false);
    }
    return status;
  }

  // ── agents ──

  async listAgents(businessId: string): Promise<VoiceAgent[]> {
    await this.getDefaultAgent(businessId);
    return this.agentRepo.find({ where: { businessId }, order: { isDefault: 'DESC', createdAt: 'ASC' } });
  }

  /** The business's default agent, created with the insurance / mutual fund script on first use. */
  async getDefaultAgent(businessId: string): Promise<VoiceAgent> {
    const existing = await this.agentRepo.findOne({ where: { businessId, isDefault: true } });
    if (existing) return existing;
    return this.agentRepo.save(this.agentRepo.create({ ...DEFAULT_AGENT, businessId, isDefault: true }));
  }

  async getAgent(businessId: string, id?: string | null): Promise<VoiceAgent> {
    if (!id) return this.getDefaultAgent(businessId);
    const agent = await this.agentRepo.findOne({ where: { id, businessId } });
    if (!agent) throw new NotFoundException('Calling agent not found');
    return agent;
  }

  async createAgent(businessId: string, input: AgentInput): Promise<VoiceAgent> {
    await this.getDefaultAgent(businessId);
    const agent = this.agentRepo.create({
      ...DEFAULT_AGENT,
      ...this.cleanAgentInput(input),
      businessId,
      isDefault: false,
    });
    const saved = await this.agentRepo.save(this.checkAgent(agent));
    this.sim?.agentsChanged?.(businessId);
    return saved;
  }

  async updateAgent(businessId: string, id: string, input: AgentInput): Promise<VoiceAgent> {
    const agent = await this.getAgent(businessId, id);
    Object.assign(agent, this.cleanAgentInput(input));
    const saved = await this.agentRepo.save(this.checkAgent(agent));
    this.sim?.agentsChanged?.(businessId);
    return saved;
  }

  /** Rules that span fields, checked on the merged agent. */
  private checkAgent(agent: VoiceAgent): VoiceAgent {
    // A zero-length window would keep every call waiting forever.
    if (agent.callingStart === agent.callingEnd)
      throw new BadRequestException('Calling hours must start and end at different times');
    if (
      agent.callingStart > agent.callingEnd ||
      agent.callingStart < PERMITTED_START ||
      agent.callingEnd > PERMITTED_END
    )
      throw new BadRequestException(`Calling hours must be between ${PERMITTED_START} and ${PERMITTED_END}`);
    return agent;
  }

  async deleteAgent(businessId: string, id: string): Promise<void> {
    const agent = await this.getAgent(businessId, id);
    if (agent.isDefault) throw new BadRequestException('The default agent cannot be deleted');
    const busy = await this.callRepo.count({
      where: { agentId: id, status: In([AiCallStatus.QUEUED, ...ACTIVE_CALL_STATUSES]) },
    });
    if (busy > 0) throw new BadRequestException('This agent still has calls queued or in progress');
    await this.agentRepo.delete({ id, businessId });
    this.sim?.agentsChanged?.(businessId);
  }

  /** The voice this agent plays instead of talking (base64 of 8 kHz mu-law), or null to let the AI talk again. */
  async setRecording(
    businessId: string,
    id: string,
    voice: { name: string; audio: string } | null,
  ): Promise<VoiceAgent> {
    const agent = await this.getAgent(businessId, id);
    const bytes = voice ? Buffer.from(voice.audio, 'base64').length : 0;
    if (voice && (bytes < RECORDING_RATE || bytes > MAX_RECORDING_SECONDS * RECORDING_RATE)) {
      throw new BadRequestException(`A recorded voice must be 1 to ${MAX_RECORDING_SECONDS} seconds long`);
    }
    await this.agentRepo.update(agent.id, {
      recording: voice?.audio ?? null,
      recordingName: voice?.name.trim() ?? null,
      recordingSeconds: voice ? Math.ceil(bytes / RECORDING_RATE) : null,
    });
    return this.getAgent(businessId, id);
  }

  async getRecording(businessId: string, id: string): Promise<{ audio: string }> {
    const { recording } = await this.agentRepo.findOneOrFail({
      where: { id: (await this.getAgent(businessId, id)).id },
      select: { id: true, recording: true },
    });
    if (!recording) throw new NotFoundException('This agent has no recorded voice');
    return { audio: recording };
  }

  private cleanAgentInput(input: AgentInput): AgentInput {
    // Fields that were not sent arrive as undefined; kept, they would overwrite the saved ones.
    const out = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as AgentInput;
    for (const [field, value] of Object.entries(out)) {
      if (MAY_BE_EMPTY.has(field)) continue;
      if (value === null || (typeof value === 'string' && !value.trim()))
        throw new BadRequestException(`${field} cannot be empty`);
    }
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (out.callingStart !== undefined && !time.test(out.callingStart))
      throw new BadRequestException('callingStart must be HH:MM');
    if (out.callingEnd !== undefined && !time.test(out.callingEnd))
      throw new BadRequestException('callingEnd must be HH:MM');
    if (out.defaultLanguage !== undefined && !['gu-IN', 'hi-IN'].includes(out.defaultLanguage)) {
      throw new BadRequestException('defaultLanguage must be gu-IN or hi-IN');
    }
    if (out.callingTimezone !== undefined) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: out.callingTimezone });
      } catch {
        throw new BadRequestException('Unknown time zone');
      }
    }
    if (out.pace !== undefined) out.pace = Math.min(1.3, Math.max(0.8, Number(out.pace) || 1));
    if (out.maxCallSeconds !== undefined)
      out.maxCallSeconds = Math.min(900, Math.max(60, Math.round(out.maxCallSeconds)));
    if (out.concurrency !== undefined) out.concurrency = Math.min(10, Math.max(1, Math.round(out.concurrency)));
    if (out.maxAttempts !== undefined) out.maxAttempts = Math.min(5, Math.max(1, Math.round(out.maxAttempts)));
    if (out.retryAfterMinutes !== undefined)
      out.retryAfterMinutes = Math.min(1440, Math.max(5, Math.round(out.retryAfterMinutes)));
    return out;
  }

  // ── do-not-call ──

  /** Opted out on WhatsApp (DND tag or consent), or asked an AI call not to be called again. */
  async isDoNotCall(businessId: string, phone: string): Promise<boolean> {
    return (await this.doNotCallSet(businessId, [phone])).has(phone);
  }

  /** The E.164 numbers among `phones` that must not be called, in a few queries however long the list. */
  async doNotCallSet(businessId: string, phones: string[]): Promise<Set<string>> {
    const byId = new Map<string, string>();
    for (const phone of phones) {
      const digits = phone.replace(/\D/g, '');
      for (const id of [chatIdFor(phone), digits, `+${digits}`]) byId.set(id, phone);
    }
    const blocked = new Set<string>();
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      const chunk = ids.slice(i, i + LOOKUP_CHUNK);
      const consents = await this.consentRepo.find({
        where: { businessId, waContactId: In(chunk), status: ConsentStatus.OPTED_OUT },
        select: { waContactId: true },
      });
      for (const c of consents) blocked.add(byId.get(c.waContactId)!);
      const conversations = await this.conversationRepo.find({
        where: { businessId, chatId: In(chunk) },
        select: { chatId: true, tags: true },
      });
      for (const c of conversations) if (hasDndTag(c.tags)) blocked.add(byId.get(c.chatId)!);
    }
    for (let i = 0; i < phones.length; i += LOOKUP_CHUNK) {
      const refused = await this.callRepo.find({
        where: { businessId, phone: In(phones.slice(i, i + LOOKUP_CHUNK)), outcome: AiCallOutcome.DO_NOT_CALL },
        select: { phone: true },
      });
      for (const c of refused) blocked.add(c.phone);
    }
    return blocked;
  }

  /** Records a "do not call me" as a WhatsApp opt-out too, so campaigns stop even when no chat exists yet. */
  async markOptedOut(businessId: string, phone: string, db: EntityManager = this.consentRepo.manager): Promise<void> {
    const consents = db.getRepository(ContactConsent);
    const waContactId = chatIdFor(phone);
    const existing = await consents.findOne({ where: { businessId, waContactId, channel: 'whatsapp' } });
    if (existing?.status === ConsentStatus.OPTED_OUT) return;
    await consents.save({
      ...(existing ?? {}),
      businessId,
      waContactId,
      channel: 'whatsapp',
      status: ConsentStatus.OPTED_OUT,
      revokedAt: new Date(),
      source: 'ai_call',
    });
  }

  // ── queue ──

  async queueCall(
    businessId: string,
    input: {
      phone: string;
      name?: string | null;
      agentId?: string | null;
      leadId?: string | null;
      batchId?: string | null;
      greeting?: string | null;
      briefing?: string | null;
    },
  ): Promise<AiCall> {
    const phone = toE164(input.phone);
    if (!phone) throw new BadRequestException('Enter a valid mobile number, e.g. 98765 43210');
    const agent = await this.getAgent(businessId, input.agentId);
    if (input.leadId && !(await this.callRepo.manager.getRepository(Lead).existsBy({ id: input.leadId, businessId })))
      throw new NotFoundException('Lead not found');
    const active = await this.callRepo.findOne({
      where: { businessId, phone, status: In([AiCallStatus.QUEUED, ...ACTIVE_CALL_STATUSES]) },
    });
    const taken = () => new BadRequestException('This number already has a call queued or in progress');
    if (active) throw taken();
    const blocked = await this.isDoNotCall(businessId, phone);
    const call = this.callRepo.create({
      businessId,
      agentId: agent.id,
      batchId: input.batchId ?? null,
      leadId: input.leadId ?? null,
      phone,
      contactName: input.name?.trim().slice(0, 120) || null,
      channel: 'phone',
      greeting: input.greeting ?? null,
      briefing: input.briefing ?? null,
      status: blocked ? AiCallStatus.SKIPPED : AiCallStatus.QUEUED,
      error: blocked ? 'Contact opted out (DND)' : null,
      nextAttemptAt: blocked ? null : new Date(),
    });
    try {
      return await this.callRepo.save(call);
    } catch (err) {
      // Another request queued the number between the check and here.
      throw isUniqueViolation(err) ? taken() : err;
    }
  }

  async createBatch(
    businessId: string,
    input: { name: string; agentId?: string | null; contacts: CallContact[]; sendWhatsapp?: boolean; source?: string },
    retry = true,
  ): Promise<AiCallBatch & { queued: number; skipped: number }> {
    const agent = await this.getAgent(businessId, input.agentId);
    const contacts: CallContact[] = [];
    const seen = new Set<string>();
    for (const c of input.contacts.slice(0, MAX_BATCH_CONTACTS)) {
      const phone = toE164(c.phone);
      if (phone && !seen.has(phone)) {
        seen.add(phone);
        contacts.push({
          phone,
          name: c.name?.trim().slice(0, 120) || null,
          briefing: c.briefing?.trim().slice(0, 1000) || null,
        });
      }
    }
    if (contacts.length === 0) throw new BadRequestException('No valid phone numbers in this list');

    const busy = new Set(
      (
        await this.callRepo.find({
          where: { businessId, status: In([AiCallStatus.QUEUED, ...ACTIVE_CALL_STATUSES]) },
          select: { phone: true },
        })
      ).map(c => c.phone),
    );
    const optedOut = await this.doNotCallSet(
      businessId,
      contacts.map(c => c.phone),
    );
    const batch = this.batchRepo.create({
      businessId,
      agentId: agent.id,
      name: input.name.trim().slice(0, 150) || 'Call list',
      source: input.source === 'leads' ? 'leads' : 'upload',
      status: AiCallBatchStatus.RUNNING,
      totalContacts: contacts.length,
      sendWhatsapp: Boolean(input.sendWhatsapp),
    });
    let skipped = 0;
    const rows: AiCall[] = [];
    for (const c of contacts) {
      const blocked = busy.has(c.phone)
        ? 'Already queued in another list'
        : optedOut.has(c.phone)
          ? 'Contact opted out (DND)'
          : null;
      if (blocked) skipped++;
      rows.push(
        this.callRepo.create({
          businessId,
          agentId: agent.id,
          phone: c.phone,
          contactName: c.name,
          channel: 'phone',
          briefing: c.briefing ?? null,
          status: blocked ? AiCallStatus.SKIPPED : AiCallStatus.QUEUED,
          error: blocked,
          nextAttemptAt: blocked ? null : new Date(),
        }),
      );
    }
    // The list and its calls appear together: the dialer would otherwise close a RUNNING list that has no calls yet.
    try {
      await this.batchRepo.manager.transaction(async manager => {
        await manager.save(batch);
        for (const row of rows) row.batchId = batch.id;
        for (let i = 0; i < rows.length; i += 200) await manager.save(rows.slice(i, i + 200));
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // A number was queued elsewhere meanwhile and nothing was saved; the second look skips that number.
      if (retry) return this.createBatch(businessId, input, false);
      throw new BadRequestException('Some of these numbers are being queued elsewhere right now. Please try again');
    }
    return { ...batch, queued: rows.length - skipped, skipped };
  }

  async listBatches(
    businessId: string,
  ): Promise<Array<AiCallBatch & { counts: Record<string, number>; verified: number }>> {
    const batches = await this.batchRepo.find({ where: { businessId }, order: { createdAt: 'DESC' }, take: 100 });
    if (batches.length === 0) return [];
    const rows = await this.callRepo
      .createQueryBuilder('c')
      .select('c.batchId', 'batchId')
      .addSelect('c.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(CASE WHEN c.isVerifiedLead = :yes THEN 1 ELSE 0 END)', 'verified')
      .where('c.batchId IN (:...ids)', { ids: batches.map(b => b.id) })
      .setParameter('yes', true)
      .groupBy('c.batchId')
      .addGroupBy('c.status')
      .getRawMany<{ batchId: string; status: string; count: string; verified: string }>();
    return batches.map(b => {
      const mine = rows.filter(r => r.batchId === b.id);
      return {
        ...b,
        counts: Object.fromEntries(mine.map(r => [r.status, Number(r.count)])),
        verified: mine.reduce((sum, r) => sum + Number(r.verified || 0), 0),
      };
    });
  }

  async setBatchStatus(businessId: string, id: string, action: 'pause' | 'resume' | 'cancel'): Promise<AiCallBatch> {
    const batch = await this.batchRepo.findOne({ where: { id, businessId } });
    if (!batch) throw new NotFoundException('Call list not found');
    if (batch.status === AiCallBatchStatus.CANCELED || batch.status === AiCallBatchStatus.COMPLETED) {
      throw new BadRequestException(`This list is already ${batch.status}`);
    }
    if (action === 'cancel') {
      batch.status = AiCallBatchStatus.CANCELED;
      await this.callRepo.update(
        { batchId: id, status: AiCallStatus.QUEUED },
        { status: AiCallStatus.CANCELED, error: 'List cancelled' },
      );
    } else {
      batch.status = action === 'pause' ? AiCallBatchStatus.PAUSED : AiCallBatchStatus.RUNNING;
    }
    return this.batchRepo.save(batch);
  }

  // ── call log ──

  async listCalls(businessId: string, filters: CallFilters): Promise<{ items: AiCall[]; total: number }> {
    const qb = this.callRepo
      .createQueryBuilder('c')
      .where('c.businessId = :businessId', { businessId })
      .andWhere("c.channel = 'phone'");
    if (filters.status) qb.andWhere('c.status = :status', { status: filters.status });
    if (filters.verified !== undefined) qb.andWhere('c.isVerifiedLead = :verified', { verified: filters.verified });
    if (filters.batchId) qb.andWhere('c.batchId = :batchId', { batchId: filters.batchId });
    if (filters.search?.trim()) {
      qb.andWhere('(c.phone LIKE :q OR LOWER(c.contactName) LIKE LOWER(:q))', { q: `%${filters.search.trim()}%` });
    }
    // Conversations are long and the list never shows them; getCall() has them.
    const columns = this.callRepo.metadata.columns.map(c => c.propertyName).filter(name => name !== 'transcript');
    const [items, total] = await qb
      .select(columns.map(name => `c.${name}`))
      .orderBy('c.createdAt', 'DESC')
      .take(Math.min(200, Math.max(1, Number.isFinite(filters.limit) ? filters.limit! : 50)))
      .skip(Math.max(0, Number.isFinite(filters.offset) ? filters.offset! : 0))
      .getManyAndCount();
    return { items, total };
  }

  async getCall(businessId: string, id: string): Promise<AiCall> {
    const call = await this.callRepo.findOne({ where: { id, businessId, channel: Not(DELETED_CHANNEL) } });
    if (!call) throw new NotFoundException('Call not found');
    return call;
  }

  // ── deleting ──

  async deleteCall(businessId: string, id: string): Promise<void> {
    await this.eraseCalls([await this.getCall(businessId, id)]);
  }

  /** Everything known from calls with one number; returns how many calls that were. An opt-out is kept. */
  async deleteCallsOfNumber(businessId: string, number: string): Promise<number> {
    const phone = toE164(number);
    if (!phone) throw new BadRequestException('Enter a valid mobile number, e.g. 98765 43210');
    const deleted = await this.eraseCalls(await this.callRepo.find({ where: { businessId, phone } }));
    // The person also leaves every call list; an opt-out stays in the DND list.
    await this.callRepo.manager.getRepository(CallListContact).delete({ businessId, phone });
    return deleted;
  }

  /** Deletes calls older than AI_CALLING_RETENTION_DAYS; without that setting calls are kept. */
  async deleteOldCalls(): Promise<number> {
    const days = Number(process.env.AI_CALLING_RETENTION_DAYS);
    if (!(days > 0)) return 0;
    return this.eraseCalls(
      await this.callRepo.find({
        where: {
          channel: Not(DELETED_CHANNEL),
          status: Not(In([AiCallStatus.QUEUED, ...ACTIVE_CALL_STATUSES])),
          createdAt: LessThan(new Date(Date.now() - days * 24 * 60 * 60_000)),
        },
        take: 200,
      }),
    );
  }

  /** Pass `db` to erase them inside the caller's transaction. */
  async eraseCalls(calls: AiCall[], db: EntityManager = this.callRepo.manager): Promise<number> {
    if (calls.some(c => ACTIVE_CALL_STATUSES.includes(c.status))) {
      throw new BadRequestException('End this call first, then delete it');
    }
    const repo = db.getRepository(AiCall);
    const id = In(calls.map(c => c.id));
    await repo.update({ id, status: AiCallStatus.QUEUED }, { status: AiCallStatus.CANCELED, endedAt: new Date() });
    for (const c of calls) {
      // "Do not call me" may be known from this call only, and must outlive it.
      if (c.outcome === AiCallOutcome.DO_NOT_CALL && c.channel === 'phone')
        await this.markOptedOut(c.businessId, c.phone, db);
      if (c.telephonyProvider === 'sim') await this.sim?.forget(c, db);
    }
    const erased = await repo.update(
      { id, status: Not(In(ACTIVE_CALL_STATUSES)) },
      {
        channel: DELETED_CHANNEL,
        phone: '',
        contactName: null,
        leadId: null,
        greeting: null,
        briefing: null,
        transcript: null,
        summary: null,
        extracted: null,
        error: null,
        providerCallSid: null,
      },
    );
    aiCallingLog.clear(new Set(calls.map(c => c.id)));
    return erased.affected ?? 0;
  }

  async cancelCall(businessId: string, id: string): Promise<AiCall> {
    const call = await this.getCall(businessId, id);
    if (call.status !== AiCallStatus.QUEUED) throw new BadRequestException('Only a queued call can be cancelled');
    call.status = AiCallStatus.CANCELED;
    call.error = 'Cancelled by a team member';
    return this.callRepo.save(call);
  }

  async stats(businessId: string): Promise<Record<string, number>> {
    const rows = await this.callRepo
      .createQueryBuilder('c')
      .select('c.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('c.businessId = :businessId', { businessId })
      .andWhere("c.channel = 'phone'")
      .groupBy('c.status')
      .getRawMany<{ status: string; count: string }>();
    const verified = await this.callRepo.count({ where: { businessId, channel: 'phone', isVerifiedLead: true } });
    return { ...Object.fromEntries(rows.map(r => [r.status, Number(r.count)])), verified };
  }

  /** Phone calls placed for this business since midnight (Indian time) `days - 1` days ago, summed up. */
  async dashboard(businessId: string, days: DashboardDays, now = new Date()): Promise<CallDashboard> {
    // shortcut: reads the period's rows (six small columns) and sums in memory; move the sums to SQL past ~100k calls a month
    const rows = await this.callRepo.find({
      where: { businessId, channel: 'phone', createdAt: MoreThanOrEqual(dashboardStart(days, now)) },
      select: {
        createdAt: true,
        answeredAt: true,
        durationSeconds: true,
        isVerifiedLead: true,
        leadTemperature: true,
        outcome: true,
      },
    });
    return summarizeCalls(rows, days, now);
  }

  /** A browser test call: logged like a call but never dialled, never a lead, never messaged. */
  async createTestCall(
    businessId: string,
    agentId?: string | null,
    extra: { contactName?: string | null; greeting?: string | null; briefing?: string | null } = {},
  ): Promise<AiCall> {
    const agent = await this.getAgent(businessId, agentId);
    const blocked = (await this.limits?.allowance(businessId, 'calling'))?.blocked;
    if (blocked) throw new BadRequestException(blocked);
    const call = await this.callRepo.save(
      this.callRepo.create({
        businessId,
        agentId: agent.id,
        phone: 'browser',
        contactName: extra.contactName?.trim().slice(0, 120) || null,
        greeting: extra.greeting ?? null,
        briefing: extra.briefing ?? null,
        channel: 'browser',
        status: AiCallStatus.DIALING,
        startedAt: new Date(),
      }),
    );
    // Counted with this one already in, so requests sent together cannot all slip past the limit.
    const mine = { businessId, channel: 'browser' };
    const open = await this.callRepo.count({
      where: [
        { ...mine, status: AiCallStatus.IN_PROGRESS },
        { ...mine, status: AiCallStatus.DIALING, startedAt: MoreThan(new Date(Date.now() - BROWSER_CONNECT_MS)) },
      ],
    });
    if (open > MAX_BROWSER_CALLS) {
      await this.callRepo.delete(call.id);
      throw new BadRequestException(
        `${MAX_BROWSER_CALLS} browser calls are already running. End one, or try again in a minute`,
      );
    }
    this.logger.log(`Browser test call started for agent ${agent.id}`);
    return call;
  }

  async listTestCalls(businessId: string): Promise<AiCall[]> {
    return this.callRepo.find({ where: { businessId, channel: 'browser' }, order: { createdAt: 'DESC' }, take: 20 });
  }
}
