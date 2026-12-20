import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IntegrationService } from '../integrations/integration.service';
import { SocialAccount } from './entities/social-automation.entity';
import { telegramSendMessage } from './services/telegram.api';
import { readReportSettings } from './social-reports.service';

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Tells the agency something needs a person (a complaint, a hidden comment). Goes to the same Telegram chat
 * and emails as the account's reports; best effort, it never fails the caller.
 */
@Injectable()
export class SocialAlertService {
  private readonly logger = new Logger(SocialAlertService.name);

  constructor(
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @Optional() private readonly integrations?: IntegrationService,
  ) {}

  async alert(
    account: Pick<SocialAccount, 'businessId' | 'accountName' | 'reportSettings'>,
    subject: string,
    text: string,
  ): Promise<string[]> {
    const settings = readReportSettings(account.reportSettings);
    const sent: string[] = [];
    const body = `${subject} (${account.accountName})\n\n${text}`.slice(0, 3500);
    try {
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
        if (bot) {
          await telegramSendMessage(bot.accessToken, settings.telegramChatId, body);
          sent.push('telegram');
        }
      }
      const emails = (settings.emails ?? []).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
      if (!sent.length && emails.length && this.integrations) {
        const mail = (await this.integrations.findAll(account.businessId)).find(
          i => (i.type === 'email_smtp' || i.type === 'email_brevo') && i.enabled !== false,
        );
        for (const to of mail ? emails : []) {
          await this.integrations.sendEmail(mail!.id, account.businessId, {
            to,
            subject: `${subject}: ${account.accountName}`,
            text: body,
          });
          sent.push(`email:${to}`);
        }
      }
    } catch (err) {
      this.logger.warn(`Alert "${subject}" for ${account.accountName} failed: ${errMsg(err)}`);
    }
    if (!sent.length) this.logger.warn(`Alert for ${account.accountName}, no Telegram chat or email set: ${subject}`);
    return sent;
  }
}
