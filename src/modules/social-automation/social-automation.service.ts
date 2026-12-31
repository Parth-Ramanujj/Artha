import { runInNewContext } from 'vm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { In, IsNull, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { BusinessService } from '../business/business.service';
import { notSuspended } from '../business/suspended';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { AiService } from '../ai/ai.service';
import {
  CreateCommentRuleDto,
  CreateSocialAccountDto,
  CreateSocialPostDto,
  SimulateCommentDto,
  UpdateCommentRuleDto,
  UpdateSocialAccountDto,
  UpdateSocialPostDto,
} from './dto/social-automation.dto';
import {
  SocialAccount,
  SocialAccountStat,
  SocialContentPlan,
  SocialDmThread,
  SocialHashtagSearch,
  SocialMediaInsight,
  SocialReport,
  SocialCommentLog,
  SocialCommentRule,
  SocialMessage,
  SocialPlatform,
  SocialPost,
  SocialPostStatus,
} from './entities/social-automation.entity';
import { isInstagramLoginToken, MetaGraphService } from './services/meta-graph.service';
import { initialApproval, PUBLISHABLE, sensitiveReasons } from './social-approval';
import { kbForNumberCheck, readAgentSettings } from './social-comment-agent';
import { unknownNumbers } from './social-report.builder';
import { fence, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import { assertSecretsEncrypted } from './entities/secret.transformer';
import { SocialCommentAgentService } from './social-comment-agent.service';
import { SocialAlertService } from './social-alert.service';
import { isUnclear } from './services/publish-errors';
import { agentPaused, needsHuman, SocialSafetyService, type SafetyVerdict } from './social-safety.service';
import { SocialYoutubeService } from './services/social-youtube.service';
import { YoutubeStudioService } from './youtube-studio.service';
import { parseMetadata, readYoutubeSettings, whatsappLink } from './youtube-studio.helpers';
import { constantTimeEqual } from '../../common/security/constantTimeEqual';
import { avatarData } from './services/avatar';
import { telegramDeleteWebhook, telegramGetMe, telegramPictureUrl, telegramSetWebhook } from './services/telegram.api';
import { xCreatePost, xGetMe, type XCredentials } from './services/x.api';
import {
  linkedinAuthorizeUrl,
  linkedinExchangeCode,
  linkedinMe,
  linkedinPost,
  type LinkedinApp,
} from './services/linkedin.api';
import {
  instagramAuthorizeUrl,
  instagramExchangeCode,
  instagramRefreshToken,
  type InstagramApp,
} from './services/instagram-login.api';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditSeverity } from '../audit/entities/audit-log.entity';
import { Session } from '../session/entities/session.entity';
import { WebhookService } from '../webhook/webhook.service';

const SCHEDULER_INTERVAL_MS = 60_000; // 60s: scheduled posts go out within a minute; halves idle DB polling.
const YOUTUBE_POLL_MS = 5 * 60_000;
const DUE_BATCH = 10;
// A post left in 'publishing' this long (process crashed mid-publish) is failed so it never sticks.
const STUCK_PUBLISHING_MS = 15 * 60_000;
const MAX_REPLY_DELAY_S = 10;
// After a pause or an outage, posts go out one by one per account instead of all together.
const LATE_MS = 30 * 60_000;
const LATE_GAP_MS = 10 * 60_000;
const TOO_LATE_MS = 24 * 60 * 60_000;
const MAX_RETRIES = 3;
const RETRY_STEP_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const TOKEN_CHECK_MS = 12 * 60 * 60_000;
// Instagram tokens live 60 days; refresh once fewer than 30 are left, warn when 7 are left.
const TOKEN_REFRESH_BEFORE_MS = 30 * DAY_MS;
const TOKEN_WARN_BEFORE_MS = 7 * DAY_MS;
const MAX_COMMENT_CHARS = 2200; // Instagram's own comment limit
const MAX_REGEX_CHARS = 200;
const REGEX_TIMEOUT_MS = 50;
const SLOW_REGEX_SKIP_MS = 10 * 60_000;
const slowRegexUntil = new Map<string, number>();

/**
 * Customers write these patterns, and one like (a+)+$ would block the whole process. V8 stops it at the time
 * limit, and the pattern is then skipped for a while so that repeated comments cannot add up to the same freeze.
 */
function safeRegexTest(pattern: string, text: string): boolean {
  if ((slowRegexUntil.get(pattern) ?? 0) > Date.now()) return false;
  try {
    return runInNewContext(
      'new RegExp(pattern, "i").test(text)',
      { pattern, text },
      { timeout: REGEX_TIMEOUT_MS },
    ) as boolean;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      if (slowRegexUntil.size >= 1000) slowRegexUntil.clear();
      slowRegexUntil.set(pattern, Date.now() + SLOW_REGEX_SKIP_MS);
    }
    return false;
  }
}
const NO_INVENTION = 'Never invent prices, offers, timings, phone numbers, links or promises.';
const DEFAULT_AI_PROMPT = 'You are a friendly brand social media assistant. Write a short, polite, engaging reply.';

export interface IncomingComment {
  platform: SocialPlatform;
  postId: string;
  commentId: string;
  commentText: string;
  fromUserId?: string;
  fromUserName?: string;
  /** Instagram account id or Facebook Page id the webhook entry belongs to. */
  targetAccountId: string;
}

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const CHECK_FIRST = 'Look at the account first: this post may already be live. Then say whether it is.';
/** Starts the account id of an entry another business took over by proving it owns the account. */
const REPLACED = 'replaced-';
const META_PLATFORMS = new Set<SocialPlatform>(['instagram', 'facebook']);

function parseList(json: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** What the dashboard shows about the last connection check (never the token). */
const connectionMetadata = (check: {
  valid: boolean;
  name?: string;
  error?: string;
  webhookError?: string;
  messagesError?: string;
  profilePictureUrl?: string;
}): string =>
  JSON.stringify(
    check.valid
      ? {
          verifiedName: check.name,
          profilePictureUrl: check.profilePictureUrl || undefined,
          webhooks: check.webhookError ? 'failed' : 'subscribed',
          webhookError: check.webhookError,
          messagesError: check.messagesError,
        }
      : { lastError: check.error },
  );

const SAME_POST_MS = 10 * 60_000;
const SAME_POST = 'The same post was just saved or published. Look in Scheduled Posts before you send it again.';

const SERVER_STARTED_AT = new Date().toISOString();

/** {username} and {comment}, plus any extra placeholders (YouTube: {video_link}, {video_id}, {whatsapp_link}). */
export const fill = (template: string, username: string, comment: string, vars: Record<string, string> = {}): string =>
  Object.entries(vars).reduce(
    (out, [key, value]) => out.split(`{${key}}`).join(value),
    template.replace(/\{username\}/gi, () => username).replace(/\{comment\}/gi, () => comment),
  );

/** Rule matching, kept pure so it is unit-tested directly. The first enabled rule in order wins. */
export function findMatchingRule(
  rules: SocialCommentRule[],
  commentText: string,
  platform: SocialPlatform,
  postId?: string,
): SocialCommentRule | null {
  const text = commentText.toLowerCase().trim();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.platform !== 'all' && rule.platform !== platform) continue;
    if (rule.postId && rule.postId !== postId) continue;
    if (rule.matchType === 'all') return rule;

    const keywords = parseList(rule.keywords)
      .map(k => (rule.matchType === 'regex' ? k.trim() : k.toLowerCase().trim())) // \D is not \d
      .filter(Boolean);
    const hit = keywords.some(k => {
      if (rule.matchType === 'contains') return text.includes(k);
      if (rule.matchType === 'exact') return text === k;
      if (rule.matchType === 'regex') {
        return k.length <= MAX_REGEX_CHARS && safeRegexTest(k, text);
      }
      return false;
    });
    if (hit) return rule;
  }
  return null;
}

