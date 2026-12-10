import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditSeverity } from '../audit/entities/audit-log.entity';
import { SocialAccount, SocialCommentLog, SocialMessage } from './entities/social-automation.entity';

export type OutboundAction = 'publish' | 'comment_reply' | 'private_reply' | 'dm' | 'hide_comment';
export type SafetyVerdict = { mode: 'live' } | { mode: 'dry_run' } | { mode: 'blocked'; reason: string };

/** Meta allows messages within 24 hours of the customer's last message; a little margin for the send itself. */
export const REPLY_WINDOW_MS = 23.5 * 60 * 60 * 1000;
const META = new Set(['instagram', 'facebook']);

/** Server-wide kill switch: AGENT_PAUSED=true stops every outbound social action; reads keep working. */
export const agentPaused = (): boolean => /^(1|true|yes|on)$/i.test(process.env.AGENT_PAUSED?.trim() ?? '');

// Latin-script Gujarati/Hindi words included: customers write "paisa pacha" more often than "refund".
const STOP = /\b(stop|unsubscribe|band karo|bandh karo|mat bhejo|na moklo)\b/i;
const HUMAN = /\b(human|agent|real person|talk to (a )?(person|someone)|manager|koi manas|vyakti sathe)\b/i;
const SENSITIVE =
  /\b(refund|return|complain(t)?|legal|lawyer|court|police|consumer forum|fraud|scam|cheat(ed|ing)?|fake|worst|useless|angry|doctor|medical|hospital|allerg(y|ic)|pregnan(t|cy)|paisa pacha|paise wapas|dhokho|dhoka|kharab|bekar)\b/i;

/** Why a customer's text must reach a person instead of the bot, or null when automation may answer. */
export function needsHuman(text: string | null | undefined): 'stop' | 'human' | 'sensitive' | null {
  if (!text) return null;
  if (STOP.test(text)) return 'stop';
  if (HUMAN.test(text)) return 'human';
  if (SENSITIVE.test(text)) return 'sensitive';
  return null;
}

export const withinReplyWindow = (lastInboundAt: Date | null | undefined, now = Date.now()): boolean =>
  !!lastInboundAt && now - lastInboundAt.getTime() <= REPLY_WINDOW_MS;

const startOfDay = (now: Date): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate());

/**
 * The one check every outbound Instagram/Facebook action passes: kill switch, account pause, 24-hour
 * window, daily caps and dry-run. Each decision is written to the audit log.
 *
 * Automated actions (bot replies, workflows, scheduled posts, broadcasts) are held to every rule; a person
 * sending from the dashboard is stopped only by the pause switches and Meta's 24-hour window.
 */
@Injectable()
export class SocialSafetyService {
  private readonly logger = new Logger(SocialSafetyService.name);

  constructor(
    @InjectRepository(SocialMessage, 'data') private readonly messageRepo: Repository<SocialMessage>,
    @InjectRepository(SocialCommentLog, 'data') private readonly logRepo: Repository<SocialCommentLog>,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async check(
    account: SocialAccount,
    action: OutboundAction,
    opts: { automated: boolean; threadId?: string; now?: Date },
  ): Promise<SafetyVerdict> {
    const verdict = await this.decide(account, action, opts);
    this.record(account, action, verdict, opts);
    return verdict;
  }

  private async decide(
    account: SocialAccount,
    action: OutboundAction,
    { automated, threadId, now = new Date() }: { automated: boolean; threadId?: string; now?: Date },
  ): Promise<SafetyVerdict> {
    if (agentPaused()) return { mode: 'blocked', reason: 'Paused on this server (AGENT_PAUSED)' };
    if (account.paused) return { mode: 'blocked', reason: `${account.accountName} is paused` };
    if (!META.has(account.platform)) return { mode: 'live' };

    if (action === 'dm' && threadId) {
      const last = await this.messageRepo.findOne({
        where: { accountId: account.id, threadId, direction: 'in' },
        order: { createdAt: 'DESC' },
        select: { id: true, createdAt: true },
      });
      if (!withinReplyWindow(last?.createdAt, now.getTime())) {
        return { mode: 'blocked', reason: "Outside Meta's 24-hour window since the customer's last message" };
      }
    }
    if (!automated) return { mode: 'live' };

    if (action === 'dm' || action === 'comment_reply' || action === 'private_reply') {
      const since = MoreThanOrEqual(startOfDay(now));
      // shortcut: comment logs carry no account id, so comment caps are per business and platform;
      // add accountId to social_comment_logs if one business runs several accounts on one platform.
      const used =
        action === 'dm'
          ? await this.messageRepo.count({ where: { accountId: account.id, direction: 'out', createdAt: since } })
          : await this.logRepo.count({
              where: { businessId: account.businessId, platform: account.platform, replied: true, createdAt: since },
            });
      const cap = action === 'dm' ? account.dailyDmCap : account.dailyReplyCap;
      if (used >= cap) return { mode: 'blocked', reason: `Daily cap reached (${used}/${cap})` };
    }
    return account.dryRun ? { mode: 'dry_run' } : { mode: 'live' };
  }

  /** Who/what/when/which account, live or dry-run or blocked. Best effort: never fails the send. */
  record(
    account: Pick<SocialAccount, 'id' | 'businessId' | 'platform' | 'accountName'>,
    action: OutboundAction | 'escalated',
    verdict: SafetyVerdict | { mode: 'held'; reason: string },
    opts: { automated?: boolean; threadId?: string } = {},
  ): void {
    const reason = 'reason' in verdict ? verdict.reason : undefined;
    if (verdict.mode === 'blocked' || verdict.mode === 'held') {
      this.logger.warn(`${account.platform} ${action} on ${account.accountName}: ${verdict.mode} (${reason})`);
    }
    void this.audit?.log(
      AuditAction.SOCIAL_OUTBOUND,
      {
        businessId: account.businessId,
        metadata: {
          accountId: account.id,
          platform: account.platform,
          action,
          mode: verdict.mode,
          automated: opts.automated ?? null,
          threadId: opts.threadId ?? null,
          ...(reason ? { reason } : {}),
        },
      },
      verdict.mode === 'live' || verdict.mode === 'dry_run' ? AuditSeverity.INFO : AuditSeverity.WARN,
    );
  }
}
