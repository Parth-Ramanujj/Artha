import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import puppeteer from 'puppeteer';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { IntegrationService } from '../integrations/integration.service';
import {
  SocialAccount,
  SocialAccountStat,
  SocialMediaInsight,
  SocialReport,
} from './entities/social-automation.entity';
import { telegramSendFile, telegramSendMessage } from './services/telegram.api';
import type { Metrics } from './social-analytics.service';
import {
  buildReportData,
  lastFullPeriod,
  localDate,
  localParts,
  renderReportHtml,
  shift,
  templateNarrative,
  unknownNumbers,
  type ReportData,
  type ReportLanguage,
  type ReportPeriod,
} from './social-report.builder';

export interface ReportSettings {
  /** Make and send the weekly and monthly reports by themselves. */
  enabled?: boolean;
  /** gu = Gujarati in Latin script (default), en = English. */
  language?: ReportLanguage;
  emails?: string[];
  /** Chat the business's connected Telegram bot sends the report to. */
  telegramChatId?: string;
}

const TICK_MS = 60 * 60_000;
const HISTORY_MS = 90 * 24 * 60 * 60_000;
/** Reports go out at this local hour on the Monday / the 1st, once the period is complete. */
const SEND_HOUR = 9;
const tz = (): string => process.env.REPORT_TIMEZONE?.trim() || 'Asia/Kolkata';
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const readReportSettings = (raw: string | null | undefined): ReportSettings => {
  try {
    const parsed = JSON.parse(raw || '{}') as ReportSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const LANGUAGE_RULE: Record<ReportLanguage, string> = {
  gu: 'Write in Gujarati using Latin (English) letters, the way people type Gujarati on WhatsApp, e.g. "Aa vakhte reach vadhyu chhe". Not Gujarati script.',
  en: 'Write in simple English.',
};

/**
 * Weekly and monthly Instagram reports per account: numbers from stored analytics, a short summary written
 * by the AI (kept only if every number in it is in the data, otherwise a plain template), HTML and PDF,
 * sent by email and/or Telegram.
 */
@Injectable()
export class SocialReportsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocialReportsService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialAccountStat, 'data') private readonly statRepo: Repository<SocialAccountStat>,
    @InjectRepository(SocialMediaInsight, 'data') private readonly insightRepo: Repository<SocialMediaInsight>,
    @InjectRepository(SocialReport, 'data') private readonly reportRepo: Repository<SocialReport>,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly integrations?: IntegrationService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Hourly: makes and sends each enabled account's report once its week or month is complete. */
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const accounts = await this.accountRepo.find({ where: { platform: 'instagram', status: 'connected' } });
      for (const account of accounts) {
        if (!readReportSettings(account.reportSettings).enabled) continue;
        for (const period of ['week', 'month'] as const) {
          const range = lastFullPeriod(period, now, tz());
          // On the first day after the period, wait until SEND_HOUR local time.
          if (localDate(now, tz()) === shift(range.end, 1) && localParts(now, tz()).hour < SEND_HOUR) continue;
          if (await this.reportRepo.exists({ where: { accountId: account.id, period, start: range.start } })) continue;
          await this.generate(account, period, now).catch((err: unknown) =>
            this.logger.warn(`${period} report for ${account.accountName} failed: ${errMsg(err)}`),
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Builds (or rebuilds) the report of the last complete week or month and sends it to the recipients. */
  async generate(account: SocialAccount, period: ReportPeriod, now = new Date(), send = true): Promise<SocialReport> {
    const settings = readReportSettings(account.reportSettings);
    const language: ReportLanguage = settings.language === 'en' ? 'en' : 'gu';
    const range = lastFullPeriod(period, now, tz());
    const days = (await this.statRepo.find({ where: { accountId: account.id }, order: { date: 'ASC' } })).map(s => ({
      date: s.date,
      followersCount: s.followersCount,
      metrics: JSON.parse(s.metrics || '{}') as Metrics,
    }));
    const posts = (
      await this.insightRepo.find({
        where: { accountId: account.id, postedAt: MoreThanOrEqual(new Date(now.getTime() - HISTORY_MS)) },
      })
    ).map(p => ({ ...p, metrics: JSON.parse(p.metrics || '{}') as Metrics }));
    const data = buildReportData({ period, range, days, posts, history: posts, tz: tz() });
    const { text, source } = await this.narrative(account, data, language);
    const html = renderReportHtml(data, text, account.accountName, language);

    const existing = await this.reportRepo.findOne({
      where: { accountId: account.id, period, start: range.start },
      select: { id: true },
    });
    let report: SocialReport = await this.reportRepo.save({
      ...(existing ?? {}),
      businessId: account.businessId,
      accountId: account.id,
      period,
      start: range.start,
      end: range.end,
      language,
      data: JSON.stringify(data),
      narrative: text,
      narrativeSource: source,
      html,
      sentTo: null,
      sendError: null,
    });
    if (send) report = await this.send(account, report, settings);
    return report;
  }

  /**
   * The AI summary, kept only when every number in it appears in the report data. One retry that names
   * the wrong numbers, then the plain template, so a made-up figure never reaches a client.
   */
  private async narrative(
    account: SocialAccount,
    data: ReportData,
    language: ReportLanguage,
  ): Promise<{ text: string; source: 'ai' | 'template' }> {
    if (this.ai) {
      const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
        {
          role: 'system',
          content: [
            'You write a short Instagram performance summary for a small business owner, 100-160 words, one or two paragraphs.',
            'Use ONLY numbers that appear in the JSON, written exactly as they appear there. Do not add, subtract, round, or compute any new number, and do not number your sentences.',
            'Do not invent reasons, promises, prices or offers. Mention what went up or down, the best content type and best posting day/time if given, and end with two practical suggestions based only on this data.',
            LANGUAGE_RULE[language],
            'Reply with the summary text only.',
          ].join(' '),
        },
        { role: 'user', content: `Account: ${account.accountName}\nReport data (JSON):\n${JSON.stringify(data)}` },
      ];
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await this.ai.complete(messages, { maxTokens: 700, temperature: 0.3 });
          const text = (res.content || '').trim();
          const bad = unknownNumbers(text, { data, accountName: account.accountName });
          if (text && !bad.length) return { text, source: 'ai' };
          this.logger.warn(`Report summary used numbers not in the data (${bad.join(', ')}); retrying`);
          messages.push(
            { role: 'assistant', content: text },
            {
              role: 'user',
              content: `These numbers are not in the data: ${bad.join(', ')}. Rewrite using only numbers from the JSON.`,
            },
          );
        } catch (err) {
          this.logger.warn(`AI report summary failed, using the template: ${errMsg(err)}`);
          break;
        }
      }
    }
    return { text: templateNarrative(data, language), source: 'template' };
  }

  /** Emails (HTML body + PDF) and/or sends to Telegram; records where it went and what failed. */
  private async send(account: SocialAccount, report: SocialReport, settings: ReportSettings): Promise<SocialReport> {
    const emails = (settings.emails ?? []).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (!emails.length && !settings.telegramChatId) return report;
    const sent: string[] = [];
    const errors: string[] = [];
    const subject = `Instagram ${report.period === 'week' ? 'weekly' : 'monthly'} report: ${account.accountName} (${report.start} – ${report.end})`;
    const pdf = await this.pdf(report.html).catch((err: unknown) => {
      errors.push(`PDF: ${errMsg(err)}`);
      return null;
    });
    const filename = `instagram-${report.period}-${report.start}.pdf`;

    if (emails.length) {
      const integration = (await this.integrations?.findAll(account.businessId))?.find(
        i => i.type === 'email_smtp' || i.type === 'email_brevo',
      );
      if (!integration) errors.push('Email: no email integration (SMTP or Brevo) is set up');
      for (const to of integration ? emails : []) {
        await this.integrations!.sendEmail(integration!.id, account.businessId, {
          to,
          subject,
          text: report.narrative,
          html: report.html,
          ...(pdf ? { attachments: [{ filename, content: pdf, contentType: 'application/pdf' }] } : {}),
        })
          .then(() => sent.push(`email:${to}`))
          .catch((err: unknown) => errors.push(`Email ${to}: ${errMsg(err)}`));
      }
    }

    if (settings.telegramChatId) {
      const bot = await this.accountRepo
        .createQueryBuilder('a')
        .addSelect('a.accessToken')
        .where('a.businessId = :b AND a.platform = :p AND a.status = :s', {
          b: account.businessId,
          p: 'telegram',
          s: 'connected',
        })
        .getOne();
      if (!bot) errors.push('Telegram: connect a Telegram bot first');
      else {
        try {
          await telegramSendMessage(bot.accessToken, settings.telegramChatId, `${subject}\n\n${report.narrative}`);
          if (pdf)
            await telegramSendFile(bot.accessToken, settings.telegramChatId, 'file', {
              data: pdf,
              mimetype: 'application/pdf',
              filename,
            });
          sent.push(`telegram:${settings.telegramChatId}`);
        } catch (err) {
          errors.push(`Telegram: ${errMsg(err)}`);
        }
      }
    }
    report.sentTo = sent.join(', ') || null;
    report.sendError = errors.join('; ').slice(0, 2000) || null;
    return this.reportRepo.save(report);
  }

  /** A4 PDF of the report HTML, with the same Chrome the WhatsApp engine uses. */
  async pdf(html: string): Promise<Buffer> {
    // shortcut: starts Chrome for each PDF; fine for a few reports a week, share one browser if it grows.
    const browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
      args: (
        process.env.PUPPETEER_ARGS || '--no-sandbox,--disable-setuid-sandbox,--disable-dev-shm-usage,--disable-gpu'
      )
        .split(/[\s,]+/)
        .filter(Boolean),
    });
    try {
      const page = await browser.newPage();
      // The report links out to Instagram but loads nothing itself: block any request so a PDF can't fetch.
      await page.setRequestInterception(true);
      page.on('request', r => void r.abort());
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      return Buffer.from(
        await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm' } }),
      );
    } finally {
      await browser.close();
    }
  }

  // ── API ──

  async list(businessId: string, accountId: string) {
    return this.reportRepo.find({
      where: { businessId, accountId },
      order: { createdAt: 'DESC' },
      take: 50,
      select: {
        id: true,
        period: true,
        start: true,
        end: true,
        language: true,
        narrativeSource: true,
        sentTo: true,
        sendError: true,
        createdAt: true,
      },
    });
  }

  async get(businessId: string, id: string): Promise<SocialReport> {
    const report = await this.reportRepo.findOne({ where: { id, businessId } });
    if (!report) throw new NotFoundException('Report not found');
    return report;
  }

  async generateNow(businessId: string, accountId: string, period: ReportPeriod): Promise<SocialReport> {
    const account = await this.account(businessId, accountId);
    return this.generate(account, period);
  }

  async getSettings(businessId: string, accountId: string): Promise<ReportSettings> {
    return readReportSettings((await this.account(businessId, accountId)).reportSettings);
  }

  async saveSettings(businessId: string, accountId: string, settings: ReportSettings): Promise<ReportSettings> {
    const account = await this.account(businessId, accountId);
    const clean: ReportSettings = {
      enabled: !!settings.enabled,
      language: settings.language === 'en' ? 'en' : 'gu',
      emails: (settings.emails ?? [])
        .map(e => e.trim())
        .filter(Boolean)
        .slice(0, 10),
      telegramChatId: settings.telegramChatId?.trim() || undefined,
    };
    await this.accountRepo.update(account.id, { reportSettings: JSON.stringify(clean) });
    return clean;
  }

  private async account(businessId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.accountRepo.findOne({ where: { id: accountId, businessId } });
    if (!account) throw new NotFoundException('Account not found');
    if (account.platform !== 'instagram') throw new BadRequestException('Reports are for Instagram accounts');
    return account;
  }
}
