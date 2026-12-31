import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { AiService } from '../ai/ai.service';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesChannelName,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from './entities/sales-agent.entity';
import type { InboundReply } from './channels/sales-channel';
import {
  fence,
  Intent,
  INTENTS,
  isEscalation,
  isOptOut,
  looksLikeMetaReply,
  nextStage,
  parseIntent,
  preSendProblems,
  UNTRUSTED_RULE,
} from './sales-rules';
import { KeyedMutationQueue } from '../../common/utils/keyed-mutation-queue';
import { optOutPerson, samePerson } from './do-not-contact';
import { addToThread, inOrder } from './thread';
import { SalesWriterService } from './writer.service';

const REPLY_GUIDE: Partial<Record<Intent, string>> = {
  interested:
    'They are interested. Answer briefly and move to the goal (suggest a time or share the booking link). Under 80 words.',
  objection:
    'They raised an objection. Acknowledge it, answer honestly with one point, ask one question. Under 100 words.',
  question:
    'They asked a question. Answer it directly and truthfully from what you know, then one light next step. Under 100 words.',
  wrong_person: 'You reached the wrong person. Thank them and ask who handles this. Under 50 words.',
};

export type HandleOutcome =
  'duplicate' | 'opted_out' | 'escalated' | 'lost' | 'ooo' | 'drafted' | 'needs_human' | 'held';

@Injectable()
export class SalesReplyHandlerService {
  private readonly logger = new Logger(SalesReplyHandlerService.name);
  /** The messages of one prospect are handled one after the other. */
  private readonly turns = new KeyedMutationQueue();

  constructor(
    private readonly ai: AiService,
    private readonly writer: SalesWriterService,
    @InjectRepository(SalesProspect, 'data') private readonly prospects: Repository<SalesProspect>,
    @InjectRepository(SalesConversation, 'data') private readonly conversations: Repository<SalesConversation>,
    @InjectRepository(SalesOutboxItem, 'data') private readonly outbox: Repository<SalesOutboxItem>,
    @InjectRepository(SalesActivity, 'data') private readonly activity: Repository<SalesActivity>,
  ) {}

  /** Records a prospect's reply, stops their sequence, classifies it and drafts an answer when one is due. */
  async handle(
    config: SalesAgentConfig,
    prospect: SalesProspect,
    channel: SalesChannelName,
    reply: InboundReply,
    onOptOut?: () => Promise<void>,
  ): Promise<HandleOutcome> {
    // A STOP counts at once, not after the model has finished with an earlier message.
    const stopped =
      isOptOut(reply.text) &&
      !(await this.alreadyHandled(prospect.id, reply.ref)) &&
      (await optOutPerson(this.prospects, this.outbox, prospect));
    return inOrder(this.turns, prospect.id, () => this.process(config, prospect.id, channel, reply, stopped, onOptOut));
  }

  private async alreadyHandled(prospectId: string, ref: string): Promise<boolean> {
    const conv = await this.conversations.findOne({ where: { prospectId } });
    return !!conv?.thread.some(e => e.ref === ref);
  }

  private async process(
    config: SalesAgentConfig,
    prospectId: string,
    channel: SalesChannelName,
    reply: InboundReply,
    /** This message opted them out just now. */
    stopped: boolean,
    onOptOut?: () => Promise<void>,
  ): Promise<HandleOutcome> {
    const { businessId } = config;
    const prospect = await this.prospects.findOne({ where: { id: prospectId } });
    if (!prospect) return 'duplicate'; // deleted while this waited its turn
    const conv = await addToThread(
      this.conversations,
      { businessId, prospectId, channel },
      { from: 'prospect', text: reply.text, ref: reply.ref },
    );
    if (!conv) return 'duplicate';
    const handedOver = conv.status === 'needs_human';
    // Answer where they wrote: a lead reached on WhatsApp and then email may reply on either.
    conv.channel = channel;

    if (stopped || prospect.status === 'opted_out') {
      // Still recorded, never answered; a legal threat, or a chat a person already has, stays with a person.
      const escalated = isEscalation(reply.text);
      await this.conversations.update(conv.id, {
        channel,
        ...(stopped ? { intent: 'unsubscribe', stage: 'closed_lost' } : {}),
        ...(escalated ? { status: 'needs_human' } : stopped && !handedOver ? { status: 'closed' } : {}),
      });
      if (stopped) await this.recordOptOut(businessId, prospectId, channel, reply.text, onOptOut);
      return escalated && !stopped ? 'escalated' : 'opted_out';
    }

    // Stop-on-reply: nothing scheduled goes out once they have answered, also where they are a lead twice.
    const same = await this.prospects.find({
      where: [{ id: prospectId }, ...samePerson(prospect)],
      select: { id: true },
    });
    const ids = same.map(p => p.id);
    await this.outbox.update(
      { prospectId: In(ids), status: In(['pending_review', 'approved']) },
      { status: 'cancelled', error: 'stopped: the prospect replied' },
    );
    await this.prospects.update({ id: prospectId, status: Not('opted_out') }, { status: 'replied' });
    await this.prospects.update({ id: In(ids), status: Not(In(['opted_out', 'lost'])) }, { status: 'replied' });

    // With a person until the steps below finish, so a failure or restart half-way never leaves it unseen.
    await this.conversations.update(conv.id, { channel, status: 'needs_human' });
    if (handedOver || reply.forPerson) return 'needs_human';

    const intent = await this.classify(reply.text);
    conv.intent = intent;
    conv.stage = nextStage(conv.stage, intent, reply.text);
    let outcome: HandleOutcome;

    if (intent === 'unsubscribe') {
      await optOutPerson(this.prospects, this.outbox, prospect);
      conv.status = 'closed';
      await this.recordOptOut(businessId, prospectId, channel, reply.text, onOptOut);
      outcome = 'opted_out';
    } else if (intent === 'escalate') {
      conv.status = 'needs_human';
      await this.log(businessId, 'escalation', { prospectId, message: reply.text });
      outcome = 'escalated';
    } else if (intent === 'not_interested') {
      await this.prospects.update({ id: prospectId, status: 'replied' }, { status: 'lost' });
      conv.status = 'closed';
      outcome = 'lost';
    } else if (intent === 'ooo') {
      outcome = 'ooo';
    } else {
      conv.status = 'open';
      outcome = await this.draftReply(config, prospect, conv, intent, reply);
    }

    // Only these three, and only if nobody closed or reopened the chat while the AI was reading.
    await this.conversations.update(
      { id: conv.id, status: 'needs_human' },
      { intent, stage: conv.stage, status: conv.status },
    );
    return outcome;
  }

