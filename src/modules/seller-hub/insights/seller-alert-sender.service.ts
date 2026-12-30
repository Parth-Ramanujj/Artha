import { createHmac } from 'node:crypto';
import { BadRequestException, Injectable, OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Not, Repository } from 'typeorm';
import { redactSsrfError, withSafeFetch } from '../../../common/security/ssrf-guard';
import { createLogger } from '../../../common/services/logger.service';
import { WorkforceLimitsService } from '../../ai-workforce/workforce-limits.service';
import { AuditService } from '../../audit/audit.service';
import { BusinessService } from '../../business/business.service';
import { notSuspended } from '../../business/suspended';
import { canEncrypt } from '../../integrations/google/google-token-crypto';
import { isLoopback } from '../../integrations/google/google-workspace.service';
import { IntegrationService } from '../../integrations/integration.service';
import { telegramSendMessage } from '../../social-automation/services/telegram.api';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerSettings } from '../entities/seller-settings.entity';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import { logSellerChange } from '../seller-change-log';
import { SellerTickService } from '../seller-tick.service';
import type { SaveAlertSettingsDto } from './insights.dto';
import { dashboardPath } from './seller-alerts.service';

const GIVE_UP_MS = 24 * 60 * 60_000;
const WEBHOOK_TIMEOUT_MS = 10_000;
/** In one webhook call; the rest goes a minute later. */
const WEBHOOK_BATCH = 100;
const LINES = 10;
const AT_ONCE = 10;

const CHANNELS = ['telegram', 'webhook', 'email'] as const;
type Channel = (typeof CHANNELS)[number];
type Sendable = Pick<SellerAlert, 'id' | 'level' | 'text' | 'link' | 'createdAt'>;

/** DASHBOARD_URL, unless it still names this computer while the server has a public address. */
function dashboardUrl(link: string | null): string | null {
  const { DASHBOARD_URL, BASE_URL, RENDER_EXTERNAL_URL } = process.env;
  const known = [DASHBOARD_URL, BASE_URL, RENDER_EXTERNAL_URL].map(u => u?.trim()).filter(u => !!u) as string[];
  const base = known.find(u => !isLoopback(u)) ?? known[0];
  return base ? base.replace(/\/+$/, '') + dashboardPath(link) : null;
}

