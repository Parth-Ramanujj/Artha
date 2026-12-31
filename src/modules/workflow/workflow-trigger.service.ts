import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HookManager } from '../../core/hooks';
import { WorkflowService } from './workflow.service';
import { WorkflowExecutor, TriggerContext } from './workflow-executor.service';
import { TriggerType, WorkflowDefinition } from './entities/workflow-definition.entity';
import { RunStatus } from './entities/workflow-run.entity';
import { Session } from '../session/entities/session.entity';
import { createLogger } from '../../common/services/logger.service';
import { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';
import { createHash } from 'crypto';
import { BusinessService } from '../business/business.service';
import { ConversationService, isHeldForPerson } from '../conversation/conversation.service';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { AiService } from '../ai/ai.service';
import { AiAgentService } from '../ai/ai-agent.service';
import { Optional } from '@nestjs/common';
import { isFreshPersonalMessage, WORKFLOW_MAX_MESSAGE_AGE_MS } from './inbound-message-filter';
import { DND_TAG, hasDndTag, isOptInMessage } from '../conversation/dnd';
import { SALES_AGENT_TAG } from '../sales-agent/sales-rules';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { WhatsAppLogsService, type EventLevel } from '../whatsapp-logs/whatsapp-logs.service';

/** Messages already answered, so a repeat of the same message gets no second reply. */
const SEEN_MAX = 5000;
/** Without text the AI cannot read these, but the customer expects an answer; a sticker needs none. */
const FOR_A_PERSON = new Set(['image', 'video', 'audio', 'voice', 'document', 'location', 'contact']);
/** People send one question as several messages: the AI waits this long and answers them together. */
const REPLY_WAIT_MS = 2500;
/** An answer that takes longer than this no longer holds up the next one in its chat. */
const REPLY_MAX_MS = 120_000;

@Injectable()
export class WorkflowTriggerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('WorkflowTrigger');
  private readonly hookIds: string[] = [];
  private readonly seen = new Set<string>();
  private readonly replyWaitMs: number = REPLY_WAIT_MS;
  // shortcut: memory only, so messages that wait while the server stops stay unanswered in the inbox, and two
  // servers on one number each answer; use a queue in the database when either happens often.
  private readonly waiting = new Map<string, IncomingMessage[]>();
  private readonly answering = new Map<string, Promise<void>>();

  constructor(
    private readonly hookManager: HookManager,
    private readonly workflowService: WorkflowService,
    private readonly executor: WorkflowExecutor,
    @InjectRepository(Session, 'data')
    private readonly sessionRepo: Repository<Session>,
    private readonly businessService: BusinessService,
    @Optional()
    private readonly conversationService?: ConversationService,
    @Optional()
    private readonly aiService?: AiService,
    @Optional()
    private readonly aiAgents?: AiAgentService,
    @Optional()
    private readonly logs?: WhatsAppLogsService,
    @Optional()
    private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit(): void {
    this.hookIds.push(
      this.hookManager.register(
        'workflow-trigger',
        'message:received',
        hookCtx => {
          const msg = hookCtx.data as IncomingMessage;
          if (!hookCtx.sessionId || !isFreshPersonalMessage(msg, WORKFLOW_MAX_MESSAGE_AGE_MS)) {
            return Promise.resolve({ continue: true });
          }

          // Meta re-sends a webhook it thinks we missed (e.g. while the server was waking up), and a
          // number connected twice delivers each message to both sessions: answer each message once.
          if (!this.firstTime(msg)) {
            this.note(
              hookCtx.sessionId,
              msg,
              'automation.duplicate',
              'warning',
              'The same message arrived again (Meta re-sent it, or this number is connected twice); it was not answered again.',
            );
            return Promise.resolve({ continue: true });
          }
          void this.handleMessageTrigger(hookCtx.sessionId, msg).catch(err =>
            this.logger.error('Workflow trigger error', err instanceof Error ? err.message : String(err)),
          );
          return Promise.resolve({ continue: true });
        },
        900,
      ),
    );

    this.logger.log('Workflow triggers registered');
  }

  onModuleDestroy(): void {
    for (const id of this.hookIds) {
      this.hookManager.unregister(id);
    }
  }

  /**
   * Runs workflows for an Instagram / Facebook DM: answers a waiting question first, otherwise starts the
   * first matching published "message received" / "keyword" workflow. Returns true when a workflow took
   * the message, so the caller's own auto-reply stays quiet. WhatsApp messages never come through here.
   */
  async handleSocialMessage(input: {
    businessId: string;
    accountId: string;
    chatId: string;
    text: string;
    messageId: string;
    contactName?: string;
    channel: 'instagram' | 'facebook' | 'telegram' | 'youtube' | 'x' | 'linkedin';
  }): Promise<boolean> {
    const { businessId, accountId, chatId } = input;
    const ctx: TriggerContext = {
      businessId,
      sessionId: accountId,
      chatId,
      contactTags: [],
      messageBody: input.text,
      messageType: 'text',
      metadata: {
        contactName: input.contactName,
        name: input.contactName,
        channel: input.channel,
        messageId: input.messageId,
      },
    };

    const paused = await this.workflowService.findActivePausedRun(businessId, accountId, chatId);
    if (paused) {
      const wf = await this.workflowService.findOne(paused.workflowId, businessId).catch(() => null);
      if (!wf) {
        await this.workflowService.updateRunStatus(paused.id, RunStatus.FAILED, {
          failureReason: 'Workflow no longer exists',
        });
      } else {
        const outcome = await this.executor.resume(wf, paused, ctx, input.text, {
          id: input.messageId,
          timestamp: Date.now(),
        });
        if (outcome !== 'restart') return true;
      }
    }

    const workflows = [
      ...(await this.workflowService.getPublishedWorkflowsForTrigger(businessId, TriggerType.KEYWORD_MATCH)),
      ...(await this.workflowService.getPublishedWorkflowsForTrigger(businessId, TriggerType.MESSAGE_RECEIVED)),
    ];
    for (const workflow of workflows) {
      const def = workflow.definition;
      if (
        !this.executor.evaluateTrigger(def.trigger, ctx) ||
        !this.executor.evaluateConditions(def.conditions ?? [], ctx)
      ) {
        continue;
      }
      const run = await this.workflowService.createRun(
        workflow,
        { ...(ctx.metadata ?? {}), messageBody: input.text.slice(0, 500) },
        accountId,
        this.buildIdempotencyKey(workflow.id, input.messageId, accountId),
        chatId,
      );
      if (run) {
        void this.executor
          .execute(workflow, run, ctx)
          .catch(err =>
            this.logger.error(
              `Workflow execution failed: workflow=${workflow.id} run=${run.id}`,
              err instanceof Error ? err.message : String(err),
            ),
          );
      }
      return true;
    }
    return false;
  }

  private async handleMessageTrigger(sessionId: string, msg: IncomingMessage): Promise<void> {
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
      select: { id: true, businessId: true },
    });
    const businessId = session?.businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;

    const contactName = msg.contact?.pushName || msg.contact?.name;
    let conv: Conversation | null = null;
    if (this.conversationService) {
      try {
        conv = await this.conversationService.getOrCreateConversation(businessId, sessionId, msg.chatId, contactName);
      } catch {
        // conversation creation is non-blocking
      }
    }

    // The opt-out confirmation tells the customer to send START to resume; honour it here so campaigns
    // and follow-ups reach them again.
    if (conv && this.conversationService && hasDndTag(conv.tags) && isOptInMessage(msg.body)) {
      try {
        const tags = (conv.tags ?? []).filter(t => t !== DND_TAG);
        conv = await this.conversationService.updateConversation(conv.id, businessId, { tags });
        this.logger.log(`Opt-in: removed DND for ${msg.chatId}`);
      } catch (err) {
        this.logger.warn(`Could not clear DND for ${msg.chatId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if ((await this.businessService.suspendedIds()).includes(businessId)) {
      this.note(sessionId, msg, 'ai.skipped', 'warning', 'No automatic answer: this business is deactivated.');
      return;
    }

    if (await this.limits?.planEnded(businessId, 'whatsapp')) {
      this.note(
        sessionId,
        msg,
        'ai.skipped',
        'warning',
        'No automatic answer: the plan of the WhatsApp agent has ended. Renew it to switch it on again.',
      );
      return;
    }

    // Shared by a resumed run and a new one, so tags, assignment, handoff and {{name}} keep working
    // after the first question.
    const ctx: TriggerContext = {
      businessId,
      sessionId,
      chatId: msg.chatId,
      conversationId: conv?.id,
      conversationStatus: conv?.status,
      assignedTo: conv?.assignedTo || undefined,
      contactTags: conv?.tags || [],
      messageBody: msg.body,
      messageType: msg.type,
      metadata: {
        from: msg.from,
        to: msg.to,
        messageId: msg.id,
        timestamp: msg.timestamp,
        contactName,
        name: contactName,
      },
    };

    // 1. A run in this chat waiting for the customer's answer gets the message first.
    const activePausedRun = await this.workflowService.findActivePausedRun(businessId, sessionId, msg.chatId);
    if (activePausedRun) {
      let pausedWf: WorkflowDefinition | null = null;
      try {
        pausedWf = await this.workflowService.findOne(activePausedRun.workflowId, businessId);
      } catch (err) {
        // The workflow was deleted while the customer was answering; close the orphan and start fresh.
        this.logger.error(
          `Failed to load workflow for paused run ${activePausedRun.id}`,
          err instanceof Error ? err.message : String(err),
        );
        await this.workflowService.updateRunStatus(activePausedRun.id, RunStatus.FAILED, {
          failureReason: 'Workflow no longer exists',
        });
      }
      if (pausedWf) {
        const outcome = await this.executor.resume(pausedWf, activePausedRun, ctx, msg.body || '', {
          id: msg.id,
          timestamp: msg.timestamp,
          flowReply: msg.flowReply,
        });
        // 'restart' ("menu", "hi"…) ended the wait; let the message start workflows like a new chat.
        if (outcome !== 'restart') {
          this.note(
            sessionId,
            msg,
            'automation.handled',
            'info',
            `The waiting workflow “${pausedWf.name}” took this message as its answer.`,
          );
          return;
        }
      }
    }

    const messageReceivedWorkflows = await this.workflowService.getPublishedWorkflowsForTrigger(
      businessId,
      TriggerType.MESSAGE_RECEIVED,
    );
    const keywordMatchWorkflows = await this.workflowService.getPublishedWorkflowsForTrigger(
      businessId,
      TriggerType.KEYWORD_MATCH,
    );
    // A keyword workflow is the more specific match, so it is tried before catch-all ones.
    const allWorkflows = [...keywordMatchWorkflows, ...messageReceivedWorkflows];

    let matched = 0;
    for (const workflow of allWorkflows) {
      // The same checks execute() makes, made up front: no run for a workflow that would not act, and
      // the AI assistant only answers when no workflow claims the message.
      const def = workflow.definition;
      if (
        !this.executor.evaluateTrigger(def.trigger, ctx) ||
        !this.executor.evaluateConditions(def.conditions ?? [], ctx)
      ) {
        continue;
      }
      matched++;

      const idempotencyKey = this.buildIdempotencyKey(workflow.id, msg.id, sessionId);

      const run = await this.workflowService.createRun(
        workflow,
        // the message text makes a run findable in Execution History ("who wrote report?")
        { ...(ctx.metadata ?? {}), messageBody: (ctx.messageBody ?? '').slice(0, 500) },
        sessionId,
        idempotencyKey,
        msg.chatId,
      );
      if (run) {
        void this.executor
          .execute(workflow, run, ctx)
          .catch(err =>
            this.logger.error(
              `Workflow execution failed: workflow=${workflow.id} run=${run.id}`,
              err instanceof Error ? err.message : String(err),
            ),
          );
      }
      // One workflow per message: two matching flows would each greet the customer and leave two
      // waiting runs in one chat.
      this.note(
        sessionId,
        msg,
        'automation.handled',
        'info',
        `Workflow “${workflow.name}” answered this message (AI stays quiet when a workflow matches).`,
      );
      break;
    }

    if (matched === 0 && this.aiService) await this.answerTogether(sessionId, businessId, msg, conv);
  }

  /** One AI answer at a time in a chat, to all messages that arrived since the last one. */
  private async answerTogether(
    sessionId: string,
    businessId: string,
    msg: IncomingMessage,
    conv: Conversation | null,
  ): Promise<void> {
    const key = `${sessionId}:${msg.chatId}`;
    const open = this.waiting.get(key);
    if (open) {
      open.push(msg);
      return;
    }
    const messages = [msg];
    this.waiting.set(key, messages);
    const before = this.answering.get(key);
    const answer = (async () => {
      if (this.replyWaitMs > 0) await new Promise(resolve => setTimeout(resolve, this.replyWaitMs));
      if (before) await finished(before, REPLY_MAX_MS);
      this.waiting.delete(key);
      // A person may have taken the chat, or been asked for, since the message came in.
      const now = conv
        ? await this.conversationService?.getOrCreateConversation(businessId, sessionId, msg.chatId).catch(() => conv)
        : null;
      const body = messages
        .map(m => m.body?.trim())
        .filter(Boolean)
        .join('\n');
      const last = messages[messages.length - 1];
      await this.replyWithAi(sessionId, businessId, messages.length > 1 ? { ...last, body } : last, now ?? null);
    })();
    this.answering.set(key, answer);
    try {
      await answer;
    } finally {
      if (this.answering.get(key) === answer) this.answering.delete(key);
    }
  }

  private async replyWithAi(
    sessionId: string,
    businessId: string,
    msg: IncomingMessage,
    conv: Conversation | null,
  ): Promise<void> {
    if (!this.aiService) return;
    // Once a person owns the chat the assistant must not talk over them; the same for the sales agent's prospects.
    if (conv?.assignedTo || conv?.tags?.includes(SALES_AGENT_TAG)) {
      this.note(
        sessionId,
        msg,
        'ai.skipped',
        'warning',
        conv.assignedTo
          ? 'AI did not reply: this chat is assigned to a person (unassign it in Shared Inbox to let AI answer).'
          : 'AI did not reply: this chat belongs to the Sales Agent.',
      );
      return;
    }

    if (conv && isHeldForPerson(conv)) {
      this.note(
        sessionId,
        msg,
        'ai.skipped',
        'warning',
        'AI did not reply: the customer asked for a person. It answers again when the chat is closed in Shared Inbox, or after 24 hours.',
      );
      return;
    }

    // A business agent whose keyword (or chat) this is answers instead of the general assistant, never both.
    const agentOutcome = this.aiAgents ? await this.aiAgents.autoReply(sessionId, businessId, msg) : 'skipped';
    if (agentOutcome === 'replied' || agentOutcome === 'failed') {
      const failed = agentOutcome === 'failed';
      this.note(
        sessionId,
        msg,
        failed ? 'ai.failed' : 'ai.replied',
        failed ? 'error' : 'success',
        failed
          ? 'An AI agent (AI Agents page) took this message but could not answer. Unless another line says why, check its model / webhook there.'
          : 'An AI agent (AI Agents page) answered this message.',
      );
    }
    const outcome =
      agentOutcome === 'skipped' ? await this.aiService.autoReply(sessionId, businessId, msg) : agentOutcome;
    const forTeam = outcome === 'no_text' && FOR_A_PERSON.has(msg.type);
    if (outcome === 'no_text') {
      const why = `AI did not reply: the message has no text (${msg.type}).`;
      this.note(sessionId, msg, 'ai.skipped', 'info', forTeam ? `${why} The chat is left for the team.` : why);
    }
    if (!conv || !this.conversationService) return;
    if (outcome === 'handoff') {
      await this.conversationService.holdForPerson(conv.id, businessId);
    } else if ((outcome === 'failed' || forTeam) && conv.status !== ConversationStatus.PENDING) {
      await this.conversationService.updateConversation(conv.id, businessId, { status: ConversationStatus.PENDING });
    }
  }

  /** True the first time a message (by chat + id) is seen; ids without a value are always new. */
  private firstTime(msg: IncomingMessage): boolean {
    if (!msg.id) return true;
    const key = `${msg.chatId}:${msg.id}`;
    if (this.seen.has(key)) return false;
    // shortcut: memory only, so it covers one server; two servers on the same number still both reply.
    if (this.seen.size >= SEEN_MAX) this.seen.delete(this.seen.values().next().value as string);
    this.seen.add(key);
    return true;
  }

  /** Why a customer message got (or did not get) an automatic answer, for Message Logs. */
  private note(sessionId: string, msg: IncomingMessage, kind: string, level: EventLevel, summary: string) {
    this.logs?.record({
      sessionId,
      kind,
      level,
      phone: msg.chatId.replace(/@.*$/, ''),
      summary: summary.slice(0, 300),
    });
  }

  private buildIdempotencyKey(workflowId: string, messageId: string | undefined, sessionId: string): string {
    const raw = `${workflowId}:${sessionId}:${messageId ?? 'unknown'}`;
    return createHash('sha256').update(raw).digest('hex').substring(0, 64);
  }
}

/** Waits until the work ends, well or badly, but not longer than `maxMs`. */
async function finished(work: Promise<void>, maxMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>(resolve => (timer = setTimeout(resolve, maxMs)));
  await Promise.race([work.catch(() => {}), limit]);
  clearTimeout(timer);
}