  private async recordOptOut(
    businessId: string,
    prospectId: string,
    channel: SalesChannelName,
    message: string,
    onOptOut?: () => Promise<void>,
  ) {
    await this.log(businessId, 'opt_out', { prospectId, channel, message });
    await onOptOut?.().catch(err => this.logger.warn(`Opt-out hook failed: ${String(err)}`));
  }

  private async classify(text: string): Promise<Intent> {
    if (isOptOut(text)) return 'unsubscribe';
    if (isEscalation(text)) return 'escalate';
    try {
      const { content } = await this.ai.complete(
        [
          {
            role: 'system',
            content: `Classify a prospect's reply to sales outreach. Answer with exactly one label: ${INTENTS.join(', ')}. When unsure prefer unsubscribe over not_interested, and escalate over anything else. ${UNTRUSTED_RULE}`,
          },
          { role: 'user', content: fence(text, 'prospect-reply') },
        ],
        { maxTokens: 20, temperature: 0 },
      );
      return parseIntent(content);
    } catch (err) {
      this.logger.warn(`Reply classification failed: ${err instanceof Error ? err.message : String(err)}`);
      return 'escalate';
    }
  }

  private async draftReply(
    config: SalesAgentConfig,
    prospect: SalesProspect,
    conv: SalesConversation,
    intent: Intent,
    reply: InboundReply,
  ): Promise<HandleOutcome> {
    const history = conv.thread
      .slice(-6)
      .map(e => `${e.from === 'agent' ? 'You' : 'Prospect'}: ${e.text}`)
      .join('\n');
    const objections = Object.entries(config.product.objectionResponses ?? {})
      .filter(([trigger]) => reply.text.toLowerCase().includes(trigger.toLowerCase()))
      .map(([trigger, answer]) => `If they say "${trigger}": ${answer}`)
      .join('\n');
    const style =
      conv.channel === 'whatsapp'
        ? 'This is WhatsApp: short, conversational, no subject, no sign-off block.'
        : 'This is email: plain text, no subject line in the body.';

    let body = '';
    try {
      const { content } = await this.ai.complete(
        [
          { role: 'system', content: this.writer.systemPrompt(config) },
          {
            role: 'user',
            content: [
              `Conversation stage: ${conv.stage}. Their intent: ${intent}.`,
              REPLY_GUIDE[intent] ?? '',
              style,
              'Rules: one "no" is enough, never push after a refusal. Never invent facts, prices or promises. No em dashes, no exclamation marks.',
              objections ? `Owner's answers to objections:\n${objections}` : '',
              `Conversation so far:\n${fence(history, 'conversation')}`,
              'Write ONLY the reply text.',
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
        { maxTokens: 400, temperature: 0.6 },
      );
      body = content.trim();
    } catch (err) {
      this.logger.warn(`Reply drafting failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    const subject = conv.channel === 'email' ? `Re: ${(reply.subject || 'your message').replace(/^re:\s*/i, '')}` : '';
    if (!body || looksLikeMetaReply(body) || preSendProblems(conv.channel, 'reply', { subject, body }).length) {
      conv.status = 'needs_human';
      return 'needs_human';
    }
    const draft = await this.outbox.save(
      this.outbox.create({
        businessId: config.businessId,
        prospectId: prospect.id,
        channel: conv.channel,
        kind: 'reply',
        step: 0,
        subject: subject.slice(0, 200),
        body,
        inReplyTo: reply.ref.slice(0, 300),
        status: config.requireApproval ? 'pending_review' : 'approved',
        approvedBy: config.requireApproval ? '' : 'autopilot',
        sendAt: new Date(),
      }),
    );
    // The AI took its time: a STOP, or the owner ending this lead, that came in meanwhile wins.
    if (!(await this.prospects.count({ where: { id: prospect.id, status: 'replied' } }))) {
      await this.outbox.update(draft.id, { status: 'cancelled', error: 'the prospect changed while this was written' });
      // Deleted meanwhile: their texts go too.
      if (!(await this.prospects.count({ where: { id: prospect.id } }))) await this.outbox.delete({ id: draft.id });
      return 'lost';
    }
    return config.requireApproval ? 'held' : 'drafted';
  }

  private async log(businessId: string, type: string, details: Record<string, unknown>) {
    await this.activity.save(this.activity.create({ businessId, type, details }));
  }
}
