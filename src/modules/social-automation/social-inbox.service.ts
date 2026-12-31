import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { BusinessService } from '../business/business.service';
import { SocialAccount, SocialMessage, SocialPlatform } from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import { telegramSendFile, telegramSendMessage } from './services/telegram.api';
import { SocialAutomationService } from './social-automation.service';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { AiDownError, SocialDmAgentService } from './social-dm-agent.service';
import { needsHuman, REPLY_WINDOW_MS, SocialSafetyService } from './social-safety.service';
import { ConversationService } from '../conversation/conversation.service';
import { LeadService } from '../workflow/lead.service';
import { LeadClassifierService } from '../workflow/lead-classifier.service';
import { WorkflowExecutor } from '../workflow/workflow-executor.service';
import { WorkflowTriggerService } from '../workflow/workflow-trigger.service';
import { WebhookService } from '../webhook/webhook.service';
import { Session } from '../session/entities/session.entity';

/** One message from a Meta `messaging` webhook entry (Instagram DM or Messenger). */
export interface IncomingMessage {
  platform: SocialPlatform;
  /** entry.id: the Instagram account ID or the Page ID the webhook is for. */
  targetAccountId: string;
  senderId: string;
  recipientId: string;
  mid: string;
  text: string;
  mediaUrl?: string;
  /** Sender's name when the platform sends it with the message (Telegram); Meta needs a lookup. */
  customerName?: string;
  /** true when the business sent it (from the Instagram/Messenger app or through us). */
  isEcho: boolean;
}

export interface InboxThread {
  accountId: string;
  accountName: string;
  threadId: string;
  customerName: string | null;
  lastText: string;
  lastDirection: 'in' | 'out';
  lastAt: Date;
}

// shortcut: threads are grouped from the newest 1000 messages; move to a SQL GROUP BY if inboxes grow past that.
const THREAD_SCAN = 1000;
// Under the 25 MB request cap once base64-encoded; also within Meta's attachment limits.
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const BROADCAST_GAP_MS = 400;
const CHAT_PREFIX: Record<SocialPlatform, string> = {
  instagram: 'ig',
  facebook: 'fb',
  telegram: 'tg',
  youtube: 'yt',
  x: 'x',
  linkedin: 'li',
};

@Injectable()
export class SocialInboxService implements OnModuleInit {
  private readonly logger = new Logger(SocialInboxService.name);

  constructor(
    @InjectRepository(SocialAccount, 'data')
    private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialMessage, 'data')
    private readonly messageRepo: Repository<SocialMessage>,
    private readonly metaGraph: MetaGraphService,
    private readonly social: SocialAutomationService,
    private readonly safety: SocialSafetyService,
    @Optional() private readonly conversations?: ConversationService,
    @Optional() private readonly leads?: LeadService,
    @Optional() private readonly classifier?: LeadClassifierService,
    @Optional() private readonly workflowExecutor?: WorkflowExecutor,
    @Optional() private readonly workflowTrigger?: WorkflowTriggerService,
    @Optional() private readonly webhooks?: WebhookService,
    @Optional() @InjectRepository(Session, 'data') private readonly sessionRepo?: Repository<Session>,
    @Optional() private readonly dmAgent?: SocialDmAgentService,
    @Optional() private readonly businesses?: BusinessService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  /** Lets workflow "send message" / question steps answer Instagram (ig:) and Facebook (fb:) chats. */
  onModuleInit(): void {
    for (const prefix of ['ig:', 'fb:', 'tg:']) {
      this.workflowExecutor?.registerChannelSender(prefix, async (businessId, accountId, chatId, text) => {
        const sent = await this.sendMessage(businessId, accountId, chatId.slice(prefix.length), text);
        return { messageId: sent.remoteMessageId ?? sent.id };
      });
    }
  }

  private accountWithToken() {
    return this.accountRepo.createQueryBuilder('a').addSelect('a.accessToken');
  }

