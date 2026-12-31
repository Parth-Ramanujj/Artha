import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { fence, parseJson, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import { SocialAccount, SocialCommentLog } from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import { SocialAlertService } from './social-alert.service';
import {
  type AgentSettings,
  classifyComment,
  cleanAgentSettings,
  DEFAULT_LEAD_DM,
  DEFAULT_LEAD_REPLY,
  kbForNumberCheck,
  readAgentSettings,
} from './social-comment-agent';
import { readProfile } from './social-content.service';
import { unknownNumbers } from './social-report.builder';
import { SocialSafetyService } from './social-safety.service';

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const named = (template: string, username: string) => template.replace(/\{username\}/gi, () => username);

/** One incoming comment, as the webhook gives it. */
export interface AgentComment {
  platform: 'instagram' | 'facebook';
  commentId: string;
  postId: string;
  commentText: string;
  fromUserId?: string;
  fromUserName?: string;
}

/**
 * Comment agent for the client's own Instagram/Facebook posts: sorts each comment, hides spam and abuse
 * (never deletes), escalates complaints without replying, answers questions only from the knowledge base,
 * and invites price/order questions to DM with one private reply. Each comment is answered at most once.
 */
@Injectable()
export class SocialCommentAgentService {
  private readonly logger = new Logger(SocialCommentAgentService.name);

  constructor(
    @InjectRepository(SocialCommentLog, 'data') private readonly logRepo: Repository<SocialCommentLog>,
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    private readonly metaGraph: MetaGraphService,
    private readonly safety: SocialSafetyService,
    private readonly alerts: SocialAlertService,
    @Optional() private readonly ai?: AiService,
  ) {}

  /** `account` must carry its access token. The caller has already dropped duplicates and own comments. */
  async handle(account: SocialAccount, event: AgentComment): Promise<SocialCommentLog> {
    const settings = readAgentSettings(account.agentSettings);
    const text = event.commentText.slice(0, 2000);
    const category = classifyComment(text);
    const username = event.fromUserName || 'friend';
    // Saved first: a webhook retry while we work is then a duplicate (unique businessId + commentId).
    const log = await this.logRepo.save(
      this.logRepo.create({
        businessId: account.businessId,
        accountId: account.id,
        platform: event.platform,
        postId: event.postId,
        commentId: event.commentId,
        fromUserId: event.fromUserId || null,
        fromUserName: event.fromUserName || null,
        commentText: text,
        category,
        liked: false,
        replied: false,
        status: 'sending',
      }),
    );
    const finish = (patch: Partial<SocialCommentLog>) => this.logRepo.save(Object.assign(log, patch));

    if (category === 'spam' || category === 'abusive') {
      if (settings.hideSpam === false) return finish({ status: 'ignored', error: `${category}: hiding is off` });
      const verdict = await this.safety.check(account, 'hide_comment', { automated: true });
      let patch: Partial<SocialCommentLog>;
      if (verdict.mode === 'live') {
        const res = await this.metaGraph.hideComment(event.platform, event.commentId, account.accessToken);
        patch = res.success
          ? { status: 'moderated', error: `Hidden: ${category}` }
          : { status: 'failed', error: `Could not hide (${category}): ${res.error}` };
      } else {
        patch = {
          status: 'ignored',
          error: verdict.mode === 'dry_run' ? `Dry run: would hide (${category})` : `Not hidden: ${verdict.reason}`,
        };
      }
      void this.alerts.alert(
        account,
        `Comment ${patch.status === 'moderated' ? 'hidden' : 'flagged'} as ${category}`,
        `${username}: ${text}`,
      );
      return finish(patch);
    }

    if (category === 'complaint') {
      this.safety.record(account, 'escalated', { mode: 'held', reason: 'Complaint on a post' });
      void this.alerts.alert(account, 'Complaint on a post: please answer', `${username}: ${text}`);
      return finish({ status: 'escalated', error: 'Complaint: never answered automatically' });
    }

    if (category === 'other') return finish({ status: 'ignored', error: null });

    const draft =
      category === 'lead'
        ? named(settings.leadReply || DEFAULT_LEAD_REPLY, username)
        : await this.answerFromKnowledge(account, settings, username, text, category);
    if (!draft) {
      void this.alerts.alert(account, 'A comment needs an answer', `${username}: ${text}`);
      return finish({ status: 'escalated', error: 'Not in the knowledge base: a person should answer' });
    }
    if (settings.replyMode !== 'auto') return finish({ status: 'pending', replyText: draft, error: null });
    return this.deliver(account, log, draft, settings);
  }

  /**
   * Reply from the knowledge base only: the AI says null when the answer is not there, and any number it
   * writes must appear in the knowledge base. Compliments may be thanked without one.
   */
  private async answerFromKnowledge(
    account: SocialAccount,
    settings: AgentSettings,
    username: string,
    text: string,
    category: 'question' | 'compliment',
  ): Promise<string | null> {
    const kb = settings.knowledgeBase?.trim() || '';
    if (!this.ai || (category === 'question' && !kb)) return null;
    const profile = readProfile(account.contentProfile);
    try {
      const { content } = await this.ai.complete(
        [
          {
            role: 'system',
            content: [
              'You reply to comments on a small business Instagram/Facebook post, for the business.',
              'Use ONLY facts in the knowledge base. Never invent prices, stock, offers, timings, policies or promises.',
              'If the answer is not in the knowledge base, answer null. Short (max 2 sentences), warm, no hashtags.',
              profile.language === 'en' ? 'Reply in English.' : 'Reply in the language the commenter used.',
              UNTRUSTED_RULE,
            ].join('\n'),
          },
          {
            role: 'user',
            content: `${fence(kb || '(empty)', 'knowledge-base')}\n\nComment by ${username}:\n${fence(text, 'comment')}\n\nReturn ONLY JSON: {"reply": "text" or null}`,
          },
        ],
        { maxTokens: 200, temperature: 0.4 },
      );
      const reply = parseJson<{ reply?: unknown }>(content)?.reply;
      if (typeof reply !== 'string' || !reply.trim()) return null;
      if (unknownNumbers(reply, kbForNumberCheck(kb)).length) return null;
      return reply.trim().slice(0, 1000);
    } catch (err) {
      this.logger.warn(`Comment agent AI failed: ${errMsg(err)}`);
      return null;
    }
  }

  /** Sends the public reply (and for a lead, the one private reply) through the safety checks. */
  private async deliver(
    account: SocialAccount,
    log: SocialCommentLog,
    reply: string,
    settings: AgentSettings,
    automated = true,
  ): Promise<SocialCommentLog> {
    const username = log.fromUserName || 'friend';
    const platform = log.platform as 'instagram' | 'facebook';
    const verdict = await this.safety.check(account, 'comment_reply', { automated });
    if (verdict.mode !== 'live') {
      return this.logRepo.save(
        Object.assign(log, {
          status: verdict.mode === 'dry_run' ? 'ignored' : 'failed',
          replyText: reply,
          error: verdict.mode === 'dry_run' ? 'Dry run: reply not sent' : `Not sent: ${verdict.reason}`,
        }),
      );
    }
    const errors: string[] = [];
    const res = await this.metaGraph.replyToComment(platform, log.commentId, reply, account.accessToken);
    log.replied = res.success;
    log.replyText = reply;
    if (!res.success) errors.push(`Reply failed: ${res.error}`);

    if (log.category === 'lead' && account.pageId) {
      const dm = await this.safety.check(account, 'private_reply', { automated });
      if (dm.mode === 'live') {
        const sent = await this.metaGraph.sendPrivateReply(
          log.commentId,
          named(settings.leadDm || DEFAULT_LEAD_DM, username),
          account.accessToken,
          account.pageId,
        );
        if (!sent.success) errors.push(`Private reply failed: ${sent.error}`);
      } else
        errors.push(dm.mode === 'dry_run' ? 'Dry run: private reply not sent' : `Private reply not sent: ${dm.reason}`);
    }
    log.status = log.replied ? 'success' : 'failed';
    log.error = errors.length ? errors.join('; ').slice(0, 2000) : null;
    return this.logRepo.save(log);
  }

  // ── Queue and settings (dashboard) ──

  /** Drafts waiting for a person, and comments a person must answer, newest first. */
  queue(businessId: string): Promise<SocialCommentLog[]> {
    return this.logRepo.find({
      where: { businessId, status: In(['pending', 'escalated']) },
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  private async accountFor(log: SocialCommentLog): Promise<SocialAccount> {
    const account = await this.accountRepo
      .createQueryBuilder('a')
      .addSelect('a.accessToken')
      .where('a.businessId = :b AND a.platform = :p AND a.status = :s', {
        b: log.businessId,
        p: log.platform,
        s: 'connected',
      })
      .andWhere(log.accountId ? 'a.id = :id' : '1=1', { id: log.accountId })
      .orderBy('a.createdAt', 'ASC')
      .getOne();
    if (!account) throw new BadRequestException(`No connected ${log.platform} account`);
    return account;
  }

  /** A person approves the draft (maybe edited) or answers an escalated comment; sent once only. */
  async send(businessId: string, id: string, text?: string): Promise<SocialCommentLog> {
    const log = await this.logRepo.findOne({ where: { id, businessId } });
    if (!log) throw new NotFoundException('Comment not found');
    const reply = (text ?? log.replyText ?? '').trim();
    if (!reply) throw new BadRequestException('Write the reply first');
    // Atomic claim: two clicks (or two people) can never reply twice to one comment.
    const claim = await this.logRepo.update(
      { id, businessId, status: In(['pending', 'escalated']), replied: false },
      { status: 'sending' },
    );
    if (!claim.affected) throw new BadRequestException('This comment was already answered or dismissed');
    const account = await this.accountFor(log).catch(async (err: unknown) => {
      await this.logRepo.update(id, { status: log.status });
      throw err;
    });
    return this.deliver(account, log, reply.slice(0, 1000), readAgentSettings(account.agentSettings), false);
  }

  async dismiss(businessId: string, id: string): Promise<SocialCommentLog> {
    const res = await this.logRepo.update(
      { id, businessId, status: In(['pending', 'escalated']) },
      { status: 'ignored', error: 'Dismissed' },
    );
    if (!res.affected) throw new NotFoundException('Nothing to dismiss');
    return this.logRepo.findOneOrFail({ where: { id, businessId } });
  }

  private async metaAccount(businessId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.accountRepo.findOne({
      where: { id: accountId, businessId, platform: In(['instagram', 'facebook']) },
    });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  async getSettings(businessId: string, accountId: string): Promise<AgentSettings> {
    return cleanAgentSettings(readAgentSettings((await this.metaAccount(businessId, accountId)).agentSettings));
  }

  async saveSettings(businessId: string, accountId: string, input: AgentSettings): Promise<AgentSettings> {
    const account = await this.metaAccount(businessId, accountId);
    const settings = cleanAgentSettings(input);
    const before = readAgentSettings(account.agentSettings).iceBreakers ?? [];
    if (JSON.stringify(before) !== JSON.stringify(settings.iceBreakers)) {
      const token = await this.accountRepo
        .createQueryBuilder('a')
        .addSelect('a.accessToken')
        .where('a.id = :id', { id: account.id })
        .getOne();
      const res = await this.metaGraph.setIceBreakers(account.platform, settings.iceBreakers ?? [], token!.accessToken);
      if (!res.success) throw new BadRequestException(`Meta refused the ice breakers: ${res.error ?? 'unknown error'}`);
    }
    await this.accountRepo.update(account.id, { agentSettings: JSON.stringify(settings) });
    return settings;
  }
}