@Injectable()
export class SocialAutomationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocialAutomationService.name);
  private schedulerTimer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private polling = false;
  private lastYoutubePoll = 0;
  private lastTokenCheck = 0;
  private readonly creatingPosts = new Set<string>();

  constructor(
    @InjectRepository(SocialAccount, 'data')
    private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialPost, 'data')
    private readonly postRepo: Repository<SocialPost>,
    @InjectRepository(SocialCommentRule, 'data')
    private readonly ruleRepo: Repository<SocialCommentRule>,
    @InjectRepository(SocialCommentLog, 'data')
    private readonly logRepo: Repository<SocialCommentLog>,
    @InjectRepository(SocialMessage, 'data')
    private readonly messageRepo: Repository<SocialMessage>,
    private readonly metaGraph: MetaGraphService,
    private readonly safety: SocialSafetyService,
    @Optional() private readonly aiService?: AiService,
    @Optional() private readonly youtube?: SocialYoutubeService,
    @Optional() private readonly youtubeStudio?: YoutubeStudioService,
    @Optional() @InjectRepository(Session, 'data') private readonly sessionRepo?: Repository<Session>,
    @Optional() private readonly webhooks?: WebhookService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly commentAgent?: SocialCommentAgentService,
    @Optional() private readonly alerts?: SocialAlertService,
    @Optional() private readonly businesses?: BusinessService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit(): void {
    this.schedulerTimer = setInterval(() => void this.tick(), SCHEDULER_INTERVAL_MS);
    this.schedulerTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
  }

  // ── Accounts ──

  async listAccounts(businessId: string): Promise<SocialAccount[]> {
    return this.accountRepo.find({ where: { businessId }, order: { createdAt: 'DESC' } });
  }

  /** Loads an account including its access token (the column is select: false). */
  private withToken() {
    return this.accountRepo.createQueryBuilder('a').addSelect('a.accessToken');
  }

  private async getAccount(businessId: string, id: string, withToken = false): Promise<SocialAccount> {
    const account = withToken
      ? await this.withToken().where('a.id = :id AND a.businessId = :businessId', { id, businessId }).getOne()
      : await this.accountRepo.findOne({ where: { id, businessId } });
    if (!account) throw new NotFoundException('Social account not found');
    return account;
  }

  /**
   * One account can only be connected once, or webhook events could not be routed to a business. Call this after
   * the platform accepted the new keys: they prove ownership, so another business's disconnected entry gives way.
   */
  private async assertAccountFree(
    platform: SocialPlatform,
    accountId: string,
    businessId: string,
    exceptId?: string,
  ): Promise<void> {
    const existing = await this.accountRepo.findOne({ where: { platform, accountId } });
    if (!existing || existing.id === exceptId) return;
    if (existing.status !== 'disconnected' || existing.businessId === businessId) {
      throw new ConflictException(
        existing.status === 'disconnected'
          ? `This ${platform} account is already in your list but disconnected; give it a new token there`
          : `This ${platform} account is already connected`,
      );
    }
    // Kept, with its history, under an id that nothing matches any more.
    await this.accountRepo.update(existing.id, { accountId: `${REPLACED}${existing.id}` });
    this.logger.warn(`A verified connection replaced the disconnected ${platform} account ${existing.id}`);
  }

  /** Telegram: the bot token identifies the bot; Telegram then pushes every DM to our webhook with a per-account secret. */
  private async createTelegramAccount(businessId: string, dto: CreateSocialAccountDto): Promise<SocialAccount> {
    const base = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\//i.test(base)) {
      throw new BadRequestException('Telegram needs a public https BASE_URL so Telegram can reach the webhook');
    }
    const token = dto.accessToken.trim();
    const bot = await telegramGetMe(token).catch((err: unknown) => {
      throw new BadRequestException(
        `Telegram rejected the bot token: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    const accountId = String(bot.id);
    await this.assertAccountFree('telegram', accountId, businessId);
    const secret = randomBytes(24).toString('hex');
    const saved = await this.accountRepo.save(
      this.accountRepo.create({
        businessId,
        platform: 'telegram',
        accountName: dto.accountName?.trim() || (bot.username ? `@${bot.username}` : bot.first_name),
        accountId,
        accessToken: token,
        pageId: null,
        webhookVerifyToken: secret,
        aiAutoReply: dto.aiAutoReply ?? false,
        status: 'connected',
        metadata: JSON.stringify({ username: bot.username ?? null }),
      }),
    );
    try {
      await telegramSetWebhook(token, `${base}/api/social-automation/webhook/telegram/${saved.id}`, secret);
    } catch (err) {
      await this.accountRepo.delete(saved.id);
      throw new BadRequestException(`Telegram webhook setup failed: ${err instanceof Error ? err.message : err}`);
    }
    await this.refreshPicture(saved);
    return this.getAccount(businessId, saved.id);
  }

  /** YouTube: no token is stored; the account points (pageId) at the business's google_youtube connection. */
  private async createYoutubeAccount(businessId: string, dto: CreateSocialAccountDto): Promise<SocialAccount> {
    if (!this.youtube) throw new BadRequestException('YouTube is not available on this server');
    const integrationId = dto.integrationId ?? (await this.youtube.latestConnectionId(businessId));
    const channel = await this.youtube.channel(businessId, integrationId);
    await this.assertAccountFree('youtube', channel.id, businessId);
    const saved = await this.accountRepo.save(
      this.accountRepo.create({
        businessId,
        platform: 'youtube',
        accountName: dto.accountName?.trim() || channel.title || 'YouTube channel',
        accountId: channel.id,
        accessToken: '',
        pageId: integrationId,
        webhookVerifyToken: null,
        aiAutoReply: false,
        status: 'connected',
        metadata: JSON.stringify({ title: channel.title, profilePictureUrl: await avatarData(channel.picture) }),
      }),
    );
    return this.getAccount(businessId, saved.id);
  }

  /** X: the four keys of the user's own X app are kept as JSON in accessToken (never returned by the API). */
  private async createXAccount(businessId: string, dto: CreateSocialAccountDto): Promise<SocialAccount> {
    const creds: XCredentials = {
      apiKey: dto.apiKey?.trim() ?? '',
      apiSecret: dto.apiSecret?.trim() ?? '',
      accessToken: dto.accessToken.trim(),
      accessTokenSecret: dto.accessTokenSecret?.trim() ?? '',
    };
    const me = await xGetMe(creds).catch((err: unknown) => {
      throw new BadRequestException(`X rejected the keys: ${errMsg(err)}`);
    });
    await this.assertAccountFree('x', me.id, businessId);
    const saved = await this.accountRepo.save(
      this.accountRepo.create({
        businessId,
        platform: 'x',
        accountName: dto.accountName?.trim() || `@${me.username}`,
        accountId: me.id,
        accessToken: JSON.stringify(creds),
        pageId: null,
        webhookVerifyToken: null,
        aiAutoReply: false,
        status: 'connected',
        metadata: JSON.stringify({
          username: me.username,
          profilePictureUrl: await avatarData(me.profile_image_url),
        }),
      }),
    );
    return this.getAccount(businessId, saved.id);
  }

  async createAccount(businessId: string, dto: CreateSocialAccountDto): Promise<SocialAccount> {
    if (dto.platform !== 'youtube') assertSecretsEncrypted();
    if (dto.platform === 'x') return this.createXAccount(businessId, dto);
    if (dto.platform === 'youtube') return this.createYoutubeAccount(businessId, dto);
    if (dto.platform === 'telegram') return this.createTelegramAccount(businessId, dto);
    if (dto.platform === 'instagram' && !dto.pageId) {
      throw new BadRequestException('Instagram accounts need the linked Facebook Page ID');
    }
    const pageId = dto.platform === 'facebook' ? dto.accountId : dto.pageId || null;
    const check = await this.metaGraph.connectAccount(dto.platform, dto.accountId, dto.accessToken, pageId);
    if (!check.valid) throw new BadRequestException(check.error || `${dto.platform} rejected the token`);
    await this.assertAccountFree(dto.platform, dto.accountId, businessId);
    const saved = await this.accountRepo.save(
      this.accountRepo.create({
        businessId,
        platform: dto.platform,
        accountName: dto.accountName?.trim() || check.name || `${dto.platform} account`,
        accountId: dto.accountId,
        // A User token for a Page is swapped for the Page token, which is what publishing needs.
        accessToken: check.pageAccessToken || dto.accessToken,
        pageId,
        webhookVerifyToken: dto.webhookVerifyToken?.trim() || randomBytes(18).toString('hex'),
        aiAutoReply: dto.aiAutoReply ?? false,
        dryRun: true, // new Meta accounts start in test mode until someone switches them to Live
        status: 'connected',
        metadata: connectionMetadata(check),
      }),
    );
    return this.getAccount(businessId, saved.id);
  }

  async updateAccount(businessId: string, id: string, dto: UpdateSocialAccountDto): Promise<SocialAccount> {
    if (dto.accessToken || dto.accessTokenSecret || dto.apiKey || dto.apiSecret) assertSecretsEncrypted();
    const account = await this.getAccount(businessId, id, true);
    const moved =
      (dto.platform !== undefined && dto.platform !== account.platform) ||
      (dto.accountId !== undefined && dto.accountId !== account.accountId);
    if (moved && !(META_PLATFORMS.has(account.platform) && META_PLATFORMS.has(dto.platform ?? account.platform))) {
      throw new BadRequestException('Connect the other account as a new one');
    }
    if (dto.platform !== undefined) account.platform = dto.platform;
    if (dto.accountId !== undefined) account.accountId = dto.accountId;
    if (dto.accountName !== undefined) account.accountName = dto.accountName;
    if (account.platform === 'telegram' && dto.accessToken)
      await this.replaceTelegramToken(account, dto.accessToken.trim());
    else if (account.platform === 'x') await this.replaceXKeys(account, dto);
    else if (dto.accessToken) account.accessToken = dto.accessToken;
    if (dto.pageId !== undefined) account.pageId = dto.pageId || null;
    if (account.platform === 'facebook') account.pageId = account.accountId;
    if (dto.webhookVerifyToken) account.webhookVerifyToken = dto.webhookVerifyToken.trim();
    if (dto.aiAutoReply !== undefined) account.aiAutoReply = dto.aiAutoReply;
    if (dto.dryRun !== undefined) account.dryRun = dto.dryRun;
    if (dto.paused !== undefined) account.paused = dto.paused;
    if (dto.requireApproval !== undefined) account.requireApproval = dto.requireApproval;
    if (dto.dailyReplyCap !== undefined) account.dailyReplyCap = dto.dailyReplyCap;
    if (dto.dailyDmCap !== undefined) account.dailyDmCap = dto.dailyDmCap;
    if (account.platform === 'instagram' && !account.pageId) {
      throw new BadRequestException('Instagram accounts need the linked Facebook Page ID');
    }

    if (dto.status === 'disconnected' && !moved) {
      account.status = 'disconnected';
    } else if (
      account.platform !== 'telegram' &&
      account.platform !== 'youtube' &&
      account.platform !== 'x' &&
      account.platform !== 'linkedin' && // these check their keys above, or sign in again (LinkedIn)
      (dto.accessToken || dto.accountId !== undefined || dto.platform !== undefined || dto.status)
    ) {
      const check = await this.metaGraph.connectAccount(
        account.platform,
        account.accountId,
        account.accessToken,
        account.pageId,
      );
      if (moved) {
        if (!check.valid) throw new BadRequestException(check.error || 'The token does not open that account');
        await this.assertAccountFree(account.platform, account.accountId, businessId, account.id);
      }
      account.status = check.valid ? 'connected' : 'disconnected';
      account.metadata = connectionMetadata(check);
      if (check.pageAccessToken) account.accessToken = check.pageAccessToken;
      if (check.name && !account.accountName?.trim()) account.accountName = check.name;
    }
    await this.accountRepo.save(account);
    return this.getAccount(businessId, id);
  }

  /** A new token for the same bot (e.g. after /revoke in BotFather): checks it and points the webhook at us again. */
  private async replaceTelegramToken(account: SocialAccount, token: string): Promise<void> {
    const bot = await telegramGetMe(token).catch((err: unknown) => {
      throw new BadRequestException(`Telegram rejected the bot token: ${errMsg(err)}`);
    });
    if (String(bot.id) !== account.accountId) {
      throw new BadRequestException('That token belongs to a different bot; connect it as a new account');
    }
    const base = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\//i.test(base)) {
      throw new BadRequestException('Telegram needs a public https BASE_URL so Telegram can reach the webhook');
    }
    const secret = account.webhookVerifyToken || randomBytes(24).toString('hex');
    await telegramSetWebhook(token, `${base}/api/social-automation/webhook/telegram/${account.id}`, secret).catch(
      (err: unknown) => {
        throw new BadRequestException(`Telegram webhook setup failed: ${errMsg(err)}`);
      },
    );
    account.accessToken = token;
    account.webhookVerifyToken = secret;
    account.status = 'connected';
  }

  /** Any of the four X keys can be replaced; the rest are kept. The keys must still belong to the same X account. */
  private async replaceXKeys(account: SocialAccount, dto: UpdateSocialAccountDto): Promise<void> {
    const given = {
      apiKey: dto.apiKey?.trim(),
      apiSecret: dto.apiSecret?.trim(),
      accessToken: dto.accessToken?.trim(),
      accessTokenSecret: dto.accessTokenSecret?.trim(),
    };
    if (!Object.values(given).some(Boolean)) return;
    const stored = JSON.parse(account.accessToken) as XCredentials;
    const creds: XCredentials = {
      apiKey: given.apiKey || stored.apiKey,
      apiSecret: given.apiSecret || stored.apiSecret,
      accessToken: given.accessToken || stored.accessToken,
      accessTokenSecret: given.accessTokenSecret || stored.accessTokenSecret,
    };
    const me = await xGetMe(creds).catch((err: unknown) => {
      throw new BadRequestException(`X rejected the keys: ${errMsg(err)}`);
    });
    if (me.id !== account.accountId) {
      throw new BadRequestException('These keys belong to a different X account; connect it as a new account');
    }
    account.accessToken = JSON.stringify(creds);
    account.status = 'connected';
  }

  // ── LinkedIn sign-in ──

  // shortcut: sign-in states live in memory (one API instance, 10 minutes); move to the DB if the API is scaled out.
  private readonly oauthPending = new Map<
    string,
    { platform: 'linkedin' | 'instagram'; businessId: string; returnTo: string; redirectUri: string; expiresAt: number }
  >();

  private startOAuth(platform: 'linkedin' | 'instagram', businessId: string, returnTo: string, redirectUri: string) {
    assertSecretsEncrypted();
    const now = Date.now();
    for (const [key, v] of this.oauthPending) if (v.expiresAt <= now) this.oauthPending.delete(key);
    const state = randomBytes(24).toString('base64url');
    this.oauthPending.set(state, { platform, businessId, returnTo, redirectUri, expiresAt: now + 10 * 60_000 });
    return state;
  }

  /** Where a pending LinkedIn/Instagram sign-in goes back to; read before complete*, which forgets the state. */
  oauthReturnTo(state: string): string | undefined {
    return this.oauthPending.get(state)?.returnTo;
  }

  private takeOAuth(platform: 'linkedin' | 'instagram', state: string) {
    const pending = this.oauthPending.get(state);
    this.oauthPending.delete(state);
    if (!pending || pending.platform !== platform || pending.expiresAt <= Date.now()) {
      const name = platform === 'linkedin' ? 'LinkedIn' : 'Instagram';
      throw new BadRequestException(`This ${name} sign-in link has expired. Start the connection again.`);
    }
    return pending;
  }

  private linkedinApp(redirectUri: string): LinkedinApp {
    const clientId = process.env.LINKEDIN_CLIENT_ID?.trim();
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new BadRequestException('Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET on the server first');
    }
    return { clientId, clientSecret, redirectUri };
  }

  /** The LinkedIn consent page; the callback lands on this server and then sends the browser back to returnTo. */
  linkedinConnectUrl(businessId: string, serverOrigin: string, returnTo: string): { url: string } {
    const redirectUri =
      process.env.LINKEDIN_REDIRECT_URI?.trim() || `${serverOrigin}/api/social-automation/webhook/linkedin/callback`;
    const app = this.linkedinApp(redirectUri);
    return { url: linkedinAuthorizeUrl(app, this.startOAuth('linkedin', businessId, returnTo, redirectUri)) };
  }

  /** Finishes the sign-in: one LinkedIn member per business; signing in again renews its 60-day token. */
  async completeLinkedin(code: string, state: string): Promise<{ returnTo: string }> {
    const pending = this.takeOAuth('linkedin', state);
    const { accessToken, expiresAt } = await linkedinExchangeCode(this.linkedinApp(pending.redirectUri), code);
    const me = await linkedinMe(accessToken);
    const existing = await this.accountRepo.findOne({
      where: { platform: 'linkedin', accountId: me.sub, businessId: pending.businessId },
    });
    if (!existing) await this.assertAccountFree('linkedin', me.sub, pending.businessId);
    await this.accountRepo.save(
      this.accountRepo.create({
        ...(existing ?? {}),
        businessId: pending.businessId,
        platform: 'linkedin',
        accountName: existing?.accountName || me.name || 'LinkedIn',
        accountId: me.sub,
        accessToken,
        pageId: null,
        webhookVerifyToken: null,
        aiAutoReply: false,
        status: 'connected',
        tokenExpiresAt: expiresAt,
        metadata: JSON.stringify({ name: me.name, profilePictureUrl: await avatarData(me.picture) }),
      }),
    );
    return { returnTo: pending.returnTo };
  }

  // ── Instagram sign-in (Business Login for Instagram) ──

  private instagramApp(redirectUri: string): InstagramApp {
    const clientId = process.env.INSTAGRAM_APP_ID?.trim();
    const clientSecret = process.env.INSTAGRAM_APP_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new BadRequestException('Set INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET on the server first');
    }
    return { clientId, clientSecret, redirectUri };
  }

  /** The instagram.com login + permissions page; the callback lands on this server, then returns to returnTo. */
  instagramConnectUrl(businessId: string, serverOrigin: string, returnTo: string): { url: string } {
    const redirectUri =
      process.env.INSTAGRAM_REDIRECT_URI?.trim() || `${serverOrigin}/api/social-automation/webhook/instagram/callback`;
    const app = this.instagramApp(redirectUri);
    return { url: instagramAuthorizeUrl(app, this.startOAuth('instagram', businessId, returnTo, redirectUri)) };
  }

  /** Finishes the sign-in: saves the account, subscribes it to comment/DM webhooks. Signing in again renews it. */
  async completeInstagram(code: string, state: string): Promise<{ returnTo: string }> {
    const pending = this.takeOAuth('instagram', state);
    const { accessToken, userId, expiresAt } = await instagramExchangeCode(
      this.instagramApp(pending.redirectUri),
      code,
    );
    const existing = await this.accountRepo.findOne({
      where: { platform: 'instagram', accountId: userId, businessId: pending.businessId },
    });
    // pageId = the Instagram id: DMs go to /<IG_ID>/messages on graph.instagram.com.
    const check = await this.metaGraph.connectAccount('instagram', userId, accessToken, userId);
    if (!check.valid) throw new BadRequestException(check.error || 'Instagram rejected the sign-in');
    if (!existing) await this.assertAccountFree('instagram', userId, pending.businessId);
    await this.accountRepo.save(
      this.accountRepo.create({
        ...(existing ?? {}),
        businessId: pending.businessId,
        platform: 'instagram',
        accountName: existing?.accountName || check.name || 'Instagram',
        accountId: userId,
        accessToken,
        pageId: userId,
        webhookVerifyToken: existing?.webhookVerifyToken ?? null,
        aiAutoReply: existing?.aiAutoReply ?? false,
        dryRun: existing ? existing.dryRun : true,
        status: 'connected',
        tokenExpiresAt: expiresAt,
        metadata: JSON.stringify({ name: check.name, profilePictureUrl: check.profilePictureUrl }),
      }),
    );
    return { returnTo: pending.returnTo };
  }

  /** Business-wide kill switch: pauses (or resumes) every connected account at once. */
  async setPaused(businessId: string, paused: boolean): Promise<{ paused: boolean; accounts: number }> {
    const res = await this.accountRepo.update({ businessId }, { paused });
    return { paused, accounts: res.affected ?? 0 };
  }

  async deleteAccount(businessId: string, id: string): Promise<void> {
    const account = await this.withToken()
      .where('a.id = :id AND a.businessId = :businessId', { id, businessId })
      .getOne();
    // Best effort: stop Telegram pushing to a webhook that no longer maps to an account. Not for a replaced entry:
    // its bot now answers for the business that took it over.
    if (account?.platform === 'telegram' && !account.accountId.startsWith(REPLACED))
      await telegramDeleteWebhook(account.accessToken).catch(() => undefined);
    if (!account) throw new NotFoundException('Social account not found');
    // Its chats, comments and numbers go with it. Posts stay: they are the business's own work.
    await this.accountRepo.manager.transaction(async db => {
      for (const entity of [
        SocialMessage,
        SocialDmThread,
        SocialCommentLog,
        SocialAccountStat,
        SocialMediaInsight,
        SocialReport,
        SocialContentPlan,
        SocialHashtagSearch,
      ]) {
        await db.delete(entity, { accountId: id });
      }
      await db.delete(SocialAccount, { id, businessId });
    });
  }

  async testAccountConnection(
    businessId: string,
    id: string,
  ): Promise<{ valid: boolean; name?: string; error?: string; webhookError?: string; messagesError?: string }> {
    const account = await this.getAccount(businessId, id, true);
    if (account.platform === 'linkedin') {
      const me = await linkedinMe(account.accessToken).catch((err: unknown) => err as Error);
      const valid = !(me instanceof Error);
      await this.accountRepo.update(account.id, {
        status: valid ? 'connected' : 'disconnected',
      });
      if (valid) await this.savePicture(account.id, await avatarData(me.picture));
      return valid
        ? { valid, name: me.name }
        : { valid, error: `${me.message}. Sign in with LinkedIn again (tokens last 60 days).` };
    }
    if (account.platform === 'x') {
      const me = await xGetMe(JSON.parse(account.accessToken) as XCredentials).catch((err: unknown) => err as Error);
      const valid = !(me instanceof Error);
      await this.accountRepo.update(account.id, { status: valid ? 'connected' : 'disconnected' });
      if (valid) await this.savePicture(account.id, await avatarData(me.profile_image_url));
      return valid ? { valid, name: `@${me.username}` } : { valid, error: me.message };
    }
    if (account.platform === 'youtube') {
      const channel = await this.youtube?.channel(businessId, account.pageId).catch((err: unknown) => err as Error);
      const valid = !!channel && !(channel instanceof Error);
      await this.accountRepo.update(account.id, { status: valid ? 'connected' : 'disconnected' });
      if (valid) await this.savePicture(account.id, await avatarData(channel.picture));
      return valid
        ? { valid, name: channel.title }
        : { valid, error: channel instanceof Error ? channel.message : 'YouTube is not available' };
    }
    if (account.platform === 'telegram') {
      const bot = await telegramGetMe(account.accessToken).catch((err: unknown) => err as Error);
      const valid = !(bot instanceof Error);
      await this.accountRepo.update(account.id, { status: valid ? 'connected' : 'disconnected' });
      if (valid) await this.refreshPicture(account);
      return valid
        ? { valid, name: bot.username ? `@${bot.username}` : bot.first_name }
        : { valid, error: bot.message };
    }
    const check = await this.metaGraph.connectAccount(
      account.platform,
      account.accountId,
      account.accessToken,
      account.pageId,
    );
    await this.accountRepo.update(account.id, {
      status: check.valid ? 'connected' : 'disconnected',
      metadata: connectionMetadata(check),
      ...(check.pageAccessToken ? { accessToken: check.pageAccessToken } : {}),
    });
    return {
      valid: check.valid,
      name: check.name,
      error: check.error,
      webhookError: check.webhookError,
      messagesError: check.messagesError,
    };
  }

  /** Telegram delivery check: true only when the secret Telegram echoes matches this connected bot's secret. */
  async isTelegramWebhookValid(accountId: string, secret: string | undefined): Promise<boolean> {
    if (!secret || !/^[0-9a-f-]{36}$/i.test(accountId)) return false;
    const account = await this.accountRepo.findOne({ where: { id: accountId, platform: 'telegram' } });
    return !!account?.webhookVerifyToken && constantTimeEqual(secret, account.webhookVerifyToken);
  }

  async telegramBotId(accountId: string): Promise<string | null> {
    return (await this.accountRepo.findOne({ where: { id: accountId, platform: 'telegram' } }))?.accountId ?? null;
  }

  /** Webhook verification: the token must be one a connected account was given. */
  async isKnownVerifyToken(token: string): Promise<boolean> {
    if (!token) return false;
    return (await this.accountRepo.count({ where: { webhookVerifyToken: token } })) > 0;
  }

  // ── Posts ──

  async listPosts(businessId: string): Promise<SocialPost[]> {
    return this.postRepo.find({ where: { businessId }, order: { createdAt: 'DESC' }, take: 500 });
  }

  private parseSchedule(value?: string | null): Date | null {
    if (!value) return null;
    const date = new Date(value);
    if (isNaN(date.getTime())) throw new BadRequestException('Invalid scheduledAt date');
    return date;
  }

  async createPost(businessId: string, dto: CreateSocialPostDto, creator = 'user'): Promise<SocialPost> {
    if (dto.accountId) {
      const account = await this.getAccount(businessId, dto.accountId);
      if (account.platform !== dto.platform) {
        throw new BadRequestException(`That account is a ${account.platform} account, not ${dto.platform}`);
      }
    }
    if ((dto.platform === 'x' || dto.platform === 'linkedin') && dto.mediaUrl) {
      throw new BadRequestException(
        `${dto.platform === 'x' ? 'X' : 'LinkedIn'} posts are text only for now (no mediaUrl)`,
      );
    }
    if (dto.platform === 'youtube' && dto.mediaType !== 'VIDEO') {
      throw new BadRequestException('YouTube posts must be a video (mediaType VIDEO)');
    }
    const scheduledAt = dto.publishNow ? null : this.parseSchedule(dto.scheduledAt);
    if (dto.placement === 'story' && dto.platform !== 'instagram')
      throw new BadRequestException('Stories can only be published to Instagram');
    const account = dto.accountId
      ? await this.accountRepo.findOne({ where: { id: dto.accountId, businessId } })
      : await this.accountRepo.findOne({
          where: { businessId, platform: dto.platform, status: 'connected' },
          order: { createdAt: 'ASC' },
        });
    const approval = initialApproval(dto.platform, dto.caption, account);
    if (dto.publishNow && approval.approval === 'pending')
      throw new BadRequestException(
        `This post needs approval before it can go out${approval.approvalNote ? ` (${approval.approvalNote})` : ''}. Save it, then approve it in Approvals.`,
      );
    const save = () => this.savePost(businessId, dto, creator, scheduledAt, approval);
    if (!dto.publishNow && !scheduledAt) return save();
    // shortcut: requests at the same moment are only seen inside this process, use a unique key in the database
    // when posts are created on several servers.
    const accountId = account?.id ?? null;
    const mediaUrl = dto.mediaUrl ?? '';
    const placement = dto.placement ?? 'feed';
    const key = JSON.stringify([businessId, dto.platform, accountId, dto.caption, mediaUrl, placement, scheduledAt]);
    if (this.creatingPosts.has(key)) throw new ConflictException(SAME_POST);
    this.creatingPosts.add(key);
    try {
      const same = { businessId, platform: dto.platform, caption: dto.caption, mediaUrl, placement };
      const earlier = await this.postRepo.find({
        where: [
          ...(accountId ? [{ ...same, accountId }] : []),
          ...(dto.accountId ? [] : [{ ...same, accountId: IsNull() }]), // saved for the default account
        ],
        order: { createdAt: 'DESC' },
        take: 50,
      });
      const twice = earlier.some(
        p =>
          Date.now() - p.createdAt.getTime() < SAME_POST_MS &&
          (scheduledAt
            ? p.scheduledAt?.getTime() === scheduledAt.getTime() && !['draft', 'failed'].includes(p.status)
            : ['publishing', 'published', 'unknown'].includes(p.status)),
      );
      if (twice) throw new ConflictException(SAME_POST);
      if (dto.publishNow) await this.assertPostCap(businessId); // before saving, so trying again leaves no drafts
      const saved = await save();
      return dto.publishNow ? await this.publishPostNow(businessId, saved.id) : saved;
    } finally {
      this.creatingPosts.delete(key);
    }
  }

  private savePost(
    businessId: string,
    dto: CreateSocialPostDto,
    creator: string,
    scheduledAt: Date | null,
    approval: ReturnType<typeof initialApproval>,
  ): Promise<SocialPost> {
    return this.postRepo.save(
      this.postRepo.create({
        businessId,
        accountId: dto.accountId || null,
        platform: dto.platform,
        caption: dto.caption,
        mediaUrl: dto.mediaUrl ?? '',
        mediaType: dto.mediaType || 'IMAGE',
        status: scheduledAt ? 'scheduled' : 'draft',
        scheduledAt,
        createdBy: creator,
        placement: dto.placement ?? 'feed',
        altText: dto.altText?.trim() || null,
        ...approval,
      }),
    );
  }

  async updatePost(businessId: string, id: string, dto: UpdateSocialPostDto): Promise<SocialPost> {
    const post = await this.postRepo.findOne({ where: { id, businessId } });
    if (!post) throw new NotFoundException('Post not found');
    if (post.status === 'published' || post.status === 'publishing') {
      throw new BadRequestException('A published post cannot be edited');
    }
    if (post.status === 'unknown') throw new BadRequestException(CHECK_FIRST);
    const was = post.status;
    const contentChanged =
      (dto.caption !== undefined && dto.caption !== post.caption) ||
      (dto.mediaUrl !== undefined && dto.mediaUrl !== post.mediaUrl) ||
      (dto.mediaType !== undefined && dto.mediaType !== post.mediaType) ||
      (dto.placement !== undefined && dto.placement !== post.placement) ||
      (dto.altText !== undefined && (dto.altText.trim() || null) !== post.altText);
    if (dto.caption !== undefined) post.caption = dto.caption;
    if (dto.mediaUrl !== undefined) post.mediaUrl = dto.mediaUrl;
    if (dto.mediaType !== undefined) post.mediaType = dto.mediaType;
    if (dto.placement !== undefined) post.placement = dto.placement;
    if (dto.altText !== undefined) post.altText = dto.altText.trim() || null;
    if (post.placement === 'story' && post.platform !== 'instagram')
      throw new BadRequestException('Stories can only be published to Instagram');
    // A link the client got shows the old content: it stops working, so nobody approves what they did not see.
    if (contentChanged) Object.assign(post, { approvalTokenHash: null, approvalTokenExpiresAt: null });
    // What a person approved is what goes out: a changed post is checked again. A rejected one always goes back
    // to them, also when only the time was asked to change.
    if (post.approval === 'rejected') {
      Object.assign(post, {
        approval: 'pending',
        approvalNote: initialApproval(post.platform, post.caption, null).approvalNote,
        approvedBy: null,
        approvedAt: null,
      });
    } else if (contentChanged && post.approval !== 'not_needed') {
      const account = post.accountId ? await this.accountRepo.findOne({ where: { id: post.accountId } }) : null;
      Object.assign(post, initialApproval(post.platform, post.caption, account), {
        approvedBy: null,
        approvedAt: null,
      });
    } else if (contentChanged && sensitiveReasons(post.caption).length) {
      Object.assign(post, initialApproval(post.platform, post.caption, null));
    }
    if (dto.scheduledAt !== undefined) post.scheduledAt = this.parseSchedule(dto.scheduledAt);
    if (dto.status !== undefined) post.status = dto.status;
    else if (dto.scheduledAt !== undefined) post.status = post.scheduledAt ? 'scheduled' : 'draft';
    if (post.status === 'scheduled' && !post.scheduledAt) {
      throw new BadRequestException('A scheduled post needs scheduledAt');
    }
    // Only if it is still as it was read: the scheduler may have started publishing the old text meanwhile.
    const saved = await this.postRepo.update(
      { id, businessId, status: was },
      {
        caption: post.caption,
        mediaUrl: post.mediaUrl,
        mediaType: post.mediaType,
        placement: post.placement,
        altText: post.altText,
        approval: post.approval,
        approvalNote: post.approvalNote,
        approvedBy: post.approvedBy,
        approvedAt: post.approvedAt,
        ...(contentChanged ? { approvalTokenHash: null, approvalTokenExpiresAt: null } : {}),
        scheduledAt: post.scheduledAt,
        status: post.status,
        error: null,
        attempts: 0,
      },
    );
    if (!saved.affected) throw new ConflictException('This post is being published right now; it was not changed');
    const now = await this.postRepo.findOne({ where: { id, businessId } }); // its new updatedAt, for a next decision
    return { ...post, error: null, attempts: 0, updatedAt: now?.updatedAt ?? post.updatedAt };
  }

  /** The answer to "did it go out?" for a post whose publishing was cut off. */
  async resolveUnknownPost(businessId: string, id: string, live: boolean): Promise<SocialPost> {
    const done = await this.postRepo.update(
      { id, businessId, status: 'unknown' },
      live
        ? { status: 'published', publishedAt: new Date(), error: null }
        : { status: 'draft', error: null, attempts: 0 },
    );
    if (!done.affected) throw new NotFoundException('No post is waiting for that check');
    if (live) await this.limits?.count(businessId, 'posts', id);
    return this.postRepo.findOneByOrFail({ id, businessId });
  }

  async deletePost(businessId: string, id: string): Promise<void> {
    const res = await this.postRepo.delete({ id, businessId });
    if (!res.affected) throw new NotFoundException('Post not found');
  }

  private async assertPostCap(businessId: string): Promise<void> {
    const cap = await this.limits?.capUsed(businessId, 'posts');
    if (cap) throw new ForbiddenException(cap);
  }

  async publishPostNow(businessId: string, id: string): Promise<SocialPost> {
    const post = await this.postRepo.findOne({ where: { id, businessId } });
    if (!post) throw new NotFoundException('Post not found');
    if (post.status === 'published') throw new BadRequestException('This post is already published');
    if (post.status === 'unknown') throw new BadRequestException(CHECK_FIRST);
    if (!PUBLISHABLE.includes(post.approval))
      throw new BadRequestException(
        post.approval === 'rejected'
          ? 'Changes were asked for this post; edit it so it can be approved again'
          : 'This post is waiting for approval',
      );
    await this.assertPostCap(businessId);
    // Atomic claim: the scheduler and a manual "publish now" can never both publish the same post.
    const claim = await this.postRepo.update(
      { id, businessId, status: In(['draft', 'scheduled', 'failed']), approval: In(PUBLISHABLE) },
      { status: 'publishing', error: null, containerId: null },
    );
    if (!claim.affected) throw new ConflictException('This post is already being published');
    // Read again: it may have been edited between the first read and the claim.
    const claimed = (await this.postRepo.findOne({ where: { id, businessId } })) ?? post;
    return this.publishClaimed(claimed, false, post.status);
  }

  /** `automated`: the scheduler published it (dry-run applies), not a person pressing "publish now". */
  private async publishClaimed(post: SocialPost, automated: boolean, was: SocialPostStatus): Promise<SocialPost> {
    let used: SocialAccount | null = null;
    let live: Partial<SocialPost> | null = null;
    const finish = async (patch: Partial<SocialPost>): Promise<SocialPost> => {
      if (patch.status === 'published') live = patch;
      await this.postRepo.update(post.id, patch);
      if (patch.status === 'published') await this.limits?.count(post.businessId, 'posts', post.id);
      if (automated && used && (patch.status === 'failed' || patch.status === 'unknown')) {
        void this.alerts?.alert(
          used,
          patch.status === 'unknown' ? 'Check a post: it may or may not be live' : 'A scheduled post did not go out',
          `${post.caption.slice(0, 200)}\n\n${patch.error ?? ''}`,
        );
      }
      return { ...post, ...patch };
    };
    const unclear = (reason: string) =>
      finish({ status: 'unknown', error: `${CHECK_FIRST} (${reason})`.slice(0, 2000), accountId: used?.id });
    try {
      const qb = this.withToken().where('a.businessId = :businessId', { businessId: post.businessId });
      const account = post.accountId
        ? await qb.andWhere('a.id = :id', { id: post.accountId }).getOne()
        : await qb
            .andWhere('a.platform = :platform AND a.status = :status', { platform: post.platform, status: 'connected' })
            .orderBy('a.createdAt', 'ASC')
            .getOne();
      used = account;
      if (!account) return await finish({ status: 'failed', error: `No connected ${post.platform} account` });
      if (account.status !== 'connected') {
        return await finish({ status: 'failed', error: `${account.accountName} is disconnected; reconnect it first` });
      }
      const verdict = await this.safety.check(account, 'publish', { automated });
      if (verdict.mode === 'blocked') return await finish({ status: was, error: `Not published: ${verdict.reason}` }); // keeps its place
      if (verdict.mode === 'dry_run') {
        return await finish({
          status: 'draft',
          error: 'Dry run: not published. Switch the account to Live to publish.',
        });
      }

      if (post.platform === 'linkedin') {
        if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
          return await finish({ status: 'failed', error: 'The LinkedIn sign-in expired (60 days); sign in again' });
        }
        const urn = await linkedinPost(account.accessToken, account.accountId, post.caption);
        return await finish({
          status: 'published',
          publishedAt: new Date(),
          remotePostId: urn,
          permalink: `https://www.linkedin.com/feed/update/${urn}/`,
          accountId: account.id,
          error: null,
        });
      }

      if (post.platform === 'x') {
        const postId = await xCreatePost(JSON.parse(account.accessToken) as XCredentials, post.caption);
        const { username } = JSON.parse(account.metadata || '{}') as { username?: string };
        return await finish({
          status: 'published',
          publishedAt: new Date(),
          remotePostId: postId,
          permalink: username ? `https://x.com/${username}/status/${postId}` : null,
          accountId: account.id,
          error: null,
        });
      }

      if (post.platform === 'youtube') {
        if (!this.youtube) return await finish({ status: 'failed', error: 'YouTube is not available on this server' });
        const { videoId, warnings } = await this.youtube.upload(account, post);
        return await finish({
          status: 'published',
          publishedAt: new Date(),
          remotePostId: videoId,
          permalink: `https://www.youtube.com/watch?v=${videoId}`,
          accountId: account.id,
          error: warnings.length ? warnings.join('; ').slice(0, 2000) : null,
        });
      }

      const result =
        post.platform === 'instagram'
          ? await this.metaGraph.publishToInstagram(
              account.accountId,
              account.accessToken,
              post.mediaUrl,
              post.caption,
              post.mediaType,
              {
                story: post.placement === 'story',
                altText: post.altText,
                onContainer: containerId => this.postRepo.update(post.id, { containerId }),
              },
            )
          : await this.metaGraph.publishToFacebook(
              account.accountId,
              account.accessToken,
              post.mediaUrl,
              post.caption,
              post.mediaType,
            );

      if (result.unclear) return await unclear(result.error || 'no answer');
      if (result.retryable && automated && (post.attempts ?? 0) < MAX_RETRIES) {
        return await finish({
          status: 'scheduled',
          attempts: (post.attempts ?? 0) + 1,
          error: `${result.error}. Trying again by itself.`.slice(0, 2000),
        });
      }
      return result.success
        ? await finish({
            status: 'published',
            publishedAt: new Date(),
            remotePostId: result.remotePostId,
            permalink: result.permalink || null,
            accountId: account.id,
            error: null,
          })
        : await finish({ status: 'failed', error: (result.error || 'Publishing failed').slice(0, 2000) });
    } catch (err) {
      this.logger.error(`Publishing post ${post.id} failed: ${errMsg(err)}`);
      if (live) return finish(live); // it is out; only saving that failed
      if (isUnclear(err)) return unclear(errMsg(err));
      return finish({ status: 'failed', error: errMsg(err).slice(0, 2000) });
    }
  }

  /**
   * Comments on YouTube arrive by polling (no webhook): every 5 minutes, 1 quota unit per connected channel.
   * Each reply costs 50 units of the project's default 10,000/day, so about 190 replies/day fit (see the docs).
   */
  /**
   * Keeps "Business Login for Instagram" tokens alive: refreshed once fewer than 30 of their 60 days are
   * left. If refreshing fails with a week or less to go, it is logged and audited so someone reconnects.
   */
  async refreshInstagramTokens(now = new Date()): Promise<void> {
    try {
      const accounts = await this.withToken().where('a.platform = :p', { p: 'instagram' }).getMany();
      for (const account of accounts) {
        const expires = account.tokenExpiresAt?.getTime();
        if (!expires || !isInstagramLoginToken(account.accessToken)) continue;
        if (expires - now.getTime() > TOKEN_REFRESH_BEFORE_MS) continue;
        try {
          const fresh = await instagramRefreshToken(account.accessToken);
          await this.accountRepo.update(account.id, {
            accessToken: fresh.accessToken,
            tokenExpiresAt: fresh.expiresAt,
          });
          this.logger.log(`Refreshed the Instagram token of ${account.accountName}`);
        } catch (err) {
          if (expires - now.getTime() > TOKEN_WARN_BEFORE_MS) continue;
          const days = Math.max(0, Math.ceil((expires - now.getTime()) / DAY_MS));
          const message = `Instagram token of ${account.accountName} expires in ${days} day(s) and could not be refreshed: ${errMsg(err)}. Reconnect the account.`;
          this.logger.warn(message);
          void this.audit?.log(
            AuditAction.SOCIAL_TOKEN_REFRESH_FAILED,
            { businessId: account.businessId, metadata: { accountId: account.id }, errorMessage: message },
            AuditSeverity.WARN,
          );
        }
      }
    } catch (err) {
      this.logger.error(`Instagram token refresh check failed: ${errMsg(err)}`);
    }
  }

  /** Merged into the metadata read just now: YouTube keeps its settings in the same field. Keeps the old one on failure. */
  private async savePicture(id: string, profilePictureUrl: string | undefined): Promise<void> {
    if (!profilePictureUrl) return;
    const fresh = await this.accountRepo.findOne({ where: { id } });
    if (!fresh) return;
    const metadata = JSON.stringify({ ...parseMetadata(fresh.metadata), profilePictureUrl });
    if (metadata !== fresh.metadata) await this.accountRepo.update(id, { metadata });
  }

  private async refreshPicture(account: SocialAccount): Promise<void> {
    // X charges for this read, so an X picture that is already there stays until Test is pressed.
    if (account.platform === 'x' && parseMetadata(account.metadata).profilePictureUrl) return;
    try {
      await this.savePicture(account.id, await this.readPicture(account));
    } catch (err) {
      this.logger.warn(`Reading the profile picture of ${account.accountName} failed: ${errMsg(err)}`);
    }
  }

  private async readPicture(account: SocialAccount): Promise<string | undefined> {
    const { platform, accountId, accessToken } = account;
    if (platform === 'telegram') return avatarData(await telegramPictureUrl(accessToken, accountId));
    if (platform === 'linkedin') return avatarData((await linkedinMe(accessToken)).picture);
    if (platform === 'x') return avatarData((await xGetMe(JSON.parse(accessToken) as XCredentials)).profile_image_url);
    if (platform === 'youtube')
      return avatarData((await this.youtube?.channel(account.businessId, account.pageId))?.picture);
    return (await this.metaGraph.verifyAccountToken(platform, accountId, accessToken)).profilePictureUrl;
  }

  /** Fills in missing profile pictures and picks up changed ones, for every connected account. */
  async refreshPictures(): Promise<void> {
    try {
      const accounts = await this.withToken().where('a.status = :s', { s: 'connected' }).getMany();
      for (const account of accounts) await this.refreshPicture(account);
    } catch (err) {
      this.logger.error(`Profile picture refresh failed: ${errMsg(err)}`);
    }
  }

  private async pollYoutube(now: number): Promise<void> {
    if (!this.youtube || this.polling || now - this.lastYoutubePoll < YOUTUBE_POLL_MS) return;
    this.polling = true;
    this.lastYoutubePoll = now;
    try {
      for (const account of await this.accountRepo.find({
        where: { ...(await notSuspended(this.businesses)), platform: 'youtube', status: 'connected' },
      })) {
        if (await this.limits?.planEnded(account.businessId, 'social')) continue;
        try {
          for (const comment of await this.youtube.newComments(account)) await this.handleIncomingComment(comment);
          if (!agentPaused() && !account.paused) await this.youtubeStudio?.pollExtras(account, now);
        } catch (err) {
          this.logger.warn(`YouTube poll for ${account.accountName} failed: ${errMsg(err)}`);
        }
      }
    } finally {
      this.polling = false;
    }
  }

  /** Posts cut off while publishing (a crash or restart): ask Instagram what happened, else ask a person. */
  private async recoverInterrupted(now: Date): Promise<void> {
    const stuck = await this.postRepo.find({
      where: { status: 'publishing', updatedAt: LessThanOrEqual(new Date(now.getTime() - STUCK_PUBLISHING_MS)) },
      take: 50,
    });
    for (const post of stuck) {
      const account = post.accountId
        ? await this.withToken().where('a.id = :id', { id: post.accountId }).getOne()
        : null;
      const state =
        post.containerId && account
          ? await this.metaGraph.containerState(post.containerId, account.accessToken)
          : 'unknown';
      const patch: Partial<SocialPost> =
        state === 'published'
          ? { status: 'published', publishedAt: post.updatedAt, error: null }
          : state === 'waiting'
            ? { status: 'failed', error: 'Publishing was interrupted and it is not on Instagram. Publish it again.' }
            : { status: 'unknown', error: CHECK_FIRST };
      const res = await this.postRepo.update({ id: post.id, status: 'publishing' }, patch);
      if (state === 'published' && res.affected) await this.limits?.count(post.businessId, 'posts', post.id);
      if (account && patch.error) {
        void this.alerts?.alert(account, 'Check a post: publishing was interrupted', post.caption.slice(0, 200));
      }
    }
  }

  /** Publishes due scheduled posts. Each post is claimed atomically before publishing. */
  private async publishDue(now: Date): Promise<void> {
    if (agentPaused()) return; // they stay scheduled
    const due = await this.postRepo.find({
      where: {
        ...(await notSuspended(this.businesses)),
        status: 'scheduled',
        scheduledAt: LessThanOrEqual(now),
        approval: In(PUBLISHABLE),
      },
      order: { scheduledAt: 'ASC' },
      take: 200,
    });
    const capped = new Map<string, string>();
    let published = 0;
    for (const post of due) {
      if (published >= DUE_BATCH) return;
      // A refused post waits 5, 10, then 15 minutes.
      if (post.attempts && now.getTime() - post.updatedAt.getTime() < post.attempts * RETRY_STEP_MS) continue;
      const account = await this.accountRepo.findOne({
        where: post.accountId
          ? { id: post.accountId }
          : { businessId: post.businessId, platform: post.platform, status: 'connected' },
        order: { createdAt: 'ASC' },
      });
      // Approving late is a decision to publish, so that also counts as the time it was due.
      const since = Math.max(post.scheduledAt!.getTime(), post.approvedAt?.getTime() ?? 0);
      const late = now.getTime() - since;
      if (late > TOO_LATE_MS) {
        const error = 'Its time passed more than a day ago (paused or offline). Pick a new time.';
        const res = await this.postRepo.update({ id: post.id, status: 'scheduled' }, { status: 'failed', error });
        if (res.affected && account)
          void this.alerts?.alert(
            account,
            'A scheduled post did not go out',
            `${post.caption.slice(0, 200)}\n\n${error}`,
          );
        continue;
      }
      const ended = await this.limits?.planEnded(post.businessId, 'social');
      let cap: string | null = null;
      if (!ended && !account?.paused) {
        cap = capped.get(post.businessId) ?? (await this.limits?.capUsed(post.businessId, 'posts')) ?? null;
        if (cap) capped.set(post.businessId, cap);
      }
      if (ended || account?.paused || cap) {
        const error = ended
          ? 'Waiting: the plan of the agent has ended'
          : account?.paused
            ? `Waiting: ${account.accountName} is paused`
            : `Waiting: ${cap}`;
        if (post.error !== error) await this.postRepo.update({ id: post.id, status: 'scheduled' }, { error });
        continue;
      }
      if (
        late > LATE_MS &&
        account &&
        (await this.postRepo.exists({
          where: { accountId: account.id, publishedAt: MoreThan(new Date(now.getTime() - LATE_GAP_MS)) },
        }))
      )
        continue;
      const claim = await this.postRepo.update(
        { id: post.id, status: 'scheduled', scheduledAt: LessThanOrEqual(now), approval: In(PUBLISHABLE) },
        { status: 'publishing', containerId: null },
      );
      if (!claim.affected) continue;
      published++;
      // Read again: the text may have been edited while earlier posts were going out.
      const claimed = (await this.postRepo.findOne({ where: { id: post.id } })) ?? post;
      await this.publishClaimed(claimed, true, 'scheduled');
    }
  }

  async tick(now = new Date()): Promise<void> {
    void this.pollYoutube(now.getTime());
    if (now.getTime() - this.lastTokenCheck >= TOKEN_CHECK_MS) {
      this.lastTokenCheck = now.getTime();
      void this.refreshInstagramTokens(now);
      void this.refreshPictures();
    }
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.recoverInterrupted(now);
      await this.publishDue(now);
    } catch (err) {
      this.logger.error(`Social post scheduler tick failed: ${errMsg(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  // ── Comment rules ──

  async listRules(businessId: string): Promise<SocialCommentRule[]> {
    return this.ruleRepo.find({ where: { businessId }, order: { createdAt: 'ASC' } });
  }

  private assertRuleUsable(
    rule: Pick<
      SocialCommentRule,
      'matchType' | 'keywords' | 'replyTemplates' | 'useAi' | 'autoLike' | 'autoDm' | 'autoDmTemplate'
    >,
  ): void {
    const keywords = parseList(rule.keywords);
    if (rule.matchType !== 'all' && !keywords.some(k => k.trim())) {
      throw new BadRequestException('Add at least one keyword, or match all comments');
    }
    if (rule.matchType === 'regex') {
      for (const k of keywords) {
        if (k.length > MAX_REGEX_CHARS)
          throw new BadRequestException(`Regex is longer than ${MAX_REGEX_CHARS} characters`);
        try {
          new RegExp(k, 'i');
        } catch {
          throw new BadRequestException(`Invalid regex: ${k}`);
        }
      }
    }
    if (rule.autoDm && !rule.autoDmTemplate?.trim()) {
      throw new BadRequestException('Write the DM text, or turn off auto DM');
    }
    if (!rule.useAi && !rule.autoLike && !rule.autoDm && !parseList(rule.replyTemplates).some(t => t.trim())) {
      throw new BadRequestException('The rule does nothing: add a reply, AI reply, like or DM');
    }
  }

  async createRule(businessId: string, dto: CreateCommentRuleDto): Promise<SocialCommentRule> {
    const rule = this.ruleRepo.create({
      businessId,
      name: dto.name,
      platform: dto.platform || 'all',
      appliesTo: dto.appliesTo || 'comments',
      postId: dto.postId || null,
      matchType: dto.matchType || 'contains',
      keywords: JSON.stringify(dto.keywords || []),
      replyTemplates: JSON.stringify(dto.replyTemplates || []),
      autoLike: dto.autoLike ?? false,
      autoDm: dto.autoDm ?? false,
      autoDmTemplate: dto.autoDmTemplate || null,
      useAi: dto.useAi ?? false,
      aiPrompt: dto.aiPrompt || null,
      delaySeconds: dto.delaySeconds ?? 3,
      enabled: dto.enabled ?? true,
    });
    this.assertRuleUsable(rule);
    return this.ruleRepo.save(rule);
  }

  async updateRule(businessId: string, id: string, dto: UpdateCommentRuleDto): Promise<SocialCommentRule> {
    const rule = await this.ruleRepo.findOne({ where: { id, businessId } });
    if (!rule) throw new NotFoundException('Comment rule not found');
    if (dto.name !== undefined) rule.name = dto.name;
    if (dto.platform !== undefined) rule.platform = dto.platform;
    if (dto.appliesTo !== undefined) rule.appliesTo = dto.appliesTo;
    if (dto.postId !== undefined) rule.postId = dto.postId || null;
    if (dto.matchType !== undefined) rule.matchType = dto.matchType;
    if (dto.keywords !== undefined) rule.keywords = JSON.stringify(dto.keywords);
    if (dto.replyTemplates !== undefined) rule.replyTemplates = JSON.stringify(dto.replyTemplates);
    if (dto.autoLike !== undefined) rule.autoLike = dto.autoLike;
    if (dto.autoDm !== undefined) rule.autoDm = dto.autoDm;
    if (dto.autoDmTemplate !== undefined) rule.autoDmTemplate = dto.autoDmTemplate || null;
    if (dto.useAi !== undefined) rule.useAi = dto.useAi;
    if (dto.aiPrompt !== undefined) rule.aiPrompt = dto.aiPrompt || null;
    if (dto.delaySeconds !== undefined) rule.delaySeconds = dto.delaySeconds;
    if (dto.enabled !== undefined) rule.enabled = dto.enabled;
    this.assertRuleUsable(rule);
    return this.ruleRepo.save(rule);
  }

  async deleteRule(businessId: string, id: string): Promise<void> {
    const res = await this.ruleRepo.delete({ id, businessId });
    if (!res.affected) throw new NotFoundException('Comment rule not found');
  }

  async toggleRule(businessId: string, id: string, enabled: boolean): Promise<SocialCommentRule> {
    const rule = await this.ruleRepo.findOne({ where: { id, businessId } });
    if (!rule) throw new NotFoundException('Comment rule not found');
    rule.enabled = enabled;
    return this.ruleRepo.save(rule);
  }

  // ── Incoming comments (webhook) ──

  private async aiReply(
    rule: SocialCommentRule,
    username: string,
    comment: string,
    /** Set for DMs: the recent chat, oldest first, so the AI answers in context. */
    chat?: { from: 'customer' | 'business'; text: string }[],
  ): Promise<string> {
    if (!rule.useAi || !this.aiService) return '';
    const instructions = rule.aiPrompt || DEFAULT_AI_PROMPT;
    try {
      const completion = await this.aiService.complete(
        [
          { role: 'system', content: `${instructions}\n${NO_INVENTION}\n${UNTRUSTED_RULE}` },
          {
            role: 'user',
            content: chat
              ? `Instagram/Facebook direct message conversation:\n${fence(
                  chat
                    .map(m => `${m.from === 'customer' ? username : 'You'}: ${m.text}`)
                    .join('\n')
                    .slice(-6000), // the newest words
                  'chat',
                )}\nWrite the next reply to their last message: short and friendly (max 3 sentences). Reply with the text only.`
              : `A comment on an Instagram/Facebook post:\n${fence(`${username}: ${comment}`, 'comment')}\nWrite one short, friendly reply (max 2 sentences). Reply with the text only.`,
          },
        ],
        { maxTokens: 120 },
      );
      const reply = (completion.content || '').trim().slice(0, 1000);
      // A price or phone number the owner never wrote is an invention, or the commenter's own words repeated.
      const known = kbForNumberCheck(`${instructions} ${parseList(rule.replyTemplates).join(' ')}`);
      const invented = unknownNumbers(reply, known);
      if (invented.length) {
        this.logger.warn(`AI reply dropped, it used numbers the rule does not have: ${invented.join(', ')}`);
        return '';
      }
      return reply;
    } catch (err) {
      this.logger.warn(`AI comment reply failed, using templates: ${errMsg(err)}`);
      return '';
    }
  }

  /**
   * The auto-reply for a customer DM, from the first enabled rule that answers DMs and matches the
   * last message; null when no rule applies. Sending is up to the caller (the inbox).
   */
  async dmAutoReply(
    businessId: string,
    platform: SocialPlatform,
    username: string,
    chat: { from: 'customer' | 'business'; text: string }[],
  ): Promise<{ reply: string; delaySeconds: number } | null> {
    const last = chat.at(-1)?.text ?? '';
    const rules = (
      await this.ruleRepo.find({ where: { businessId, enabled: true }, order: { createdAt: 'ASC' } })
    ).filter(r => r.appliesTo !== 'comments');
    const rule = findMatchingRule(rules, last, platform);
    if (!rule) return null;
    const templates = parseList(rule.replyTemplates).filter(t => t.trim());
    let reply = await this.aiReply(rule, username, last, chat);
    if (!reply && templates.length) reply = templates[Math.floor(Math.random() * templates.length)];
    if (!reply) return null;
    await this.ruleRepo.increment({ id: rule.id }, 'triggerCount', 1);
    return { reply: fill(reply, username, last), delaySeconds: Math.min(rule.delaySeconds, MAX_REPLY_DELAY_S) };
  }

  /**
   * A DM reply from the business's AI chatbot (Chatbot Training: knowledge base, handoff words, tone).
   * Null when the chatbot is off or has nothing to say, so the DM simply waits for a person.
   */
  async aiAgentReply(
    businessId: string,
    accountId: string,
    chat: { from: 'customer' | 'business'; text: string }[],
  ): Promise<string | null> {
    if (!this.aiService) return null;
    const config = await this.aiService.getConfig(businessId);
    if (!config.enabled) return null;
    const last = chat.at(-1);
    if (!last || last.from !== 'customer') return null;
    const res = await this.aiService.chat({
      businessId,
      // Session scopes list WhatsApp numbers; Instagram/Facebook are switched on per account instead.
      sessionId: config.sessionScopes?.[0] ?? accountId,
      chatId: `social:${accountId}`,
      message: last.text,
      conversationHistory: chat
        .slice(0, -1)
        .map(m => ({ role: m.from === 'customer' ? ('user' as const) : ('assistant' as const), content: m.text })),
    });
    return res.reply?.trim() || null;
  }

  /**
   * Handles one comment from the Meta webhook. Routed only to the business that connected the account;
   * the account's own comments (including our replies) and repeated deliveries are ignored.
   */
  async handleIncomingComment(event: IncomingComment): Promise<SocialCommentLog | null> {
    const account = await this.withToken()
      .where('a.accountId = :accountId AND a.platform = :platform', {
        accountId: event.targetAccountId,
        platform: event.platform,
      })
      .getOne();
    if (!account) this.noteUnmatchedAccount(event.platform, event.targetAccountId);
    if (!account || account.status !== 'connected') return null;
    if (event.fromUserId && (event.fromUserId === account.accountId || event.fromUserId === account.pageId))
      return null;

    const businessId = account.businessId;
    if ((await this.businesses?.suspendedIds())?.includes(businessId)) return null;
    if (await this.limits?.planEnded(businessId, 'social')) return null;
    if (await this.logRepo.exists({ where: { businessId, commentId: event.commentId } })) return null;

    const commentText = event.commentText.slice(0, MAX_COMMENT_CHARS);
    const base = {
      businessId,
      accountId: account.id,
      platform: event.platform,
      postId: event.postId,
      commentId: event.commentId,
      fromUserId: event.fromUserId || null,
      fromUserName: event.fromUserName || null,
      commentText,
    };

    if (event.platform === 'youtube' && this.youtubeStudio) {
      const reason = await this.youtubeStudio.moderate(account, event);
      if (reason) {
        return this.logRepo.save(
          this.logRepo.create({
            ...base,
            liked: false,
            replied: false,
            status: 'moderated',
            error: `Hidden: ${reason}`,
          }),
        );
      }
    }

    if (
      this.commentAgent &&
      (event.platform === 'instagram' || event.platform === 'facebook') &&
      readAgentSettings(account.agentSettings).commentAgent
    ) {
      const handled = await this.commentAgent.handle(account, { ...event, platform: event.platform, commentText });
      void this.notifyCommentWebhooks(account, handled);
      return handled;
    }

    // Complaints and stop/human requests go to a person whether or not a rule matches.
    const flagged = needsHuman(commentText);
    if (flagged) {
      this.safety.record(account, 'escalated', { mode: 'held', reason: `Comment needs a person (${flagged})` });
      return this.logRepo.save(
        this.logRepo.create({
          ...base,
          liked: false,
          replied: false,
          status: 'ignored',
          error: `Held for a person: ${flagged}`,
        }),
      );
    }

    const rules = (
      await this.ruleRepo.find({ where: { businessId, enabled: true }, order: { createdAt: 'ASC' } })
    ).filter(r => r.appliesTo !== 'dms');
    const rule = findMatchingRule(rules, commentText, event.platform, event.postId);
    if (!rule) {
      return this.logRepo.save(this.logRepo.create({ ...base, liked: false, replied: false, status: 'ignored' }));
    }

    // Record the comment first so a webhook retry during the reply delay is recognised as a duplicate.
    const log = await this.logRepo.save(
      this.logRepo.create({ ...base, liked: false, replied: false, ruleId: rule.id, status: 'sending' }),
    );

    if (rule.delaySeconds > 0) {
      await new Promise(r => setTimeout(r, Math.min(rule.delaySeconds, MAX_REPLY_DELAY_S) * 1000));
    }

    const errors: string[] = [];
    const username = event.fromUserName || 'friend';
    const verdict: SafetyVerdict = await this.safety.check(account, 'comment_reply', { automated: true });
    if (verdict.mode === 'blocked') errors.push(`Not sent: ${verdict.reason}`);
    const live = verdict.mode === 'live';

    // No auto-like: the spec forbids automated liking (rule 0.2), so rule.autoLike is no longer acted on.

    const templates = parseList(rule.replyTemplates).filter(t => t.trim());
    let reply = await this.aiReply(rule, username, commentText);
    if (!reply && templates.length) reply = templates[Math.floor(Math.random() * templates.length)];
    if (reply && !live) {
      log.replyText = fill(reply, username, commentText);
      if (verdict.mode === 'dry_run') errors.push('Dry run: reply not sent');
    } else if (reply) {
      const vars: Record<string, string> =
        event.platform === 'youtube'
          ? {
              video_id: event.postId,
              video_link: `https://youtu.be/${event.postId}`,
              whatsapp_link: whatsappLink(readYoutubeSettings(account.metadata).whatsappNumber, event.postId),
            }
          : {};
      reply = fill(reply, username, commentText, vars);
      const res =
        event.platform === 'youtube' && this.youtube
          ? await this.youtube.reply(account, event.commentId, reply).then(
              () => ({ success: true, error: undefined as string | undefined }),
              (err: unknown) => ({ success: false, error: errMsg(err) }),
            )
          : await this.metaGraph.replyToComment(event.platform, event.commentId, reply, account.accessToken);
      log.replied = res.success;
      log.replyText = reply;
      if (!res.success) errors.push(`Reply failed: ${res.error}`);
    }

    const dm =
      live && rule.autoDm && rule.autoDmTemplate && account.pageId && event.platform !== 'youtube'
        ? await this.safety.check(account, 'private_reply', { automated: true })
        : null;
    if (dm && dm.mode !== 'live')
      errors.push(dm.mode === 'blocked' ? `DM not sent: ${dm.reason}` : 'Dry run: DM not sent');
    if (dm?.mode === 'live' && rule.autoDmTemplate && account.pageId) {
      const res = await this.metaGraph.sendPrivateReply(
        event.commentId,
        fill(rule.autoDmTemplate, username, commentText),
        account.accessToken,
        account.pageId,
      );
      if (!res.success) errors.push(`DM failed: ${res.error}`);
    }

    await this.ruleRepo.increment({ id: rule.id }, 'triggerCount', 1);
    log.error = errors.length ? errors.join('; ').slice(0, 2000) : null;
    log.status =
      verdict.mode === 'dry_run' ? 'ignored' : errors.length && !log.liked && !log.replied ? 'failed' : 'success';
    const saved = await this.logRepo.save(log);
    void this.notifyCommentWebhooks(account, saved);
    return saved;
  }

  private async notifyCommentWebhooks(account: SocialAccount, log: SocialCommentLog): Promise<void> {
    const webhooks = this.webhooks;
    if (!webhooks || !this.sessionRepo) return;
    try {
      const sessions = await this.sessionRepo.find({ where: { businessId: account.businessId }, select: { id: true } });
      const payload = {
        channel: account.platform,
        accountId: account.id,
        accountName: account.accountName,
        postId: log.postId,
        commentId: log.commentId,
        fromUserId: log.fromUserId,
        fromUserName: log.fromUserName,
        commentText: log.commentText,
        liked: log.liked,
        replied: log.replied,
        replyText: log.replyText,
        status: log.status,
        timestamp: log.createdAt.toISOString(),
      };
      await Promise.all(
        sessions.map(s => webhooks.dispatch(s.id, 'social.comment.received', payload, { explicitOnly: true })),
      );
    } catch (err) {
      this.logger.warn(
        `Webhook for comment ${log.commentId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Dry run from the dashboard: which rule matches and what it would send. Nothing is sent to Meta. */
  async simulateComment(businessId: string, dto: SimulateCommentDto) {
    const rules = (
      await this.ruleRepo.find({ where: { businessId, enabled: true }, order: { createdAt: 'ASC' } })
    ).filter(r => r.appliesTo !== 'dms');
    const platform = dto.platform || 'instagram';
    const rule = findMatchingRule(rules, dto.commentText, platform, dto.postId);
    if (!rule) return { matched: false, message: 'No enabled rule matches this comment' };

    const username = dto.fromUserName || 'TestUser';
    const templates = parseList(rule.replyTemplates).filter(t => t.trim());
    const reply = (await this.aiReply(rule, username, dto.commentText)) || templates[0] || '';
    return {
      matched: true,
      ruleName: rule.name,
      ruleId: rule.id,
      matchType: rule.matchType,
      willAutoLike: rule.autoLike && platform === 'facebook',
      willAutoDm: rule.autoDm,
      dmText: rule.autoDm && rule.autoDmTemplate ? fill(rule.autoDmTemplate, username, dto.commentText) : null,
      generatedReply: reply ? fill(reply, username, dto.commentText) : '',
      delaySeconds: rule.delaySeconds,
    };
  }

  // ── Logs & overview ──

  async listLogs(businessId: string, limit = 50): Promise<SocialCommentLog[]> {
    const take = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
    return this.logRepo.find({ where: { businessId }, order: { createdAt: 'DESC' }, take });
  }

  async getOverview(businessId: string) {
    const count = <T extends object>(repo: Repository<T>, where: Record<string, unknown>) =>
      repo.count({ where: { businessId, ...where } as never });
    const [
      totalAccounts,
      connectedAccounts,
      totalPosts,
      publishedPosts,
      scheduledPosts,
      failedPosts,
      totalCommentsLogged,
      autoLikesGiven,
      autoRepliesSent,
      totalRules,
      activeRules,
      recentLogs,
    ] = await Promise.all([
      count(this.accountRepo, {}),
      count(this.accountRepo, { status: 'connected' }),
      count(this.postRepo, {}),
      count(this.postRepo, { status: 'published' }),
      count(this.postRepo, { status: 'scheduled' }),
      count(this.postRepo, { status: 'failed' }),
      count(this.logRepo, {}),
      count(this.logRepo, { liked: true }),
      count(this.logRepo, { replied: true }),
      count(this.ruleRepo, {}),
      count(this.ruleRepo, { enabled: true }),
      this.logRepo.find({ where: { businessId }, order: { createdAt: 'DESC' }, take: 5 }),
    ]);
    return {
      totalAccounts,
      connectedAccounts,
      totalPosts,
      publishedPosts,
      scheduledPosts,
      failedPosts,
      totalCommentsLogged,
      autoLikesGiven,
      autoRepliesSent,
      totalRules,
      activeRules,
      recentLogs,
      messages: await this.messageStats(businessId),
      webhook: {
        secretConfigured: !!(process.env.META_APP_SECRET || process.env.CLOUD_API_APP_SECRET || '').trim(),
        lastRejected: this.lastWebhookRejection,
        lastDelivery: this.lastWebhookDelivery,
        lastUnmatched: this.lastUnmatched,
        serverStartedAt: SERVER_STARTED_AT,
      },
    };
  }

  // shortcut: kept in memory (cleared on restart, not tied to a business since the delivery was unverified).
  private lastWebhookRejection: { at: string; reason: 'signature' | 'no-secret' } | null = null;

  /** Remembers why Meta's last webhook delivery was refused, so the dashboard can explain it. */
  /** Instagram DM / Messenger volume over the last 30 days, per platform. */
  private async messageStats(
    businessId: string,
  ): Promise<Record<SocialPlatform, { received: number; sent: number; customers: number }>> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await this.messageRepo
      .createQueryBuilder('m')
      .select('m.platform', 'platform')
      .addSelect("SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END)", 'received')
      .addSelect("SUM(CASE WHEN m.direction = 'out' THEN 1 ELSE 0 END)", 'sent')
      .addSelect('COUNT(DISTINCT m.threadId)', 'customers')
      .where('m.businessId = :businessId AND m.createdAt >= :since', { businessId, since })
      .groupBy('m.platform')
      .getRawMany<{ platform: SocialPlatform; received: string; sent: string; customers: string }>();
    const empty = { received: 0, sent: 0, customers: 0 };
    const stats = {
      instagram: { ...empty },
      facebook: { ...empty },
      telegram: { ...empty },
      youtube: { ...empty },
      x: { ...empty },
      linkedin: { ...empty },
    };
    for (const r of rows) {
      if (r.platform in stats) {
        stats[r.platform] = { received: Number(r.received), sent: Number(r.sent), customers: Number(r.customers) };
      }
    }
    return stats;
  }

  // shortcut: in memory like the rejection above, cleared on restart.
  private lastWebhookDelivery: { at: string; object: string; comments: number; messages: number } | null = null;
  private lastUnmatched: { at: string; platform: SocialPlatform; accountId: string } | null = null;

  /** Remembers Meta's last accepted delivery, so the dashboard can tell "nothing arrives" from "arrives but unused". */
  noteWebhookDelivery(object: string, comments: number, messages: number): void {
    this.lastWebhookDelivery = { at: new Date().toISOString(), object, comments, messages };
  }

  /** Remembers a comment or DM for an Instagram/Page ID that no connected account here matches. */
  noteUnmatchedAccount(platform: SocialPlatform, accountId: string): void {
    this.lastUnmatched = { at: new Date().toISOString(), platform, accountId };
  }

  noteWebhookRejected(reason: 'signature' | 'no-secret'): void {
    this.lastWebhookRejection = { at: new Date().toISOString(), reason };
  }
}