  /**
   * Stores a webhook message once (Meta retries and echoes our own sends). Unknown accounts are skipped.
   * `again`: an earlier try was cut off or the AI was down, so a message that is stored but was never answered is
   * answered now; `last` is the final try.
   */
  async handleIncomingMessage(
    event: IncomingMessage,
    { again = false, last = false }: { again?: boolean; last?: boolean } = {},
  ): Promise<SocialMessage | null> {
    const account = await this.accountWithToken()
      .where('a.accountId = :accountId AND a.platform = :platform', {
        accountId: event.targetAccountId,
        platform: event.platform,
      })
      .getOne();
    if (!account) {
      this.social.noteUnmatchedAccount(event.platform, event.targetAccountId);
      return null;
    }
    const stored = await this.messageRepo.findOne({ where: { remoteMessageId: event.mid } });
    if (stored) {
      if (!again || stored.direction !== 'in' || !stored.text) return null;
      const newest = await this.messageRepo.findOne({
        where: { accountId: account.id, threadId: stored.threadId },
        order: { createdAt: 'DESC' },
      });
      if (newest?.id === stored.id && !(await this.suspended(account))) await this.answer(account, stored, last);
      return stored;
    }

    const threadId = event.isEcho ? event.recipientId : event.senderId;
    const named = await this.messageRepo.findOne({
      where: { accountId: account.id, threadId },
      order: { createdAt: 'DESC' },
    });
    const customerName =
      named?.customerName ??
      (event.isEcho
        ? null
        : (event.customerName ??
          (event.platform === 'telegram'
            ? null
            : ((await this.metaGraph.customerName(event.platform, threadId, account.accessToken)) ?? null))));

    let saved: SocialMessage;
    try {
      saved = await this.messageRepo.save(
        this.messageRepo.create({
          businessId: account.businessId,
          accountId: account.id,
          platform: event.platform,
          threadId,
          customerName,
          direction: event.isEcho ? 'out' : 'in',
          text: event.text || null,
          mediaUrl: event.mediaUrl || null,
          remoteMessageId: event.mid,
          // Explicit ms timestamp: SQLite CURRENT_TIMESTAMP is whole seconds, which misorders quick replies.
          createdAt: new Date(),
        }),
      );
    } catch (err) {
      // Two deliveries of the same mid racing past the exists() check: the unique index keeps one.
      this.logger.debug(`Message ${event.mid} not stored: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    if (await this.suspended(account)) return saved; // kept, not answered
    if (saved.direction === 'in') void this.notifyWebhooks(account, saved);
    if (saved.direction === 'in' && !named) {
      await this.captureCustomer(account, saved).catch((err: unknown) => {
        this.logger.warn(
          `Saving ${saved.threadId} as a contact/lead failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    if (saved.direction === 'in' && saved.text && (await this.runWorkflows(account, saved))) return saved;
    if (saved.direction === 'in' && saved.text) await this.answer(account, saved, last);
    return saved;
  }

  /** The business is deactivated, or the hire of its social media agent has ended. */
  private async suspended({ businessId }: SocialAccount): Promise<boolean> {
    if ((await this.businesses?.suspendedIds())?.includes(businessId)) return true;
    return (await this.limits?.planEnded(businessId, 'social')) ?? false;
  }

  /** Throws only when the AI is down, so the event is tried again; after the last try a person is told. */
  private async answer(account: SocialAccount, msg: SocialMessage, last: boolean): Promise<void> {
    try {
      await this.autoReply(account, msg);
    } catch (err) {
      if (!(err instanceof AiDownError)) {
        this.logger.warn(`Auto-reply to ${msg.threadId} failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!last) throw err;
      this.dmAgent?.unanswered(account, msg);
    }
  }

  /**
   * Sends "social.message.received" to the business's webhooks (they belong to its WhatsApp numbers),
   * only to those that ticked this event, so catch-all receivers never get a payload they don't know.
   */
  private async notifyWebhooks(account: SocialAccount, msg: SocialMessage): Promise<void> {
    const { webhooks, sessionRepo } = this;
    if (!webhooks || !sessionRepo) return;
    try {
      const sessions = await sessionRepo.find({ where: { businessId: account.businessId }, select: { id: true } });
      const payload = {
        channel: account.platform,
        accountId: account.id,
        accountName: account.accountName,
        chatId: `${CHAT_PREFIX[account.platform]}:${msg.threadId}`,
        threadId: msg.threadId,
        customerName: msg.customerName,
        text: msg.text,
        mediaUrl: msg.mediaUrl,
        messageId: msg.remoteMessageId,
        timestamp: msg.createdAt.toISOString(),
      };
      await Promise.all(
        sessions.map(s => webhooks.dispatch(s.id, 'social.message.received', payload, { explicitOnly: true })),
      );
    } catch (err) {
      this.logger.warn(`Webhook for ${msg.threadId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Published workflows get the DM first, like on WhatsApp; true when one took it. */
  private async runWorkflows(account: SocialAccount, msg: SocialMessage): Promise<boolean> {
    if (!this.workflowTrigger) return false;
    try {
      return await this.workflowTrigger.handleSocialMessage({
        businessId: account.businessId,
        accountId: account.id,
        chatId: `${CHAT_PREFIX[account.platform]}:${msg.threadId}`,
        text: msg.text ?? '',
        messageId: msg.remoteMessageId ?? msg.id,
        contactName: msg.customerName?.replace(/^@/, '') || undefined,
        channel: account.platform,
      });
    } catch (err) {
      this.logger.warn(`Workflows for ${msg.threadId} failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** A new Instagram/Facebook customer becomes a contact and a lead, like a new WhatsApp chat does. */
  private async captureCustomer(account: SocialAccount, msg: SocialMessage): Promise<void> {
    const key = `${CHAT_PREFIX[account.platform]}:${msg.threadId}`;
    const name = msg.customerName?.replace(/^@/, '') || undefined;
    await this.conversations?.getOrCreateContact(account.businessId, key, name);
    if (!this.leads) return;
    const { lead, created } = await this.leads.captureInboundLead({
      businessId: account.businessId,
      sessionId: account.id,
      chatId: key,
      customerName: name,
      firstMessage: msg.text ?? undefined,
      source: account.platform,
    });
    if (created && this.classifier && msg.text) {
      await this.leads.applyAutoClassification(lead.id, await this.classifier.classify(msg.text));
    }
  }

  /** Answers a customer DM when an enabled rule covers DMs; the recent chat goes to the AI as context. */
  private async autoReply(account: SocialAccount, msg: SocialMessage): Promise<void> {
    const thread = { accountId: account.id, threadId: msg.threadId };
    const recent = await this.messageRepo.find({ where: thread, order: { createdAt: 'DESC' }, take: 10 });
    const chat = recent
      .reverse()
      .filter(m => m.text)
      .map(m => ({ from: m.direction === 'in' ? ('customer' as const) : ('business' as const), text: m.text ?? '' }));
    const decision = await this.dmAgent?.handle(account, msg, recent);
    if (decision?.handled) {
      if (!decision.replyText) return;
      // The customer wrote again, or a person answered, while the AI worked: don't talk over it.
      const newest = await this.messageRepo.findOne({ where: thread, order: { createdAt: 'DESC' } });
      if (newest && newest.id !== msg.id) return;
      await this.sendMessage(account.businessId, account.id, msg.threadId, decision.replyText, {
        quickReplies: decision.quickReplies,
      });
      return;
    }
    // shortcut: a stop/human request turns the bot off only while it is among the last 10 messages.
    const flagged = recent
      .filter(m => m.direction === 'in')
      .map(m => needsHuman(m.text))
      .find(Boolean);
    if (flagged) {
      this.safety.record(
        account,
        'escalated',
        { mode: 'held', reason: `Customer message needs a person (${flagged})` },
        {
          automated: true,
          threadId: msg.threadId,
        },
      );
      return;
    }
    const name = msg.customerName?.replace(/^@/, '') || 'friend';
    let auto = await this.social.dmAutoReply(account.businessId, account.platform, name, chat);
    if (!auto && account.aiAutoReply) {
      const reply = await this.social.aiAgentReply(account.businessId, account.id, chat);
      if (reply) auto = { reply, delaySeconds: 2 };
    }
    if (!auto) return;
    if (auto.delaySeconds > 0) await new Promise(r => setTimeout(r, auto.delaySeconds * 1000));
    // Someone answered by hand, or the customer wrote again, during the delay: don't talk over it.
    const latest = await this.messageRepo.findOne({ where: thread, order: { createdAt: 'DESC' } });
    if (latest && latest.id !== msg.id) return;
    await this.sendMessage(account.businessId, account.id, msg.threadId, auto.reply);
  }

  async listThreads(businessId: string, platform: SocialPlatform): Promise<InboxThread[]> {
    const [messages, accounts] = await Promise.all([
      this.messageRepo.find({ where: { businessId, platform }, order: { createdAt: 'DESC' }, take: THREAD_SCAN }),
      this.accountRepo.find({ where: { businessId, platform } }),
    ]);
    const names = new Map(accounts.map(a => [a.id, a.accountName]));
    const threads = new Map<string, InboxThread>();
    for (const m of messages) {
      const key = `${m.accountId}:${m.threadId}`;
      const t = threads.get(key);
      if (!t) {
        threads.set(key, {
          accountId: m.accountId,
          accountName: names.get(m.accountId) ?? '',
          threadId: m.threadId,
          customerName: m.customerName,
          lastText: m.text || (m.mediaUrl ? '📎 Attachment' : ''),
          lastDirection: m.direction,
          lastAt: m.createdAt,
        });
      } else if (!t.customerName && m.customerName) {
        t.customerName = m.customerName;
      }
    }
    return [...threads.values()];
  }

  /** Customers on this platform who wrote in Meta's 24-hour window, so a broadcast may reach them. */
  async broadcastAudience(
    businessId: string,
    platform: SocialPlatform,
  ): Promise<{ accountId: string; threadId: string }[]> {
    const recent = await this.messageRepo.find({
      where: {
        businessId,
        platform,
        direction: 'in',
        // Meta allows replies only within 24 hours; Telegram has no such window.
        ...(platform === 'telegram' ? {} : { createdAt: MoreThanOrEqual(new Date(Date.now() - REPLY_WINDOW_MS)) }),
      },
      select: { accountId: true, threadId: true, text: true },
    });
    // The DM agent records a stop only while it is on, so the messages themselves are checked too.
    const stopped = (await this.dmAgent?.optedOut(businessId)) ?? new Set<string>();
    for (const m of recent) if (needsHuman(m.text) === 'stop') stopped.add(`${m.accountId}:${m.threadId}`);
    const seen = new Map(
      recent
        .filter(m => !stopped.has(`${m.accountId}:${m.threadId}`))
        .map(m => [`${m.accountId}:${m.threadId}`, { accountId: m.accountId, threadId: m.threadId }]),
    );
    return [...seen.values()];
  }

  /**
   * Sends one text to everyone in the 24-hour window, one by one in the background. Each send lands in its
   * chat like a normal reply; a failure for one customer doesn't stop the others.
   */
  async broadcast(businessId: string, platform: SocialPlatform, text: string): Promise<{ queued: number }> {
    const audience = await this.broadcastAudience(businessId, platform);
    void (async () => {
      let failed = 0;
      for (const { accountId, threadId } of audience) {
        await this.sendMessage(businessId, accountId, threadId, text).catch(() => failed++);
        await new Promise(r => setTimeout(r, BROADCAST_GAP_MS));
      }
      this.logger.log(`Broadcast on ${platform}: ${audience.length - failed} sent, ${failed} failed`);
    })();
    return { queued: audience.length };
  }

  async listMessages(businessId: string, accountId: string, threadId: string): Promise<SocialMessage[]> {
    const rows = await this.messageRepo.find({
      where: { businessId, accountId, threadId },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return rows.reverse();
  }

  /** Sends a file from the dashboard. Instagram takes photos, videos and audio; Messenger also takes documents. */
  async sendMedia(
    businessId: string,
    accountId: string,
    threadId: string,
    file: { base64: string; mimetype: string; filename?: string },
  ): Promise<SocialMessage> {
    const account = await this.accountWithToken()
      .where('a.id = :accountId AND a.businessId = :businessId', { accountId, businessId })
      .getOne();
    if (!account) throw new NotFoundException('Account not found');
    const verdict = await this.safety.check(account, 'dm', { automated: false, threadId });
    if (verdict.mode === 'blocked') throw new BadRequestException(verdict.reason);
    if (account.platform === 'telegram') return this.sendTelegramFile(account, threadId, file);
    const pageId = account.platform === 'facebook' ? account.accountId : account.pageId;
    if (!pageId) throw new BadRequestException('This Instagram account has no linked Facebook Page');

    const top = file.mimetype.split('/')[0];
    const kind = top === 'image' || top === 'video' || top === 'audio' ? top : 'file';
    if (kind === 'file' && account.platform === 'instagram') {
      throw new BadRequestException(
        'Instagram DMs accept photos, videos and audio only. Send documents on Facebook or as a link.',
      );
    }
    const data = Buffer.from(file.base64, 'base64');
    if (data.length === 0) throw new BadRequestException('The file is empty');
    if (data.length > MAX_MEDIA_BYTES) throw new BadRequestException('The file is larger than 16 MB');
    const extension = (file.filename?.split('.').pop() || file.mimetype.split('/')[1] || 'bin').slice(0, 8);
    const url = this.metaGraph.hostMedia(data, file.mimetype, extension);
    if (!url) {
      throw new BadRequestException('Sending files needs BASE_URL set to the public https address of this server');
    }

    const res = await this.metaGraph.sendAttachment(pageId, threadId, kind, url, account.accessToken);
    if (!res.success) throw new BadRequestException(res.error || 'Meta refused the file');
    const echoed = res.messageId ? await this.messageRepo.findOne({ where: { remoteMessageId: res.messageId } }) : null;
    if (echoed) return echoed;
    const last = await this.messageRepo.findOne({ where: { accountId, threadId }, order: { createdAt: 'DESC' } });
    return this.messageRepo.save(
      this.messageRepo.create({
        businessId,
        accountId,
        platform: account.platform,
        threadId,
        customerName: last?.customerName ?? null,
        direction: 'out',
        text: file.filename ? `📎 ${file.filename}` : null,
        // shortcut: the hosted copy expires after 15 minutes, so older sent files show the name only.
        mediaUrl: url,
        remoteMessageId: res.messageId ?? null,
        createdAt: new Date(),
      }),
    );
  }

  /** Telegram takes the file itself (no public URL needed); photos are capped at 10 MB by Telegram. */
  private async sendTelegramFile(
    account: SocialAccount,
    threadId: string,
    file: { base64: string; mimetype: string; filename?: string },
  ): Promise<SocialMessage> {
    const data = Buffer.from(file.base64, 'base64');
    if (data.length === 0) throw new BadRequestException('The file is empty');
    if (data.length > MAX_MEDIA_BYTES) throw new BadRequestException('The file is larger than 16 MB');
    const top = file.mimetype.split('/')[0];
    // Big photos go as a document instead of being refused.
    const kind =
      top === 'image' && data.length <= 10 * 1024 * 1024 ? 'image' : top === 'video' || top === 'audio' ? top : 'file';
    const filename = file.filename || `file.${file.mimetype.split('/')[1] || 'bin'}`;
    const messageId = await telegramSendFile(account.accessToken, threadId, kind, {
      data,
      mimetype: file.mimetype,
      filename,
    }).catch((err: unknown) => {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    });
    const last = await this.messageRepo.findOne({
      where: { accountId: account.id, threadId },
      order: { createdAt: 'DESC' },
    });
    return this.messageRepo.save(
      this.messageRepo.create({
        businessId: account.businessId,
        accountId: account.id,
        platform: account.platform,
        threadId,
        customerName: last?.customerName ?? null,
        direction: 'out',
        text: `📎 ${filename}`,
        mediaUrl: null,
        remoteMessageId: messageId,
        createdAt: new Date(),
      }),
    );
  }

  /**
   * Sends a text DM. `automated` (the default) holds the send to every safety rule (caps, dry-run);
   * a person typing in the dashboard passes false and is stopped only by pause and the 24-hour window.
   */
  async sendMessage(
    businessId: string,
    accountId: string,
    threadId: string,
    text: string,
    { automated = true, quickReplies = [] }: { automated?: boolean; quickReplies?: string[] } = {},
  ): Promise<SocialMessage> {
    const account = await this.accountWithToken()
      .where('a.id = :accountId AND a.businessId = :businessId', { accountId, businessId })
      .getOne();
    if (!account) throw new NotFoundException('Account not found');
    if (automated && (await this.dmAgent?.optedOut(businessId, { accountId, threadId }))?.size) {
      throw new BadRequestException('The customer opted out of automated messages');
    }
    const verdict = await this.safety.check(account, 'dm', { automated, threadId });
    if (verdict.mode === 'blocked') throw new BadRequestException(verdict.reason);
    if (verdict.mode === 'dry_run') {
      // Not stored: a dry-run reply must not count as sent or show in the customer's chat. The audit log has it.
      this.logger.log(`Dry run, DM not sent to ${threadId} on ${account.accountName}: ${text.slice(0, 200)}`);
      return this.messageRepo.create({
        businessId,
        accountId,
        platform: account.platform,
        threadId,
        direction: 'out',
        text,
      });
    }
    let res: { success: boolean; messageId?: string; error?: string };
    if (account.platform === 'telegram') {
      res = await telegramSendMessage(account.accessToken, threadId, text).then(
        messageId => ({ success: true, messageId }),
        (err: unknown) => ({ success: false, error: err instanceof Error ? err.message : String(err) }),
      );
    } else {
      const pageId = account.platform === 'facebook' ? account.accountId : account.pageId;
      if (!pageId) throw new BadRequestException('This Instagram account has no linked Facebook Page');
      res = await this.metaGraph.sendMessage(pageId, threadId, text, account.accessToken, quickReplies);
    }
    if (!res.success) throw new BadRequestException(res.error || 'The platform refused the message');

    // Meta's echo of this send can land first and already be stored under the same mid.
    const echoed = res.messageId ? await this.messageRepo.findOne({ where: { remoteMessageId: res.messageId } }) : null;
    if (echoed) return echoed;
    const last = await this.messageRepo.findOne({ where: { accountId, threadId }, order: { createdAt: 'DESC' } });
    return this.messageRepo.save(
      this.messageRepo.create({
        businessId,
        accountId,
        platform: account.platform,
        threadId,
        customerName: last?.customerName ?? null,
        direction: 'out',
        text,
        remoteMessageId: res.messageId ?? null,
        // Explicit ms timestamp: SQLite CURRENT_TIMESTAMP is whole seconds, which misorders quick replies.
        createdAt: new Date(),
      }),
    );
  }
}