/** Up to 10 lines, the urgent ones first. The count is in the heading, so a cut at the end never loses it. */
function digest(alerts: Sendable[], what: 'open' | 'new'): string {
  const rank = { error: 0, warning: 1, info: 2 };
  const sorted = [...alerts].sort(
    (a, b) => rank[a.level] - rank[b.level] || b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const heading =
    alerts.length === 1
      ? 'Seller Hub'
      : `Seller Hub: ${alerts.length} ${what} alerts${alerts.length > LINES ? `. The first ${LINES}:` : ''}`;
  const lines = sorted
    .slice(0, LINES)
    .map(a => [`${a.level === 'error' ? 'Urgent: ' : ''}${a.text}`, dashboardUrl(a.link)].filter(Boolean).join('\n'));
  return [heading, ...lines].join('\n\n').slice(0, 4000);
}

/** For the seller and the log. Never the address of the webhook: it often holds a secret. */
function reason(err: unknown): string {
  if (err instanceof Error && err.name === 'TimeoutError') return 'No answer in time';
  if (err instanceof TypeError) return 'The address could not be reached';
  return redactSsrfError(err).slice(0, 300);
}

/** Takes the alerts out of the dashboard: to Telegram, a webhook and email. */
@Injectable()
export class SellerAlertSenderService implements OnModuleInit {
  private readonly logger = createLogger('SellerAlertSenderService');
  /**
   * Business → alert → where it already went, while another way still fails.
   * shortcut: in memory, so after a restart one that waits can come twice; add a column for each way if that matters.
   */
  private readonly partly = new Map<string, Map<string, Set<Channel>>>();
  /** Business and way that failed last time: a broken token is logged once, not every minute. */
  private readonly failing = new Set<string>();

  constructor(
    @InjectRepository(SellerSettings, 'data') private readonly settings: Repository<SellerSettings>,
    @InjectRepository(SellerAlert, 'data') private readonly alerts: Repository<SellerAlert>,
    private readonly store: SellerSettingsService,
    private readonly integrations: IntegrationService,
    private readonly audit: AuditService,
    private readonly businesses: BusinessService,
    private readonly ticks: SellerTickService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.ticks.add('Sending the Seller Hub alerts', now => this.sendAll(now));
  }

  /** The token, the secret and the webhook's address never leave the server: only whether they are there. */
  async get(businessId: string) {
    const row = await this.load(businessId);
    return {
      hasTelegramToken: !!row?.telegramToken,
      telegramChatId: row?.telegramChatId ?? null,
      webhookHost: row?.webhookUrl ? new URL(row.webhookUrl).host : null,
      hasWebhookSecret: !!row?.webhookSecret,
      alertEmail: row?.alertEmail ?? null,
      /** Email goes out through the business's own account in Integrations. */
      canEmail: !!(await this.mailAccount(businessId)),
      canSaveSecrets: canEncrypt(),
    };
  }

  async save(businessId: string, dto: SaveAlertSettingsDto) {
    if ((dto.telegramToken || dto.webhookUrl || dto.webhookSecret) && !canEncrypt())
      throw new ServiceUnavailableException(
        'This server cannot keep a token, secret or webhook address safely yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.',
      );
    const { telegramToken, telegramChatId, webhookUrl, webhookSecret, alertEmail } = dto;
    const sent = Object.fromEntries(
      Object.entries({ telegramToken, telegramChatId, webhookUrl, webhookSecret, alertEmail }).filter(
        ([, v]) => v !== undefined,
      ),
    ) as Partial<SellerSettings>;
    const before = await this.load(businessId);
    const after = { ...before, ...sent };
    if (!after.telegramToken !== !after.telegramChatId)
      throw new BadRequestException('Telegram needs both the bot token and the chat id');
    if (alertEmail && !(await this.mailAccount(businessId)))
      throw new BadRequestException('Connect an email account under Integrations first');

    const newChat = after.telegramToken !== before?.telegramToken || after.telegramChatId !== before?.telegramChatId;
    if (Object.keys(sent).length)
      await this.store.write(businessId, { ...sent, ...(newChat ? { telegramStarted: false } : {}) });
    logSellerChange(this.audit, { record: 'settings', businessId }, before, after);
    return this.get(businessId);
  }

  /** Sends one test message each way that is set up, and says what each answered. */
  async test(businessId: string): Promise<{ results: { channel: Channel; error: string | null }[] }> {
    const row = await this.load(businessId);
    const channels = row ? this.channelsOf(row) : [];
    if (!row || !channels.length) throw new BadRequestException('Save a Telegram chat, a webhook or an email first');
    const alert: Sendable = {
      id: 'test',
      level: 'info',
      text: 'This is a test. The alerts of your Seller Hub will come here.',
      link: null,
      createdAt: new Date(),
    };
    const results = await Promise.all(
      channels.map(async channel => ({
        channel,
        error: await this.deliver(channel, row, [alert]).then(() => null, reason),
      })),
    );
    return { results };
  }

  /** Every minute. One business that fails or is slow does not stop the others. */
  async sendAll(now = new Date()): Promise<void> {
    const active = await notSuspended(this.businesses);
    const rows = await this.settings.find({
      where: (['telegramChatId', 'webhookUrl', 'alertEmail'] as const).map(c => ({ ...active, [c]: Not(IsNull()) })),
      select: { businessId: true },
    });
    for (let i = 0; i < rows.length; i += AT_ONCE)
      await Promise.all(
        rows.slice(i, i + AT_ONCE).map(({ businessId }) =>
          this.sendFor(businessId, now).catch((err: unknown) => {
            this.logger.error(`Could not send the alerts of business ${businessId}: ${String(err)}`);
          }),
        ),
      );
  }

  private async sendFor(businessId: string, now: Date): Promise<void> {
    const row = await this.load(businessId);
    if (!row) return;
    const channels = this.channelsOf(row);
    const starts = channels.includes('telegram') && !row.telegramStarted;
    const pending = await this.alerts.find({
      where: { businessId, sentAt: IsNull(), createdAt: MoreThan(new Date(now.getTime() - GIVE_UP_MS)) },
      order: { createdAt: 'ASC' },
    });
    if (!pending.length) this.partly.delete(businessId);
    if (!channels.length || (!pending.length && !starts)) return;
    if (await this.limits?.planEnded(businessId, 'seller', now)) return;

    const went = this.partly.get(businessId) ?? new Map<string, Set<Channel>>();
    this.partly.set(businessId, went);
    const mark = (alerts: { id: string }[], channel: Channel) => {
      for (const { id } of alerts) went.set(id, (went.get(id) ?? new Set()).add(channel));
    };
    for (const channel of channels) {
      const waiting = pending.filter(a => !went.get(a.id)?.has(channel));
      try {
        if (channel === 'telegram' && starts) {
          await this.startTelegram(row);
          mark(waiting, channel);
        } else {
          const batch = channel === 'webhook' ? waiting.slice(0, WEBHOOK_BATCH) : waiting;
          const worth = channel === 'email' ? batch.filter(a => a.level !== 'info') : batch;
          if (worth.length) await this.deliver(channel, row, worth);
          mark(batch, channel);
        }
        this.failing.delete(`${businessId}:${channel}`);
      } catch (err) {
        if (!this.failing.has(`${businessId}:${channel}`))
          this.logger.warn(`Alerts of business ${businessId} do not reach ${channel}: ${reason(err)}`);
        this.failing.add(`${businessId}:${channel}`);
      }
    }

    const done = pending.filter(a => channels.every(c => went.get(a.id)?.has(c))).map(a => a.id);
    for (let i = 0; i < done.length; i += 400)
      await this.alerts.update({ businessId, id: In(done.slice(i, i + 400)) }, { sentAt: now });
    const left = new Set(pending.map(a => a.id));
    for (const id of done) left.delete(id);
    this.partly.set(businessId, new Map([...went].filter(([id]) => left.has(id))));
  }

  /** The first message to a new chat sums up what is open, instead of repeating every old alert. */
  private async startTelegram(row: SellerSettings): Promise<void> {
    const { businessId, telegramChatId } = row;
    const open = await this.alerts.find({ where: { businessId, readAt: IsNull() } });
    if (open.length) await telegramSendMessage(row.telegramToken!, telegramChatId!, digest(open, 'open'));
    // Matched on the chat: the seller may have chosen another one while this was sent.
    await this.settings.update({ businessId, telegramChatId: telegramChatId! }, { telegramStarted: true });
  }

  private async deliver(channel: Channel, row: SellerSettings, alerts: Sendable[]): Promise<void> {
    if (channel === 'telegram') {
      await telegramSendMessage(row.telegramToken!, row.telegramChatId!, digest(alerts, 'new'));
      return;
    }
    if (channel === 'email') {
      const account = await this.mailAccount(row.businessId);
      if (!account) throw new Error('No email account is connected under Integrations');
      await this.integrations.sendEmail(account.id, row.businessId, {
        to: row.alertEmail!,
        subject:
          alerts.length === 1
            ? `Seller Hub: ${alerts[0].text.slice(0, 100)}`
            : `Seller Hub: ${alerts.length} new alerts`,
        text: digest(alerts, 'new'),
      });
      return;
    }
    if (!row.webhookUrl!.startsWith('https://')) throw new Error('The webhook address must start with https://');
    const body = JSON.stringify({
      source: 'artha-seller-hub',
      alerts: alerts.map(a => ({
        id: a.id,
        at: a.createdAt.toISOString(),
        level: a.level,
        text: a.text,
        url: dashboardUrl(a.link),
      })),
    });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (row.webhookSecret)
      headers['X-Signature'] = createHmac('sha256', row.webhookSecret).update(body).digest('base64url');
    const status = await withSafeFetch(
      row.webhookUrl!,
      { method: 'POST', headers, body, signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS) },
      response => (response.ok ? null : response.status),
    );
    if (status) throw new Error(`The webhook answered with the error ${status}`);
  }

  private channelsOf(row: SellerSettings): Channel[] {
    const on: Record<Channel, boolean> = {
      telegram: !!(row.telegramToken && row.telegramChatId),
      webhook: !!row.webhookUrl,
      email: !!row.alertEmail,
    };
    return CHANNELS.filter(c => on[c]);
  }

  private async mailAccount(businessId: string) {
    return (await this.integrations.findAll(businessId)).find(
      i => (i.type === 'email_smtp' || i.type === 'email_brevo') && i.enabled !== false,
    );
  }

  private load(businessId: string): Promise<SellerSettings | null> {
    return this.settings
      .createQueryBuilder('s')
      .addSelect(['s.telegramToken', 's.webhookUrl', 's.webhookSecret'])
      .where('s.businessId = :businessId', { businessId })
      .getOne();
  }
}
