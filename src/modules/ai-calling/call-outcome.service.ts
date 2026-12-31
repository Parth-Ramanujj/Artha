import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { AiCall, AiCallOutcome, POSITIVE_OUTCOMES } from './entities/ai-call.entity';
import { AiCallBatch } from './entities/ai-call-batch.entity';
import { VoiceAgent } from './entities/voice-agent.entity';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { ConversationService } from '../conversation/conversation.service';
import { DND_TAG } from '../conversation/dnd';
import { AiService } from '../ai/ai.service';
import { CallListsService, listStatusOf } from './call-lists.service';
import { LeadService } from '../workflow/lead.service';
import { LeadClassifiedBy, LeadInterest, LeadTemperature } from '../workflow/entities/lead.entity';
import { MessageService } from '../message/message.service';
import { EngineRegistry } from '../../engine/engine-registry.service';
import {
  analysisPrompt,
  CallAnalysis,
  fillTemplate,
  parseAnalysis,
  parseScriptDraft,
  scriptDraftPrompt,
  type ScriptDraft,
  type ScriptDraftInput,
} from './call-brain';
import { asksNotToBeCalled } from './opt-out';
import type { ChatMessage } from './call-session';
import { chatIdFor } from './contacts';
import { AiCallingService } from './ai-calling.service';
import { ProviderSettingsService } from './provider-settings.service';
import { llmEndpointOf, openAiCompatibleStream } from './speech-router';
import { createLogger } from '../../common/services/logger.service';

const INTERESTS: Record<string, LeadInterest> = {
  insurance: LeadInterest.INSURANCE,
  mutual_fund: LeadInterest.MUTUAL_FUND,
  claim_support: LeadInterest.CLAIM_SUPPORT,
  general: LeadInterest.GENERAL,
};

const RETRY_TICK_MS = 60_000;
// A call whose summary failed is tried again this long after the last try, for a day.
const RETRY_AFTER_MS = 5 * 60_000;
const RETRY_FOR_MS = 24 * 60 * 60_000;
const SUMMARY_TIMEOUT_MS = 60_000;
const SUMMARY_PENDING = 'The call happened, but the automatic summary failed. It is tried again every few minutes.';

/** A recorded voice does not follow the agent's script, and what it says is not known here. */
const goalOf = (call: AiCall, agent: VoiceAgent): VoiceAgent =>
  call.heardSeconds == null
    ? agent
    : { ...agent, script: 'Play a recorded message (its words are not known) and hear what the customer answers.' };

