import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationType } from './entities/notification.entity';
import { AdvisorAlertConfig } from './entities/advisor-alert-config.entity';
import { NotificationService } from './notification.service';
import { BusinessService } from '../business/business.service';
import { EngineRegistry } from '../../engine/engine-registry.service';

export interface AlertConfig {
  sessionId: string;
  advisorChatId: string;
  advisorName?: string;
}

/** `sent`: WhatsApp took the message. It may still not reach the phone. */
export interface AlertResult extends AlertConfig {
  sent: boolean;
  reason?: string;
}

@Injectable()
export class AdvisorAlertService {
  private readonly logger = new Logger(AdvisorAlertService.name);

  constructor(
    @InjectRepository(AdvisorAlertConfig, 'data')
    private readonly configRepo: Repository<AdvisorAlertConfig>,
    private readonly notificationService: NotificationService,
    private readonly businessService: BusinessService,
    @Optional() private readonly engineRegistry?: EngineRegistry,
  ) {}

  async registerAdvisor(businessId: string, config: AlertConfig) {
    const exists = await this.configRepo.findOne({
      where: { businessId, sessionId: config.sessionId, advisorChatId: config.advisorChatId },
    });
    if (exists) return;
    await this.configRepo.save(
      this.configRepo.create({
        businessId,
        sessionId: config.sessionId,
        advisorChatId: config.advisorChatId,
        advisorName: config.advisorName ?? null,
      }),
    );
  }

  async unregisterAdvisor(businessId: string, advisorChatId: string) {
    await this.configRepo.delete({ businessId, advisorChatId });
  }

  async getAdvisors(businessId: string): Promise<AlertConfig[]> {
    const rows = await this.configRepo.find({ where: { businessId } });
    return rows.map(r => ({
      sessionId: r.sessionId,
      advisorChatId: r.advisorChatId,
      advisorName: r.advisorName ?? undefined,
    }));
  }

  async sendAlert(
    businessId: string,
    type: NotificationType,
    title: string,
    message: string,
    data?: Record<string, unknown>,
  ): Promise<AlertResult[]> {
    await this.notificationService.notify(businessId, type, title, message, data);

    const results: AlertResult[] = [];
    for (const advisor of await this.getAdvisors(businessId)) {
      let reason: string | undefined;
      try {
        // '' is the platform admin, who may use any number.
        if (businessId && !(await this.businessService.mayUseSession(businessId, advisor.sessionId))) {
          reason = 'This business may not use the WhatsApp number of this advisor. Register the advisor again.';
        } else {
          const engine = this.engineRegistry?.get(advisor.sessionId);
          if (engine) await engine.sendTextMessage(advisor.advisorChatId, `🚨 *${title}*\n\n${message}`);
          else reason = 'The WhatsApp number that sends to this advisor is not connected.';
        }
      } catch (error) {
        reason = (error instanceof Error ? error.message : String(error)).slice(0, 300) || 'Unknown error';
      }
      if (reason) this.logger.warn(`Advisor alert not sent from session ${advisor.sessionId}: ${reason}`);
      results.push({ ...advisor, sent: !reason, ...(reason ? { reason } : {}) });
    }
    return results;
  }

  async alertConversationAssigned(
    businessId: string,
    conversationId: string,
    customerName: string,
    assignedTo: string,
    sessionId: string,
  ) {
    await this.sendAlert(
      businessId,
      NotificationType.CONVERSATION_ASSIGNED,
      'New Conversation Assigned',
      `Customer *${customerName}* has been assigned to agent *${assignedTo}*.\nConversation ID: ${conversationId}`,
      { conversationId, customerName, assignedTo, sessionId },
    );
  }

  async alertSlaBreach(
    businessId: string,
    chat: { conversationId: string; sessionId: string; name: string },
    policyName: string,
    target: 'first response' | 'resolution',
    minutesOverdue: number,
  ) {
    await this.sendAlert(
      businessId,
      NotificationType.SLA_BREACH,
      `SLA breached: ${chat.name}`,
      `⚠️ *${chat.name}* is past the ${target} time of SLA policy *${policyName}*, by ${minutesOverdue} minute(s).`,
      { conversationId: chat.conversationId, sessionId: chat.sessionId, policyName, target, minutesOverdue },
    );
  }

  async alertNewUnreadMessage(businessId: string, chatName: string, messagePreview: string) {
    await this.sendAlert(
      businessId,
      NotificationType.CONVERSATION_UNREAD,
      'New Unread Message',
      `📩 New message from *${chatName}*:\n"${messagePreview}"`,
      { chatName, messagePreview },
    );
  }
}
