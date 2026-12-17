import { Injectable, Logger } from '@nestjs/common';
import { MessageService } from '../../message/message.service';
import { ConversationService } from '../../conversation/conversation.service';
import { DND_TAG } from '../../conversation/dnd';
import type { SalesAgentConfig, SalesProspect } from '../entities/sales-agent.entity';
import { digitsOnly, phoneToChatId, SALES_AGENT_TAG } from '../sales-rules';
import { NotSentError, OptedOutError, type OutgoingMessage, type SalesChannel } from './sales-channel';
import { EngineRegistry } from '../../../engine/engine-registry.service';
import { EngineStatus, type IncomingMessage } from '../../../engine/interfaces/whatsapp-engine.interface';
import { CampaignService } from '../../campaign/campaign.service';
import { metaTemplateComponents } from '../../campaign/campaign-meta-template';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class WhatsAppSalesChannel implements SalesChannel {
  readonly name = 'whatsapp' as const;
  private readonly logger = new Logger(WhatsAppSalesChannel.name);

  constructor(
    private readonly messages: MessageService,
    private readonly conversations: ConversationService,
    private readonly campaigns: CampaignService,
    private readonly engines: EngineRegistry,
  ) {}

  isReady(config: SalesAgentConfig): boolean {
    return !!config.whatsapp?.enabled && !!config.whatsapp.sessionId;
  }

  isConnected(config: SalesAgentConfig): boolean {
    return this.engines.get(config.whatsapp.sessionId)?.getStatus() === EngineStatus.READY;
  }

  /** The sender's phone number. A chat can arrive under a privacy id (@lid), which WhatsApp maps to the number. */
  async phoneOf(sessionId: string, msg: IncomingMessage): Promise<string> {
    if (msg.chatId.endsWith('@c.us')) return digitsOnly(msg.chatId);
    return digitsOnly(
      msg.senderPhone ||
        (await this.engines
          .get(sessionId)
          ?.resolveContactPhone(msg.chatId)
          .catch(() => '')) ||
        '',
    );
  }

  recipientFor(prospect: SalesProspect): string | null {
    return phoneToChatId(prospect.phone);
  }

  dailyCap(config: SalesAgentConfig): number {
    return Math.max(0, config.whatsapp?.maxDailySends ?? 0);
  }

  footer(config: SalesAgentConfig): string {
    return config.whatsapp?.optOutLine?.trim() ?? '';
  }

  /** The template a first message goes out as; '' when none is chosen yet, null when the written text is sent. */
  firstTemplate(config: SalesAgentConfig): string | null {
    const engine = this.engines.get(config.whatsapp.sessionId) as { listMessageTemplates?: unknown } | undefined;
    return typeof engine?.listMessageTemplates === 'function' ? (config.whatsapp.template?.name ?? '') : null;
  }

  /** Approved templates of the number, or null when it sends free text (not on the official Cloud API). */
  templates(sessionId: string) {
    return this.messages.approvedTemplates(sessionId);
  }

  /**
   * On the official Cloud API, free text reaches only a lead who wrote in the last 24 hours; anyone else
   * gets the chosen approved template instead (Meta refuses anything else).
   */
  async send(config: SalesAgentConfig, msg: OutgoingMessage): Promise<{ messageId: string; template?: string }> {
    const sessionId = config.whatsapp.sessionId;
    // An opt-out given anywhere else in the app (campaign, workflow, compliance page) counts here too.
    if (await this.campaigns.isOptedOut(config.businessId, sessionId, msg.to)) throw new OptedOutError();
    const conv = await this.conversations
      .getOrCreateConversation(config.businessId, sessionId, msg.to)
      .catch(() => null);
    const open = !!conv?.lastInboundAt && Date.now() - new Date(conv.lastInboundAt).getTime() < DAY_MS;
    const approved = open ? null : await this.messages.approvedTemplates(sessionId);
    const needsTemplate = approved !== null;
    let res: { messageId: string };
    if (!needsTemplate) {
      if (!msg.body.trim()) throw new NotSentError('This lead can get normal text: write a message');
      res = await this.messages.sendText(sessionId, { chatId: msg.to, text: msg.body });
    } else {
      const t = config.whatsapp.template;
      // The template opens the chat once; repeating it as every follow-up would only spam the lead.
      if (!t || !msg.first) {
        throw new NotSentError(
          t
            ? 'This lead has not written in 24 hours: WhatsApp allows only an approved template now'
            : "Pick an approved template for first messages in the sales agent's WhatsApp settings: WhatsApp allows only those",
        );
      }
      // Filled from Meta's own copy of the template, so named variables and the header match what it expects.
      const tpl = approved.find(a => a.name === t.name && a.language === t.language);
      if (!tpl)
        throw new NotSentError(
          "The chosen template is no longer approved: pick another in the sales agent's WhatsApp settings",
        );
      if (tpl.headerFormat !== 'NONE' && tpl.headerFormat !== 'TEXT') {
        throw new NotSentError(
          `This template has a ${tpl.headerFormat.toLowerCase()} header, which first messages cannot fill: pick one without it in the sales agent's WhatsApp settings`,
        );
      }
      if (t.params.length < tpl.vars.length) {
        throw new NotSentError(
          "This template has more blanks than saved values: fill them in the sales agent's WhatsApp settings and save",
        );
      }
      const components = metaTemplateComponents(
        {
          name: t.name,
          language: t.language,
          bodyParams: t.params.slice(0, tpl.vars.length),
          ...(tpl.named ? { paramNames: tpl.vars } : {}),
          ...(tpl.headerVar
            ? { headerParam: '{{name}}', ...(tpl.named ? { headerParamName: tpl.headerVar } : {}) }
            : {}),
        },
        msg.name,
      );
      res = await this.messages.sendTemplate(sessionId, {
        chatId: msg.to,
        templateName: t.name,
        language: t.language,
        components,
      });
    }
    await this.tagChat(config, msg.to, SALES_AGENT_TAG);
    return { messageId: res.messageId, template: needsTemplate ? config.whatsapp.template?.name : undefined };
  }

  async onOptOut(config: SalesAgentConfig, recipient: string): Promise<void> {
    await this.tagChat(config, recipient, DND_TAG);
  }

  private async tagChat(config: SalesAgentConfig, chatId: string, tag: string): Promise<void> {
    try {
      const conv = await this.conversations.getOrCreateConversation(
        config.businessId,
        config.whatsapp.sessionId,
        chatId,
      );
      if ((conv.tags ?? []).includes(tag)) return;
      await this.conversations.updateConversation(conv.id, config.businessId, { tags: [...(conv.tags ?? []), tag] });
    } catch (err) {
      this.logger.warn(`Could not tag ${chatId} with ${tag}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