/** What happens after a call: analysis, the lead, opt-outs and the WhatsApp follow-up. */
@Injectable()
export class CallOutcomeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('AiCallOutcome');
  private timer?: NodeJS.Timeout;
  private retrying = false;

  constructor(
    @InjectRepository(AiCall, 'data') private readonly callRepo: Repository<AiCall>,
    @InjectRepository(AiCallBatch, 'data') private readonly batchRepo: Repository<AiCallBatch>,
    @InjectRepository(VoiceAgent, 'data') private readonly agentRepo: Repository<VoiceAgent>,
    @InjectRepository(Session, 'data') private readonly sessionRepo: Repository<Session>,
    @InjectRepository(Conversation, 'data') private readonly conversationRepo: Repository<Conversation>,
    private readonly calling: AiCallingService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly leads?: LeadService,
    @Optional() private readonly messages?: MessageService,
    @Optional() private readonly conversations?: ConversationService,
    @Optional() private readonly engines?: EngineRegistry,
    @Optional() private readonly providers?: ProviderSettingsService,
    @Optional() private readonly lists?: CallListsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.retryPending().catch(err => this.logger.warn(`Summary retry failed: ${String(err)}`));
      void this.calling.deleteOldCalls().catch(err => this.logger.warn(`Deleting old calls failed: ${String(err)}`));
    }, RETRY_TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Calls the customer spoke on that still have no outcome, because the AI could not be reached. */
  async retryPending(now = new Date()): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    try {
      const pending = await this.callRepo.find({
        where: {
          channel: 'phone',
          summary: SUMMARY_PENDING,
          endedAt: MoreThan(new Date(now.getTime() - RETRY_FOR_MS)),
          updatedAt: LessThan(new Date(now.getTime() - RETRY_AFTER_MS)),
        },
        order: { updatedAt: 'ASC' },
        take: 5,
        select: { id: true },
      });
      for (const { id } of pending) await this.process(id, true);
    } finally {
      this.retrying = false;
    }
  }

  /** Null when the AI gave no usable answer: what happened on the call is then not known yet. */
  async analyse(call: AiCall, agent: VoiceAgent, customerSpoke: boolean): Promise<CallAnalysis | null> {
    if (!customerSpoke || !this.ai) return parseAnalysis('', false);
    try {
      const messages: ChatMessage[] = [
        { role: 'system', content: 'You analyse sales phone calls and answer with strict JSON only.' },
        { role: 'user', content: analysisPrompt(goalOf(call, agent), call.transcript ?? []) },
      ];
      // The same AI that held the conversation: a server set up without Groq would never get a summary.
      const endpoint = llmEndpointOf((await this.providers?.resolve()) ?? null, agent.model);
      let content = '';
      if (endpoint) {
        const signal = AbortSignal.timeout(SUMMARY_TIMEOUT_MS);
        const options = { maxTokens: 900, temperature: 0.1, signal };
        for await (const piece of openAiCompatibleStream(endpoint, messages, options)) content += piece;
      } else {
        const options = { model: agent.model, maxTokens: 900, temperature: 0.1, reasoningEffort: 'low' as const };
        ({ content } = await this.ai.complete(messages, options));
      }
      if (!/"outcome"\s*:\s*"\w/.test(content)) throw new Error('the AI answer has no outcome');
      return parseAnalysis(content, true);
    } catch (err) {
      this.logger.warn(`Call analysis failed for ${call.id}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The AI writes an agent's script from a few words of the owner (plan 031); nothing is saved. */
  async draftScript(model: string, input: ScriptDraftInput): Promise<ScriptDraft> {
    const failed = () => new BadGatewayException('The AI did not answer, try again');
    if (!this.ai) throw failed();
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: 'You write sales call scripts for small businesses and answer with strict JSON only.',
      },
      { role: 'user', content: scriptDraftPrompt(input) },
    ];
    let content = '';
    try {
      const endpoint = llmEndpointOf((await this.providers?.resolve()) ?? null, model);
      if (endpoint) {
        const options = { maxTokens: 1500, temperature: 0.4, signal: AbortSignal.timeout(30_000) };
        for await (const piece of openAiCompatibleStream(endpoint, messages, options)) content += piece;
      } else {
        ({ content } = await this.ai.complete(messages, {
          model,
          maxTokens: 1500,
          temperature: 0.4,
          reasoningEffort: 'low' as const,
        }));
      }
    } catch (err) {
      this.logger.warn(`Script draft failed: ${err instanceof Error ? err.message : String(err)}`);
      throw failed();
    }
    const draft = parseScriptDraft(content);
    if (!draft) throw failed();
    return draft;
  }

  /** Runs once per finished call. Test calls are analysed but never become leads or get messages. */
  async process(callId: string, customerSpoke: boolean): Promise<void> {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) return;
    const agent = await this.agentRepo.findOne({ where: { id: call.agentId } });
    if (!agent) return;

    // Obeyed before anything that can fail.
    const refused = asksNotToBeCalled(call.transcript ?? []);
    if (refused && call.outcome !== AiCallOutcome.DO_NOT_CALL) {
      call.outcome = AiCallOutcome.DO_NOT_CALL;
      await this.callRepo.save(call);
      if (call.channel === 'phone') await this.markDoNotCall(call, agent);
    }

    const analysis = await this.analyse(call, agent, customerSpoke);
    if (!analysis) {
      // update(), not save(): it always moves updatedAt, which spaces the retries.
      await this.callRepo.update(call.id, { summary: SUMMARY_PENDING });
      return;
    }
    if (refused) {
      Object.assign(analysis, { outcome: AiCallOutcome.DO_NOT_CALL, isVerifiedLead: false });
      Object.assign(analysis.extracted, { score: 0, nextStep: null });
    }
    call.summary = analysis.summary;
    call.sentiment = analysis.sentiment;
    call.outcome = analysis.outcome;
    call.extracted = analysis.extracted;
    call.isVerifiedLead = analysis.isVerifiedLead;
    call.leadTemperature = analysis.temperature;
    if (!call.contactName && analysis.extracted.name) call.contactName = analysis.extracted.name;
    // Deleted while the AI was writing: saving now would bring the person's data back.
    if (!(await this.callRepo.existsBy({ id: call.id, channel: call.channel }))) return;
    await this.callRepo.save(call);
    if (call.channel !== 'phone') return;
    if (call.telephonyProvider === 'sim') this.calling.sim?.aiCallsChanged?.(call.businessId);

    if (analysis.outcome === AiCallOutcome.DO_NOT_CALL && !refused) await this.markDoNotCall(call, agent);
    // From an own SIM every positive reply is a lead, not only one that meets the agent's rule.
    const positive = call.telephonyProvider === 'sim' && POSITIVE_OUTCOMES.includes(analysis.outcome);
    if (analysis.isVerifiedLead || positive) await this.saveLead(call, agent, analysis);
    await this.lists
      ?.recordCall(call.businessId, call.phone, {
        status: listStatusOf(analysis.outcome),
        summary: analysis.summary,
        nextStep: analysis.extracted.nextStep ?? null,
        score: analysis.extracted.score ?? null,
        temperature: analysis.temperature,
        leadId: call.leadId,
      })
      .catch(err => this.logger.warn(`Call list update for call ${call.id} failed: ${String(err)}`));
    if (analysis.isVerifiedLead) {
      const batch = call.batchId ? await this.batchRepo.findOne({ where: { id: call.batchId } }) : null;
      if (batch?.sendWhatsapp || agent.whatsappFollowup) {
        await this.sendWhatsapp(call.businessId, call.id).catch(err =>
          this.logger.warn(
            `WhatsApp follow-up for call ${call.id} failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    }
  }

  private async saveLead(call: AiCall, agent: VoiceAgent, analysis: CallAnalysis): Promise<void> {
    if (!this.leads) return;
    try {
      const x = analysis.extracted;
      const interest = INTERESTS[x.interest ?? 'general'] ?? LeadInterest.GENERAL;
      const lead = await this.leads.createOrUpdateLead({
        businessId: call.businessId,
        chatId: chatIdFor(call.phone),
        customerPhone: call.phone.replace(/\D/g, ''),
        customerName: x.name ?? call.contactName ?? undefined,
        mainService:
          interest === LeadInterest.MUTUAL_FUND
            ? 'mutual_fund'
            : interest === LeadInterest.GENERAL
              ? 'general'
              : 'insurance',
        selectedService: 'ai_call',
        issueDescription:
          [
            x.need,
            x.callbackTime ? `Call back: ${x.callbackTime}` : null,
            x.notes,
            x.nextStep ? `Next: ${x.nextStep}` : null,
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
        pincode: x.pincode ?? '',
        city: x.city ?? undefined,
        metadata: {
          source: 'ai_call',
          callId: call.id,
          agentId: agent.id,
          summary: analysis.summary,
          score: x.score ?? null,
          nextStep: x.nextStep ?? null,
        },
      });
      await this.leads.applyAutoClassification(lead.id, {
        temperature: analysis.temperature as LeadTemperature,
        interest,
        classifiedBy: LeadClassifiedBy.AI,
        reason: `AI call: ${analysis.summary}`.slice(0, 300),
      });
      call.leadId = lead.id;
      await this.callRepo.save(call);
    } catch (err) {
      this.logger.warn(`Could not save lead for call ${call.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Tags every WhatsApp chat with this number "dnd", so campaigns and follow-ups skip it too. */
  private async markDoNotCall(call: AiCall, agent: VoiceAgent): Promise<void> {
    await this.calling.markOptedOut(call.businessId, call.phone);
    const chatId = chatIdFor(call.phone);
    const chats = await this.conversationRepo.find({ where: { businessId: call.businessId, chatId } });
    if (chats.length === 0 && this.conversations) {
      const sessionId = await this.whatsappSession(call.businessId, agent);
      if (sessionId) chats.push(await this.conversations.getOrCreateConversation(call.businessId, sessionId, chatId));
    }
    for (const chat of chats) {
      if (!(chat.tags ?? []).includes(DND_TAG)) {
        await this.conversationRepo.update(chat.id, { tags: [...(chat.tags ?? []), DND_TAG] });
      }
    }
  }

  /** The agent's WhatsApp number if set (and this business's own), otherwise the business's first connected one. */
  private async whatsappSession(businessId: string, agent: VoiceAgent): Promise<string | null> {
    if (agent.whatsappSessionId) {
      const own = await this.sessionRepo.findOne({
        where: { id: agent.whatsappSessionId, businessId },
        select: { id: true },
      });
      if (own) return own.id;
    }
    const sessions = await this.sessionRepo.find({
      where: { businessId, status: In([SessionStatus.READY]) },
      select: { id: true },
      order: { updatedAt: 'DESC' },
    });
    const live = sessions.find(s => !this.engines || this.engines.get(s.id));
    return live?.id ?? null;
  }

  /** Sends the agent's WhatsApp message to a verified lead; also used by the dashboard button. */
  async sendWhatsapp(businessId: string, callId: string): Promise<AiCall> {
    const call = await this.calling.getCall(businessId, callId);
    if (call.channel !== 'phone') throw new BadRequestException('Test calls have no WhatsApp number');
    if (call.whatsappSentAt) throw new BadRequestException('The WhatsApp message was already sent');
    if (await this.calling.isDoNotCall(businessId, call.phone)) {
      throw new BadRequestException('This contact opted out (DND); no message was sent');
    }
    const agent = await this.calling.getAgent(businessId, call.agentId);
    const template = agent.whatsappMessage?.trim();
    if (!template) throw new BadRequestException('Write the WhatsApp message in the agent settings first');
    const sessionId = await this.whatsappSession(businessId, agent);
    if (!sessionId || !this.messages) throw new BadRequestException('No connected WhatsApp number to send from');
    const text = fillTemplate(template, {
      name: call.extracted?.name ?? call.contactName,
      persona: agent.personaName,
      company: agent.companyName,
    });
    // Claim the send first so the automatic follow-up and the dashboard button cannot both send it.
    const sentAt = new Date();
    const claim = await this.callRepo.update({ id: call.id, whatsappSentAt: IsNull() }, { whatsappSentAt: sentAt });
    if (!claim.affected) throw new BadRequestException('The WhatsApp message was already sent');
    try {
      await this.messages.sendText(sessionId, { chatId: chatIdFor(call.phone), text });
    } catch (err) {
      await this.callRepo.update(call.id, { whatsappSentAt: null });
      throw err;
    }
    call.whatsappSentAt = sentAt;
    return call;
  }
}
