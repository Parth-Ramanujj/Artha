import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Not, Repository } from 'typeorm';
import { HookManager, HookResult } from '../../core/hooks';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';
import { BusinessService } from '../business/business.service';
import { CampaignService } from '../campaign/campaign.service';
import { ConversationService } from '../conversation/conversation.service';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { NotificationType } from '../conversation/entities/notification.entity';
import { NotificationService } from '../conversation/notification.service';
import { parseRating, RATING_QUESTION, RATING_REPLY_DAYS } from '../conversation/rating';
import { Message, MessageDirection, MessageStatus } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { isFreshPersonalMessage, LEAD_MAX_MESSAGE_AGE_MS } from '../workflow/inbound-message-filter';

const DAY_MS = 86_400_000;
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Saves the customer's answer to the rating question and keeps every bot away from it. It lives here because this
 * module already imports campaigns, conversations and messages; inside `conversation` it would close an import cycle.
 */
@Injectable()
export class RatingReplyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RatingReplyService.name);
  private hookId?: string;

  constructor(
    private readonly hookManager: HookManager,
    @InjectRepository(Session, 'data') private readonly sessions: Repository<Session>,
    @InjectRepository(Message, 'data') private readonly messages: Repository<Message>,
    @InjectRepository(Feedback, 'data') private readonly feedback: Repository<Feedback>,
    private readonly businessService: BusinessService,
    private readonly conversations: ConversationService,
    private readonly notifications: NotificationService,
    private readonly campaigns: CampaignService,
  ) {}

  onModuleInit(): void {
    // After voice transcription (800), before every bot: sales agent 830, calls 860-870, workflows and AI 900, leads 910.
    this.hookId = this.hookManager.register(
      'rating-reply',
      'message:received',
      ctx => this.onMessage(ctx.sessionId, ctx.data as IncomingMessage),
      820,
    );
  }

  onModuleDestroy(): void {
    if (this.hookId) this.hookManager.unregister(this.hookId);
  }

  private async onMessage(sessionId: string | undefined, msg: IncomingMessage): Promise<HookResult> {
    const reply = parseRating(msg.body);
    if (!sessionId || !reply || !isFreshPersonalMessage(msg, LEAD_MAX_MESSAGE_AGE_MS)) return { continue: true };
    try {
      const question = await this.openQuestion(sessionId, msg);
      // `continue: false` stops the bots only; the message is still stored and shown in Chats.
      return { continue: !question || !(await this.take(sessionId, msg, question.id, reply)) };
    } catch (err) {
      this.logger.warn(`Rating reply not handled in session ${sessionId}: ${errMsg(err)}`);
      return { continue: true };
    }
  }

  /** The rating question this message answers: recent, and the last thing we sent in the chat. */
  private async openQuestion(sessionId: string, msg: IncomingMessage): Promise<Message | null> {
    // The question may be stored under the phone number and the answer come from the privacy id (@lid).
    const sent = {
      sessionId,
      chatId: In(await this.campaigns.idsOf(sessionId, msg.chatId, msg.senderPhone)),
      direction: MessageDirection.OUTGOING,
      status: Not(MessageStatus.FAILED),
    };
    const question = await this.messages.findOne({
      where: {
        ...sent,
        body: RATING_QUESTION,
        createdAt: MoreThan(new Date(Date.now() - RATING_REPLY_DAYS * DAY_MS)),
      },
      order: { createdAt: 'DESC' },
      select: { id: true, createdAt: true },
    });
    if (!question) return null;
    const later = await this.messages.exists({
      where: { ...sent, id: Not(question.id), createdAt: MoreThan(question.createdAt) },
    });
    return later ? null : question;
  }

  /** True when the message is dealt with and no bot should answer it. */
  private async take(
    sessionId: string,
    msg: IncomingMessage,
    ratingRequestId: string,
    { rating, comment }: { rating: number; comment: string | null },
  ): Promise<boolean> {
    const session = await this.sessions.findOne({ where: { id: sessionId }, select: { id: true, businessId: true } });
    const businessId = session?.businessId || (await this.businessService.getOrCreateDefaultBusiness()).id;
    const conv = await this.conversations.getOrCreateConversation(
      businessId,
      sessionId,
      msg.chatId,
      msg.contact?.pushName || msg.contact?.name,
    );
    try {
      await this.feedback.insert({
        businessId,
        conversationId: conv.id,
        sessionId,
        chatId: msg.chatId,
        customerName: conv.chatName?.slice(0, 100) || null,
        agentName: (conv.assignedName || conv.assignedTo)?.slice(0, 100) || null,
        rating,
        comment,
        ratingRequestId,
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      // This question has its rating. A repeat stays quiet; a new text ("2 what about my order") gets an answer.
      const saved = await this.feedback.findOne({ where: { ratingRequestId } });
      return !comment || comment === saved?.comment;
    }
    if (rating <= 2) {
      await this.alertTeam(businessId, conv, rating, comment);
    }
    return true;
  }

  private async alertTeam(businessId: string, conv: Conversation, rating: number, comment: string | null) {
    const said = comment ? `: "${comment.slice(0, 200)}"` : '';
    const done = await Promise.allSettled([
      this.conversations.holdForPerson(conv.id, businessId),
      this.notifications.notify(
        businessId,
        NotificationType.SYSTEM,
        `Low rating: ${rating} of 5`,
        `${conv.chatName || conv.chatId} rated the chat ${rating} of 5${said}`,
        { conversationId: conv.id, sessionId: conv.sessionId },
      ),
    ]);
    for (const step of done) {
      if (step.status === 'rejected') this.logger.warn(`Low rating alert, chat ${conv.id}: ${errMsg(step.reason)}`);
    }
  }
}
