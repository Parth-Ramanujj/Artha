import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { plainCell } from '../../common/utils/csv';
import { AiService } from '../ai/ai.service';
import { IntegrationType } from '../integrations/entities/integration.entity';
import { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import { IntegrationService } from '../integrations/integration.service';
import { fence, parseJson, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import { LeadService } from '../workflow/lead.service';
import { SocialAccount, SocialDmThread, SocialMessage } from './entities/social-automation.entity';
import { SocialAlertService } from './social-alert.service';
import { classifyComment, kbForNumberCheck, readAgentSettings } from './social-comment-agent';
import { readProfile } from './social-content.service';
import { unknownNumbers } from './social-report.builder';
import { needsHuman, SocialSafetyService } from './social-safety.service';

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The button under every bot reply; tapping it sends this text, which hands the chat to a person. */
export const TALK_TO_PERSON = 'Talk to a person';

/** A phone number the customer typed: 10–13 digits, spaces/dashes allowed, optional +. */
export function findPhone(text: string): string | null {
  for (const m of text.matchAll(/\+?\d[\d\s-]{8,16}\d/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 13) return digits;
  }
  return null;
}

interface AiTurn {
  reply?: unknown;
  name?: unknown;
  requirement?: unknown;
  hot?: unknown;
}

/** What `handle` did with a customer DM. `replyText` is set when the bot is to answer (the caller sends it). */
/** The AI gave no usable answer (down, slow, over its limit). Not the same as "I do not know". */
export class AiDownError extends Error {}

export interface DmDecision {
  handled: boolean;
  replyText?: string;
  quickReplies?: string[];
}

/**
 * DM agent for Instagram/Facebook: the customer wrote first, so the bot may answer within Meta's 24-hour
 * window. It answers only from the knowledge base, collects name, phone and requirement, and hands the chat
 * to a person on "human", "stop", a complaint, a sensitive topic or a question it cannot answer.
 */
@Injectable()
export class SocialDmAgentService {
  private readonly logger = new Logger(SocialDmAgentService.name);

  constructor(
    @InjectRepository(SocialDmThread, 'data') private readonly threadRepo: Repository<SocialDmThread>,
    private readonly safety: SocialSafetyService,
    private readonly alerts: SocialAlertService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly leads?: LeadService,
    @Optional() private readonly integrations?: IntegrationService,
    @Optional() private readonly google?: GoogleWorkspaceService,
  ) {}

  /**
   * Decides on one incoming DM. `handled: false` means the DM agent is off for this account and the older
   * auto-reply rules may answer; `handled: true` with no reply means the bot stays silent.
   */
  async handle(account: SocialAccount, msg: SocialMessage, recent: SocialMessage[]): Promise<DmDecision> {
    const settings = readAgentSettings(account.agentSettings);
    if (!settings.dmAgent || (account.platform !== 'instagram' && account.platform !== 'facebook')) {
      return { handled: false };
    }
    const text = (msg.text ?? '').slice(0, 2000);
    const thread = await this.thread(account, msg.threadId);
    if (thread.mode !== 'bot') return { handled: true };
    const who = msg.customerName?.replace(/^@/, '') || msg.threadId;

    const flag = needsHuman(text);
    const category = classifyComment(text);
    if (flag || category === 'complaint' || category === 'abusive') {
      const stop = flag === 'stop';
      const reason = stop
        ? 'customer said stop'
        : flag === 'human'
          ? 'asked for a person'
          : flag === 'sensitive'
            ? 'sensitive topic'
            : category;
      await this.handOff(account, thread, stop ? 'stopped' : 'human', reason, `${who}: ${text}`);
      return { handled: true };
    }

    const phone = findPhone(text);
    if (phone) thread.leadPhone = phone;
    const turn = await this.askAi(account, settings.knowledgeBase ?? '', thread, recent).catch(async (err: unknown) => {
      // The phone number is kept; the chat stays with the bot and the message is tried again.
      await this.threadRepo.update(thread.id, { leadPhone: thread.leadPhone });
      throw err;
    });
    if (typeof turn?.name === 'string' && turn.name.trim() && !thread.leadName) {
      thread.leadName = turn.name.trim().slice(0, 150);
    }
    if (typeof turn?.requirement === 'string' && turn.requirement.trim()) {
      thread.requirement = turn.requirement.trim().slice(0, 1000);
    }
    // Only these columns: the customer may have said stop while the AI wrote, and save() would undo it.
    const { leadName, leadPhone, requirement } = thread;
    await this.threadRepo.update(thread.id, { leadName, leadPhone, requirement });
    await this.saveLead(account, thread, who);

    const reply = typeof turn?.reply === 'string' ? turn.reply.trim().slice(0, 1000) : '';
    // Numbers in a reply must come from the knowledge base (prices, timings) or be the customer's own phone.
    const kbNumbers = `${kbForNumberCheck(settings.knowledgeBase ?? '')} ${thread.leadPhone ?? ''}`;
    if (!reply || unknownNumbers(reply, kbNumbers).length) {
      await this.handOff(account, thread, 'human', 'not in the knowledge base', `${who}: ${text}`);
      return { handled: true };
    }
    if ((turn?.hot === true || (thread.leadPhone && thread.requirement)) && !thread.hotAlertedAt) {
      await this.threadRepo.update(thread.id, { hotAlertedAt: new Date() });
      void this.alerts.alert(account, 'Hot lead in DMs', this.leadSummary(thread, who));
    }
    return { handled: true, replyText: reply, quickReplies: [TALK_TO_PERSON] };
  }

  /** The AI stayed down for this message: a person is told, and the bot goes on with the next one. */
  unanswered(account: SocialAccount, msg: SocialMessage): void {
    void this.alerts.alert(
      account,
      'A DM got no answer: the AI is not working',
      `${msg.customerName?.replace(/^@/, '') || msg.threadId}: ${(msg.text ?? '').slice(0, 500)}`,
    );
  }

  /** Chats waiting for a person (handed off), newest first. */
  async waiting(businessId: string): Promise<SocialDmThread[]> {
    return this.threadRepo.find({
      where: { businessId, mode: In(['human', 'stopped']) },
      order: { updatedAt: 'DESC' },
      take: 200,
    });
  }

  /** A person gives the chat back to the bot (not for opted-out chats: only the customer can undo "stop"). */
  async resume(businessId: string, id: string): Promise<SocialDmThread> {
    const thread = await this.threadRepo.findOne({ where: { id, businessId } });
    if (!thread) throw new NotFoundException('Chat not found');
    if (thread.mode === 'stopped') throw new NotFoundException('The customer opted out; the bot stays off');
    thread.mode = 'bot';
    thread.reason = null;
    return this.threadRepo.save(thread);
  }

  /** Chats ("accountId:threadId") whose customer said stop; no automated message may go there. */
  async optedOut(businessId: string, chat: { accountId?: string; threadId?: string } = {}): Promise<Set<string>> {
    const rows = await this.threadRepo.find({
      where: { ...chat, businessId, mode: 'stopped' },
      select: { accountId: true, threadId: true },
    });
    return new Set(rows.map(t => `${t.accountId}:${t.threadId}`));
  }

  private async thread(account: SocialAccount, threadId: string): Promise<SocialDmThread> {
    const where = { accountId: account.id, threadId };
    const found = await this.threadRepo.findOne({ where });
    if (found) return found;
    try {
      return await this.threadRepo.save(this.threadRepo.create({ ...where, businessId: account.businessId }));
    } catch {
      // Two messages racing: the unique index kept the other one.
      return this.threadRepo.findOneOrFail({ where });
    }
  }

  private async handOff(
    account: SocialAccount,
    thread: SocialDmThread,
    mode: 'human' | 'stopped',
    reason: string,
    text: string,
  ): Promise<void> {
    // An opt-out that arrived meanwhile stays.
    await this.threadRepo.update({ id: thread.id, mode: Not('stopped') }, { mode, reason });
    this.safety.record(
      account,
      'escalated',
      { mode: 'held', reason: `DM handed to a person (${reason})` },
      { automated: true, threadId: thread.threadId },
    );
    void this.alerts.alert(account, mode === 'stopped' ? 'Customer opted out of the DM bot' : 'A DM needs you', text);
  }

  private async askAi(
    account: SocialAccount,
    kb: string,
    thread: SocialDmThread,
    recent: SocialMessage[],
  ): Promise<AiTurn | null> {
    if (!this.ai || !kb.trim()) return null;
    const chat = recent
      .filter(m => m.text)
      .map(m => `${m.direction === 'in' ? 'Customer' : 'Business'}: ${m.text}`)
      .join('\n');
    const known = { name: thread.leadName, phone: thread.leadPhone, requirement: thread.requirement };
    const profile = readProfile(account.contentProfile);
    try {
      const { content } = await this.ai.complete(
        [
          {
            role: 'system',
            content: [
              'You answer Instagram/Facebook DMs for a small business. The customer wrote first.',
              'Use ONLY facts in the knowledge base. Never invent prices, stock, offers, discounts, timings, policies or promises.',
              'If you cannot answer from the knowledge base, set reply to null: a person will answer.',
              'While answering, politely collect what is missing of: name, phone number, what they need. Ask one thing at a time.',
              'Short (max 3 sentences), warm, no hashtags. Never ask for payment details, OTPs or passwords.',
              profile.language === 'en' ? 'Reply in English.' : 'Reply in the language the customer used.',
              UNTRUSTED_RULE,
            ].join('\n'),
          },
          {
            role: 'user',
            content:
              `${fence(kb, 'knowledge-base')}\n\nAlready collected: ${JSON.stringify(known)}\n\n` +
              `${fence(chat, 'chat')}\n\nReturn ONLY JSON: {"reply": "text" or null, "name": "customer name" or null, ` +
              `"requirement": "what they want, short" or null, "hot": true if they want to buy or book soon}`,
          },
        ],
        { maxTokens: 300, temperature: 0.4 },
      );
      const turn = parseJson<AiTurn>(content);
      if (!turn) throw new Error('the answer was not in the asked form');
      return turn;
    } catch (err) {
      throw new AiDownError(`DM agent AI failed: ${errMsg(err)}`);
    }
  }

  /** Name and phone go on the CRM lead; once a phone is known, one row goes to the client's Google Sheet. */
  private async saveLead(account: SocialAccount, thread: SocialDmThread, who: string): Promise<void> {
    try {
      await this.leads?.captureInboundLead({
        businessId: account.businessId,
        sessionId: account.id,
        chatId: `${account.platform === 'instagram' ? 'ig' : 'fb'}:${thread.threadId}`,
        customerName: thread.leadName ?? undefined,
        customerPhone: thread.leadPhone ?? undefined,
        source: account.platform,
      });
    } catch (err) {
      this.logger.warn(`Saving the DM lead ${thread.threadId} failed: ${errMsg(err)}`);
    }
    const sheetId = readAgentSettings(account.agentSettings).leadsSheetId;
    if (!sheetId || !thread.leadPhone || thread.sheetSavedAt || !this.integrations || !this.google) return;
    try {
      const sheets = (await this.integrations.findAll(account.businessId, IntegrationType.GOOGLE_SHEETS))[0];
      if (!sheets) return;
      await this.google.sheetsAppend(sheets, sheetId, 'Sheet1', [
        new Date().toISOString(),
        account.platform,
        account.accountName,
        // Written by a stranger in a DM; Sheets would run "=IMPORTXML(...)" as a formula.
        plainCell(thread.leadName ?? who),
        plainCell(thread.leadPhone),
        plainCell(thread.requirement ?? ''),
      ]);
      await this.threadRepo.update(thread.id, { sheetSavedAt: new Date() });
    } catch (err) {
      this.logger.warn(`Adding the DM lead to Google Sheets failed: ${errMsg(err)}`);
    }
  }

  private leadSummary(thread: SocialDmThread, who: string): string {
    return [
      `Name: ${thread.leadName ?? who}`,
      `Phone: ${thread.leadPhone ?? '-'}`,
      `Wants: ${thread.requirement ?? '-'}`,
    ].join('\n');
  }
}
